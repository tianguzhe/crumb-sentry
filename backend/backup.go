package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"

	_ "github.com/mattn/go-sqlite3"
)

const (
	siteIDSize      = 32
	maxEnvelopeSize = 4 * 1024 * 1024
	envelopeVersion = 1
	// A version byte, a 12-byte nonce, nonempty ciphertext, and a 16-byte tag.
	minEnvelopeSize = 1 + 12 + 1 + 16
)

func openDatabase(ctx context.Context, path string) (*sql.DB, error) {
	absolutePath, err := filepath.Abs(path)
	if err != nil {
		return nil, fmt.Errorf("resolve SQLite path: %w", err)
	}
	dsn := url.URL{
		Scheme:   "file",
		Path:     filepath.ToSlash(absolutePath),
		RawQuery: "_busy_timeout=5000&_synchronous=FULL",
	}
	db, err := sql.Open("sqlite3", dsn.String())
	if err != nil {
		return nil, fmt.Errorf("open SQLite: %w", err)
	}
	db.SetMaxOpenConns(1)
	err = initializeSchema(ctx, db)
	if err != nil {
		db.Close()
		return nil, fmt.Errorf("initialize SQLite: %w", err)
	}
	return db, nil
}

func initializeSchema(ctx context.Context, db *sql.DB) error {
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var version int
	if err = tx.QueryRowContext(ctx, "PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version == 1 {
		return tx.Commit()
	}
	if version != 0 {
		return fmt.Errorf("unsupported schema version %d", version)
	}
	// Old site IDs carry no owner information. Never assign them to the first configured user.
	_, err = tx.ExecContext(ctx, `
        CREATE TABLE IF NOT EXISTS backups (
            site_id BLOB PRIMARY KEY, envelope BLOB NOT NULL, updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE scoped_backups (
            user_id TEXT NOT NULL,
            site_id BLOB NOT NULL CHECK(length(site_id)=32),
            envelope BLOB NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY(user_id,site_id)
        ) STRICT;
        INSERT INTO scoped_backups SELECT 'legacy',site_id,envelope,updated_at FROM backups;
        DROP TABLE backups;
        ALTER TABLE scoped_backups RENAME TO backups;
        PRAGMA user_version=1;
    `)
	if err != nil {
		return err
	}
	return tx.Commit()
}

type principal struct {
	name   string
	digest []byte // Only managed accounts can be revoked while a request is in progress.
}

type authenticator interface{ authenticate([]string) principal }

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

func bearer(headers []string) string {
	if len(headers) != 1 {
		return ""
	}
	parts := strings.Fields(headers[0])
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return ""
	}
	return parts[1]
}

func (users accounts) authenticate(headers []string) principal {
	return principal{name: users[sha256.Sum256([]byte(bearer(headers)))]}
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
