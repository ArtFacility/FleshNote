package tsa

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"os"
	"path/filepath"

	_ "modernc.org/sqlite"
)

// SQLiteSchema mirrors the Postgres schema for single-node self-hosted TSA deployments.
const SQLiteSchema = `
CREATE TABLE IF NOT EXISTS anchored_hashes (
    anchored_hash     TEXT PRIMARY KEY,
    previous_hash     TEXT,
    server_time       TEXT NOT NULL,
    signature         TEXT NOT NULL,
    key_id            TEXT NOT NULL,
    client_token_hash TEXT NOT NULL,
    ip_hash           TEXT NOT NULL,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS anchored_hashes_token_time ON anchored_hashes (client_token_hash, created_at);
CREATE TABLE IF NOT EXISTS fork_events (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    anchored_hash     TEXT NOT NULL,
    provided_prev     TEXT,
    stored_prev       TEXT,
    client_token_hash TEXT NOT NULL,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);`

// SQLiteStore persists anchored hashes and fork events in a local SQLite database.
type SQLiteStore struct{ db *sql.DB }

func NewSQLiteStore(path string) (*SQLiteStore, error) {
	if path != ":memory:" {
		if dir := filepath.Dir(path); dir != "" && dir != "." {
			if err := os.MkdirAll(dir, 0o700); err != nil {
				return nil, err
			}
		}
	}
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;`); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(SQLiteSchema); err != nil {
		db.Close()
		return nil, err
	}
	return &SQLiteStore{db: db}, nil
}

func (s *SQLiteStore) Anchor(ctx context.Context, r Receipt, tokenHash, ipHash string) (Receipt, error) {
	res, err := s.db.ExecContext(ctx,
		`INSERT OR IGNORE INTO anchored_hashes (anchored_hash, previous_hash, server_time, signature, key_id, client_token_hash, ip_hash)
		 VALUES (?,?,?,?,?,?,?)`,
		r.AnchoredHash, r.PreviousHash, r.ServerTime, r.Signature, r.KeyID, tokenHash, ipHash)
	if err != nil {
		return Receipt{}, err
	}
	if n, _ := res.RowsAffected(); n == 1 {
		return r, nil
	}
	existing, err := s.Lookup(ctx, r.AnchoredHash)
	if err != nil {
		return Receipt{}, err
	}
	if existing.PreviousHash != r.PreviousHash {
		s.recordFork(ctx, r.AnchoredHash, r.PreviousHash, existing.PreviousHash, tokenHash)
		return Receipt{}, ErrForkConflict
	}
	return existing, nil
}

func (s *SQLiteStore) Lookup(ctx context.Context, hash string) (Receipt, error) {
	var r Receipt
	err := s.db.QueryRowContext(ctx,
		`SELECT anchored_hash, COALESCE(previous_hash,''), server_time, signature, key_id
		 FROM anchored_hashes WHERE anchored_hash = ?`, hash).
		Scan(&r.AnchoredHash, &r.PreviousHash, &r.ServerTime, &r.Signature, &r.KeyID)
	if errors.Is(err, sql.ErrNoRows) {
		return Receipt{}, ErrNotFound
	}
	return r, err
}

func (s *SQLiteStore) CountToday(ctx context.Context, tokenHash string, _ int) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM anchored_hashes
		 WHERE client_token_hash = ? AND created_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-24 hours')`, tokenHash).Scan(&n)
	return n, err
}

func (s *SQLiteStore) recordFork(ctx context.Context, hash, provided, stored, tokenHash string) {
	if _, err := s.db.ExecContext(ctx,
		`INSERT INTO fork_events (anchored_hash, provided_prev, stored_prev, client_token_hash) VALUES (?,?,?,?)`,
		hash, provided, stored, tokenHash); err != nil {
		log.Printf("tsa: record fork: %v", err)
	}
}

func (s *SQLiteStore) Close() error { return s.db.Close() }
