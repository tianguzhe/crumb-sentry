package main

import (
	"crypto/sha256"
	"errors"
	"regexp"
	"strings"
)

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
		if !ok || !accountName.MatchString(name) || token == "" || strings.IndexFunc(token, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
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
