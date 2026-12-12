# FleshNote Self-Hosted TSA

Standalone blind Timestamping Authority (TSA) for Sealed Pentimento hash chains.

The TSA only ever receives 64-character SHA-256 hex hashes — never prose, titles, or entity data. It signs `(anchored_hash | previous_hash | server_time | key_id)` with an Ed25519 key, stores each anchored hash once, and returns `409 fork_conflict` if a client attempts to re-anchor an existing hash with a different `previous_hash`.

By default it runs as a single binary backed by a local SQLite database and an in-memory rate limiter — no Postgres or Redis required.

## Quickstart

Requires Go 1.24+:

```bash
cd tsa
go build -o fleshnote-tsa ./cmd/fleshnote-tsa
./fleshnote-tsa
```

On first run it generates an Ed25519 keypair in `./keys/` (`ed25519_private.pem`, `ed25519_public.pem`, and the `keys.json` continuity ledger) and creates `./tsa.db`.

Check it is alive:

```bash
curl http://127.0.0.1:8091/health
curl http://127.0.0.1:8091/pubkey
```

## Endpoints

- `POST /anchor` — body `{ "anchored_hash", "previous_hash", "client_token" }`, returns `{ "server_time", "server_signature", "key_id" }`. Idempotent on matching `(anchored_hash, previous_hash)`, `409` on fork conflict, `400` on invalid input or known empty-session hashes.
- `GET /pubkey` — returns active `key_id`, hex `public_key`, `algorithm`, `created_at`, and `previous_keys`.
- `GET /receipts?hash=<sha256>` — looks up an anchored hash (`{ "anchored": true, "receipt": ... }` or `{ "anchored": false }`).
- `GET /health` — returns `{ "status": "ok" }`.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `TSA_ADDR` | `127.0.0.1:8091` | Listen address (keep loopback-only behind TLS reverse proxy) |
| `TSA_KEYS_DIR` | `./keys` | Directory for Ed25519 keypair and `keys.json` |
| `TSA_DB` | `./tsa.db` | SQLite database path (ignored when `TSA_DSN` is set) |
| `TSA_DSN` | *(empty)* | Optional Postgres DSN (replaces SQLite for multi-instance setups) |
| `TSA_REDIS_URL` | *(empty)* | Optional `redis://` URL (replaces in-memory rate limiter) |
| `TSA_RATE_MIN` | `30` | Anchors per token per minute (`3x` per IP; `0` disables) |
| `TSA_RATE_DAY` | `5000` | Anchors per token per 24 hours (`0` disables) |

## Keys & Backups

Back up both `TSA_KEYS_DIR` (`ed25519_private.pem` + `keys.json`) and `TSA_DB` (or your Postgres database).

- Never expose `ed25519_private.pem` publicly.
- If you rotate keys (replace `ed25519_private.pem` while keeping `keys.json`), the server automatically retires the old key in `keys.json` on startup so older receipts still verify via `previous_keys`.

## Reverse Proxy (HTTPS)

FleshNote IDE refuses plain `http://` TSA URLs except on loopback (`localhost` / `127.0.0.1` / `::1`). Terminate TLS in front of `127.0.0.1:8091`.

**Caddy** (either on its own subdomain or under `/tsa/*` on your FleshNote VPS):

```caddyfile
tsa.example.com {
	reverse_proxy 127.0.0.1:8091
}
```

Or alongside self-hosted FleshNote web (`VPS_DEPLOY.md`):

```caddyfile
write.example.com {
	handle_path /tsa/* {
		reverse_proxy 127.0.0.1:8091
	}
	handle {
		reverse_proxy 127.0.0.1:8100
	}
}
```

**nginx:**

```nginx
location /tsa/ {
    proxy_pass http://127.0.0.1:8091/;
    proxy_set_header X-Real-IP $remote_addr;
}
```

(`X-Real-IP` is used for per-IP rate limiting.)

## Systemd Service

```bash
sudo install -m 755 fleshnote-tsa /usr/local/bin/fleshnote-tsa
sudo cp deploy/fleshnote-tsa.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now fleshnote-tsa
```

## Using With FleshNote IDE & Verifying

1. In FleshNote IDE, open **App Settings -> Sealed Pentimento -> TSA URL** and set it to `https://tsa.example.com` (or `https://write.example.com/tsa`).
2. For independent third-party proof when self-hosting your own TSA, also enable **Independent external timestamp** (cross-anchors hashes to FreeTSA RFC 3161).
3. Verify a project's database or exported `.flptm` against your TSA with:
   ```bash
   python fleshnote-ide/tools/verify_pentimento.py /path/to/project --tsa-url https://write.example.com/tsa
   ```
