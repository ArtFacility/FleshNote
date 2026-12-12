// Package tsa implements the Sealed Pentimento Timestamping Authority:
// a blind, minimal timestamping service for FleshNote's writing-process
// hash chains. The server only ever sees SHA-256 hashes — never prose.
package tsa

import (
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// KeyRecord describes one signing key in the continuity ledger.
type KeyRecord struct {
	KeyID     string `json:"key_id"`
	PublicKey string `json:"public_key"` // hex of raw ed25519 public key
	CreatedAt string `json:"created_at"` // RFC3339
	RetiredAt string `json:"retired_at"` // empty while active
}

// KeyStore manages the Ed25519 signing key and its continuity ledger.
type KeyStore struct {
	mu        sync.RWMutex
	dir       string
	priv      ed25519.PrivateKey
	pub       ed25519.PublicKey
	keyID     string
	records   []KeyRecord
}

// NewKeyStore loads (or lazily generates) the signing key in dir and maintains
// keys.json, the public continuity ledger published via /pubkey.
func NewKeyStore(dir string) (*KeyStore, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	ks := &KeyStore{dir: dir}

	if err := ks.loadLedger(); err != nil {
		return nil, err
	}
	privPath := filepath.Join(dir, "ed25519_private.pem")
	pubPath := filepath.Join(dir, "ed25519_public.pem")

	priv, err := loadEd25519Private(privPath)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			return nil, err
		}
		// Fresh install: generate a key and register it in the ledger.
		pub, priv, err := ed25519.GenerateKey(nil)
		if err != nil {
			return nil, err
		}
		if err := writeEd25519PEM(privPath, pubPath, priv, pub); err != nil {
			return nil, err
		}
		ks.priv, ks.pub = priv, pub
		ks.keyID = KeyID(pub)
		ks.records = append(ks.records, KeyRecord{
			KeyID:     ks.keyID,
			PublicKey: hex.EncodeToString(pub),
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		})
		if err := ks.saveLedger(); err != nil {
			return nil, err
		}
		return ks, nil
	}

	ks.priv = priv
	ks.pub = priv.Public().(ed25519.PublicKey)
	ks.keyID = KeyID(ks.pub)

	// Continuity: the loaded key must appear in the ledger.
	found := false
	for _, r := range ks.records {
		if r.KeyID == ks.keyID {
			found = true
			break
		}
	}
	if !found {
		ks.records = append(ks.records, KeyRecord{
			KeyID:     ks.keyID,
			PublicKey: hex.EncodeToString(ks.pub),
			CreatedAt: time.Now().UTC().Format(time.RFC3339),
		})
		if err := ks.saveLedger(); err != nil {
			return nil, err
		}
	}
	return ks, nil
}

// KeyID derives a short, public identifier from an Ed25519 public key.
func KeyID(pub ed25519.PublicKey) string {
	sum := sha256.Sum256(pub)
	return hex.EncodeToString(sum[:8])
}

func (ks *KeyStore) loadLedger() error {
	data, err := os.ReadFile(filepath.Join(ks.dir, "keys.json"))
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			ks.records = nil
			return nil
		}
		return err
	}
	return json.Unmarshal(data, &ks.records)
}

func (ks *KeyStore) saveLedger() error {
	records := make([]KeyRecord, len(ks.records))
	copy(records, ks.records)
	sort.Slice(records, func(i, j int) bool { return records[i].CreatedAt < records[j].CreatedAt })
	data, err := json.MarshalIndent(records, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(ks.dir, "keys.json"), data, 0o600)
}

// Retire marks all keys except the currently active one as retired.
func (ks *KeyStore) Retire(now time.Time) error {
	ks.mu.Lock()
	defer ks.mu.Unlock()
	changed := false
	stamp := now.UTC().Format(time.RFC3339)
	for i := range ks.records {
		if ks.records[i].KeyID != ks.keyID && ks.records[i].RetiredAt == "" {
			ks.records[i].RetiredAt = stamp
			changed = true
		}
	}
	if !changed {
		return nil
	}
	return ks.saveLedger()
}

func (ks *KeyStore) Sign(message []byte) []byte {
	ks.mu.RLock()
	defer ks.mu.RUnlock()
	return ed25519.Sign(ks.priv, message)
}

func (ks *KeyStore) KeyID() string {
	ks.mu.RLock()
	defer ks.mu.RUnlock()
	return ks.keyID
}

// PublicKeyInfo is the /pubkey response shape.
type PublicKeyInfo struct {
	KeyID        string      `json:"key_id"`
	PublicKey    string      `json:"public_key"` // hex
	Algorithm    string      `json:"algorithm"`
	CreatedAt    string      `json:"created_at"`
	PreviousKeys []KeyRecord `json:"previous_keys"`
}

func (ks *KeyStore) Info() PublicKeyInfo {
	ks.mu.RLock()
	defer ks.mu.RUnlock()
	info := PublicKeyInfo{
		KeyID:     ks.keyID,
		PublicKey: hex.EncodeToString(ks.pub),
		Algorithm: "Ed25519",
	}
	for _, r := range ks.records {
		if r.KeyID == ks.keyID {
			info.CreatedAt = r.CreatedAt
			continue
		}
		info.PreviousKeys = append(info.PreviousKeys, r)
	}
	return info
}

func loadEd25519Private(path string) (ed25519.PrivateKey, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(raw)
	if block == nil || block.Type != "PRIVATE KEY" {
		return nil, fmt.Errorf("tsa: malformed private key PEM at %s", path)
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	priv, ok := key.(ed25519.PrivateKey)
	if !ok {
		return nil, fmt.Errorf("tsa: %s is not an Ed25519 private key", path)
	}
	return priv, nil
}

func writeEd25519PEM(privPath, pubPath string, priv ed25519.PrivateKey, pub ed25519.PublicKey) error {
	privDER, err := x509.MarshalPKCS8PrivateKey(priv)
	if err != nil {
		return err
	}
	privPEM := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privDER})
	if err := os.WriteFile(privPath, privPEM, 0o600); err != nil {
		return err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		return err
	}
	pubPEM := pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER})
	return os.WriteFile(pubPath, pubPEM, 0o644)
}
