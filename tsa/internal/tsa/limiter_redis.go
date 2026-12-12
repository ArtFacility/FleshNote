package tsa

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"log"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

var redisWindowScript = redis.NewScript(`
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
local n = redis.call('ZCARD', KEYS[1])
local max = tonumber(ARGV[3])
if ARGV[5] == '1' and (max == 0 or n < max) then
  redis.call('ZADD', KEYS[1], ARGV[1], ARGV[4])
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return {n, 1}
end
return {n, 0}
`)

// OpenRedis connects to a redis:// URL and verifies connectivity.
func OpenRedis(redisURL string) (*redis.Client, error) {
	opt, err := redis.ParseURL(redisURL)
	if err != nil {
		return nil, fmt.Errorf("tsa: redis URL: %w", err)
	}
	client := redis.NewClient(opt)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := client.Ping(ctx).Err(); err != nil {
		_ = client.Close()
		return nil, fmt.Errorf("tsa: redis unreachable: %w", err)
	}
	return client, nil
}

// RedisLimiter is a sliding-window rate limiter backed by Redis. If Redis
// becomes unreachable it fails open so timestamping stays available.
type RedisLimiter struct {
	client *redis.Client
	prefix string
	window time.Duration
	limit  int
}

func NewRedisLimiter(client *redis.Client, prefix string, limit int, window time.Duration) *RedisLimiter {
	return &RedisLimiter{
		client: client,
		prefix: prefix,
		window: window,
		limit:  limit,
	}
}

func (rl *RedisLimiter) Allow(key string) bool {
	if rl.limit <= 0 {
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	now := time.Now()
	nowMS := now.UnixMilli()
	ttlMS := rl.window.Milliseconds()
	if ttlMS < 1 {
		ttlMS = 1
	}
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	member := strconv.FormatInt(nowMS, 10) + "-" + hex.EncodeToString(b)

	res, err := redisWindowScript.Run(ctx, rl.client, []string{rl.prefix + key},
		nowMS, ttlMS, rl.limit, member, "1").Int64Slice()
	if err != nil {
		log.Printf("tsa: redis rate limiter: %v", err)
		return true
	}
	return len(res) >= 2 && res[1] == 1
}
