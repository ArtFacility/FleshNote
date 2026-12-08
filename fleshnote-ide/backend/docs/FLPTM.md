# `.flptm` v1 — Portable Pentimento Replay & Proof Container

`.flptm` is FleshNote's compact, shareable file format for Pentimento writing replays (single chapter or whole book). Instead of sharing the entire `fleshnote.db` or storing full prose per snapshot, `.flptm` stores a delta-framed timeline compressed with standard gzip so any chapter or book replay fits in kilobytes to a few megabytes.

---

## 1. Binary Container

| Offset | Length | Value |
| --- | --- | --- |
| `0` | `6` | Magic bytes `b"FLPTM\x01"` (`0x46 0x4c 0x50 0x54 0x4d 0x01`) |
| `6` | `...` | `gzip`-compressed UTF-8 JSON (`compresslevel=6`) |

Readers (`backend/flptm.py` and `src/renderer/src/utils/flptmFormat.js`) also accept raw gzip (`0x1f 0x8b`) and enforce a 128 MB decompressed JSON limit against zip bombs.

---

## 2. Export Modes

| Mode | `redacted` | Contents | Use Case |
| --- | --- | --- | --- |
| `replay` | `false` | Full delta frames, focus flags, Kamikaze bursts, WPM trace, provenance tallies | Compact archival or full private sharing |
| `censored` | `true` | Same timeline, except non-final prose, cut words, Kamikaze wipes, non-surviving find/replace queries, and manual pin labels are deterministically replaced with Old Hungarian runes (`U+10C80`–`U+10CB2`) using a discarded per-export random salt | Public sharing without leaking rough drafts, cut twists, or notes |
| `verifiable` | `false` | `replay` + packed columnar `ops` + `server_receipts` | Offline SHA-256 chain & TSA receipt verification without `fleshnote.db` |
| `censored_verifiable` | `true` | `censored` + sealed session hashes (`h`/`ph`) + `server_receipts` (`proof.kind: "receipts_only"`, raw `ops` omitted) | Public sharing with Old Hungarian rune redaction AND anchored server/TSA proof without leaking rough drafts |

---

## 3. JSON Payload Schema (`v: 1`)

```json
{
  "v": 1,
  "mode": "replay | censored | verifiable | censored_verifiable",
  "redacted": false,
  "created_at": "2026-12-05T12:00:00Z",
  "book": {
    "title": "Project Name",
    "scope": "chapter | selection | book",
    "totals": {
      "chapters": 1,
      "sessions": 12,
      "frames": 14,
      "words_final": 4200,
      "typed_words": 6800,
      "deleted_words": 2600,
      "time_ms": 5400000
    }
  },
  "devices": {
    "d0": { "kind": "desktop", "ordinal": 1 }
  },
  "chapters": [
    {
      "id": "1",
      "num": 1,
      "title": "Chapter 1",
      "words_final": 4200,
      "sessions": [
        {
          "id": "s0",
          "n": 1,
          "dev": "d0",
          "t0": "2026-12-01T10:00:00",
          "t1": "2026-12-01T10:25:00",
          "fm": "kamikaze",
          "fc": "punishing",
          "fg": 400,
          "ok": true,
          "h": "<sha256>",
          "ph": "<prev_sha256_or_null>",
          "w": [0, 0, 72, 0, 1, 78],
          "src": { "0": [120, 0, 0] },
          "kb": [[0, "lost words", 18]],
          "kd": 2
        }
      ],
      "frames": [
        { "k": "session", "p": -1, "s": "s0", "dev": "d0", "b": [""] },
        { "k": "session", "p": 0, "s": "s0", "dev": "d0", "d": [["+", "First paragraph."]] }
      ]
    }
  ]
}
```

### Compact Encodings
- **Frames (`frames[i]`):**
  - Frame 0 (or any root frame `p < 0`) stores `b` (array of paragraph strings).
  - Subsequent frames store `p` (explicit parent frame index, computed via `replayParents` so multi-device branches diff cleanly) and `d` (minimal paragraph delta):
    - `["=", count]` — keep `count` unchanged paragraphs from parent
    - `["-", count]` — delete `count` paragraphs from parent
    - `["+", text]` — insert new paragraph `text`
    - `["~", prefixLen, suffixLen, mid]` — splice `mid` between `prev[:prefixLen]` and `prev[len-suffixLen:]`
  - Optional `m`: `{ "b": lineToBlock, "w": lineWordBase }` emitted only when lists, `<br>`, `<hr>`, or blockquotes cause line indices to diverge from ProseMirror top-level blocks.
  - Optional `pf`: `[[startLine, endLine], ...]` RLE line ranges of lines inserted by a paste operation (computed before rune redaction so paste playback and paste provenance badges work in `censored` mode too).
  - Optional `pd` (on `sessions[]`): pasted word count for the session when paste ops exist.
- **WPM Trace (`w`):** Delta-packed flat int array `[dp, dw_or_w, wpm, ...]`, unpacked sequentially (`p += dp; w = dp == 0 ? w + dw : dw`).
- **Verifiable Proof (`chapter.proof`):**
  - In `verifiable` mode: `ops[sessionAlias]` stores `{ "t0_ms": int|null, "rows": [[dt_ms_or_iso, op_code, para, off, len, text, dur_ms, src_code], ...] }`. Timestamps whose millisecond integer round-trips identically to `%Y-%m-%dT%H:%M:%S.%fZ` (ms precision) store compact integer deltas; any other timestamp format stores the exact raw ISO string so `op_fingerprint` and `chain_hash` verify identically.
  - In `censored_verifiable` mode: `kind` is `"receipts_only"` and `ops` is omitted so scrapped text never leaves the machine; sealed session hashes (`h`, `ph`) and `receipts` remain verifiable against TSA/server signatures.
  - `receipts`: `server_receipts` records (`s`, `kind`, `hash`, `prev`, `client_time`, `server_time`, `sig`, `key_id`, `status`, `tsa_token`).

---

## 4. Redaction Rules (`mode: "censored"`)

1. All historical frames before the final frame replace non-surviving words (words not present in the final surviving chapter text) with deterministic Old Hungarian runes (`U+10C80`–`U+10CB2`), preserving character lengths, whitespace, and punctuation.
2. Each export uses a fresh 16-byte cryptographic random salt (`os.urandom(16)`) that is never written into the file, preventing dictionary inversion of the rune mappings.
3. Manual pin labels (`frames[].l`) and non-surviving `find_replace` queries/replacements are stripped/redacted. In `censored` mode, `chapter.proof` is omitted; in `censored_verifiable` mode, `chapter.proof.ops` is omitted while `chapter.proof.receipts` is kept.
4. `kb` (Kamikaze deleted bursts) runs through the same rune redaction against final words.

---

## 5. Standalone Offline `.html` Export (`export_format="html"`)

Authors can also export any `.flptm` package (`replay`, `censored`, or `verifiable`) as a single self-contained `.html` file generated by `backend/flptm_html.py`:

- **Zero external requests:** No CDN scripts, external fonts, or network calls — opens directly over `file://` in any modern browser.
- **Embedded payload:** The raw `.flptm` binary (`FLPTM\x01` + gzip) is stored as base64 inside `<script type="application/octet-stream" id="flptm-payload">`.
- **Shadow DOM player:** A `<flptm-player payload-id="flptm-payload">` custom element isolates its CSS in Shadow DOM, decodes the gzip payload with `DecompressionStream('gzip')`, and renders the full interactive replay (chapter selector, focus mode themes, Kamikaze explosions, paste banners/instant chunk reveal, provenance runes, timeline scrubbing, and a **Download `.flptm`** button).
- **Offline SHA-256 verification:** Verifiable exports verify session chains via `crypto.subtle.digest('SHA-256', ...)` when available, falling back seamlessly to an embedded pure-JS FIPS 180-4 SHA-256 implementation when browsers restrict `crypto.subtle` on `file://` origins.
