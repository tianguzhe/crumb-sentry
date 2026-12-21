package main

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

const testToken = "backup-api-test-token"

func TestBackupReplacementAndPersistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "backups.sqlite3")
	db, err := openDatabase(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	handler := backupHandler(db, credentials(t, testToken))
	firstSite := testSitePath(1)
	secondSite := testSitePath(2)
	first := testEnvelope(1, minEnvelopeSize)
	second := testEnvelope(2, maxEnvelopeSize)

	request(t, handler, http.MethodGet, firstSite, nil, http.StatusNotFound, testToken)
	request(t, handler, http.MethodPut, firstSite, bytes.NewReader(first), http.StatusNoContent, testToken)
	request(t, handler, http.MethodPut, secondSite, bytes.NewReader(first), http.StatusNoContent, testToken)
	request(t, handler, http.MethodPut, firstSite, bytes.NewReader(second), http.StatusNoContent, testToken)

	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := openDatabase(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	var rows int
	if err := reopened.QueryRow(`SELECT count(*) FROM backups`).Scan(&rows); err != nil || rows != 2 {
		t.Fatalf("expected one row per site after replacement, got %d rows and error %v", rows, err)
	}
	rotatedToken := "rotated-api-test-token"
	handler = backupHandler(reopened, credentials(t, rotatedToken))
	request(t, handler, http.MethodGet, firstSite, nil, http.StatusUnauthorized, testToken)
	response := request(t, handler, http.MethodGet, firstSite, nil, http.StatusOK, rotatedToken)
	if response.Header().Get("Content-Type") != "application/octet-stream" ||
		response.Header().Get("Cache-Control") != "no-store" || !bytes.Equal(response.Body.Bytes(), second) {
		t.Fatal("GET did not return the latest envelope with the expected headers")
	}
	response = request(t, handler, http.MethodGet, secondSite, nil, http.StatusOK, rotatedToken)
	if !bytes.Equal(response.Body.Bytes(), first) {
		t.Fatal("replacing one site's envelope changed another site's envelope")
	}
}

func TestRejectedRequestsPreserveBackup(t *testing.T) {
	db, err := openDatabase(t.Context(), filepath.Join(t.TempDir(), "backups.sqlite3"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	handler := backupHandler(db, credentials(t, testToken))
	site := testSitePath(1)
	initial := testEnvelope(1, minEnvelopeSize)
	request(t, handler, http.MethodPut, site, bytes.NewReader(initial), http.StatusNoContent, testToken)

	response := request(t, handler, http.MethodGet, site, nil, http.StatusUnauthorized)
	if response.Header().Get("WWW-Authenticate") != "Bearer" {
		t.Fatal("missing bearer authentication challenge")
	}
	request(t, handler, http.MethodPut, site, nil, http.StatusUnauthorized, "wrong-token")
	request(t, handler, http.MethodPut, site, nil, http.StatusUnauthorized, testToken, testToken)
	request(t, handler, http.MethodPut, "/v1/backups/invalid-id", nil, http.StatusBadRequest, testToken)
	request(t, handler, http.MethodDelete, site, nil, http.StatusMethodNotAllowed, testToken)
	request(t, handler, http.MethodPut, site, bytes.NewReader(initial[:minEnvelopeSize-1]), http.StatusBadRequest, testToken)
	wrongVersion := testEnvelope(2, minEnvelopeSize)
	wrongVersion[0] = envelopeVersion + 1
	request(t, handler, http.MethodPut, site, bytes.NewReader(wrongVersion), http.StatusBadRequest, testToken)
	tooLarge := testEnvelope(2, maxEnvelopeSize+1)
	request(t, handler, http.MethodPut, site, bytes.NewReader(tooLarge), http.StatusRequestEntityTooLarge, testToken)
	request(t, handler, http.MethodPut, site, io.LimitReader(bytes.NewReader(tooLarge), int64(len(tooLarge))),
		http.StatusRequestEntityTooLarge, testToken)
	response = request(t, handler, http.MethodGet, site, nil, http.StatusOK, testToken)
	if !bytes.Equal(response.Body.Bytes(), initial) {
		t.Fatal("a rejected request changed the stored envelope")
	}
}

func request(t *testing.T, handler http.Handler, method, path string, body io.Reader, status int, tokens ...string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, path, body)
	for _, token := range tokens {
		req.Header.Add("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, req)
	if response.Code != status {
		t.Fatalf("%s %s returned %d, want %d", method, path, response.Code, status)
	}
	return response
}

func testSitePath(fill byte) string {
	return "/v1/backups/" + base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{fill}, siteIDSize))
}

func testEnvelope(fill byte, size int) []byte {
	envelope := bytes.Repeat([]byte{fill}, size)
	envelope[0] = envelopeVersion
	return envelope
}

func credentials(t *testing.T, config string) accounts {
	t.Helper()
	users, err := parseAccounts(config)
	if err != nil {
		t.Fatal(err)
	}
	return users
}

func TestUserIsolation(t *testing.T) {
	db, err := openDatabase(t.Context(), filepath.Join(t.TempDir(), "test.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := backupHandler(db, credentials(t, "users:alice=one,bob=two"))
	site := testSitePath(1)
	first, second := testEnvelope(1, 40), testEnvelope(2, 40)
	request(t, h, "PUT", site, bytes.NewReader(first), 204, "one")
	request(t, h, "GET", site, nil, 404, "two")
	request(t, h, "PUT", site, bytes.NewReader(second), 204, "two")
	h = backupHandler(db, credentials(t, "users:alice=new,bob=two"))
	request(t, h, "GET", site, nil, 401, "one")
	for token, want := range map[string][]byte{"new": first, "two": second} {
		if !bytes.Equal(request(t, h, "GET", site, nil, 200, token).Body.Bytes(), want) {
			t.Fatal("account isolation failed")
		}
	}
	h = backupHandler(db, credentials(t, "users:alice=new"))
	request(t, h, "PUT", site, bytes.NewReader(second), 401, "two")
	request(t, h, "GET", site, nil, 200, "new")
}

func TestInvalidAccounts(t *testing.T) {
	for _, input := range []string{"", "a,b", "users:", "users:a=x,b=x", "users:a=x,a=y", "users:a=", "users:=x", "users:a=x y"} {
		if _, err := parseAccounts(input); err == nil {
			t.Errorf("accepted %q", input)
		}
	}
}

func TestLegacyMigration(t *testing.T) {
	path := filepath.Join(t.TempDir(), "legacy.sqlite")
	old, err := sql.Open("sqlite3", path)
	if err != nil {
		t.Fatal(err)
	}
	_, err = old.Exec("CREATE TABLE backups(site_id BLOB PRIMARY KEY,envelope BLOB NOT NULL,updated_at INTEGER NOT NULL) STRICT")
	if err != nil {
		t.Fatal(err)
	}
	want := testEnvelope(3, 42)
	_, err = old.Exec("INSERT INTO backups VALUES(?,?,123)", bytes.Repeat([]byte{1}, 32), want)
	if err != nil {
		t.Fatal(err)
	}
	old.Close()
	db, err := openDatabase(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	h := backupHandler(db, credentials(t, "users:alice=one,legacy=old"))
	request(t, h, "GET", testSitePath(1), nil, 404, "one")
	if !bytes.Equal(request(t, h, "GET", testSitePath(1), nil, 200, "old").Body.Bytes(), want) {
		t.Fatal("lost legacy data")
	}
}
