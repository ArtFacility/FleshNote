package tsa

import (
	"context"
	"database/sql"
	"errors"
	"log"

	_ "github.com/jackc/pgx/v5/stdlib"
)

// ErrForkConflict is returned when a hash is anchored again with a different
// previous_hash — evidence someone is trying to rewrite a chain's history.
var ErrForkConflict = errors.New("tsa: fork conflict")

// ErrNotFound means no anchored record exists for the requested hash.
var ErrNotFound = errors.New("tsa: not found")

// Receipt is one anchored hash with its signature — exactly what the desktop
// stores in server_receipts and what the verifier re-checks.
type Receipt struct {
	AnchoredHash string `json:"anchored_hash"`
	PreviousHash string `json:"previous_hash"`
	ServerTime   string `json:"server_time"`
	Signature    string `json:"server_signature"` // base64 (std)
	KeyID        string `json:"key_id"`
}

// Store persists anchored hashes. PostgresStore is the implementation.
type Store interface {
	// Anchor records the hash. If the same (hash, prev) was anchored before,
	// the ORIGINAL receipt is returned (idempotent retries). If the same hash
	// exists with a different prev, ErrForkConflict is returned.
	Anchor(ctx context.Context, r Receipt, tokenHash, ipHash string) (Receipt, error)
	// Lookup returns the receipt for a hash, or ErrNotFound.
	Lookup(ctx context.Context, hash string) (Receipt, error)
	// CountToday counts anchors for a client token in the last 24 hours.
	CountToday(ctx context.Context, tokenHash string, tzOffsetMinutes int) (int, error)
	Close() error
}

// Schema. server_time stays text: it is part of the signed message and must
// come back byte for byte. previous_hash is ” for a chain's first link.
const Schema = `
CREATE TABLE IF NOT EXISTS anchored_hashes (
    anchored_hash     TEXT PRIMARY KEY,
    previous_hash     TEXT,
    server_time       TEXT NOT NULL,
    signature         TEXT NOT NULL,
    key_id            TEXT NOT NULL,
    client_token_hash TEXT NOT NULL,
    ip_hash           TEXT NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS anchored_hashes_token_time ON anchored_hashes (client_token_hash, created_at);
CREATE TABLE IF NOT EXISTS fork_events (
    id                BIGSERIAL PRIMARY KEY,
    anchored_hash     TEXT NOT NULL,
    provided_prev     TEXT,
    stored_prev       TEXT,
    client_token_hash TEXT NOT NULL,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`

type PostgresStore struct{ db *sql.DB }

func NewPostgresStore(dsn string) (*PostgresStore, error) {
	db, err := sql.Open("pgx", dsn)
	if err != nil {
		return nil, err
	}
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	if _, err := db.Exec(Schema); err != nil {
		db.Close()
		return nil, err
	}
	return &PostgresStore{db: db}, nil
}

// DB is the connection, for the migration tool.
func (s *PostgresStore) DB() *sql.DB { return s.db }

func (s *PostgresStore) Anchor(ctx context.Context, r Receipt, tokenHash, ipHash string) (Receipt, error) {
	// Insert, or find what's there: one statement, so two concurrent retries
	// of the same anchor can't both insert or both fail.
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO anchored_hashes (anchored_hash, previous_hash, server_time, signature, key_id, client_token_hash, ip_hash)
		 VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (anchored_hash) DO NOTHING`,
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

func (s *PostgresStore) Lookup(ctx context.Context, hash string) (Receipt, error) {
	var r Receipt
	err := s.db.QueryRowContext(ctx,
		`SELECT anchored_hash, COALESCE(previous_hash,''), server_time, signature, key_id
		 FROM anchored_hashes WHERE anchored_hash = $1`, hash).
		Scan(&r.AnchoredHash, &r.PreviousHash, &r.ServerTime, &r.Signature, &r.KeyID)
	if errors.Is(err, sql.ErrNoRows) {
		return Receipt{}, ErrNotFound
	}
	return r, err
}

func (s *PostgresStore) CountToday(ctx context.Context, tokenHash string, tzOffsetMinutes int) (int, error) {
	var n int
	err := s.db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM anchored_hashes
		 WHERE client_token_hash = $1 AND created_at >= NOW() - INTERVAL '24 hours'`, tokenHash).Scan(&n)
	return n, err
}

func (s *PostgresStore) recordFork(ctx context.Context, hash, provided, stored, tokenHash string) {
	if _, err := s.db.ExecContext(ctx, `INSERT INTO fork_events (anchored_hash, provided_prev, stored_prev, client_token_hash)
	           VALUES ($1,$2,$3,$4)`, hash, provided, stored, tokenHash); err != nil {
		log.Printf("tsa: record fork: %v", err)
	}
}

func (s *PostgresStore) Close() error { return s.db.Close() }
