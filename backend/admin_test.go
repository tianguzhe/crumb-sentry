package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestManagedAccounts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "managed.sqlite")
	db, err := openDatabase(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	admin := strings.Repeat("A", 43)
	const seed = "users:alice=old"
	h, err := service(db, admin, seed)
	if err != nil {
		t.Fatal(err)
	}
	const api = "/admin/api/users"
	site := testSitePath(1)
	request(t, h, "GET", api, nil, 401)
	request(t, h, "GET", api, nil, 401, "old")
	request(t, h, "GET", site, nil, 401, admin)
	request(t, h, "PUT", site, bytes.NewReader(testEnvelope(1, 40)), 204, "old")
	change := func(path, version, key string, status int) string {
		t.Helper()
		req := httptest.NewRequest("POST", api+path, nil)
		req.Header.Set("Authorization", "Bearer "+key)
		req.Header.Set("X-Account-Version", version)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("%s got %d, want %d", path, w.Code, status)
		}
		var data struct{ Token string }
		if status == 200 && json.Unmarshal(w.Body.Bytes(), &data) != nil {
			t.Fatal("bad response")
		}
		return data.Token
	}
	change("/bob/create", "0", "old", 401)
	change("/bad!name/create", "0", admin, 400)
	bob := change("/bob/create", "0", admin, 200)
	change("/bob/create", "0", admin, 409)
	request(t, h, "GET", site, nil, 404, bob)
	alice := change("/alice/issue", "1", admin, 200)
	change("/alice/revoke", "1", admin, 409)
	request(t, h, "GET", site, nil, 401, "old")
	request(t, h, "GET", site, nil, 200, alice)
	list := request(t, h, "GET", api, nil, 200, admin).Body.String()
	if strings.Contains(list, bob) || strings.Contains(list, alice) || !strings.Contains(list, `"sites":1`) {
		t.Fatal("incorrect list")
	}
	// Revoke after authorization but before the body has finished arriving.
	body := &onRead{Reader: bytes.NewReader(testEnvelope(2, 40)), before: func() { change("/alice/revoke", "2", admin, 200) }}
	request(t, h, "PUT", site, body, 401, alice)
	request(t, h, "PUT", site, bytes.NewReader(testEnvelope(2, 40)), 401, alice)
	db.Close()
	db, err = openDatabase(t.Context(), path)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if _, err = service(db, "", seed); err == nil {
		t.Fatal("fell back to stale credentials")
	}
	h, err = service(db, admin, seed)
	if err != nil {
		t.Fatal(err)
	}
	request(t, h, "GET", site, nil, 401, "old")
	request(t, h, "GET", site, nil, 401, alice)
	request(t, h, "GET", site, nil, 404, bob)
	newToken := change("/alice/issue", "3", admin, 200)
	if !bytes.Equal(request(t, h, "GET", site, nil, 200, newToken).Body.Bytes(), testEnvelope(1, 40)) {
		t.Fatal("revoked upload changed original backup")
	}
}

func TestAdminBootstrap(t *testing.T) {
	db, err := openDatabase(t.Context(), filepath.Join(t.TempDir(), "test.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	admin := strings.Repeat("Z", 43)
	for _, key := range []string{"short", admin} {
		if _, err := service(db, key, admin); err == nil {
			t.Fatal("accepted weak or shared key")
		}
	}
	h, err := service(db, admin, "users:")
	if err != nil {
		t.Fatal(err)
	}
	request(t, h, http.MethodGet, "/admin/", nil, 200)
	request(t, h, http.MethodGet, "/admin/api/users", nil, 200, admin)
}

type onRead struct {
	*bytes.Reader
	before func()
}

func (r *onRead) Read(p []byte) (int, error) {
	if r.before != nil {
		r.before()
		r.before = nil
	}
	return r.Reader.Read(p)
}

// A user removed from the seed may still own snapshots. Keep the name
// reserved and revoked so creating a new account cannot inherit the data.
func TestImportReservesPreviousOwners(t *testing.T) {
	db, err := openDatabase(t.Context(), filepath.Join(t.TempDir(), "accounts.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	old := backupHandler(db, credentials(t, "users:alice=old"))
	site := testSitePath(1)
	request(t, old, http.MethodPut, site, bytes.NewReader(testEnvelope(1, 40)), http.StatusNoContent, "old")

	admin := strings.Repeat("A", 43)
	handler, err := service(db, admin, "users:bob=current")
	if err != nil {
		t.Fatal(err)
	}
	request(t, handler, http.MethodGet, site, nil, http.StatusUnauthorized, "old")
	request(t, handler, http.MethodGet, site, nil, http.StatusNotFound, "current")

	var users []accountView
	response := request(t, handler, http.MethodGet, "/admin/api/users", nil, http.StatusOK, admin)
	if err := json.Unmarshal(response.Body.Bytes(), &users); err != nil {
		t.Fatal(err)
	}
	if len(users) != 2 || users[0].Name != "alice" || users[0].Active || users[0].Sites != 1 ||
		users[1].Name != "bob" || !users[1].Active || users[1].Sites != 0 {
		t.Fatalf("unexpected imported accounts: %+v", users)
	}
}
