package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx); err != nil {
		log.Fatal(err)
	}
}

func run(ctx context.Context) error {
	admin := strings.TrimSpace(os.Getenv("BACKUP_ADMIN_TOKEN"))
	if file := os.Getenv("BACKUP_ADMIN_TOKEN_FILE"); file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		admin = strings.TrimSpace(string(data))
		if admin == "" {
			return errors.New("empty admin token file")
		}
	}
	var seed string
	if file := os.Getenv("BACKUP_TOKEN_FILE"); file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return fmt.Errorf("read access token file: %w", err)
		}
		seed = strings.TrimSpace(string(data))
	}

	dbPath := os.Getenv("BACKUP_DB_PATH")
	if dbPath == "" {
		dbPath = "backups.sqlite3"
	}
	db, err := openDatabase(ctx, dbPath)
	if err != nil {
		return err
	}
	defer db.Close()

	handler, err := service(db, admin, seed)
	if err != nil {
		return err
	}
	addr := os.Getenv("BACKUP_LISTEN_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	server := &http.Server{
		Addr:              addr,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      40 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	serveErr := make(chan error, 1)
	go func() {
		log.Printf("backup server listening on %s", addr)
		serveErr <- server.ListenAndServe()
	}()
	select {
	case err := <-serveErr:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
		defer cancel()
		return server.Shutdown(shutdownCtx)
	}
}
