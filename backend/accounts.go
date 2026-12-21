package main

import (
	"crypto/sha256"
	"database/sql"
	"errors"
	"regexp"
	"strings"
)

type principal struct {
	name   string
	digest []byte // Only managed accounts can be revoked while a request is in progress.
}

type authenticator interface{ authenticate([]string) principal }

type accounts map[[sha256.Size]byte]string

var accountName = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)

// A bare token keeps existing installations in the legacy namespace.
// Named credentials use "users:alice=token,bob=token".
func parseAccounts(data string) (accounts, error) {
	data = strings.TrimSpace(data)
	entries, named := strings.CutPrefix(data, "users:")
	if !named {
		if strings.Contains(data, ",") {
			return nil, errors.New("expected users: prefix for multiple accounts")
		}
		entries = "legacy=" + data
	}
	users := accounts{}
	seen := map[string]bool{}
	for _, entry := range strings.Split(entries, ",") {
		name, token, ok := strings.Cut(strings.TrimSpace(entry), "=")
		invalidToken := token == "" || strings.IndexFunc(token, func(r rune) bool {
			return r < 33 || r > 126
		}) >= 0
		if !ok || !accountName.MatchString(name) || invalidToken {
			return nil, errors.New("invalid backup account or token")
		}
		hash := sha256.Sum256([]byte(token))
		if seen[name] || users[hash] != "" {
			return nil, errors.New("duplicate backup account or token")
		}
		seen[name] = true
		users[hash] = name
	}
	return users, nil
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

type directory struct{ db *sql.DB }

func (d directory) authenticate(headers []string) principal {
	token := bearer(headers)
	if token == "" {
		return principal{}
	}
	digest := sha256.Sum256([]byte(token))
	var name string
	if d.db.QueryRow("SELECT name FROM accounts WHERE digest=?", digest[:]).Scan(&name) != nil {
		return principal{}
	}
	return principal{name: name, digest: digest[:]}
}
