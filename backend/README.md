# CrumbSentry backup server

The Go module in this directory stores one encrypted backup envelope per account and site ID in SQLite. An authenticated upload replaces the existing envelope for that ID in a single SQLite statement.

## Run the GHCR image behind a shared gateway

`compose.ghcr.yaml` uses the external `gateway-network` and serves `crumb-sentry-api:8080` without publishing a host port. It reads `./admin.key` and stores SQLite in `./data/backups.sqlite3` next to the Compose file. Prepare the directory before starting the container. The image runs as UID and GID 65532.

For a fresh installation with a private admin key readable by that UID and the gateway network already present, run:

```sh
install -d -m 0700 -o 65532 -g 65532 ./data
docker compose -f compose.ghcr.yaml up -d
```

For an existing named volume, stop the backend before copying the entire volume into an empty `./data` directory. Preserve ownership, verify the copy and keep the original volume until the new database has been checked. Starting with an empty directory creates a new database.

## Build locally with Docker Compose

Run from `backend/`. Keep the SQLite volume and configuration private and outside the packaged browser extension.

### New installation

The following command creates a private `.env` and refuses to overwrite an existing file. The empty `users:` seed starts the dashboard without any backup users.

```sh
(set -Ceu; umask 077; key=$(openssl rand -hex 32); printf 'BACKUP_TOKEN=users:\nBACKUP_ADMIN_TOKEN=%s\n' "$key" > .env)
docker compose up --build -d
```

### Enable the dashboard on an existing installation

Stop the old service and back up the SQLite volume and configuration. Keep the original `BACKUP_TOKEN` for the first start. If the original credential was shared, replace it with `users:` before upgrading to leave old backups inaccessible until ownership is resolved. Run the following once if no admin key is configured.

```sh
(set -eu; key=$(openssl rand -hex 32); printf '\nBACKUP_ADMIN_TOKEN=%s\n' "$key" >> .env)
docker compose up --build -d
```

The first managed start imports existing credentials from the Compose secret into SQLite as SHA-256 digests. Named accounts retain their backups. A bare token owns the `legacy` namespace. Older rows with no account information remain under `legacy`. Any names with existing backups but no configured credentials start revoked. Do not assign those accounts to new people.

Once imported, the database is authoritative. Replace the seed in `.env` with `BACKUP_TOKEN=users:` to remove obsolete plaintext credentials. Keep the `backup_data` volume. Never roll back to a static server with old credentials. Restoring a stale database may also restore previously revoked tokens.

### Manage users

1. Open `https://backup.example.com/admin/` on your own domain or `http://127.0.0.1:8080/admin/` on the server. Sign in with the value of `BACKUP_ADMIN_TOKEN`. Use a fresh random admin key separate from all user tokens. The page keeps this key in memory until logout or reload.
2. Choose **添加用户**. Names are case sensitive and allow 1–64 ASCII letters, digits, underscores or hyphens. Copy the generated token before closing the dialog. Send only this token and the HTTPS service URL to the intended user through a private channel.
3. **重新生成** replaces the account's only active token. **撤销** blocks new backup requests. Neither operation deletes backups. **生成 Token** reactivates a revoked account. Changes apply without a restart. A user replacing their token should retain their recovery code and local keys.
4. To rotate the administrator key, replace `BACKUP_ADMIN_TOKEN` and recreate the container. Only trusted administrators should have access to the Compose environment. The server refuses to open a managed database without an admin key.

The dashboard is disabled for existing static installations without an administrator key. Those installations continue to read a bare token or `users:alice=TOKEN_A,bob=TOKEN_B` at startup.

## HTTPS and access

The published port is `127.0.0.1:8080`. For remote access, terminate HTTPS with a reverse proxy on the Docker host and forward requests to that loopback address. For example, a host running Caddy can use this configuration with the deployment's hostname.

```caddyfile
backup.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Use the HTTPS address for clients outside the host. Configure the proxy to forward the `Authorization` header and allow request bodies up to 4 MiB.

## API

Both methods use `/v1/backups/{site_id}` and require `Authorization: Bearer <token>`. The site ID is exactly 32 bytes encoded as unpadded base64url. The request and response envelope is binary (`application/octet-stream`).

| Offset | Bytes | Contents |
| --- | --- | --- |
| 0 | 1 | Envelope version, `0x01` |
| 1 | 12 | AES-GCM nonce |
| 13 | Variable | Nonempty ciphertext followed by the 16-byte authentication tag |

The envelope may be up to 4 MiB including its version, nonce, and tag. The server checks the version and length and stores the envelope as received. The client handles encryption, decryption, and authentication of the envelope contents.

| Method | Result |
| --- | --- |
| `PUT` | `204` after the replacement has committed |
| `GET` | `200` with the stored envelope and `Cache-Control: no-store`, or `404` if absent |

Both methods return `401` for invalid or missing credentials and `400` for an invalid site ID. A malformed or incomplete upload returns `400`. An oversized upload returns `413`.

## Run directly with Go

Use Go 1.24 or later and a C compiler for the SQLite driver. From `backend/`, run `go test ./...` or `go build .`. Set `BACKUP_ADMIN_TOKEN_FILE` to a private file containing a random admin key (32–128 URL-safe letters, digits, underscores or hyphens). This file takes precedence over `BACKUP_ADMIN_TOKEN`. Optionally set `BACKUP_TOKEN_FILE` to a private file containing initial user credentials without the variable name. Run `go run .`. The optional `BACKUP_DB_PATH` and `BACKUP_LISTEN_ADDR` variables default to `backups.sqlite3` and `127.0.0.1:8080`.
