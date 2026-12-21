package main

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strconv"
)

//go:embed admin/*
var assets embed.FS

var adminFormat = regexp.MustCompile(`^[A-Za-z0-9_-]{32,128}$`)

func service(db *sql.DB, admin, seed string) (http.Handler, error) {
	var managed bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts')").Scan(&managed); err != nil {
		return nil, err
	}
	if admin == "" {
		// Never re-enable revoked credentials by falling back to an old seed.
		if managed {
			return nil, errors.New("managed database requires BACKUP_ADMIN_TOKEN or BACKUP_ADMIN_TOKEN_FILE")
		}
		users, err := parseAccounts(seed)
		if err != nil {
			return nil, err
		}
		return backupHandler(db, users), nil
	}
	if !adminFormat.MatchString(admin) {
		return nil, errors.New("admin token must contain 32–128 URL-safe letters, digits, underscores or hyphens")
	}
	digest := sha256.Sum256([]byte(admin))
	if !managed {
		if err := importAccounts(db, seed, digest); err != nil {
			return nil, err
		}
	}
	var collision bool
	if err := db.QueryRow("SELECT EXISTS(SELECT 1 FROM accounts WHERE digest=?)", digest[:]).Scan(&collision); err != nil {
		return nil, err
	}
	if collision {
		return nil, errors.New("use a separate admin token")
	}
	d := directory{db}
	mux := http.NewServeMux()
	mux.Handle("/", backupHandler(db, d))
	mux.Handle("/admin/", d.adminHandler(digest))
	return mux, nil
}

func (d directory) adminHandler(digest [sha256.Size]byte) http.Handler {
	api := http.NewServeMux()
	api.HandleFunc("GET /admin/api/users", d.list)
	api.HandleFunc("POST /admin/api/users/{name}/{action}", d.change)
	files := http.FileServerFS(assets)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		switch r.URL.Path {
		case "/admin/", "/admin/app.js", "/admin/style.css":
			files.ServeHTTP(w, r)
			return
		}
		candidate := sha256.Sum256([]byte(bearer(r.Header.Values("Authorization"))))
		if subtle.ConstantTimeCompare(candidate[:], digest[:]) != 1 {
			http.Error(w, "unauthorized", 401)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		api.ServeHTTP(w, r)
	})
}

type accountView struct {
	Name    string `json:"name"`
	Active  bool   `json:"active"`
	Version int64  `json:"version"`
	Changed int64  `json:"changed"`
	Sites   int    `json:"sites"`
}

func (d directory) list(w http.ResponseWriter, r *http.Request) {
	rows, err := d.db.QueryContext(r.Context(), `SELECT name,digest IS NOT NULL,version,changed,
 (SELECT count(*) FROM backups WHERE user_id=accounts.name) FROM accounts ORDER BY name COLLATE NOCASE,name`)
	if err != nil {
		http.Error(w, "database unavailable", 500)
		return
	}
	defer rows.Close()
	users := []accountView{}
	for rows.Next() {
		var u accountView
		if rows.Scan(&u.Name, &u.Active, &u.Version, &u.Changed, &u.Sites) != nil {
			http.Error(w, "read failed", 500)
			return
		}
		users = append(users, u)
	}
	if rows.Err() != nil {
		http.Error(w, "read failed", 500)
		return
	}
	json.NewEncoder(w).Encode(users)
}

func (d directory) change(w http.ResponseWriter, r *http.Request) {
	name, action := r.PathValue("name"), r.PathValue("action")
	version, err := strconv.ParseInt(r.Header.Get("X-Account-Version"), 10, 64)
	if !accountName.MatchString(name) || err != nil || version < 0 {
		http.Error(w, "invalid request", 400)
		return
	}
	var result sql.Result
	var token string
	switch action {
	case "create", "issue":
		secret := make([]byte, 32)
		rand.Read(secret)
		token = base64.RawURLEncoding.EncodeToString(secret)
		hash := sha256.Sum256([]byte(token))
		if action == "create" {
			result, err = d.db.ExecContext(r.Context(), "INSERT INTO accounts(name,digest) VALUES(?,?) ON CONFLICT(name) DO NOTHING", name, hash[:])
		} else {
			result, err = d.db.ExecContext(r.Context(), "UPDATE accounts SET digest=?,changed=unixepoch(),version=version+1 WHERE name=? AND version=?", hash[:], name, version)
		}
	case "revoke":
		result, err = d.db.ExecContext(r.Context(), "UPDATE accounts SET digest=NULL,changed=unixepoch(),version=version+1 WHERE name=? AND version=? AND digest IS NOT NULL", name, version)
	default:
		http.NotFound(w, r)
		return
	}
	if err != nil {
		http.Error(w, "update failed", 500)
		return
	}
	n, err := result.RowsAffected()
	if err != nil || n != 1 {
		http.Error(w, "conflict", 409)
		return
	}
	json.NewEncoder(w).Encode(map[string]string{"token": token})
}
