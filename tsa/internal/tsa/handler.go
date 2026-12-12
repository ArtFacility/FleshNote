package tsa

import (
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Limiter checks whether a key is within its per-window rate limit.
type Limiter interface {
	Allow(key string) bool
}

// MemoryLimiter is an in-process sliding-window rate limiter used when Redis
// is not configured (single-instance self-hosted setups).
type MemoryLimiter struct {
	mu      sync.Mutex
	window  time.Duration
	limit   int
	entries map[string][]time.Time
	now     func() time.Time
}

func NewMemoryLimiter(limit int, window time.Duration) *MemoryLimiter {
	return &MemoryLimiter{
		window:  window,
		limit:   limit,
		entries: make(map[string][]time.Time),
		now:     time.Now,
	}
}

func (ml *MemoryLimiter) Allow(key string) bool {
	if ml.limit <= 0 {
		return true
	}
	now := ml.now()
	cutoff := now.Add(-ml.window)

	ml.mu.Lock()
	defer ml.mu.Unlock()

	if len(ml.entries) > 1024 {
		for k, times := range ml.entries {
			kept := times[:0]
			for _, t := range times {
				if !t.Before(cutoff) {
					kept = append(kept, t)
				}
			}
			if len(kept) == 0 {
				delete(ml.entries, k)
			} else {
				ml.entries[k] = kept
			}
		}
	}

	times := ml.entries[key]
	kept := times[:0]
	for _, t := range times {
		if !t.Before(cutoff) {
			kept = append(kept, t)
		}
	}
	if len(kept) >= ml.limit {
		ml.entries[key] = kept
		return false
	}
	ml.entries[key] = append(kept, now)
	return true
}

// Service wires the HTTP handlers together.
type Service struct {
	keys       *KeyStore
	store      Store
	perToken   Limiter
	perIP      Limiter
	dailyLimit int
}

// NewServiceWithLimiters builds a TSA Service with explicit rate limiters.
func NewServiceWithLimiters(keys *KeyStore, store Store, perToken, perIP Limiter, dailyLimit int) *Service {
	if perToken == nil {
		perToken = NewMemoryLimiter(0, time.Minute)
	}
	if perIP == nil {
		perIP = NewMemoryLimiter(0, time.Minute)
	}
	return &Service{
		keys:       keys,
		store:      store,
		perToken:   perToken,
		perIP:      perIP,
		dailyLimit: dailyLimit,
	}
}

type anchorRequest struct {
	AnchoredHash string `json:"anchored_hash"`
	PreviousHash string `json:"previous_hash"`
	ClientToken  string `json:"client_token"`
}

type anchorResponse struct {
	ServerTime      string `json:"server_time"`
	ServerSignature string `json:"server_signature"`
	KeyID           string `json:"key_id"`
}

func validHash(s string) (string, bool) {
	s = strings.ToLower(strings.TrimSpace(s))
	if len(s) != 64 {
		return "", false
	}
	if _, err := hex.DecodeString(s); err != nil {
		return "", false
	}
	return s, true
}

// Handler builds the TSA mux: POST /anchor, GET /pubkey, GET /receipts, GET /health.
func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /anchor", s.handleAnchor)
	mux.HandleFunc("GET /pubkey", s.handlePubkey)
	mux.HandleFunc("GET /receipts", s.handleReceipts)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	return logMiddleware(mux)
}

func (s *Service) handleAnchor(w http.ResponseWriter, r *http.Request) {
	var req anchorRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_json")
		return
	}
	hash, ok := validHash(req.AnchoredHash)
	if !ok {
		writeError(w, http.StatusBadRequest, "anchored_hash must be a 64-char hex SHA-256")
		return
	}
	if IsEmptyChainHash(hash) {
		writeError(w, http.StatusBadRequest, "empty_session_hash")
		return
	}
	prev := ""
	if req.PreviousHash != "" {
		prev, ok = validHash(req.PreviousHash)
		if !ok {
			writeError(w, http.StatusBadRequest, "previous_hash must be a 64-char hex SHA-256 or empty")
			return
		}
	}
	if len(req.ClientToken) > 128 || strings.ContainsAny(req.ClientToken, " \t\r\n") {
		writeError(w, http.StatusBadRequest, "invalid_client_token")
		return
	}

	tokenHash := shortHash("token", req.ClientToken)
	ipHash := shortHash("ip", clientIP(r))

	// Rate limits: sliding per-minute windows + a per-token daily cap.
	if !s.perToken.Allow(tokenHash) || !s.perIP.Allow(ipHash) {
		writeError(w, http.StatusTooManyRequests, "rate_limited")
		return
	}
	if s.dailyLimit > 0 {
		if n, err := s.store.CountToday(r.Context(), tokenHash, 0); err == nil && n >= s.dailyLimit {
			writeError(w, http.StatusTooManyRequests, "daily_cap_reached")
			return
		}
	}

	now := time.Now().UTC()
	serverTime := now.Format(time.RFC3339Nano)
	keyID := s.keys.KeyID()
	payload := hash + "|" + prev + "|" + serverTime + "|" + keyID
	sig := s.keys.Sign([]byte(payload))

	receipt := Receipt{
		AnchoredHash: hash,
		PreviousHash: prev,
		ServerTime:   serverTime,
		Signature:    base64.StdEncoding.EncodeToString(sig),
		KeyID:        keyID,
	}
	stored, err := s.store.Anchor(r.Context(), receipt, tokenHash, ipHash)
	if err == ErrForkConflict {
		writeError(w, http.StatusConflict, "fork_conflict")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "storage_error")
		return
	}
	writeJSON(w, http.StatusOK, anchorResponse{
		ServerTime:      stored.ServerTime,
		ServerSignature: stored.Signature,
		KeyID:           stored.KeyID,
	})
}

func (s *Service) handlePubkey(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.keys.Info())
}

func (s *Service) handleReceipts(w http.ResponseWriter, r *http.Request) {
	hash, ok := validHash(r.URL.Query().Get("hash"))
	if !ok {
		writeError(w, http.StatusBadRequest, "hash must be a 64-char hex SHA-256")
		return
	}
	receipt, err := s.store.Lookup(r.Context(), hash)
	if err == ErrNotFound {
		writeJSON(w, http.StatusOK, map[string]any{"anchored": false})
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "storage_error")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"anchored": true, "receipt": receipt})
}

// VerifySignature re-checks a receipt against a given public key — used by
// tests and reusable by any Go tooling that trusts neither client nor server.
func VerifySignature(pub ed25519.PublicKey, r Receipt) bool {
	raw, err := base64.StdEncoding.DecodeString(r.Signature)
	if err != nil {
		return false
	}
	payload := r.AnchoredHash + "|" + r.PreviousHash + "|" + r.ServerTime + "|" + r.KeyID
	return ed25519.Verify(pub, []byte(payload), raw)
}

func shortHash(namespace, value string) string {
	sum := sha256.Sum256([]byte(namespace + "|" + value))
	return hex.EncodeToString(sum[:16])
}

func clientIP(r *http.Request) string {
	// Behind nginx the real client is in X-Real-IP, which nginx sets from
	// $remote_addr (resolved from Cloudflare by its real_ip module). The first
	// X-Forwarded-For entry is whatever the client sent, so it is never used.
	if ip := strings.TrimSpace(r.Header.Get("X-Real-IP")); ip != "" {
		return ip
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

func logMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		next.ServeHTTP(w, r)
		// Minimal access log; never log request bodies (they're hashes anyway).
		_ = started
	})
}

var _ = context.Background
