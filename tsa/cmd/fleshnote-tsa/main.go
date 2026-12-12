// Command fleshnote-tsa runs the standalone Sealed Pentimento Timestamping
// Authority (POST /anchor, GET /pubkey, GET /receipts, GET /health).
//
// By default it uses a local SQLite database and in-memory rate limiters so
// self-hosters can run it as a single binary with zero external dependencies.
// Set TSA_DSN (Postgres) and/or TSA_REDIS_URL (Redis) for larger deployments.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"github.com/ArtFacility/FleshNote/tsa/internal/tsa"
)

func main() {
	addr := envOr("TSA_ADDR", "127.0.0.1:8091")
	keysDir := envOr("TSA_KEYS_DIR", "./keys")
	dbPath := envOr("TSA_DB", "./tsa.db")
	dsn := os.Getenv("TSA_DSN")
	redisURL := os.Getenv("TSA_REDIS_URL")
	perMinute := envInt("TSA_RATE_MIN", 30)
	dailyLimit := envInt("TSA_RATE_DAY", 5000)

	keys, err := tsa.NewKeyStore(keysDir)
	if err != nil {
		log.Fatalf("tsa: key store: %v", err)
	}
	if err := keys.Retire(time.Now().UTC()); err != nil {
		log.Fatalf("tsa: key ledger: %v", err)
	}

	var (
		store     tsa.Store
		storeKind string
	)
	if dsn != "" {
		store, err = tsa.NewPostgresStore(dsn)
		storeKind = "postgres"
	} else {
		store, err = tsa.NewSQLiteStore(dbPath)
		storeKind = "sqlite (" + dbPath + ")"
	}
	if err != nil {
		log.Fatalf("tsa: storage (%s): %v", storeKind, err)
	}
	defer func() { _ = store.Close() }()

	var (
		perToken    tsa.Limiter
		perIP       tsa.Limiter
		limiterKind string
	)
	if redisURL != "" {
		client, err := tsa.OpenRedis(redisURL)
		if err != nil {
			log.Fatalf("tsa: %v", err)
		}
		defer func() { _ = client.Close() }()
		perToken = tsa.NewRedisLimiter(client, "fn:tsa:anchor:rl:token:", perMinute, time.Minute)
		perIP = tsa.NewRedisLimiter(client, "fn:tsa:anchor:rl:ip:", perMinute*3, time.Minute)
		limiterKind = "redis"
	} else {
		perToken = tsa.NewMemoryLimiter(perMinute, time.Minute)
		perIP = tsa.NewMemoryLimiter(perMinute*3, time.Minute)
		limiterKind = "memory"
	}

	svc := tsa.NewServiceWithLimiters(keys, store, perToken, perIP, dailyLimit)

	srv := &http.Server{
		Addr:              addr,
		Handler:           svc.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	log.Printf("fleshnote-tsa listening on http://%s (key_id=%s store=%s limiter=%s)",
		addr, keys.KeyID(), storeKind, limiterKind)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdownCtx)
	}()

	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatalf("tsa: serve: %v", err)
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < 0 {
		log.Fatalf("tsa: invalid %s=%q", key, v)
	}
	return n
}
