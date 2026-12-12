package tsa

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// emptyChainHashes holds the first 64 deterministic hashes of an empty session
// chain starting at SHA-256("") ("e3b0c442..."), then SHA-256(prev) for each
// subsequent 0-op session. Older desktop installs produce these identically,
// triggering 409 fork conflicts if anchored globally.
var emptyChainHashes = func() map[string]struct{} {
	m := make(map[string]struct{}, 64)
	sum := sha256.Sum256(nil)
	h := hex.EncodeToString(sum[:])
	for i := 0; i < 64; i++ {
		m[h] = struct{}{}
		sum = sha256.Sum256([]byte(h))
		h = hex.EncodeToString(sum[:])
	}
	return m
}()

// IsEmptyChainHash reports whether hash is one of the known 0-op empty-chain hashes.
func IsEmptyChainHash(hash string) bool {
	_, ok := emptyChainHashes[strings.ToLower(strings.TrimSpace(hash))]
	return ok
}
