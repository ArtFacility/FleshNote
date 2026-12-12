package tsa

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newTestSQLiteStore(t *testing.T) *SQLiteStore {
	t.Helper()
	st, err := NewSQLiteStore(filepath.Join(t.TempDir(), "tsa.db"))
	if err != nil {
		t.Fatalf("NewSQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = st.Close() })
	return st
}

func TestSQLiteStoreAnchorLookupAndFork(t *testing.T) {
	store := newTestSQLiteStore(t)
	ctx := context.Background()
	h := strings.Repeat("a", 64)
	r := Receipt{
		AnchoredHash: h,
		PreviousHash: "",
		ServerTime:   "2026-12-12T10:00:00Z",
		Signature:    "sig1",
		KeyID:        "kid1",
	}

	first, err := store.Anchor(ctx, r, "tok", "ip")
	if err != nil {
		t.Fatalf("first anchor: %v", err)
	}
	if first != r {
		t.Fatalf("unexpected receipt: %+v", first)
	}

	got, err := store.Lookup(ctx, h)
	if err != nil || got != r {
		t.Fatalf("lookup got %+v err=%v", got, err)
	}
	if _, err := store.Lookup(ctx, strings.Repeat("f", 64)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound, got %v", err)
	}

	// Idempotent retry returns original receipt
	retry := r
	retry.Signature = "sig2"
	second, err := store.Anchor(ctx, retry, "tok", "ip")
	if err != nil {
		t.Fatalf("retry: %v", err)
	}
	if second.Signature != first.Signature {
		t.Fatalf("retry returned %q, want %q", second.Signature, first.Signature)
	}

	// Different previous_hash records a fork event and returns ErrForkConflict
	fork := r
	fork.PreviousHash = strings.Repeat("b", 64)
	if _, err := store.Anchor(ctx, fork, "tok", "ip"); !errors.Is(err, ErrForkConflict) {
		t.Fatalf("expected ErrForkConflict, got %v", err)
	}
	var forks int
	if err := store.db.QueryRow(`SELECT COUNT(*) FROM fork_events`).Scan(&forks); err != nil || forks != 1 {
		t.Fatalf("fork_events=%d err=%v", forks, err)
	}

	today, err := store.CountToday(ctx, "tok", 0)
	if err != nil || today != 1 {
		t.Fatalf("CountToday=%d err=%v", today, err)
	}
}

func TestSQLiteStoreConcurrentAnchorIsIdempotent(t *testing.T) {
	store := newTestSQLiteStore(t)
	ctx := context.Background()
	r := Receipt{
		AnchoredHash: strings.Repeat("c", 64),
		PreviousHash: "",
		ServerTime:   "2026-12-12T10:00:00Z",
		Signature:    "sig",
		KeyID:        "kid",
	}
	errs := make(chan error, 20)
	for i := 0; i < 20; i++ {
		go func() {
			got, err := store.Anchor(ctx, r, "tok", "ip")
			if err == nil && got != r {
				err = fmt.Errorf("unexpected receipt: %+v", got)
			}
			errs <- err
		}()
	}
	for i := 0; i < 20; i++ {
		if err := <-errs; err != nil {
			t.Fatal(err)
		}
	}
}

func TestMemoryLimiter(t *testing.T) {
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	ml := NewMemoryLimiter(2, time.Minute)
	ml.now = func() time.Time { return now }

	if !ml.Allow("k1") || !ml.Allow("k1") {
		t.Fatal("first two hits should be allowed")
	}
	if ml.Allow("k1") {
		t.Fatal("third hit within window should be denied")
	}
	if !ml.Allow("k2") {
		t.Fatal("distinct key should be allowed")
	}
	now = now.Add(61 * time.Second)
	if !ml.Allow("k1") {
		t.Fatal("hit after window elapsed should be allowed")
	}
}

func TestStandaloneServiceEndToEnd(t *testing.T) {
	keys, err := NewKeyStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewKeyStore: %v", err)
	}
	store := newTestSQLiteStore(t)
	svc := NewServiceWithLimiters(keys, store, NewMemoryLimiter(10, time.Minute), NewMemoryLimiter(30, time.Minute), 100)
	h := svc.Handler()

	// 1. GET /health
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/health", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/health status=%d", rec.Code)
	}

	// 2. GET /pubkey
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/pubkey", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("/pubkey status=%d", rec.Code)
	}
	var pk PublicKeyInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &pk); err != nil {
		t.Fatalf("/pubkey json: %v", err)
	}
	pubBytes, err := hex.DecodeString(pk.PublicKey)
	if err != nil || len(pubBytes) != ed25519.PublicKeySize {
		t.Fatalf("invalid pubkey hex: %v", err)
	}

	// 3. POST /anchor valid hash
	hash1 := strings.Repeat("1", 64)
	body, _ := json.Marshal(map[string]string{"anchored_hash": hash1, "previous_hash": "", "client_token": "tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/anchor", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("/anchor status=%d body=%s", rec.Code, rec.Body.String())
	}
	var aResp anchorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &aResp); err != nil {
		t.Fatalf("/anchor json: %v", err)
	}
	if !VerifySignature(ed25519.PublicKey(pubBytes), Receipt{
		AnchoredHash: hash1, PreviousHash: "", ServerTime: aResp.ServerTime,
		Signature: aResp.ServerSignature, KeyID: aResp.KeyID,
	}) {
		t.Fatal("returned receipt signature failed verification")
	}

	// 4. GET /receipts
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/receipts?hash="+hash1, nil))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"anchored":true`) {
		t.Fatalf("/receipts unexpected: %d %s", rec.Code, rec.Body.String())
	}

	// 5. Idempotent retry
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/anchor", bytes.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("retry status=%d", rec.Code)
	}
	var retryResp anchorResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &retryResp)
	if retryResp.ServerSignature != aResp.ServerSignature || retryResp.ServerTime != aResp.ServerTime {
		t.Fatal("idempotent retry altered receipt")
	}

	// 6. Fork conflict
	forkBody, _ := json.Marshal(map[string]string{
		"anchored_hash": hash1,
		"previous_hash": strings.Repeat("2", 64),
		"client_token":  "tok",
	})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/anchor", bytes.NewReader(forkBody)))
	if rec.Code != http.StatusConflict {
		t.Fatalf("fork status=%d body=%s", rec.Code, rec.Body.String())
	}

	// 7. Empty-chain hash rejected
	emptyBody, _ := json.Marshal(map[string]string{
		"anchored_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
		"previous_hash": "",
		"client_token":  "tok",
	})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/anchor", bytes.NewReader(emptyBody)))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("empty hash status=%d body=%s", rec.Code, rec.Body.String())
	}
}
