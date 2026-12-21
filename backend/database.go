package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"

	_ "github.com/mattn/go-sqlite3"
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

func importAccounts(db *sql.DB, seed string, admin [sha256.Size]byte) error {
	var users accounts
	var err error
	if seed != "" && seed != "users:" {
		users, err = parseAccounts(seed)
		if err != nil {
			return err
		}
		if users[admin] != "" {
			return errors.New("use a separate admin token")
		}
	}
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	_, err = tx.Exec(`CREATE TABLE accounts (
    name TEXT PRIMARY KEY,
    digest BLOB UNIQUE CHECK(length(digest)=32),
    version INTEGER NOT NULL DEFAULT 1,
    changed INTEGER NOT NULL DEFAULT (unixepoch())
 ) STRICT`)
	if err != nil {
		return err
	}
	for hash, name := range users {
		if _, err = tx.Exec("INSERT INTO accounts(name,digest) VALUES(?,?)", name, hash[:]); err != nil {
			return err
		}
	}
	// Reserve formerly used names even if their credentials were removed.
	if _, err = tx.Exec("INSERT OR IGNORE INTO accounts(name) SELECT DISTINCT user_id FROM backups"); err != nil {
		return err
	}
	return tx.Commit()
}
