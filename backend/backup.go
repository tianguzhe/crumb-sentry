package main

import (
	"database/sql"
	"encoding/base64"
	"errors"
	"io"
	"log"
	"net/http"
)

const (
	siteIDSize      = 32
	maxEnvelopeSize = 4 * 1024 * 1024
	envelopeVersion = 1
	// A version byte, a 12-byte nonce, nonempty ciphertext, and a 16-byte tag.
	minEnvelopeSize = 1 + 12 + 1 + 16
)

func backupHandler(db *sql.DB, users authenticator) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/backups/{site_id}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		user := users.authenticate(r.Header.Values("Authorization"))
		if user.name == "" {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}

		encodedID := r.PathValue("site_id")
		siteID, err := base64.RawURLEncoding.Strict().DecodeString(encodedID)
		if err != nil || len(siteID) != siteIDSize || base64.RawURLEncoding.EncodeToString(siteID) != encodedID {
			http.Error(w, "invalid site ID", http.StatusBadRequest)
			return
		}

		switch r.Method {
		case http.MethodPut:
			putBackup(w, r, db, user, siteID)
		case http.MethodGet:
			getBackup(w, r, db, user.name, siteID)
		default:
			w.Header().Set("Allow", "GET, PUT")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		}
	})
	return mux
}

func putBackup(w http.ResponseWriter, r *http.Request, db *sql.DB, user principal, siteID []byte) {
	if r.ContentLength > maxEnvelopeSize {
		http.Error(w, "backup exceeds 4 MiB", http.StatusRequestEntityTooLarge)
		return
	}
	envelope, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxEnvelopeSize))
	if err != nil {
		var limitErr *http.MaxBytesError
		if errors.As(err, &limitErr) {
			http.Error(w, "backup exceeds 4 MiB", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "could not read backup", http.StatusBadRequest)
		return
	}
	if len(envelope) < minEnvelopeSize || envelope[0] != envelopeVersion {
		http.Error(w, "invalid backup envelope", http.StatusBadRequest)
		return
	}

	// Check the current credential in the same statement as the write. Do not
	// hold a database transaction open while waiting for the upload body.
	source := "VALUES (?, ?, ?, unixepoch())"
	args := []any{user.name, siteID, envelope}
	if user.digest != nil {
		source = "SELECT ?, ?, ?, unixepoch() WHERE EXISTS (SELECT 1 FROM accounts WHERE name=? AND digest=?)"
		args = append(args, user.name, user.digest)
	}
	result, err := db.ExecContext(r.Context(), `
        INSERT INTO backups (user_id, site_id, envelope, updated_at)
        `+source+`
        ON CONFLICT(user_id, site_id) DO UPDATE SET
            envelope = excluded.envelope,
            updated_at = excluded.updated_at
    `, args...)
	var written int64
	if err == nil {
		written, err = result.RowsAffected()
	}
	if err != nil {
		log.Print("SQLite backup write failed")
		http.Error(w, "could not store backup", http.StatusInternalServerError)
		return
	}
	if written == 0 {
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func getBackup(w http.ResponseWriter, r *http.Request, db *sql.DB, user string, siteID []byte) {
	var envelope []byte
	err := db.QueryRowContext(r.Context(), `SELECT envelope FROM backups WHERE user_id = ? AND site_id = ?`, user, siteID).Scan(&envelope)
	if errors.Is(err, sql.ErrNoRows) {
		http.Error(w, "backup not found", http.StatusNotFound)
		return
	}
	if err != nil {
		log.Print("SQLite backup read failed")
		http.Error(w, "could not read backup", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Write(envelope)
}
