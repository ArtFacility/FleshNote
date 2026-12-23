"""Standalone self-contained offline HTML exporter for .flptm v1 replay files.

Produces a single zero-dependency HTML5 document embedding the base64 .flptm
payload alongside a Shadow DOM <flptm-player> Web Component that decodes via
DecompressionStream('gzip'), verifies SHA-256 chains (with a pure-JS fallback
for file:// contexts where crypto.subtle is unavailable), and plays the full
Pentimento writing replay offline.
"""

import base64
import functools
import html
import os
import re
from typing import Any, Dict

_PAYLOAD_RE = re.compile(
    r'<script\b[^>]*\bid=["\']flptm-payload["\'][^>]*>(.*?)</script>',
    re.IGNORECASE | re.DOTALL,
)


def extract_flptm_bytes_from_html(html_text: str) -> bytes:
    """Extract and decode the embedded .flptm payload bytes from standalone HTML."""
    if not isinstance(html_text, str) or not html_text:
        raise ValueError("Empty HTML content")
    m = _PAYLOAD_RE.search(html_text)
    if not m:
        raise ValueError("Embedded #flptm-payload script block not found")
    b64 = "".join(m.group(1).split())
    if not b64:
        raise ValueError("Embedded #flptm-payload block is empty")
    try:
        return base64.b64decode(b64, validate=True)
    except Exception as exc:
        raise ValueError(f"Invalid base64 payload in #flptm-payload: {exc}") from exc


def _safe_slug(name: str) -> str:
    cleaned = re.sub(r"[^\w-]+", "_", name or "fleshnote").strip("_")
    return cleaned or "fleshnote"


@functools.lru_cache(maxsize=1)
def _rune_font_face_css() -> str:
    """Embed Noto Sans Old Hungarian as a data URI so Rovás runes render offline on every OS."""
    base_dir = os.path.dirname(os.path.abspath(__file__))
    candidates = (
        os.path.join(base_dir, "export", "templates", "fonts", "NotoSansOldHungarian-Regular.ttf"),
        os.path.normpath(
            os.path.join(
                base_dir, "..", "src", "renderer", "src", "assets", "fonts", "NotoSansOldHungarian-Regular.ttf"
            )
        ),
    )
    for path in candidates:
        if os.path.exists(path):
            with open(path, "rb") as f:
                data = base64.b64encode(f.read()).decode("ascii")
            return (
                "@font-face {\n"
                "  font-family: 'NotoOldHungarian';\n"
                "  font-style: normal;\n"
                "  font-weight: 400;\n"
                "  font-display: swap;\n"
                f"  src: url(data:font/ttf;base64,{data}) format('truetype');\n"
                "  unicode-range: U+10C80-U+10CFF;\n"
                "}\n"
            )
    return ""


_HTML_TEMPLATE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>__DOC_TITLE__</title>
<style>
__FONT_FACES__  *, *::before, *::after { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    height: 100%;
    background: #0d1016;
    color: #e7e1d4;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    scrollbar-width: thin;
    scrollbar-color: #232838 transparent;
  }
  ::-webkit-scrollbar { width: 6px; height: 6px; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-thumb { background: #232838; border-radius: 3px; }
  ::-webkit-scrollbar-thumb:hover { background: #353b50; }
  body { display: flex; flex-direction: column; min-height: 100vh; }
  flptm-player { flex: 1; display: flex; min-height: 0; }
</style>
</head>
<body>
<script type="application/octet-stream" id="flptm-payload">__PAYLOAD_B64__</script>
<flptm-player payload-id="flptm-payload" filename="__DOWNLOAD_NAME__"></flptm-player>
<script>
(() => {
  'use strict';

  const FLPTM_MAGIC = [0x46, 0x4c, 0x50, 0x54, 0x4d, 0x01];
  const FLPTM_FORMAT_VERSION = 1;
  const OP_TYPES = ['insert', 'delete', 'paste', 'pause', 'merge', 'restore', 'find_replace'];
  const PARTICLE_COLORS = ['#ff4444', '#ff8844', '#ffdd44'];

  const FOCUS_THEMES = {
    rewarding: {
      accent: '#6ec492',
      tick: '#6ec492',
      paperBg: 'radial-gradient(ellipse at 50% 0%, rgba(110, 196, 146, 0.085) 0%, rgba(110, 196, 146, 0.024) 55%, #141822 100%)',
      stageBg: 'radial-gradient(ellipse at 50% 18%, rgba(110, 196, 146, 0.045) 0%, transparent 70%)',
      paperBorder: 'rgba(110, 196, 146, 0.36)',
      paperGlow: 'inset 0 0 64px rgba(110, 196, 146, 0.09)',
      badgeBg: 'rgba(110, 196, 146, 0.14)',
      badgeBorder: 'rgba(110, 196, 146, 0.42)',
      badgeText: '#8ee0b0',
      catFallback: 'Rewarding',
    },
    punishing: {
      accent: '#d46359',
      tick: '#d46359',
      paperBg: 'radial-gradient(ellipse at 50% 0%, rgba(196, 84, 74, 0.105) 0%, rgba(196, 84, 74, 0.032) 55%, #141822 100%)',
      stageBg: 'radial-gradient(ellipse at 50% 18%, rgba(196, 84, 74, 0.055) 0%, transparent 70%)',
      paperBorder: 'rgba(196, 84, 74, 0.42)',
      paperGlow: 'inset 0 0 72px rgba(196, 84, 74, 0.12)',
      badgeBg: 'rgba(196, 84, 74, 0.15)',
      badgeBorder: 'rgba(196, 84, 74, 0.46)',
      badgeText: '#f08a80',
      catFallback: 'Punishing',
    },
    neutral: {
      accent: '#d9973f',
      tick: '#d9973f',
      paperBg: 'radial-gradient(ellipse at 50% 0%, rgba(217, 151, 63, 0.08) 0%, rgba(217, 151, 63, 0.022) 55%, #141822 100%)',
      stageBg: 'radial-gradient(ellipse at 50% 18%, rgba(217, 151, 63, 0.04) 0%, transparent 70%)',
      paperBorder: 'rgba(217, 151, 63, 0.35)',
      paperGlow: 'inset 0 0 60px rgba(217, 151, 63, 0.08)',
      badgeBg: 'rgba(217, 151, 63, 0.14)',
      badgeBorder: 'rgba(217, 151, 63, 0.4)',
      badgeText: '#ebc078',
      catFallback: 'Standard Focus',
    },
  };

  const MODE_LABELS = {
    normal: 'Normal Mode',
    momentum: 'Momentum',
    combo: 'Combo',
    zen: 'Zen',
    kamikaze: 'Kamikaze',
    hemingway: 'Hemingway',
    fog: 'Fog',
  };

  const FOCUS_CATEGORY_MAP = {
    normal: 'neutral',
    momentum: 'rewarding',
    combo: 'rewarding',
    zen: 'neutral',
    kamikaze: 'punishing',
    hemingway: 'punishing',
    fog: 'punishing',
  };

  const countWords = (s) => {
    const t = (s || '').trim();
    return t ? t.split(/\\s+/).filter(Boolean).length : 0;
  };

  const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&');

  function escHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function decodeBase64ToBytes(b64) {
    const clean = String(b64 || '').replace(/\\s+/g, '');
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function hasFlptmMagic(u8) {
    if (!u8 || u8.length < FLPTM_MAGIC.length) return false;
    for (let i = 0; i < FLPTM_MAGIC.length; i++) {
      if (u8[i] !== FLPTM_MAGIC[i]) return false;
    }
    return true;
  }

  function isGzipBytes(u8) {
    return u8 && u8.length >= 2 && u8[0] === 0x1f && u8[1] === 0x8b;
  }

  async function decodeFlptm(u8) {
    let gz;
    if (hasFlptmMagic(u8)) gz = u8.subarray(FLPTM_MAGIC.length);
    else if (isGzipBytes(u8)) gz = u8;
    else throw new Error('Not a valid .flptm payload (invalid header)');

    if (typeof DecompressionStream !== 'function') {
      throw new Error('This browser does not support DecompressionStream("gzip")');
    }
    const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
    const jsonText = await new Response(stream).text();
    const data = JSON.parse(jsonText);
    if (!data || typeof data !== 'object' || data.v !== FLPTM_FORMAT_VERSION) {
      throw new Error('Unsupported .flptm format version: ' + (data && data.v));
    }
    if (!Array.isArray(data.chapters)) {
      throw new Error('Malformed .flptm payload: missing chapters');
    }
    return data;
  }

  // Pure-JS FIPS 180-4 SHA-256 fallback for file:// contexts where crypto.subtle is restricted.
  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);

  function sha256Pure(bytes) {
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    const len = bytes.length;
    const bitLenHi = Math.floor((len * 8) / 0x100000000);
    const bitLenLo = (len * 8) >>> 0;
    const padLen = ((len + 9 + 63) & ~63);
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[len] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 8, bitLenHi, false);
    view.setUint32(padLen - 4, bitLenLo, false);

    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);

    for (let off = 0; off < padLen; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ ((~e) & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }

    const out = [h0, h1, h2, h3, h4, h5, h6, h7];
    return out.map(v => v.toString(16).padStart(8, '0')).join('');
  }

  async function sha256Hex(str) {
    const bytes = new TextEncoder().encode(str);
    if (globalThis.crypto && globalThis.crypto.subtle) {
      const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    }
    return sha256Pure(bytes);
  }

  function fmtUtcMs(ms) {
    const d = new Date(ms);
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    return (
      d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' +
      pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds()) + '.' +
      pad(d.getUTCMilliseconds(), 3) + 'Z'
    );
  }

  function tryParseUtcMs(ts) {
    if (typeof ts !== 'string' || !/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d+Z$/.test(ts)) return null;
    const ms = Date.parse(ts);
    if (Number.isNaN(ms)) return null;
    return fmtUtcMs(ms) === ts ? ms : null;
  }

  async function verifyFlptmPayload(payload) {
    const mode = payload && payload.mode;
    if (mode === 'censored_verifiable') {
      const hex64 = /^[0-9a-f]{64}$/;
      let verifiedSessions = 0;
      let totalSealedSessions = 0;
      let anchoredReceipts = 0;
      let totalReceipts = 0;
      const issues = [];

      for (const ch of payload.chapters || []) {
        const proof = ch && ch.proof;
        if (!proof || typeof proof !== 'object' || !Array.isArray(proof.receipts)) {
          issues.push('Chapter ' + ch.id + ': missing proof receipts');
          continue;
        }
        const sessions = ch.sessions || [];
        const sessById = {};
        for (const s of sessions) {
          if (s && s.id) sessById[s.id] = s;
        }
        for (const s of sessions) {
          if (!s || !s.h) continue;
          totalSealedSessions++;
          if (typeof s.h !== 'string' || !hex64.test(s.h)) {
            issues.push('Chapter ' + ch.id + ' session ' + s.id + ': invalid session hash format');
            continue;
          }
          if (s.ph != null && (typeof s.ph !== 'string' || !hex64.test(s.ph))) {
            issues.push('Chapter ' + ch.id + ' session ' + s.id + ': invalid previous hash format');
            continue;
          }
          verifiedSessions++;
        }
        for (const r of proof.receipts) {
          if (!r || typeof r !== 'object') {
            issues.push('Chapter ' + ch.id + ': malformed receipt entry');
            continue;
          }
          totalReceipts++;
          if (r.status === 'anchored') anchoredReceipts++;
          const refS = sessById[r.s];
          if (!refS) continue;
          if (refS.h && r.hash !== refS.h) {
            issues.push('Chapter ' + ch.id + ' receipt for ' + r.s + ': hash mismatch');
          }
          if (r.prev && refS.ph && r.prev !== refS.ph) {
            issues.push('Chapter ' + ch.id + ' receipt for ' + r.s + ': prev hash mismatch');
          }
        }
      }

      return {
        ok: issues.length === 0,
        verifiable: true,
        proofKind: 'receipts_only',
        verifiedSessions,
        totalSealedSessions,
        anchoredReceipts,
        totalReceipts,
        issues,
      };
    }

    if (mode !== 'verifiable') {
      return {
        ok: false,
        verifiable: false,
        verifiedSessions: 0,
        totalSealedSessions: 0,
        anchoredReceipts: 0,
        issues: ["Payload mode is '" + (mode || 'unknown') + "', not 'verifiable'"],
      };
    }

    let verifiedSessions = 0;
    let totalSealedSessions = 0;
    let anchoredReceipts = 0;
    const issues = [];

    for (const ch of payload.chapters || []) {
      const opsMap = (ch && ch.proof && ch.proof.ops) || {};
      for (const r of (ch && ch.proof && ch.proof.receipts) || []) {
        if (r && r.status === 'anchored') anchoredReceipts++;
      }
      for (const s of ch.sessions || []) {
        if (!s.h) continue;
        totalSealedSessions++;
        const bundle = opsMap[s.id];
        if (!bundle) {
          issues.push('Chapter ' + ch.id + ' session ' + s.id + ': missing proof ops');
          continue;
        }
        let curMs = typeof bundle.t0_ms === 'number' ? bundle.t0_ms : null;
        let chainInput = s.ph || '';
        for (const r of bundle.rows || []) {
          const tSlot = r[0];
          let ts;
          if (typeof tSlot === 'number' && curMs !== null) {
            curMs += tSlot;
            ts = fmtUtcMs(curMs);
          } else {
            ts = String(tSlot);
            const parsed = tryParseUtcMs(ts);
            if (parsed !== null) curMs = parsed;
          }
          const opType = typeof r[1] === 'number' ? (OP_TYPES[r[1]] || String(r[1])) : String(r[1]);
          const para = r[2] ?? 0;
          const off = r[3] ?? 0;
          const len = r[4] ?? 0;
          const text = r[5] ?? '';
          chainInput += opType + '|' + para + '|' + off + '|' + len + '|' + text + '|' + ts;
        }
        const expected = await sha256Hex(chainInput);
        if (expected !== s.h) {
          issues.push('Chapter ' + ch.id + ' session ' + s.id + ': chain hash mismatch');
        } else {
          verifiedSessions++;
        }
      }
    }

    return {
      ok: issues.length === 0,
      verifiable: true,
      proofKind: 'full',
      verifiedSessions,
      totalSealedSessions,
      anchoredReceipts,
      issues,
    };
  }

  // ── Diff & Replay Engine (mirrors proseDiff.js, pentimentoReplay.js, flptmFormat.js) ──

  function commonTrim(a, b) {
    let p = 0;
    const min = Math.min(a.length, b.length);
    while (p < min && a[p] === b[p]) p++;
    let s = 0;
    while (s < min - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
    return {
      prefix: a.slice(0, p),
      aMid: a.slice(p, a.length - s),
      bMid: b.slice(p, b.length - s),
      suffix: a.slice(a.length - s),
    };
  }

  function cleanProsePlain(md) {
    if (!md) return '';
    let text = md;
    if (/<p>|<div|<li|<h[1-6]|<blockquote/i.test(text)) {
      text = text
        .replace(/<\\/p>|<\\/div>|<\\/li>|<\\/h[1-6]>|<\\/blockquote>/gi, '\\n')
        .replace(/<br\\s*\\/?>/gi, '\\n');
    }
    return text
      .replace(/\\{\\{[a-z_]+:[^|}]+\\|([^}]*)\\}\\}/gi, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/\\r\\n/g, '\\n')
      .replace(/[ \\t]+\\n/g, '\\n')
      .trim();
  }

  function diffLines(aText, bText) {
    const a = cleanProsePlain(aText).split('\\n');
    const b = cleanProsePlain(bText).split('\\n');
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { out.push({ type: 'same', text: a[i] }); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { out.push({ type: 'del', text: a[i] }); i++; }
      else { out.push({ type: 'add', text: b[j] }); j++; }
    }
    while (i < n) { out.push({ type: 'del', text: a[i] }); i++; }
    while (j < m) { out.push({ type: 'add', text: b[j] }); j++; }
    return out;
  }

  function wordBag(s) {
    const bag = new Map();
    for (const w of s.toLowerCase().match(/[\\p{L}\\p{N}]+/gu) || []) {
      bag.set(w, (bag.get(w) || 0) + 1);
    }
    return bag;
  }

  function bagSize(bag) {
    let n = 0;
    for (const c of bag.values()) n += c;
    return n;
  }

  function paragraphSimilarity(a, b) {
    const { prefix, suffix } = commonTrim(a, b);
    const ends = (prefix.length + suffix.length) / Math.max(a.length, b.length, 1);
    const bagA = wordBag(a), bagB = wordBag(b);
    const sizeA = bagSize(bagA), sizeB = bagSize(bagB);
    let shared = 0;
    for (const [w, c] of bagA) shared += Math.min(c, bagB.get(w) || 0);
    if (shared / Math.max(Math.min(sizeA, sizeB), 1) < 0.5 && ends < 0.5) return 0;
    return Math.max(ends, (2 * shared) / Math.max(sizeA + sizeB, 1));
  }

  function alignChanged(dels, adds) {
    const n = dels.length, m = adds.length;
    const out = [];
    const aligned = n * m <= 40000;
    const sim = (i, j) => (aligned ? paragraphSimilarity(dels[i], adds[j]) : 0);
    const scores = Array.from({ length: n }, (_, i) => adds.map((_a, j) => sim(i, j)));
    const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        best[i][j] = Math.max(
          best[i + 1][j], best[i][j + 1],
          scores[i][j] > 0 ? scores[i][j] + best[i + 1][j + 1] : 0
        );
      }
    }
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (scores[i][j] > 0 && best[i][j] === scores[i][j] + best[i + 1][j + 1]) {
        out.push({ type: 'mod', before: dels[i], after: adds[j] }); i++; j++;
      } else if (best[i][j] === best[i + 1][j]) { out.push({ type: 'del', text: dels[i] }); i++; }
      else { out.push({ type: 'add', text: adds[j] }); j++; }
    }
    while (i < n) { out.push({ type: 'del', text: dels[i] }); i++; }
    while (j < m) { out.push({ type: 'add', text: adds[j] }); j++; }
    return out;
  }

  function diffParagraphs(aText, bText) {
    const raw = diffLines(aText, bText);
    const out = [];
    let i = 0;
    while (i < raw.length) {
      if (raw[i].type === 'same') { out.push(raw[i]); i++; continue; }
      const dels = [], adds = [];
      while (i < raw.length && raw[i].type !== 'same') {
        if (raw[i].type === 'del') dels.push(raw[i].text);
        else adds.push(raw[i].text);
        i++;
      }
      out.push(...alignChanged(dels, adds));
    }
    return out;
  }

  function tokenize(s) { return (s || '').match(/\\s+|\\S+/gu) || []; }

  function pushSeg(out, type, text) {
    const last = out[out.length - 1];
    if (last && last.type === type) last.text += text;
    else out.push({ type, text });
  }

  function tokenDiff(before, after) {
    const a = tokenize(before), b = tokenize(after);
    const n = a.length, m = b.length;
    const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) { pushSeg(out, 'keep', a[i]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) { pushSeg(out, 'del', a[i]); i++; }
      else { pushSeg(out, 'ins', b[j]); j++; }
    }
    while (i < n) { pushSeg(out, 'del', a[i]); i++; }
    while (j < m) { pushSeg(out, 'ins', b[j]); j++; }
    return out;
  }

  function refineSegments(segs) {
    const out = [];
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.type === 'del' && i + 1 < segs.length && segs[i + 1].type === 'ins') {
        const { prefix, aMid, bMid, suffix } = commonTrim(s.text, segs[i + 1].text);
        if (prefix) pushSeg(out, 'keep', prefix);
        if (aMid) pushSeg(out, 'del', aMid);
        if (bMid) pushSeg(out, 'ins', bMid);
        if (suffix) pushSeg(out, 'keep', suffix);
        i++;
      } else {
        pushSeg(out, s.type, s.text);
      }
    }
    return out;
  }

  function inlineChange(before, after) {
    const segs = refineSegments(tokenDiff(before, after));
    const edits = [];
    let addedText = '', removedText = '';
    let pos = 0;
    for (const seg of segs) {
      if (seg.type === 'keep') pos += seg.text.length;
      else if (seg.type === 'del') {
        removedText += seg.text;
        for (let k = seg.text.length - 1; k >= 0; k--) {
          edits.push({ type: 'del', pos: pos + k, ch: seg.text[k] });
        }
      } else {
        addedText += seg.text;
        for (let k = 0; k < seg.text.length; k++) {
          edits.push({ type: 'ins', pos, ch: seg.text[k] });
          pos++;
        }
      }
    }
    return { edits, addedText, removedText };
  }

  function applyEdits(str, edits) {
    let s = str;
    for (const e of edits) {
      if (e.type === 'ins') s = s.slice(0, e.pos) + e.ch + s.slice(e.pos);
      else if (e.type === 'paste_ins') s = s.slice(0, e.pos) + e.text + s.slice(e.pos);
      else if (e.type === 'del') s = s.slice(0, e.pos) + s.slice(e.pos + 1);
      else if (e.type === 'kamikaze_del') s = s.slice(0, e.pos) + s.slice(e.pos + e.length);
    }
    return s;
  }

  function alignQueryRanges(before, after, query, replacement) {
    if (!query) return null;
    const re = new RegExp(escapeRegex(query), 'gi');
    const matches = [];
    let m;
    while ((m = re.exec(before)) !== null) {
      matches.push([m.index, m.index + m[0].length]);
      if (m[0].length === 0) break;
    }
    if (!matches.length) return null;
    const repLen = (replacement || '').length;
    const gaps = [];
    let pos = 0;
    for (const [s, e] of matches) { gaps.push(before.slice(pos, s)); pos = e; }
    gaps.push(before.slice(pos));
    if (!after.startsWith(gaps[0]) || !after.endsWith(gaps[gaps.length - 1])) return null;
    const afterSpans = [];
    let cursor = gaps[0].length;
    for (let i = 1; i < gaps.length; i++) {
      const gap = gaps[i];
      let nextGapIdx;
      if (i === gaps.length - 1) nextGapIdx = after.length - gap.length;
      else if (gap.length > 0) {
        const exactAtRep = cursor + repLen;
        nextGapIdx = after.slice(exactAtRep, exactAtRep + gap.length) === gap ? exactAtRep : after.indexOf(gap, cursor);
      } else nextGapIdx = cursor + repLen;
      if (nextGapIdx < cursor) return null;
      if (nextGapIdx > cursor) afterSpans.push([cursor, nextGapIdx]);
      cursor = nextGapIdx + gap.length;
    }
    if (cursor !== after.length) return null;
    return { beforeSpans: matches, afterSpans };
  }

  function computeFindReplaceHighlights(beforeParas, afterParas, meta) {
    const beforeHighlights = new Map();
    const afterHighlights = new Map();
    const count = Math.max(beforeParas.length, afterParas.length);
    for (let p = 0; p < count; p++) {
      const b = beforeParas[p] ?? '';
      const a = afterParas[p] ?? '';
      if (b === a) continue;
      const aligned = alignQueryRanges(b, a, meta && meta.query, meta && meta.replacement);
      if (aligned) {
        if (aligned.beforeSpans.length) beforeHighlights.set(p, aligned.beforeSpans);
        if (aligned.afterSpans.length) afterHighlights.set(p, aligned.afterSpans);
        continue;
      }
      let pre = 0;
      const minLen = Math.min(b.length, a.length);
      while (pre < minLen && b[pre] === a[pre]) pre++;
      let suf = 0;
      while (suf < minLen - pre && b[b.length - 1 - suf] === a[a.length - 1 - suf]) suf++;
      if (pre < b.length - suf) beforeHighlights.set(p, [[pre, b.length - suf]]);
      if (pre < a.length - suf) afterHighlights.set(p, [[pre, a.length - suf]]);
    }
    return { beforeHighlights, afterHighlights };
  }

  const clampWpm = (w) => Math.max(10, Math.min(300, Math.round(w) || 40));

  function buildWpmCadence(trace, insKeys, insCount) {
    if (!trace || !trace.length || !insCount || !insKeys || insKeys.length !== insCount) return null;
    const byKey = new Map();
    for (const t of trace) {
      if (!Array.isArray(t) || t.length < 3) return null;
      byKey.set(t[0] + ':' + t[1], clampWpm(t[2]));
    }
    let matched = 0;
    const out = new Array(insCount);
    for (let i = 0; i < insCount; i++) {
      const w = byKey.get(insKeys[i]);
      if (w != null) { out[i] = 12000 / w; matched++; }
      else out[i] = 300;
    }
    if (matched / insCount < 0.15) return null;
    return out;
  }

  function wordIndexArray(text) {
    const out = new Array(text.length);
    let w = -1;
    let inWord = false;
    for (let i = 0; i < text.length; i++) {
      if (/\\s/.test(text[i])) { inWord = false; out[i] = Math.max(0, w); }
      else {
        if (!inWord) { w++; inWord = true; }
        out[i] = w;
      }
    }
    return out;
  }

  function insCharFinalPositions(before, edits) {
    const live = [];
    for (const ch of (before || '')) live.push({ ch });
    const marked = [];
    for (const e of edits) {
      if (e.type === 'del') { if (e.pos >= 0 && e.pos < live.length) live.splice(e.pos, 1); }
      else if (e.type === 'kamikaze_del') {
        if (e.pos >= 0 && e.pos < live.length) live.splice(e.pos, e.length);
      } else if (e.type === 'paste_ins') {
        let p = e.pos;
        for (const ch of (e.text || '')) live.splice(p++, 0, { ch });
      } else if (e.type === 'ins') {
        const o = e._transient ? { ch: e.ch } : { slot: marked.length };
        if (!e._transient) marked.push(o);
        live.splice(e.pos, 0, o);
      }
    }
    const out = new Array(marked.length).fill(0);
    let idx = 0;
    for (const o of live) { if (o.slot !== undefined) out[o.slot] = idx; idx++; }
    return out;
  }

  function deriveSrcTallies(simSteps, currentStepIndex) {
    const map = {};
    if (!simSteps) return map;
    const shiftFrom = (from, delta) => {
      const shifted = {};
      for (const k of Object.keys(map)) {
        const n = parseInt(k, 10);
        if (delta < 0 && n === from) continue;
        shifted[n >= from ? n + delta : n] = map[k];
      }
      for (const k of Object.keys(map)) delete map[k];
      Object.assign(map, shifted);
    };
    const end = Math.min(currentStepIndex, simSteps.length - 1);
    for (let i = 0; i <= end; i++) {
      const st = simSteps[i];
      if (st.type === 'set') {
        for (const k of Object.keys(map)) delete map[k];
      } else if (st.type === 'edit') {
        if (st.kind === 'del') {
          shiftFrom(st.index, -1);
        } else {
          if (st.kind === 'add') shiftFrom(st.index, 1);
          if (st._tally) {
            if (st.kind === 'mod' && map[st.index]) {
              const cur = map[st.index];
              map[st.index] = {
                h: (cur.h || 0) + (st._tally.h || 0),
                p: (cur.p || 0) + (st._tally.p || 0),
                m: (cur.m || 0) + (st._tally.m || 0),
              };
            } else {
              map[st.index] = { h: st._tally.h || 0, p: st._tally.p || 0, m: st._tally.m || 0 };
            }
          } else if (st.kind === 'add') {
            map[st.index] = null;
          }
        }
      }
    }
    return map;
  }

  function formatReplaySnapshotLabel(snap, ordinal, isStart) {
    if (snap && snap.isLive && !snap.session_id) return 'Final state';
    if (snap && snap.isMerge) return 'Copies merged';
    if (snap && snap.kind === 'pre_restore') return 'Before restore';
    if (snap && snap.kind === 'pre_replace') return 'Before find & replace';
    if (snap && snap.kind === 'pre_link') return 'Before names were linked';
    if (snap && snap.kind === 'manual') return snap.label ? ('Pinned · ' + snap.label) : 'Pinned';
    if (snap && snap.kind === 'sync') return 'From another device';
    const n = typeof (snap && snap.session_num) === 'number' ? snap.session_num : ordinal;
    return isStart ? ('Session ' + n + ' — start') : ('Session ' + n);
  }

  function splitDeletedSpanToKamikaze(spanStart, spanText) {
    const words = [];
    const re = /\\S+/g;
    let m;
    while ((m = re.exec(spanText)) !== null) words.push({ start: m.index, word: m[0] });
    if (!words.length) {
      const out = [];
      for (let k = spanText.length - 1; k >= 0; k--) out.push({ type: 'del', pos: spanStart + k, ch: spanText[k] });
      return out;
    }
    const chunks = words.map((w, i) => ({
      start: i === 0 ? 0 : w.start,
      end: i === words.length - 1 ? spanText.length : words[i + 1].start,
      word: w.word,
    }));
    const out = [];
    for (let i = chunks.length - 1; i >= 0; i--) {
      const c = chunks[i];
      out.push({ type: 'kamikaze_del', pos: spanStart + c.start, length: c.end - c.start, word: c.word, delay: 320 });
    }
    return out;
  }

  function extractContiguousDelRun(runDels) {
    if (!runDels.length) return null;
    const ordered = [...runDels].sort((a, b) => a.pos - b.pos);
    const start = ordered[0].pos;
    for (let i = 1; i < ordered.length; i++) if (ordered[i].pos !== ordered[i - 1].pos + 1) return null;
    if (ordered.some(d => typeof d.ch !== 'string' || d.ch.length !== 1)) return null;
    return { start, text: ordered.map(d => d.ch).join('') };
  }

  function extractKamikazeBursts(sessionOps) {
    const bursts = [];
    let active = null;
    const flush = () => {
      if (active && active.words.length) bursts.push(active);
      active = null;
    };
    for (const o of (sessionOps || [])) {
      if (o.op_type === 'delete' && o.source === 'machine' && (o.text_content || '').trim()) {
        const para = o.para_index || 0;
        const hasOffset = typeof o.char_offset === 'number' && o.char_offset >= 0;
        const off = hasOffset ? o.char_offset : null;
        const toks = (o.text_content || '').trim().split(/\\s+/).filter(Boolean);
        if (!toks.length) continue;
        if (active && active.para === para && active.hasOffset && hasOffset && off <= active.offset) {
          active.words = [...toks, ...active.words].slice(0, 25);
          active.offset = off;
        } else if (active && active.para === para && !active.hasOffset && !hasOffset) {
          for (const tok of toks) if (active.words.length < 25) active.words.push(tok);
        } else {
          flush();
          active = { para, offset: off, hasOffset, words: toks.slice(0, 25) };
        }
      } else if (o.op_type === 'insert' || o.op_type === 'paste' || (o.op_type === 'delete' && o.source !== 'machine')) {
        flush();
      }
    }
    flush();
    return bursts;
  }

  function snapToWordBoundary(text, rawOffset) {
    const target = Math.max(0, Math.min(text.length, rawOffset));
    const isBoundary = (p) => p === 0 || p === text.length || /\\s/.test(text[p - 1]);
    if (isBoundary(target)) return target;
    for (let d = 1; d <= 16; d++) {
      if (target - d >= 0 && isBoundary(target - d)) return target - d;
      if (target + d <= text.length && isBoundary(target + d)) return target + d;
    }
    return target;
  }

  function buildKamikazeBurstEdits(curText, basePos, words) {
    const left = curText.slice(0, basePos);
    const right = curText.slice(basePos);
    const prefix = left.length > 0 && !/\\s$/.test(left) ? ' ' : '';
    const suffix = right.length > 0 && !/^\\s/.test(right) ? ' ' : '';
    const burstText = prefix + words.join(' ') + suffix;
    const edits = [];
    for (let k = 0; k < burstText.length; k++) edits.push({ type: 'ins', pos: basePos + k, ch: burstText[k], _transient: true });
    edits.push({ type: 'kamikaze_warn', delay: 450 });
    edits.push(...splitDeletedSpanToKamikaze(basePos, burstText));
    return edits;
  }

  function applyOneEditToStr(str, e) {
    if (e.type === 'ins') return str.slice(0, e.pos) + e.ch + str.slice(e.pos);
    if (e.type === 'paste_ins') return str.slice(0, e.pos) + e.text + str.slice(e.pos);
    if (e.type === 'del') return str.slice(0, e.pos) + str.slice(e.pos + 1);
    if (e.type === 'kamikaze_del') return str.slice(0, e.pos) + str.slice(e.pos + e.length);
    return str;
  }

  function spliceKamikazeBurstsIntoEdits(beforeText, endText, edits, bursts) {
    const positioned = [];
    const trailing = [];
    for (const b of bursts) {
      if (typeof b.localOffset === 'number' && b.localOffset >= 0) {
        positioned.push({ targetPos: snapToWordBoundary(endText, b.localOffset), words: b.words });
      } else {
        trailing.push(b);
      }
    }
    positioned.sort((a, b) => a.targetPos - b.targetPos);
    const out = [];
    let cur = beforeText || '';
    let pIdx = 0;
    for (let i = 0; i < edits.length; i++) {
      const e = edits[i];
      while (pIdx < positioned.length) {
        const tp = positioned[pIdx].targetPos;
        const ready = (tp === 0 && cur.length === 0) ||
          (cur.length >= tp && (e.type === 'ins' || e.type === 'paste_ins') && e.pos >= tp);
        if (!ready) break;
        const pos = Math.min(tp, cur.length);
        out.push(...buildKamikazeBurstEdits(cur, pos, positioned[pIdx].words));
        pIdx++;
      }
      out.push(e);
      cur = applyOneEditToStr(cur, e);
    }
    while (pIdx < positioned.length) {
      const pos = Math.min(positioned[pIdx].targetPos, cur.length);
      out.push(...buildKamikazeBurstEdits(cur, pos, positioned[pIdx].words));
      pIdx++;
    }
    for (const b of trailing) {
      out.push(...buildKamikazeBurstEdits(cur, cur.length, b.words));
    }
    return out;
  }

  function applyKamikazeReplay(txSteps, sessionOps, currentParas, targetLineToBlock = []) {
    const machineDels = (sessionOps || []).filter(
      o => o.op_type === 'delete' && o.source === 'machine' && (o.text_content || '').trim()
    );
    if (!machineDels.length) return { steps: txSteps, kamikazeDeletedWords: 0 };
    const kamikazeDeletedWords = countWords(machineDels.map(o => o.text_content).join(' '));
    const hasHumanDels = (sessionOps || []).some(o => o.op_type === 'delete' && o.source !== 'machine');
    const machineWords = new Set();
    for (const o of machineDels) {
      for (const w of (o.text_content || '').toLowerCase().match(/[\\p{L}\\p{N}]+/gu) || []) machineWords.add(w);
    }
    const steps = txSteps.map(st => ({ ...st, edits: [...(st.edits || [])] }));
    let convertedNetDels = false;
    for (const st of steps) {
      if (st.type !== 'edit' || (st.kind !== 'mod' && st.kind !== 'del') || !st.edits.length) continue;
      const nextEdits = [];
      let warnedInStep = false;
      let i = 0;
      while (i < st.edits.length) {
        if (st.edits[i].type !== 'del') { nextEdits.push(st.edits[i++]); continue; }
        const run = [];
        while (i < st.edits.length && st.edits[i].type === 'del') run.push(st.edits[i++]);
        const span = extractContiguousDelRun(run);
        const spanWords = span ? (span.text.toLowerCase().match(/[\\p{L}\\p{N}]+/gu) || []) : [];
        const matchesMachine = span && spanWords.length > 0 && (!hasHumanDels || spanWords.some(w => machineWords.has(w)));
        if (matchesMachine) {
          if (!warnedInStep) { nextEdits.push({ type: 'kamikaze_warn', delay: 420 }); warnedInStep = true; }
          nextEdits.push(...splitDeletedSpanToKamikaze(span.start, span.text));
          convertedNetDels = true;
        } else {
          nextEdits.push(...run);
        }
      }
      st.edits = nextEdits;
    }
    if (convertedNetDels) return { steps, kamikazeDeletedWords };

    const endParas = [...(currentParas || [])];
    for (const st of steps) {
      if (st.type !== 'edit') continue;
      if (st.kind === 'add') endParas.splice(st.index, 0, applyEdits('', st.edits));
      else if (st.kind === 'mod') endParas[st.index] = applyEdits(endParas[st.index] || '', st.edits);
      else if (st.kind === 'del') endParas.splice(st.index, 1);
    }
    const blockToLines = new Map();
    for (let li = 0; li < targetLineToBlock.length; li++) {
      const blk = targetLineToBlock[li];
      const arr = blockToLines.get(blk) || [];
      arr.push(li);
      blockToLines.set(blk, arr);
    }
    const maxLine = Math.max(0, endParas.length - 1);
    const burstsByLine = new Map();
    for (const b of extractKamikazeBursts(sessionOps)) {
      let lineIdx;
      let localOffset = b.offset;
      const blockLines = blockToLines.get(b.para);
      if (blockLines && blockLines.length) {
        if (b.offset == null) {
          lineIdx = Math.max(0, Math.min(maxLine, blockLines[blockLines.length - 1]));
        } else {
          let rem = b.offset;
          lineIdx = blockLines[blockLines.length - 1];
          for (const li of blockLines) {
            const lineLen = (endParas[li] || '').length;
            if (rem <= lineLen) { lineIdx = li; break; }
            rem -= lineLen + 1;
          }
          lineIdx = Math.max(0, Math.min(maxLine, lineIdx));
          localOffset = Math.max(0, rem);
        }
      } else {
        lineIdx = Math.max(0, Math.min(maxLine, b.para));
      }
      const list = burstsByLine.get(lineIdx) || [];
      list.push({ localOffset, words: b.words });
      burstsByLine.set(lineIdx, list);
    }
    for (const [lineIdx, lineBursts] of burstsByLine) {
      const endText = endParas[lineIdx] || '';
      const totalWords = lineBursts.reduce((acc, b) => acc + b.words.length, 0);
      const existing = steps.find(st => st.type === 'edit' && (st.kind === 'mod' || st.kind === 'add') && st.index === lineIdx);
      if (existing) {
        const beforeText = existing.kind === 'add' ? '' : (existing._before || '');
        existing.edits = spliceKamikazeBurstsIntoEdits(beforeText, endText, existing.edits, lineBursts);
        existing.deletedWords = (existing.deletedWords || 0) + totalWords;
      } else {
        steps.push({
          type: 'edit',
          kind: 'mod',
          index: lineIdx,
          edits: spliceKamikazeBurstsIntoEdits(endText, endText, [], lineBursts),
          deletedWords: totalWords,
          _added: '',
          _before: endText,
          _tally: null,
        });
      }
    }
    return { steps, kamikazeDeletedWords };
  }

  function normPasteStr(s) {
    return (s || '').replace(/\\r\\n/g, '\\n').replace(/\\uFFFC/g, '\\n').replace(/\\u00a0/g, ' ');
  }

  function expandLineRanges(ranges) {
    if (!Array.isArray(ranges) || !ranges.length) return null;
    const set = new Set();
    for (const r of ranges) {
      if (Array.isArray(r)) {
        const a = r[0] | 0;
        const b = (r[1] ?? a) | 0;
        for (let idx = a; idx <= b; idx++) set.add(idx);
      } else if (typeof r === 'number') {
        set.add(r | 0);
      }
    }
    return set.size ? set : null;
  }

  function applyPasteReplay(txSteps, sessionOps = [], pastedLineRanges = null) {
    const pastedLineSet = expandLineRanges(pastedLineRanges);
    const pasteOps = (sessionOps || []).filter(
      o => (o.op_type === 'paste' || o.source === 'paste') && (o.text_content || '').trim()
    );
    if (!pasteOps.length && !pastedLineSet) return { steps: txSteps, pastedWords: 0 };

    const exactPasteLines = new Set();
    const pastePieces = [];
    for (const o of pasteOps) {
      const norm = normPasteStr(o.text_content);
      for (const ln of norm.split('\\n')) {
        const t = ln.trim();
        if (t) { exactPasteLines.add(t); if (t.length >= 16) pastePieces.push(t); }
      }
    }
    const humanInsertLines = new Set();
    for (const o of (sessionOps || [])) {
      if (o.op_type === 'insert' && o.source !== 'paste') {
        const t = normPasteStr(o.text_content).trim();
        if (t) humanInsertLines.add(t);
      }
    }

    const steps = txSteps.map(st => ({ ...st, edits: [...(st.edits || [])] }));
    let totalPastedWords = 0;
    let firstPasteStep = null;
    let firstPasteEditIdx = -1;

    for (const st of steps) {
      if (st.type !== 'edit' || (st.kind !== 'add' && st.kind !== 'mod') || !st.edits.length) continue;
      const lineForcedPaste = pastedLineSet ? pastedLineSet.has(st.index) : false;
      const nextEdits = [];
      let typedChars = 0;
      let pastedChars = 0;
      let i = 0;
      while (i < st.edits.length) {
        const ed = st.edits[i];
        if (ed.type !== 'ins' || ed._transient) { nextEdits.push(ed); i++; continue; }
        const run = [];
        while (i < st.edits.length && st.edits[i].type === 'ins' && !st.edits[i]._transient) run.push(st.edits[i++]);
        const runText = run.map(r => r.ch).join('');
        const normRun = normPasteStr(runText).trim();
        if (lineForcedPaste && normRun.length > 0) {
          const wc = countWords(runText);
          totalPastedWords += wc;
          pastedChars += runText.length;
          if (!firstPasteStep) { firstPasteStep = st; firstPasteEditIdx = nextEdits.length; }
          nextEdits.push({ type: 'paste_ins', pos: run[0].pos, text: runText, wordCount: wc, delay: 30 });
          continue;
        }
        const isWholePaste = normRun.length > 0 && (
          (exactPasteLines.has(normRun) && (normRun.length >= 16 || !humanInsertLines.has(normRun))) ||
          (normRun.length >= 24 && pastePieces.some(p => p.includes(normRun))) ||
          (normRun.length >= 14 && !humanInsertLines.has(normRun) && pastePieces.some(
            p => p.startsWith(normRun.slice(0, 14)) || p.endsWith(normRun.slice(-14))
          )) ||
          (normRun.length >= 28 && !humanInsertLines.has(normRun) && pastePieces.some(
            p => p.includes(normRun.slice(Math.floor(normRun.length / 4), Math.floor(normRun.length / 4) + 16))
          ))
        );
        if (isWholePaste) {
          const wc = countWords(runText);
          totalPastedWords += wc;
          pastedChars += runText.length;
          if (!firstPasteStep) { firstPasteStep = st; firstPasteEditIdx = nextEdits.length; }
          nextEdits.push({ type: 'paste_ins', pos: run[0].pos, text: runText, wordCount: wc, delay: 30 });
          continue;
        }
        nextEdits.push(...run);
        typedChars += runText.length;
      }
      st.edits = nextEdits;
      if (pastedChars > 0) {
        st._tally = { h: typedChars, p: pastedChars, m: (st._tally && st._tally.m) || 0 };
      } else if (typedChars > 0 && (pasteOps.length > 0 || Boolean(pastedLineSet)) && st._tally && st._tally.p > 0) {
        st._tally = { h: typedChars, p: 0, m: st._tally.m || 0 };
      }
    }
    if (firstPasteStep && totalPastedWords > 0) {
      firstPasteStep.edits.splice(firstPasteEditIdx, 0, { type: 'paste_banner', wordCount: totalPastedWords, delay: 750 });
    }
    return { steps, pastedWords: totalPastedWords };
  }

  const isPurePasteStep = (st) => (
    st && st.type === 'edit' && (st.kind === 'add' || st.kind === 'mod') && !(st.deletedWords > 0) &&
    Array.isArray(st.edits) && st.edits.length > 0 && st.edits.every(e => e.type === 'paste_ins')
  );
  const isBlankAddStep = (st) => (
    st && st.type === 'edit' && st.kind === 'add' && !(st.deletedWords > 0) && (!st.edits || st.edits.length === 0)
  );

  function collectInstantPasteBatch(simSteps, startIndex, charIndex) {
    if (!Array.isArray(simSteps) || startIndex < 0 || startIndex >= simSteps.length) return null;
    const first = simSteps[startIndex];
    if (!first || first.type !== 'edit' || (first.kind !== 'add' && first.kind !== 'mod') || first.deletedWords > 0) return null;
    const edits = first.edits || [];
    if (charIndex < 0 || charIndex >= edits.length) return null;
    for (let i = 0; i < charIndex; i++) {
      if (edits[i].type !== 'paste_banner' && edits[i].type !== 'kamikaze_warn') return null;
    }
    const tail = edits.slice(charIndex);
    if (!tail.length || !tail.every(e => e.type === 'paste_ins')) return null;

    let endIndex = startIndex + 1;
    while (endIndex < simSteps.length) {
      if (isPurePasteStep(simSteps[endIndex])) { endIndex++; continue; }
      if (isBlankAddStep(simSteps[endIndex])) {
        let probe = endIndex + 1;
        while (probe < simSteps.length && isBlankAddStep(simSteps[probe])) probe++;
        if (probe < simSteps.length && isPurePasteStep(simSteps[probe])) { endIndex = probe + 1; continue; }
      }
      break;
    }
    return { endIndex, steps: simSteps.slice(startIndex, endIndex) };
  }

  function applyPasteBatchToParas(prevParas, batchSteps) {
    const nextParas = [...(prevParas || [])];
    let caretPara = null;
    let caretOffset = 0;
    for (const st of batchSteps || []) {
      if (st.type !== 'edit') continue;
      if (st.kind === 'add') {
        const text = applyEdits('', st.edits || []);
        nextParas.splice(st.index, 0, text);
        caretPara = st.index;
        const lastPaste = [...(st.edits || [])].reverse().find(e => e.type === 'paste_ins');
        caretOffset = lastPaste ? lastPaste.pos + (lastPaste.text || '').length : text.length;
      } else if (st.kind === 'mod') {
        const prev = nextParas[st.index] || '';
        const text = applyEdits(prev, st.edits || []);
        nextParas[st.index] = text;
        caretPara = st.index;
        const lastPaste = [...(st.edits || [])].reverse().find(e => e.type === 'paste_ins');
        caretOffset = lastPaste ? lastPaste.pos + (lastPaste.text || '').length : text.length;
      }
    }
    return { nextParas, caretPara, caretOffset };
  }

  function applyFlptmDelta(prevParas, delta) {
    const src = Array.isArray(prevParas) ? prevParas : [];
    const out = [];
    let idx = 0;
    for (const e of delta || []) {
      const op = e[0];
      if (op === '=') {
        const n = e[1] | 0;
        for (let k = 0; k < n; k++) out.push(src[idx++]);
      } else if (op === '-') {
        idx += e[1] | 0;
      } else if (op === '+') {
        out.push(e[1]);
      } else if (op === '~') {
        const a = src[idx++] || '';
        const p = e[1] | 0;
        const s = e[2] | 0;
        const mid = e[3] || '';
        const tail = s ? a.slice(a.length - s) : '';
        out.push(a.slice(0, p) + mid + tail);
      } else {
        throw new Error('Unknown .flptm delta op: ' + String(op));
      }
    }
    return out;
  }

  function reconstructFlptmFrames(chapter) {
    const frames = (chapter && chapter.frames) || [];
    const expanded = [];
    for (let i = 0; i < frames.length; i++) {
      const fr = frames[i];
      let paras;
      if (Array.isArray(fr.b)) paras = [...fr.b];
      else {
        const parentIdx = typeof fr.p === 'number' ? fr.p : i - 1;
        const base = parentIdx >= 0 && parentIdx < expanded.length ? expanded[parentIdx].paras : [];
        paras = applyFlptmDelta(base, fr.d || []);
      }
      expanded.push({
        index: i,
        kind: fr.k || 'session',
        sessionAlias: fr.s || null,
        deviceAlias: fr.dev || null,
        label: fr.l || null,
        parent: typeof fr.p === 'number' ? fr.p : i - 1,
        blocks: fr.m || null,
        pastedLines: fr.pf || null,
        paras,
      });
    }
    return expanded;
  }

  function unpackWpmTrace(packed) {
    if (!Array.isArray(packed) || packed.length < 3) return [];
    const out = [];
    let prevP = 0, prevW = 0;
    for (let i = 0; i <= packed.length - 3; i += 3) {
      const dp = packed[i] | 0;
      const dw = packed[i + 1] | 0;
      const wpm = packed[i + 2] | 0;
      const p = prevP + dp;
      const w = dp === 0 ? prevW + dw : dw;
      out.push([p, w, wpm]);
      prevP = p;
      prevW = w;
    }
    return out;
  }

  function resolveFocusMeta(src) {
    const mode = (src && (src.focus_mode || src.mode)) || null;
    if (!mode) return null;
    const category = (src && (src.focus_category || src.category)) || FOCUS_CATEGORY_MAP[mode] || 'neutral';
    const theme = FOCUS_THEMES[category] || FOCUS_THEMES.neutral;
    return {
      mode,
      modeLabel: MODE_LABELS[mode] || mode,
      category,
      categoryLabel: theme.catFallback,
      goal: src && (src.focus_goal ?? src.goal) != null ? (src.focus_goal ?? src.goal) : null,
      completed: src && (src.focus_completed ?? src.completed) != null ? (src.focus_completed ?? src.completed) : null,
      theme,
    };
  }

  function buildFlptmReplaySteps(payload, chapterIndex = 0) {
    const devices = (payload && payload.devices) || {};
    const chapter = (payload && payload.chapters && payload.chapters[chapterIndex]) || null;
    if (!chapter) return { steps: [], chapter: null, devices };
    const expanded = reconstructFlptmFrames(chapter);
    if (!expanded.length) return { steps: [], chapter, devices };

    const sessions = chapter.sessions || [];
    const sessById = new Map(sessions.map(s => [s.id, s]));
    const deviceOf = (alias) => {
      if (!alias) return null;
      const info = devices[alias];
      if (!info) return { kind: 'desktop', name: alias };
      const base = info.kind === 'mobile' ? 'Phone' : 'Desktop';
      return { kind: info.kind || 'desktop', name: info.ordinal > 1 ? (base + ' ' + info.ordinal) : base };
    };
    const isStartFrame = (fr, next) => (
      fr && fr.kind !== 'live' && fr.kind !== 'mid' && next && next.kind !== 'live' && fr.sessionAlias && fr.sessionAlias === next.sessionAlias
    );
    const tallyFor = (sess, blockIdx) => {
      const raw = sess && sess.src && sess.src[String(blockIdx)];
      if (!Array.isArray(raw)) return null;
      return { h: raw[0] || 0, p: raw[1] || 0, m: raw[2] || 0 };
    };

    const steps = [];
    let lastDev = null;
    const sessionStep = (label, devAlias, extra = {}) => {
      const device = deviceOf(devAlias);
      steps.push({
        type: 'session',
        label,
        deviceId: devAlias || null,
        device,
        deviceChanged: !!devAlias && !!lastDev && devAlias !== lastDev,
        ...extra,
      });
      if (devAlias) lastDev = devAlias;
    };

    const f0 = expanded[0];
    const s0 = f0.sessionAlias ? sessById.get(f0.sessionAlias) : null;
    const f0IsStart = isStartFrame(f0, expanded[1]);
    const f0Label = formatReplaySnapshotLabel({
      kind: f0.kind,
      label: f0.label,
      session_num: s0 && s0.n,
      isMerge: f0.kind === 'merge' || (s0 && s0.ev && s0.ev.kind === 'merge'),
      isLive: f0.kind === 'live',
      session_id: f0.sessionAlias,
    }, 1, f0IsStart);
    const f0Focus = !f0IsStart && s0 && s0.fm
      ? resolveFocusMeta({ focus_mode: s0.fm, focus_category: s0.fc, focus_goal: s0.fg, focus_completed: s0.ok })
      : null;
    sessionStep(f0Label, f0.deviceAlias, { focus: f0Focus });
    steps.push({ type: 'set', paras: [...f0.paras] });
    let currentParas = [...f0.paras];
    let activeSessionAlias = (!f0IsStart && f0.kind === 'mid' && f0.sessionAlias) ? f0.sessionAlias : null;
    const emittedPasteBannerForSession = new Set();

    for (let i = 1; i < expanded.length; i++) {
      const fr = expanded[i];
      const sess = fr.sessionAlias ? sessById.get(fr.sessionAlias) : null;
      const isStart = isStartFrame(fr, expanded[i + 1]);
      const isRestore = fr.kind === 'restore' || (!isStart && sess && sess.ev && sess.ev.kind === 'restore');
      const isFindReplace = fr.kind === 'find_replace' || (!isStart && sess && sess.ev && sess.ev.kind === 'find_replace');
      const isMerge = fr.kind === 'merge' || (!isStart && sess && sess.ev && sess.ev.kind === 'merge');

      if (isRestore) {
        activeSessionAlias = null;
        const fromTime = sess && sess.ev && sess.ev.from_time;
        let notice = null;
        if (fromTime) {
          try {
            notice = 'Restored the version from ' + new Date(fromTime).toLocaleString(undefined, {
              year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
            });
          } catch { notice = null; }
        }
        sessionStep('History recovery', fr.deviceAlias, { restore: true, notice });
        steps.push({ type: 'set', paras: [...fr.paras] });
        currentParas = [...fr.paras];
        continue;
      }

      if (isFindReplace) {
        activeSessionAlias = null;
        if (fr.parent >= 0 && fr.parent !== i - 1) {
          const parentParas = (expanded[fr.parent] && expanded[fr.parent].paras) || [];
          if (parentParas.join('\\n') !== currentParas.join('\\n')) {
            sessionStep('From an earlier version', fr.deviceAlias, { branch: true });
            steps.push({ type: 'set', paras: [...parentParas] });
            currentParas = [...parentParas];
          }
        }
        const meta = (sess && sess.ev) || {};
        const { beforeHighlights, afterHighlights } = computeFindReplaceHighlights(currentParas, fr.paras, meta);
        const frTitle = meta.undone
          ? 'Find & replace undone'
          : (meta.origin === 'entity_rename' ? 'Entity renamed' : 'Find & replaced');
        const countSuffix = meta.count > 0 ? (' (' + meta.count + ')') : '';
        const notice = meta.query ? ('"' + meta.query + '" → "' + (meta.replacement ?? '') + '"' + countSuffix) : null;
        sessionStep(frTitle, fr.deviceAlias, { findReplace: true, notice, meta });
        steps.push({
          type: 'find_replace_glow',
          phase: 'before',
          paras: [...currentParas],
          highlights: beforeHighlights,
          banner: notice ? (frTitle + ' · ' + notice) : frTitle,
          meta,
        });
        steps.push({
          type: 'find_replace_glow',
          phase: 'after',
          paras: [...fr.paras],
          highlights: afterHighlights,
          banner: notice ? (frTitle + ' · ' + notice) : frTitle,
          meta,
        });
        currentParas = [...fr.paras];
        continue;
      }

      const kamiOps = [];
      if (!isStart && sess && sess.fm === 'kamikaze' && Array.isArray(sess.kb)) {
        sess.kb.forEach((entry, kIdx) => {
          if (kIdx > 0) kamiOps.push({ op_type: 'insert', source: 'human', text_content: '' });
          const [para, text, off] = entry;
          const op = { op_type: 'delete', source: 'machine', para_index: para, text_content: text };
          if (typeof off === 'number' && off >= 0) op.char_offset = off;
          kamiOps.push(op);
        });
      }

      if (!fr.sessionAlias && !isMerge && currentParas.join('\\n') === fr.paras.join('\\n')) continue;
      if (fr.kind === 'live' && kamiOps.length === 0 && currentParas.join('\\n') === fr.paras.join('\\n')) continue;

      if (fr.parent >= 0 && fr.parent !== i - 1) {
        const parentParas = (expanded[fr.parent] && expanded[fr.parent].paras) || [];
        if (parentParas.join('\\n') !== currentParas.join('\\n')) {
          activeSessionAlias = null;
          sessionStep('From an earlier version', fr.deviceAlias, { branch: true });
          steps.push({ type: 'set', paras: [...parentParas] });
          currentParas = [...parentParas];
        }
      }

      const chunks = diffParagraphs(currentParas.join('\\n'), fr.paras.join('\\n'));
      let txSteps = [];
      const nextParas = [];
      const lineToBlock = (fr.blocks && fr.blocks.b) || [];
      const lineWordBase = (fr.blocks && fr.blocks.w) || [];
      let idx = 0;
      for (const ch of chunks) {
        if (ch.type === 'same') { nextParas.push(ch.text); idx++; }
        else if (ch.type === 'mod') {
          const { edits, addedText, removedText } = inlineChange(ch.before, ch.after);
          const blk = lineToBlock[idx] ?? idx;
          txSteps.push({ type: 'edit', kind: 'mod', index: idx, edits, deletedWords: countWords(removedText), _added: addedText, _before: ch.before, _tally: tallyFor(sess, blk) });
          nextParas.push(ch.after); idx++;
        } else if (ch.type === 'add') {
          const { edits, addedText } = inlineChange('', ch.text);
          const blk = lineToBlock[idx] ?? idx;
          txSteps.push({ type: 'edit', kind: 'add', index: idx, edits, deletedWords: 0, _added: addedText, _tally: tallyFor(sess, blk) });
          nextParas.push(ch.text); idx++;
        } else if (ch.type === 'del') {
          const { edits } = inlineChange(ch.text, '');
          txSteps.push({ type: 'edit', kind: 'del', index: idx, edits, deletedWords: countWords(ch.text) });
        }
      }

      let focusMeta = !isStart && sess && sess.fm
        ? resolveFocusMeta({ focus_mode: sess.fm, focus_category: sess.fc, focus_goal: sess.fg, focus_completed: sess.ok })
        : null;
      if (!isStart && fr.kind !== 'mid' && sess && sess.fm === 'kamikaze' && kamiOps.length > 0) {
        const kami = applyKamikazeReplay(txSteps, kamiOps, currentParas, lineToBlock);
        txSteps = kami.steps;
        if (focusMeta) focusMeta = { ...focusMeta, kamikazeDeletedWords: sess.kd || kami.kamikazeDeletedWords };
      }

      let pastedWords = 0;
      if (!isStart && Array.isArray(fr.pastedLines) && fr.pastedLines.length > 0) {
        const pasted = applyPasteReplay(txSteps, [], fr.pastedLines);
        txSteps = pasted.steps;
        pastedWords = (sess && sess.pd) || pasted.pastedWords;
        if (fr.sessionAlias && emittedPasteBannerForSession.has(fr.sessionAlias)) {
          for (const st of txSteps) {
            if (st.edits && st.edits.length) st.edits = st.edits.filter(e => e.type !== 'paste_banner');
          }
        } else if (fr.sessionAlias && txSteps.some(st => st.edits && st.edits.some(e => e.type === 'paste_banner'))) {
          emittedPasteBannerForSession.add(fr.sessionAlias);
        }
      } else if (!isStart && sess && sess.pd > 0 && !fr.pastedLines) {
        pastedWords = sess.pd;
      }

      const isMidContinuation = !isStart && fr.sessionAlias && fr.sessionAlias === activeSessionAlias;
      if (!isMidContinuation) {
        const label = formatReplaySnapshotLabel({
          kind: fr.kind,
          label: fr.label,
          session_num: sess && sess.n,
          isMerge,
          isLive: fr.kind === 'live',
          session_id: fr.sessionAlias,
        }, i + 1, isStart);
        sessionStep(label, fr.deviceAlias, { merge: isMerge, focus: focusMeta, pastedWords });
        activeSessionAlias = (!isStart && fr.kind === 'mid' && fr.sessionAlias) ? fr.sessionAlias : null;
      }

      const wpmTrace = unpackWpmTrace(sess && sess.w);
      if (wpmTrace.length) {
        const insRefs = [];
        const insKeys = [];
        const wordIdCache = new Map();
        for (const st of txSteps) {
          const hasRealIns = (st.edits || []).some(e => e.type === 'ins' && !e._transient);
          if (!hasRealIns) continue;
          let wordIds = wordIdCache.get(st.index);
          if (!wordIds) { wordIds = wordIndexArray(nextParas[st.index] || ''); wordIdCache.set(st.index, wordIds); }
          const finals = insCharFinalPositions(st._before || '', st.edits);
          const blk = lineToBlock[st.index] ?? st.index;
          const wBase = lineWordBase[st.index] ?? 0;
          let k = 0;
          for (const e of st.edits) {
            if (e.type !== 'ins' || e._transient) continue;
            insRefs.push(e);
            insKeys.push(blk + ':' + (wBase + (wordIds[finals[k++]] ?? 0)));
          }
        }
        const cadence = buildWpmCadence(wpmTrace, insKeys, insRefs.length);
        if (cadence) insRefs.forEach((e, k) => { e.delay = cadence[k]; });
      }

      for (const st of txSteps) steps.push(st);
      currentParas = nextParas;
    }

    return { steps, chapter, devices };
  }

  if (typeof globalThis !== 'undefined' && globalThis.__FLPTM_TEST_HOOK__) {
    globalThis.__FLPTM_TEST_HOOK__ = {
      decodeBase64ToBytes,
      decodeFlptm,
      sha256Pure,
      sha256Hex,
      verifyFlptmPayload,
      buildFlptmReplaySteps,
      collectInstantPasteBatch,
      applyPasteBatchToParas,
    };
  }

  if (typeof customElements === 'undefined' || typeof HTMLElement === 'undefined') {
    return;
  }

  // ── Shadow DOM Web Component ──────────────────────────────────────────────
  const SHADOW_CSS = `
    :host {
      display: flex;
      flex: 1;
      min-height: 0;
      width: 100%;
      --bg-deep: #0d1016;
      --bg-surface: #141822;
      --border-subtle: #232838;
      --text-primary: #e7e1d4;
      --text-secondary: #9ba3b4;
      --text-tertiary: #687083;
      --accent-amber: #d9973f;
      --accent-blue: #4ea1d3;
      --accent-purple: #8a6fd0;
      --font-serif: Georgia, "Palatino Linotype", "Book Antiqua", 'NotoOldHungarian', 'Noto Sans Old Hungarian', 'Segoe UI Historic', serif;
      --font-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      --font-runes: 'NotoOldHungarian', 'Noto Sans Old Hungarian', 'Segoe UI Historic', serif;
      color: var(--text-primary);
    }
    * {
      scrollbar-width: thin;
      scrollbar-color: var(--border-subtle) transparent;
    }
    ::-webkit-scrollbar {
      width: 6px;
      height: 6px;
    }
    ::-webkit-scrollbar-track {
      background: transparent;
    }
    ::-webkit-scrollbar-corner {
      background: transparent;
    }
    ::-webkit-scrollbar-thumb {
      background: var(--border-subtle);
      border-radius: 3px;
    }
    ::-webkit-scrollbar-thumb:hover {
      background: #353b50;
    }
    .root {
      flex: 1;
      min-height: 0;
      display: flex;
      gap: 20px;
      padding: 24px;
      background: var(--bg-deep);
      transition: background 0.55s ease;
      overflow: hidden;
    }
    .stage {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 14px;
      min-height: 0;
    }
    .header {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .title {
      font-family: var(--font-serif);
      font-size: 18px;
      color: var(--text-primary);
    }
    .chapter-select {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      color: var(--text-primary);
      border-radius: 4px;
      padding: 5px 10px;
      font-family: var(--font-mono);
      font-size: 11px;
      cursor: pointer;
    }
    .pill {
      font-size: 11px;
      font-family: var(--font-mono);
      padding: 4px 8px;
      border-radius: 4px;
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .spacer { flex: 1; }
    .sess-pill {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      color: var(--text-secondary);
    }
    .dev-dot {
      width: 8px;
      height: 8px;
      border-radius: 2px;
      display: inline-block;
      flex-shrink: 0;
    }
    .paper {
      flex: 1;
      min-height: 320px;
      overflow-y: auto;
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 4px;
      padding: 24px 30px;
      font-family: var(--font-serif);
      font-size: 16px;
      line-height: 1.8;
      color: var(--text-primary);
      position: relative;
      white-space: pre-wrap;
      transition: background 0.55s ease, border-color 0.25s ease, box-shadow 0.25s ease;
    }
    .focus-bar {
      position: sticky;
      top: -24px;
      margin: -24px -30px 20px -30px;
      height: 2px;
      opacity: 0.7;
      pointer-events: none;
    }
    .banner {
      position: sticky;
      top: 0;
      float: right;
      margin-bottom: 8px;
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 6px 12px;
      border-radius: 4px;
      z-index: 5;
      display: inline-flex;
      align-items: center;
      gap: 6px;
      animation: fadeIn 0.2s ease;
    }
    .para {
      position: relative;
      margin: 0 0 12px 0;
      padding-right: 28px;
      min-height: 1.4em;
    }
    .empty-dot { opacity: 0.3; }
    .caret {
      display: inline-block;
      width: 2px;
      height: 1.15em;
      background: var(--accent-amber);
      vertical-align: -2px;
      margin: 0 1px;
    }
    .caret.blink { animation: blink 1s steps(1) infinite; }
    .runes {
      position: absolute;
      right: 0;
      top: 50%;
      transform: translateY(-50%);
      display: inline-flex;
      gap: 4px;
      font-family: var(--font-runes);
      font-synthesis: none;
      font-size: 13px;
      line-height: 1;
      user-select: none;
    }
    .fr-old {
      background: rgba(217, 151, 63, 0.25);
      color: #f6d58f;
      border-radius: 2px;
      padding: 0 2px;
      box-shadow: 0 0 0 1px rgba(217, 151, 63, 0.5), 0 0 12px rgba(217, 151, 63, 0.3);
    }
    .fr-new {
      background: rgba(78, 161, 211, 0.22);
      color: #b7e4ff;
      border-radius: 2px;
      padding: 0 2px;
      box-shadow: 0 0 0 1px rgba(78, 161, 211, 0.55), 0 0 12px rgba(78, 161, 211, 0.3);
    }
    .sidebar {
      width: 300px;
      flex-shrink: 0;
      display: flex;
      flex-direction: column;
      gap: 16px;
      overflow-y: auto;
    }
    .card {
      background: var(--bg-surface);
      border: 1px solid var(--border-subtle);
      border-radius: 4px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .sec-label {
      font-size: 10px;
      font-family: var(--font-mono);
      letter-spacing: 0.1em;
      text-transform: uppercase;
      color: var(--text-tertiary);
    }
    .stats-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
    }
    .stat-val {
      font-family: var(--font-mono);
      font-size: 14px;
      color: var(--accent-amber);
    }
    .stat-lbl {
      font-family: var(--font-mono);
      font-size: 9px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--text-tertiary);
      margin-top: 2px;
    }
    .focus-card {
      padding: 8px 10px;
      border-radius: 4px;
      font-family: var(--font-mono);
      font-size: 11px;
    }
    .btn {
      width: 100%;
      padding: 9px 12px;
      border-radius: 4px;
      font-family: var(--font-mono);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.04em;
      cursor: pointer;
    }
    .btn-primary {
      background: var(--accent-amber);
      color: #1a1508;
      border: none;
    }
    .btn-secondary {
      background: transparent;
      border: 1px solid var(--border-subtle);
      color: var(--text-secondary);
    }
    .btn-secondary:hover { border-color: var(--accent-amber); color: var(--text-primary); }
    .row-between {
      display: flex;
      justify-content: space-between;
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--text-secondary);
      margin-bottom: 6px;
    }
    .range { width: 100%; cursor: pointer; accent-color: var(--accent-amber); }
    .timeline {
      height: 6px;
      background: #1b2030;
      border-radius: 3px;
      position: relative;
      overflow: hidden;
      cursor: pointer;
    }
    .timeline-fill {
      position: absolute;
      top: 0;
      left: 0;
      bottom: 0;
      background: var(--accent-amber);
      transition: width 0.1s linear;
    }
    .timeline-mark {
      position: absolute;
      top: 0;
      bottom: 0;
    }
    .legend {
      display: flex;
      flex-wrap: wrap;
      gap: 6px 10px;
      font-size: 9px;
      font-family: var(--font-mono);
      color: var(--text-tertiary);
    }
    .legend-item { display: inline-flex; align-items: center; gap: 4px; }
    .legend-dot { width: 6px; height: 6px; border-radius: 1px; display: inline-block; }
    .meta-note {
      font-size: 10px;
      font-family: var(--font-mono);
      color: var(--text-tertiary);
    }
    .seals-box {
      margin-top: 8px;
      padding-top: 8px;
      border-top: 1px solid var(--border-subtle);
    }
    .seals-summary {
      cursor: pointer;
      font-family: var(--font-mono);
      font-size: 10px;
      color: var(--accent-amber);
      letter-spacing: 0.04em;
      list-style: none;
    }
    .seals-summary::-webkit-details-marker { display: none; }
    .seals-head-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin: 6px 0;
      font-family: var(--font-mono);
      font-size: 9px;
    }
    .seals-head-row a { color: var(--text-tertiary); text-decoration: underline; }
    .seals-list {
      display: flex;
      flex-direction: column;
      gap: 6px;
      max-height: 220px;
      overflow-y: auto;
    }
    .seal-item {
      padding: 6px 8px;
      background: var(--bg-deep);
      border: 1px solid var(--border-subtle);
      border-radius: 3px;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .seal-meta {
      display: flex;
      justify-content: space-between;
      font-family: var(--font-mono);
      font-size: 9px;
      color: var(--text-tertiary);
    }
    .seal-hash {
      font-family: var(--font-mono);
      font-size: 9.5px;
      line-height: 1.35;
      color: var(--text-primary);
      word-break: break-all;
      user-select: all;
    }
    .seal-copy-btn {
      align-self: flex-end;
      background: none;
      border: 1px solid var(--border-subtle);
      border-radius: 3px;
      padding: 1px 6px;
      font-family: var(--font-mono);
      font-size: 9px;
      color: var(--accent-amber);
      cursor: pointer;
    }
    .error-box {
      padding: 24px;
      margin: 24px;
      background: rgba(196, 84, 74, 0.14);
      border: 1px solid rgba(196, 84, 74, 0.45);
      border-radius: 6px;
      color: #f08a80;
      font-family: var(--font-mono);
      font-size: 12px;
    }
    .particle-layer {
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 9999;
      overflow: hidden;
    }
    .particle {
      position: fixed;
      font-weight: bold;
      font-size: 24px;
      pointer-events: none;
      text-shadow: 0 0 8px rgba(255, 0, 0, 0.8);
    }
    @keyframes blink { 50% { opacity: 0; } }
    @keyframes fadeIn { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); } }
    @media (max-width: 860px) {
      .root { flex-direction: column; overflow: auto; }
      .sidebar { width: 100%; }
      .paper { min-height: 45vh; }
    }
  `;

  function deviceColor(id) {
    let h = 0;
    for (let i = 0; i < (id || '').length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
    return 'hsl(' + h + ', 55%, 62%)';
  }

  function fmtDuration(ms) {
    const s = Math.round((ms || 0) / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    if (h > 0) return h + 'h ' + m + 'm';
    if (m > 0) return m + 'm ' + (s % 60) + 's';
    return s + 's';
  }

  function fmtDate(iso) {
    if (!iso) return '';
    try {
      return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    } catch { return ''; }
  }

  class FlptmPlayerElement extends HTMLElement {
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this._rawBytes = null;
      this._payload = null;
      this._verification = null;
      this._chapterIdx = 0;
      this._simSteps = [];
      this._isPlaying = false;
      this._speed = 3;
      this._simParas = [];
      this._stepIdx = 0;
      this._charIdx = 0;
      this._simDeleted = 0;
      this._hudSess = '1';
      this._hudDevice = null;
      this._hudDeviceInfo = null;
      this._hudFocus = null;
      this._eventText = '';
      this._eventStep = null;
      this._caretPara = null;
      this._caretOffset = 0;
      this._glowState = null;
      this._kamikazeFlash = false;
      this._pasteFlash = false;
      this._timer = null;
      this._kamiTimer = null;
      this._pasteTimer = null;
      this._particles = [];
      this._rafId = null;
      this._lastRaf = 0;
      this._els = null;
      this._paraEls = [];
      this._paraWordCounts = [];
      this._totalWords = 0;
      this._tallies = {};
      this._talliesStep = -1;
      this._renderedCaretPara = null;
      this._onKeyDown = (e) => this._handleKey(e);
    }

    connectedCallback() {
      window.addEventListener('keydown', this._onKeyDown);
      this._boot();
    }

    disconnectedCallback() {
      window.removeEventListener('keydown', this._onKeyDown);
      this._clearTimers();
      this._clearParticles();
    }

    _clearTimers() {
      if (this._timer) { clearTimeout(this._timer); this._timer = null; }
      if (this._kamiTimer) { clearTimeout(this._kamiTimer); this._kamiTimer = null; }
      if (this._pasteTimer) { clearTimeout(this._pasteTimer); this._pasteTimer = null; }
    }

    _handleKey(e) {
      const target = e.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
      if (e.code === 'Space') {
        e.preventDefault();
        this._togglePlay();
      } else if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        this._restart();
      }
    }

    async _boot() {
      try {
        const pid = this.getAttribute('payload-id') || 'flptm-payload';
        const el = document.getElementById(pid);
        if (!el) throw new Error('Embedded .flptm payload element not found');
        this._rawBytes = decodeBase64ToBytes(el.textContent || '');
        this._payload = await decodeFlptm(this._rawBytes);
        if (this._payload.mode === 'verifiable' || this._payload.mode === 'censored_verifiable') {
          this._verification = await verifyFlptmPayload(this._payload);
        }
        this._loadChapter(0);
      } catch (err) {
        this.shadowRoot.innerHTML = '<style>' + SHADOW_CSS + '</style><div class="error-box">' + escHtml(err && err.message ? err.message : String(err)) + '</div>';
      }
    }

    _loadChapter(idx) {
      this._clearTimers();
      this._clearParticles();
      this._chapterIdx = idx;
      const compiled = buildFlptmReplaySteps(this._payload, idx);
      this._simSteps = compiled.steps || [];
      this._simParas = [];
      this._stepIdx = 0;
      this._charIdx = 0;
      this._simDeleted = 0;
      this._hudSess = '1';
      this._hudDevice = null;
      this._hudDeviceInfo = null;
      this._hudFocus = null;
      this._eventText = '';
      this._eventStep = null;
      this._caretPara = null;
      this._caretOffset = 0;
      this._glowState = null;
      this._kamikazeFlash = false;
      this._pasteFlash = false;
      this._isPlaying = false;
      this._tallies = {};
      this._talliesStep = -1;
      this._renderedCaretPara = null;
      this._renderShell();
      this._updateView();
      this._timer = setTimeout(() => {
        this._isPlaying = true;
        this._updateControls();
        this._tick();
      }, 180);
    }

    _togglePlay() {
      if (!this._simSteps.length) return;
      if (this._stepIdx >= this._simSteps.length) {
        this._restart();
        return;
      }
      this._isPlaying = !this._isPlaying;
      if (!this._isPlaying) {
        if (this._timer) { clearTimeout(this._timer); this._timer = null; }
        this._kamikazeFlash = false;
        this._pasteFlash = false;
      } else {
        this._tick();
      }
      this._updateHud();
      if (this._paraEls.length !== this._simParas.length) {
        this._syncAllParas();
      } else if (this._els && this._els.prose) {
        const c = this._els.prose.querySelector('.caret');
        if (c && c.classList) c.classList.toggle('blink', !this._isPlaying);
      }
    }

    _restart() {
      this._clearTimers();
      this._clearParticles();
      this._isPlaying = false;
      this._simParas = [];
      this._stepIdx = 0;
      this._charIdx = 0;
      this._simDeleted = 0;
      this._hudSess = '1';
      this._hudDevice = null;
      this._hudDeviceInfo = null;
      this._hudFocus = null;
      this._eventText = '';
      this._eventStep = null;
      this._caretPara = null;
      this._caretOffset = 0;
      this._glowState = null;
      this._kamikazeFlash = false;
      this._pasteFlash = false;
      this._tallies = {};
      this._talliesStep = -1;
      this._renderedCaretPara = null;
      this._updateView();
      this._timer = setTimeout(() => {
        this._isPlaying = true;
        this._updateControls();
        this._tick();
      }, 100);
    }

    _scrubTo(percent) {
      if (!this._simSteps.length) return;
      if (this._timer) { clearTimeout(this._timer); this._timer = null; }
      const targetIdx = Math.floor((Math.max(0, Math.min(100, percent)) / 100) * this._simSteps.length);
      this._stepIdx = targetIdx;
      this._charIdx = 0;

      let nextParas = [];
      let deletedWords = 0;
      let lastSess = '1';
      let lastDev = null;
      let lastDevInfo = null;
      let lastFocus = null;
      const stopIdx = (this._simSteps[targetIdx] && this._simSteps[targetIdx].type === 'session') ? targetIdx + 1 : targetIdx;
      for (let i = 0; i < stopIdx && i < this._simSteps.length; i++) {
        const st = this._simSteps[i];
        if (st.type === 'session') {
          lastSess = st.label;
          lastDev = st.deviceId || null;
          lastDevInfo = st.device || null;
          lastFocus = st.focus || null;
        } else if (st.type === 'set' || st.type === 'find_replace_glow') {
          nextParas = [...st.paras];
        } else if (st.type === 'edit') {
          if (st.kind === 'add') nextParas.splice(st.index, 0, applyEdits('', st.edits));
          else if (st.kind === 'mod') { nextParas[st.index] = applyEdits(nextParas[st.index] || '', st.edits); deletedWords += st.deletedWords || 0; }
          else if (st.kind === 'del') { nextParas.splice(st.index, 1); deletedWords += st.deletedWords || 0; }
        }
      }
      this._simParas = nextParas;
      this._simDeleted = deletedWords;
      this._hudSess = String(lastSess);
      this._hudDevice = lastDev;
      this._hudDeviceInfo = lastDevInfo;
      this._hudFocus = lastFocus;
      this._eventText = '';
      this._eventStep = null;
      this._caretPara = null;
      this._glowState = null;
      this._kamikazeFlash = false;
      this._pasteFlash = false;
      this._tallies = {};
      this._talliesStep = -1;
      this._renderedCaretPara = null;
      this._clearParticles();
      this._updateView();
      if (this._isPlaying) this._tick();
    }

    _triggerKamikazeFlash() {
      this._kamikazeFlash = true;
      if (this._kamiTimer) clearTimeout(this._kamiTimer);
      this._kamiTimer = setTimeout(() => {
        this._kamikazeFlash = false;
        this._kamiTimer = null;
        this._updatePaperStyle();
      }, 520);
      this._updatePaperStyle();
    }

    _triggerPasteFlash() {
      this._pasteFlash = true;
      if (this._pasteTimer) clearTimeout(this._pasteTimer);
      this._pasteTimer = setTimeout(() => {
        this._pasteFlash = false;
        this._pasteTimer = null;
        this._updatePaperStyle();
      }, 480);
      this._updatePaperStyle();
    }

    _spawnExplosion(x, y, text) {
      if (!text) return;
      for (const char of String(text)) {
        const angle = Math.random() * Math.PI * 2;
        const velocity = 50 + Math.random() * 150;
        this._particles.push({
          char,
          x,
          y,
          vx: Math.cos(angle) * velocity,
          vy: Math.sin(angle) * velocity - 100,
          rotation: Math.random() * 360,
          color: PARTICLE_COLORS[Math.floor(Math.random() * PARTICLE_COLORS.length)],
          life: 1.0,
        });
      }
      if (this._particles.length > 120) this._particles = this._particles.slice(-120);
      if (!this._rafId) {
        this._lastRaf = performance.now();
        const step = (now) => {
          const dt = Math.min(0.05, Math.max(0, (now - this._lastRaf) / 1000));
          this._lastRaf = now;
          this._particles = this._particles
            .map(p => ({ ...p, x: p.x + p.vx * dt, y: p.y + p.vy * dt, vy: p.vy + 400 * dt, rotation: p.rotation + 200 * dt, life: p.life - dt * 1.5 }))
            .filter(p => p.life > 0);
          this._renderParticles();
          if (this._particles.length) this._rafId = requestAnimationFrame(step);
          else this._rafId = null;
        };
        this._rafId = requestAnimationFrame(step);
      }
    }

    _clearParticles() {
      if (this._rafId) { cancelAnimationFrame(this._rafId); this._rafId = null; }
      this._particles = [];
      this._renderParticles();
    }

    _renderParticles() {
      const layer = this.shadowRoot && this.shadowRoot.querySelector('.particle-layer');
      if (!layer) return;
      if (!this._particles.length) { layer.innerHTML = ''; return; }
      layer.innerHTML = this._particles.map(p => (
        '<div class="particle" style="left:' + p.x.toFixed(1) + 'px;top:' + p.y.toFixed(1) +
        'px;transform:translate(-50%,-50%) rotate(' + p.rotation.toFixed(1) + 'deg) scale(' + p.life.toFixed(2) +
        ');color:' + p.color + ';opacity:' + p.life.toFixed(2) + '">' + escHtml(p.char) + '</div>'
      )).join('');
    }

    _tick() {
      if (!this._isPlaying || !this._simSteps.length) return;
      if (this._stepIdx >= this._simSteps.length) {
        this._isPlaying = false;
        this._kamikazeFlash = false;
        this._pasteFlash = false;
        this._updateView();
        return;
      }

      const step = this._simSteps[this._stepIdx];
      if (step.type === 'session') {
        const f = step.focus;
        const focusBanner = f
          ? (step.label + ' · ' + f.modeLabel + ' (' + f.categoryLabel + ')' + (f.goal ? (' · ' + f.goal + 'w') : '') + (f.completed ? ' ✓' : ''))
          : null;
        this._eventText = (step.restore || step.findReplace)
          ? [step.label, step.notice].filter(Boolean).join(' · ')
          : focusBanner
            ? ((step.device && (step.deviceChanged || step.branch || step.merge)) ? (step.device.name + ' · ' + focusBanner) : focusBanner)
            : (step.device && (step.deviceChanged || step.branch || step.merge))
              ? (step.device.name + ' · ' + step.label)
              : step.label;
        this._eventStep = step;
        this._hudSess = step.label;
        this._hudDevice = step.deviceId || null;
        this._hudDeviceInfo = step.device || null;
        this._hudFocus = f || null;
        this._caretPara = null;
        this._glowState = null;
        this._updateView();
        const waitMs = step.findReplace
          ? Math.max(180, 350 / this._speed)
          : (step.restore ? 2500 : f ? 1250 : 1000) / this._speed;
        this._timer = setTimeout(() => {
          if (!step.findReplace) { this._eventText = ''; this._eventStep = null; }
          this._stepIdx++;
          this._charIdx = 0;
          this._tick();
        }, waitMs);
        return;
      }

      if (step.type === 'find_replace_glow') {
        this._simParas = [...step.paras];
        this._caretPara = null;
        this._glowState = { phase: step.phase, highlights: step.highlights };
        if (step.banner) { this._eventText = step.banner; this._eventStep = { findReplace: true, meta: step.meta }; }
        this._updateView();
        const holdMs = step.phase === 'before' ? Math.max(250, 900 / this._speed) : Math.max(300, 1150 / this._speed);
        this._timer = setTimeout(() => {
          if (step.phase === 'after') { this._glowState = null; this._eventText = ''; this._eventStep = null; }
          this._stepIdx++;
          this._charIdx = 0;
          this._tick();
        }, holdMs);
        return;
      }

      if (step.type === 'set') {
        this._simParas = [...step.paras];
        this._caretPara = null;
        this._glowState = null;
        this._stepIdx++;
        this._charIdx = 0;
        this._updateView();
        this._timer = setTimeout(() => this._tick(), 0);
        return;
      }

      const edits = step.edits || [];
      const k = this._charIdx;
      if (k >= edits.length) {
        this._timer = setTimeout(() => {
          if (step.kind === 'add' && edits.length === 0) this._simParas.splice(step.index, 0, '');
          else if (step.kind === 'del') this._simParas.splice(step.index, 1);
          if (step.deletedWords) this._simDeleted += step.deletedWords;
          if (this._eventStep && (this._eventStep.kamikazeBanner || this._eventStep.pasteBanner)) {
            this._eventText = '';
            this._eventStep = null;
          }
          this._caretPara = null;
          this._stepIdx++;
          this._charIdx = 0;
          this._updateView();
          this._tick();
        }, 60 / this._speed);
        return;
      }

      const e = edits[k];
      const isFirstMutatingEdit = !edits.slice(0, k).some(
        x => x.type === 'ins' || x.type === 'del' || x.type === 'paste_ins' || x.type === 'kamikaze_del'
      );

      if (e.type === 'paste_banner') {
        const delay = Math.max(320, (e.delay ?? 750) / this._speed);
        this._triggerPasteFlash();
        this._eventText = 'Pasted · ' + (e.wordCount || 0) + ' words';
        this._eventStep = { pasteBanner: true };
        this._updateHud();
        this._timer = setTimeout(() => {
          this._charIdx++;
          this._tick();
        }, delay);
        return;
      }

      if (e.type === 'paste_ins') {
        const batch = collectInstantPasteBatch(this._simSteps, this._stepIdx, k);
        if (batch) {
          this._timer = setTimeout(() => {
            this._triggerPasteFlash();
            const applied = applyPasteBatchToParas(this._simParas, batch.steps);
            this._simParas = applied.nextParas;
            this._caretPara = applied.caretPara;
            this._caretOffset = applied.caretOffset;
            if (this._eventStep && this._eventStep.pasteBanner) {
              this._eventText = '';
              this._eventStep = null;
            }
            this._stepIdx = batch.endIndex;
            this._charIdx = 0;
            this._updateView();
            this._tick();
          }, 16);
          return;
        }
        const delay = Math.max(6, (e.delay ?? 30) / this._speed);
        this._timer = setTimeout(() => {
          this._triggerPasteFlash();
          let cur;
          let addedNewPara = false;
          if (step.kind === 'add' && isFirstMutatingEdit) { this._simParas.splice(step.index, 0, ''); cur = ''; addedNewPara = true; }
          else if (step.kind === 'add' && this._simParas[step.index] === undefined) { this._simParas.splice(step.index, 0, ''); cur = ''; addedNewPara = true; }
          else cur = this._simParas[step.index] || '';
          this._simParas[step.index] = cur.slice(0, e.pos) + e.text + cur.slice(e.pos);
          this._caretPara = step.index;
          this._caretOffset = e.pos + (e.text || '').length;
          this._charIdx++;
          this._updateCharPara(step.index, addedNewPara);
          this._tick();
        }, delay);
        return;
      }

      if (e.type === 'kamikaze_warn') {
        const delay = Math.max(80, (e.delay ?? 420) / this._speed);
        const nextEdit = edits[k + 1];
        let movedCaret = false;
        if (nextEdit && nextEdit.type === 'kamikaze_del') {
          this._caretPara = step.index;
          this._caretOffset = nextEdit.pos + nextEdit.length;
          movedCaret = true;
        }
        this._triggerKamikazeFlash();
        this._eventText = 'Kamikaze · deleting idle words';
        this._eventStep = { focus: { category: 'punishing' }, kamikazeBanner: true };
        this._updateHud();
        if (movedCaret) this._updateCharPara(step.index, false);
        this._timer = setTimeout(() => {
          this._charIdx++;
          this._tick();
        }, delay);
        return;
      }

      if (e.type === 'kamikaze_del') {
        const delay = Math.max(30, (e.delay ?? 320) / this._speed);
        this._timer = setTimeout(() => {
          let x = window.innerWidth / 2;
          let y = window.innerHeight / 2;
          const caretEl = (this._els && this._els.prose ? this._els.prose : this.shadowRoot).querySelector('.caret');
          const cr = caretEl && caretEl.getBoundingClientRect ? caretEl.getBoundingClientRect() : null;
          if (cr && (cr.width > 0 || cr.height > 0)) {
            x = cr.left;
            y = cr.top + cr.height * 0.4;
          } else {
            const paper = this._els && this._els.paper ? this._els.paper : this.shadowRoot.querySelector('.paper');
            const pr = paper && paper.getBoundingClientRect ? paper.getBoundingClientRect() : null;
            if (pr) { x = pr.left + Math.min(pr.width * 0.5, 220); y = pr.top + 40; }
          }
          this._spawnExplosion(x, y, e.word);
          this._triggerKamikazeFlash();
          const cur = this._simParas[step.index] || '';
          this._simParas[step.index] = cur.slice(0, e.pos) + cur.slice(e.pos + e.length);
          this._caretPara = step.index;
          this._caretOffset = e.pos;
          this._charIdx++;
          this._updateCharPara(step.index, false);
          this._tick();
        }, delay);
        return;
      }

      const base = e.delay != null ? e.delay : (e.type === 'ins' ? 42 : 22);
      const delay = Math.max(1, base / this._speed);
      this._timer = setTimeout(() => {
        let cur;
        let addedNewPara = false;
        if (step.kind === 'add' && isFirstMutatingEdit) { this._simParas.splice(step.index, 0, ''); cur = ''; addedNewPara = true; }
        else if (step.kind === 'add' && this._simParas[step.index] === undefined) { this._simParas.splice(step.index, 0, ''); cur = ''; addedNewPara = true; }
        else cur = this._simParas[step.index] || '';
        if (e.type === 'ins') this._simParas[step.index] = cur.slice(0, e.pos) + e.ch + cur.slice(e.pos);
        else this._simParas[step.index] = cur.slice(0, e.pos) + cur.slice(e.pos + 1);
        this._caretPara = step.index;
        this._caretOffset = e.type === 'ins' ? e.pos + 1 : e.pos;
        this._charIdx++;
        this._updateCharPara(step.index, addedNewPara);
        this._tick();
      }, delay);
    }

    _trustPillInfo() {
      if (this._payload && this._payload.mode === 'censored_verifiable') {
        const v = this._verification;
        if (v && v.ok) {
          const rec = v.anchoredReceipts > 0 ? (' · ' + v.anchoredReceipts + ' TSA') : '';
          return {
            text: '◈ Censored · ✓ ' + v.verifiedSessions + ' sealed' + rec,
            style: 'background:rgba(63,160,147,0.14);border:1px solid rgba(217,151,63,0.48);color:#78d4c6;',
          };
        }
        return {
          text: '✗ Chain Verification Failed',
          style: 'background:rgba(196,84,74,0.16);border:1px solid rgba(196,84,74,0.48);color:#f08a80;',
        };
      }
      if (this._payload && this._payload.redacted) {
        return {
          text: '◈ Censored Runes',
          style: 'background:rgba(217,151,63,0.14);border:1px solid rgba(217,151,63,0.4);color:#ebc078;',
        };
      }
      if (this._payload && this._payload.mode === 'verifiable') {
        const v = this._verification;
        if (v && v.ok) {
          const rec = v.anchoredReceipts > 0 ? (' · ' + v.anchoredReceipts + ' TSA') : '';
          return {
            text: '✓ Verified · ' + v.verifiedSessions + ' sessions' + rec,
            style: 'background:rgba(63,160,147,0.15);border:1px solid rgba(63,160,147,0.45);color:#78d4c6;',
          };
        }
        return {
          text: '✗ Chain Verification Failed',
          style: 'background:rgba(196,84,74,0.16);border:1px solid rgba(196,84,74,0.48);color:#f08a80;',
        };
      }
      return {
        text: 'FLPTM v1 · Replay',
        style: 'background:var(--bg-surface);border:1px solid var(--border-subtle);color:var(--text-tertiary);',
      };
    }

    _renderShell() {
      const p = this._payload || {};
      const book = p.book || {};
      const totals = book.totals || {};
      const chapters = p.chapters || [];
      const activeCh = chapters[this._chapterIdx] || null;
      const titleText = (book.title || 'FleshNote') + (chapters.length === 1 && activeCh && activeCh.title ? (' — ' + activeCh.title) : '');
      const pill = this._trustPillInfo();

      const chapterOptions = chapters.length > 1
        ? '<select class="chapter-select" aria-label="Chapter">' + chapters.map((ch, idx) => (
            '<option value="' + idx + '"' + (idx === this._chapterIdx ? ' selected' : '') + '>' +
            escHtml((ch.title || ('Chapter ' + (idx + 1))) + ' (' + ((ch.sessions && ch.sessions.length) || 0) + ')') +
            '</option>'
          )).join('') + '</select>'
        : '';

      const marks = this._simSteps
        .map((st, index) => ({ st, index }))
        .filter(({ st }) => st.type === 'session' && (st.deviceChanged || st.branch || st.merge || st.restore || st.findReplace || st.focus || st.pastedWords > 0))
        .map(({ st, index }) => {
          const color = st.restore
            ? '#d9973f'
            : st.findReplace
              ? '#4ea1d3'
              : st.merge
                ? '#8a6fd0'
                : st.focus
                  ? st.focus.theme.tick
                  : st.pastedWords > 0
                    ? '#4ea1d3'
                    : deviceColor(st.deviceId);
          const desc = [
            st.device && st.device.name,
            st.label,
            st.notice,
            st.focus ? (st.focus.modeLabel + ' (' + st.focus.categoryLabel + ')') : null,
            st.pastedWords > 0 ? ('Pasted · ' + st.pastedWords + ' words') : null,
          ].filter(Boolean).join(' · ');
          return {
            percent: (index / Math.max(1, this._simSteps.length)) * 100,
            isFocus: !!st.focus,
            color,
            title: desc,
          };
        });
      const hasFocusMarks = marks.some(m => m.isFocus);
      const marksHtml = marks.map(m => (
        '<span class="timeline-mark" title="' + escHtml(m.title) + '" style="left:' + m.percent.toFixed(2) +
        '%;width:' + (m.isFocus ? 3 : 2) + 'px;background:' + m.color + ';"></span>'
      )).join('');

      const verifyErrorHtml = this._verification && this._verification.issues && this._verification.issues.length
        ? '<div class="meta-note" style="color:#f08a80;line-height:1.4;">' + escHtml(this._verification.issues[0]) + '</div>'
        : '';

      const chSeals = (() => {
        if (!activeCh) return [];
        const sessMap = {};
        (activeCh.sessions || []).forEach((s, idx) => { if (s && s.id) sessMap[s.id] = idx + 1; });
        const recs = activeCh.proof && Array.isArray(activeCh.proof.receipts) ? activeCh.proof.receipts : [];
        if (recs.length > 0) {
          return recs.filter(r => r && r.hash).map((r, i) => ({
            label: sessMap[r.s] ? ('#' + sessMap[r.s]) : (r.s || ('#' + (i + 1))),
            hash: String(r.hash),
            status: r.status || 'pending',
            time: r.server_time || r.client_time || '',
          }));
        }
        return (activeCh.sessions || []).map((s, idx) => ({ s, idx })).filter(x => x.s && x.s.h).map(x => ({
          label: '#' + (x.idx + 1),
          hash: String(x.s.h),
          status: 'local',
          time: x.s.t1 || x.s.t0 || '',
        }));
      })();

      const sealsHtml = chSeals.length
        ? '<details class="seals-box">' +
            '<summary class="seals-summary">TSA Seals (SHA-256) · ' + chSeals.length + '</summary>' +
            '<div class="seals-head-row">' +
              '<span class="meta-note">Verify at fleshnote.org</span>' +
              '<button type="button" class="seal-copy-btn" data-act="copy-all-seals">Copy all</button>' +
            '</div>' +
            '<div class="seals-list">' +
              chSeals.map((seal, idx) => (
                '<div class="seal-item">' +
                  '<div class="seal-meta"><span>' + escHtml(seal.label + ' · ' + seal.status) + '</span><span>' + escHtml(seal.time ? fmtDate(seal.time) : '') + '</span></div>' +
                  '<div class="seal-hash">' + escHtml(seal.hash) + '</div>' +
                  '<button type="button" class="seal-copy-btn" data-seal-idx="' + idx + '">Copy SHA-256</button>' +
                '</div>'
              )).join('') +
            '</div>' +
          '</details>'
        : '';

      this.shadowRoot.innerHTML = (
        '<style>' + SHADOW_CSS + '</style>' +
        '<div class="root">' +
          '<div class="stage">' +
            '<div class="header">' +
              '<div class="title">' + escHtml(titleText) + '</div>' +
              chapterOptions +
              '<span class="pill" style="' + pill.style + '">' + escHtml(pill.text) + '</span>' +
              '<span class="spacer"></span>' +
              '<span class="pill focus-pill" style="display:none;"></span>' +
              '<span class="pill sess-pill"><span class="dev-dot" style="display:none;"></span><span class="dev-name"></span><span class="sess-label">1</span></span>' +
            '</div>' +
            '<div class="paper">' +
              '<div class="focus-bar" style="display:none;"></div>' +
              '<div class="banner" style="display:none;"></div>' +
              '<div class="prose"></div>' +
            '</div>' +
          '</div>' +
          '<div class="sidebar">' +
            '<div class="card">' +
              '<div class="sec-label">Live Stats</div>' +
              '<div class="stats-grid">' +
                '<div><div class="stat-val" data-stat="written">0</div><div class="stat-lbl">words written</div></div>' +
                '<div><div class="stat-val" data-stat="deleted">0</div><div class="stat-lbl">words deleted</div></div>' +
              '</div>' +
              '<div class="focus-card" style="display:none;"></div>' +
            '</div>' +
            '<div class="card">' +
              '<div class="sec-label">Playback Controls</div>' +
              '<button type="button" class="btn btn-primary" data-act="play">▶ Play</button>' +
              '<button type="button" class="btn btn-secondary" data-act="restart">Restart</button>' +
              '<div>' +
                '<div class="row-between"><span>Speed</span><span style="color:var(--accent-amber);" data-val="speed">' + this._speed + 'x</span></div>' +
                '<input type="range" class="range" min="1" max="100" value="' + this._speed + '" data-act="speed" />' +
              '</div>' +
              '<div>' +
                '<div class="row-between"><span>Timeline</span><span data-val="pct">0%</span></div>' +
                '<div class="timeline" data-act="scrub">' +
                  '<div class="timeline-fill" style="width:0%;"></div>' +
                  marksHtml +
                '</div>' +
                (hasFocusMarks
                  ? '<div class="legend" style="margin-top:8px;">' +
                      '<span class="legend-item"><span class="legend-dot" style="background:' + FOCUS_THEMES.rewarding.tick + '"></span>Rewarding</span>' +
                      '<span class="legend-item"><span class="legend-dot" style="background:' + FOCUS_THEMES.punishing.tick + '"></span>Punishing</span>' +
                      '<span class="legend-item"><span class="legend-dot" style="background:' + FOCUS_THEMES.neutral.tick + '"></span>Standard Focus</span>' +
                    '</div>'
                  : '') +
              '</div>' +
            '</div>' +
            '<div class="card">' +
              '<div class="sec-label">Replay Summary</div>' +
              '<div class="stats-grid">' +
                '<div><div class="stat-val">' + escHtml(String(totals.sessions ?? 0)) + '</div><div class="stat-lbl">sessions</div></div>' +
                '<div><div class="stat-val">' + escHtml(fmtDuration(totals.time_ms)) + '</div><div class="stat-lbl">time writing</div></div>' +
                '<div><div class="stat-val">' + escHtml(Number(totals.words_final || 0).toLocaleString()) + '</div><div class="stat-lbl">words kept</div></div>' +
                '<div><div class="stat-val">' + escHtml(Number(totals.deleted_words || 0).toLocaleString()) + '</div><div class="stat-lbl">words deleted</div></div>' +
              '</div>' +
              (p.created_at ? '<div class="meta-note">exported: ' + escHtml(fmtDate(p.created_at)) + '</div>' : '') +
              verifyErrorHtml +
              sealsHtml +
              '<button type="button" class="btn btn-secondary" data-act="download">Download .flptm</button>' +
            '</div>' +
          '</div>' +
          '<div class="particle-layer"></div>' +
        '</div>'
      );

      const sel = this.shadowRoot.querySelector('.chapter-select');
      if (sel) sel.addEventListener('change', (ev) => this._loadChapter(parseInt(ev.target.value, 10) || 0));
      this.shadowRoot.querySelector('[data-act="play"]').addEventListener('click', () => this._togglePlay());
      this.shadowRoot.querySelector('[data-act="restart"]').addEventListener('click', () => this._restart());
      this.shadowRoot.querySelector('[data-act="speed"]').addEventListener('input', (ev) => {
        this._speed = parseInt(ev.target.value, 10) || 1;
        this.shadowRoot.querySelector('[data-val="speed"]').textContent = this._speed + 'x';
      });
      this.shadowRoot.querySelector('[data-act="scrub"]').addEventListener('click', (ev) => {
        const rect = ev.currentTarget.getBoundingClientRect();
        const pct = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100;
        this._scrubTo(pct);
      });
      const copyAllBtn = this.shadowRoot.querySelector('[data-act="copy-all-seals"]');
      if (copyAllBtn) {
        copyAllBtn.addEventListener('click', () => {
          const allText = chSeals.map(s => s.label + ' ' + s.hash).join('\n');
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(allText).then(() => {
              copyAllBtn.textContent = 'Copied';
              setTimeout(() => { copyAllBtn.textContent = 'Copy all'; }, 1600);
            }).catch(() => {});
          }
        });
      }
      this.shadowRoot.querySelectorAll('[data-seal-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.getAttribute('data-seal-idx'), 10);
          const seal = chSeals[idx];
          if (!seal || !navigator.clipboard || !navigator.clipboard.writeText) return;
          navigator.clipboard.writeText(seal.hash).then(() => {
            btn.textContent = 'Copied';
            setTimeout(() => { btn.textContent = 'Copy SHA-256'; }, 1600);
          }).catch(() => {});
        });
      });
      this.shadowRoot.querySelector('[data-act="download"]').addEventListener('click', () => {
        if (!this._rawBytes) return;
        const blob = new Blob([this._rawBytes], { type: 'application/octet-stream' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = this.getAttribute('filename') || 'replay.flptm';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });

      this._els = {
        root: this.shadowRoot.querySelector('.root'),
        paper: this.shadowRoot.querySelector('.paper'),
        focusBar: this.shadowRoot.querySelector('.focus-bar'),
        banner: this.shadowRoot.querySelector('.banner'),
        prose: this.shadowRoot.querySelector('.prose'),
        written: this.shadowRoot.querySelector('[data-stat="written"]'),
        deleted: this.shadowRoot.querySelector('[data-stat="deleted"]'),
        devDot: this.shadowRoot.querySelector('.dev-dot'),
        devName: this.shadowRoot.querySelector('.dev-name'),
        sessLabel: this.shadowRoot.querySelector('.sess-label'),
        focusPill: this.shadowRoot.querySelector('.focus-pill'),
        focusCard: this.shadowRoot.querySelector('.focus-card'),
        playBtn: this.shadowRoot.querySelector('[data-act="play"]'),
        fill: this.shadowRoot.querySelector('.timeline-fill'),
        pct: this.shadowRoot.querySelector('[data-val="pct"]'),
        particleLayer: this.shadowRoot.querySelector('.particle-layer'),
      };
      this._paraEls = [];
      this._paraWordCounts = [];
      this._totalWords = 0;
      this._renderedCaretPara = null;
    }

    _updatePaperStyle() {
      const root = this._els ? this._els.root : this.shadowRoot.querySelector('.root');
      const paper = this._els ? this._els.paper : this.shadowRoot.querySelector('.paper');
      const bar = this._els ? this._els.focusBar : this.shadowRoot.querySelector('.focus-bar');
      if (!root || !paper || !bar) return;
      const th = this._hudFocus && this._hudFocus.theme;
      root.style.background = th ? th.stageBg : 'var(--bg-deep)';
      paper.style.background = th ? th.paperBg : 'var(--bg-surface)';
      paper.style.borderColor = this._kamikazeFlash
        ? 'rgba(255, 68, 68, 0.75)'
        : this._pasteFlash
          ? 'rgba(78, 161, 211, 0.72)'
          : (th ? th.paperBorder : 'var(--border-subtle)');
      paper.style.boxShadow = this._kamikazeFlash
        ? 'inset 0 0 110px rgba(255, 40, 40, 0.35)'
        : this._pasteFlash
          ? 'inset 0 0 90px rgba(78, 161, 211, 0.25)'
          : (th ? th.paperGlow : 'none');
      if (th) {
        bar.style.display = 'block';
        bar.style.background = th.accent;
      } else {
        bar.style.display = 'none';
      }
    }

    _updateControls() {
      const playBtn = this._els ? this._els.playBtn : this.shadowRoot.querySelector('[data-act="play"]');
      if (playBtn) playBtn.textContent = this._isPlaying ? '⏸ Pause' : '▶ Play';
      const pct = this._simSteps.length ? (this._stepIdx / this._simSteps.length) * 100 : 0;
      const fill = this._els ? this._els.fill : this.shadowRoot.querySelector('.timeline-fill');
      const pctEl = this._els ? this._els.pct : this.shadowRoot.querySelector('[data-val="pct"]');
      if (fill) fill.style.width = pct.toFixed(2) + '%';
      if (pctEl) pctEl.textContent = Math.round(pct) + '%';
    }

    _renderHighlighted(text, ranges, cls) {
      if (!ranges || !ranges.length) return escHtml(text);
      let htmlOut = '';
      let pos = 0;
      for (const [s, e] of ranges) {
        if (s > pos) htmlOut += escHtml(text.slice(pos, s));
        if (e > s) htmlOut += '<span class="' + cls + '">' + escHtml(text.slice(s, e)) + '</span>';
        pos = Math.max(pos, e);
      }
      if (pos < text.length) htmlOut += escHtml(text.slice(pos));
      return htmlOut;
    }

    _renderRunesHtml(tally) {
      if (!tally) return '';
      const total = tally.h + tally.p + tally.m;
      if (!total) return '';
      const defs = [
        { key: 'h', glyph: '\\u{10C80}', color: '#d9973f', label: 'Typed' },
        { key: 'p', glyph: '\\u{10C82}', color: '#4ea1d3', label: 'Pasted' },
        { key: 'm', glyph: '\\u{10C85}', color: '#8a6fd0', label: 'Assisted' },
      ].filter(d => tally[d.key] > 0);
      if (!defs.length) return '';
      const dom = Math.max(...defs.map(d => tally[d.key]));
      return '<span class="runes">' + defs.map(d => (
        '<span title="' + escHtml(d.label + ' — ' + Math.round((tally[d.key] / total) * 100) + '%') +
        '" style="color:' + d.color + ';opacity:' + (tally[d.key] === dom ? '0.9' : '0.45') + ';">' + d.glyph + '</span>'
      )).join('') + '</span>';
    }

    _getTallies() {
      if (this._talliesStep !== this._stepIdx) {
        this._tallies = deriveSrcTallies(this._simSteps, this._stepIdx);
        this._talliesStep = this._stepIdx;
      }
      return this._tallies;
    }

    _renderParaInner(idx, tallies) {
      const paraText = this._simParas[idx] || '';
      const runesHtml = this._renderRunesHtml(tallies[idx]);
      const caretHtml = '<span class="caret' + (this._isPlaying ? '' : ' blink') + '"></span>';
      if (this._caretPara === idx) {
        const off = Math.max(0, Math.min(this._caretOffset, paraText.length));
        return escHtml(paraText.slice(0, off)) + caretHtml + escHtml(paraText.slice(off)) + runesHtml;
      }
      const glowClass = this._glowState && this._glowState.phase === 'before' ? 'fr-old' : 'fr-new';
      const glowRanges = this._glowState && this._glowState.highlights && this._glowState.highlights.get(idx);
      const body = glowRanges
        ? this._renderHighlighted(paraText, glowRanges, glowClass)
        : (paraText ? escHtml(paraText) : '<span class="empty-dot">·</span>');
      const tailCaret = (this._caretPara === null && idx === this._simParas.length - 1) ? caretHtml : '';
      return body + tailCaret + runesHtml;
    }

    _syncAllParas() {
      const proseEl = this._els ? this._els.prose : this.shadowRoot.querySelector('.prose');
      if (!proseEl) return;
      const tallies = this._getTallies();
      const doc = this.ownerDocument || document;
      const frag = doc.createDocumentFragment();
      const nextEls = [];
      const nextCounts = [];
      let totalWords = 0;

      for (let idx = 0; idx < this._simParas.length; idx++) {
        const p = doc.createElement('p');
        p.className = 'para';
        p.innerHTML = this._renderParaInner(idx, tallies);
        frag.appendChild(p);
        nextEls.push(p);
        const wc = countWords(this._simParas[idx]);
        nextCounts.push(wc);
        totalWords += wc;
      }

      proseEl.replaceChildren(frag);
      this._paraEls = nextEls;
      this._paraWordCounts = nextCounts;
      this._totalWords = totalWords;
      this._renderedCaretPara = this._caretPara;
      if (this._els && this._els.written) this._els.written.textContent = String(totalWords);

      if (this._caretPara !== null && this._paraEls[this._caretPara] && this._paraEls[this._caretPara].scrollIntoView) {
        this._paraEls[this._caretPara].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }

    _updateCharPara(idx, addedNewPara = false) {
      const proseEl = this._els ? this._els.prose : this.shadowRoot.querySelector('.prose');
      if (!proseEl) return;

      const prevCaretTarget = this._renderedCaretPara !== null ? this._renderedCaretPara : (this._paraEls.length - 1);

      if (addedNewPara) {
        if (idx === this._paraEls.length) {
          const doc = this.ownerDocument || document;
          const p = doc.createElement('p');
          p.className = 'para';
          proseEl.appendChild(p);
          this._paraEls.push(p);
          this._paraWordCounts.push(0);
        } else {
          this._syncAllParas();
          return;
        }
      }

      if (!this._paraEls[idx]) {
        this._syncAllParas();
        return;
      }

      const prevWc = this._paraWordCounts[idx] || 0;
      const nextWc = countWords(this._simParas[idx]);
      if (nextWc !== prevWc) {
        this._paraWordCounts[idx] = nextWc;
        this._totalWords += nextWc - prevWc;
        if (this._els && this._els.written) this._els.written.textContent = String(this._totalWords);
      }

      const tallies = this._getTallies();
      if (prevCaretTarget >= 0 && prevCaretTarget !== idx && this._paraEls[prevCaretTarget]) {
        this._paraEls[prevCaretTarget].innerHTML = this._renderParaInner(prevCaretTarget, tallies);
      }

      this._paraEls[idx].innerHTML = this._renderParaInner(idx, tallies);

      if (this._renderedCaretPara !== idx && this._paraEls[idx].scrollIntoView) {
        this._paraEls[idx].scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      this._renderedCaretPara = idx;
    }

    _updateHud() {
      this._updatePaperStyle();
      this._updateControls();

      const deletedEl = this._els ? this._els.deleted : this.shadowRoot.querySelector('[data-stat="deleted"]');
      if (deletedEl) deletedEl.textContent = String(this._simDeleted);

      const devDot = this._els ? this._els.devDot : this.shadowRoot.querySelector('.dev-dot');
      const devName = this._els ? this._els.devName : this.shadowRoot.querySelector('.dev-name');
      const sessLbl = this._els ? this._els.sessLabel : this.shadowRoot.querySelector('.sess-label');
      if (devDot) {
        if (this._hudDevice) {
          devDot.style.display = 'inline-block';
          devDot.style.background = deviceColor(this._hudDevice);
        } else {
          devDot.style.display = 'none';
        }
      }
      if (devName) devName.textContent = this._hudDeviceInfo ? this._hudDeviceInfo.name : '';
      if (sessLbl) sessLbl.textContent = String(this._hudSess || '1');

      const focusPill = this._els ? this._els.focusPill : this.shadowRoot.querySelector('.focus-pill');
      const focusCard = this._els ? this._els.focusCard : this.shadowRoot.querySelector('.focus-card');
      if (this._hudFocus) {
        const f = this._hudFocus;
        if (focusPill) {
          focusPill.style.display = 'inline-flex';
          focusPill.style.background = f.theme.badgeBg;
          focusPill.style.border = '1px solid ' + f.theme.badgeBorder;
          focusPill.style.color = f.theme.badgeText;
          focusPill.textContent = f.modeLabel + ' · ' + f.categoryLabel;
        }
        if (focusCard) {
          focusCard.style.display = 'block';
          focusCard.style.background = f.theme.badgeBg;
          focusCard.style.border = '1px solid ' + f.theme.badgeBorder;
          focusCard.style.color = f.theme.badgeText;
          focusCard.innerHTML =
            '<div style="font-weight:600;">' + escHtml(f.modeLabel + ' · ' + f.categoryLabel) + '</div>' +
            '<div style="font-size:10px;opacity:0.84;margin-top:2px;">' +
              escHtml((f.goal ? (f.goal + ' words · ') : '') + (f.completed ? 'Completed' : 'Exited early') +
              (f.kamikazeDeletedWords > 0 ? (' · ' + f.kamikazeDeletedWords + ' eaten by Kamikaze') : '')) +
            '</div>';
        }
      } else {
        if (focusPill) focusPill.style.display = 'none';
        if (focusCard) focusCard.style.display = 'none';
      }

      const banner = this._els ? this._els.banner : this.shadowRoot.querySelector('.banner');
      if (banner) {
        if (this._eventText) {
          const ev = this._eventStep || {};
          let bStyle = 'background:rgba(20,24,34,0.88);border:1px solid var(--border-subtle);color:var(--text-secondary);';
          if (ev.restore) bStyle = 'background:rgba(217,151,63,0.16);border:1px solid rgba(217,151,63,0.45);color:#ebc078;';
          else if (ev.findReplace || ev.pasteBanner) bStyle = 'background:rgba(78,161,211,0.16);border:1px solid rgba(78,161,211,0.48);color:#8ad0f7;';
          else if (ev.focus && ev.focus.theme) bStyle = 'background:' + ev.focus.theme.badgeBg + ';border:1px solid ' + ev.focus.theme.badgeBorder + ';color:' + ev.focus.theme.badgeText + ';';
          else if (ev.merge || ev.branch) bStyle = 'background:rgba(138,111,208,0.15);border:1px solid rgba(138,111,208,0.4);color:#b49ae6;';
          banner.style.cssText = bStyle;
          banner.textContent = this._eventText;
          banner.style.display = 'inline-flex';
        } else {
          banner.style.display = 'none';
        }
      }
    }

    _updateView() {
      this._updateHud();
      this._syncAllParas();
    }
  }

  if (!customElements.get('flptm-player')) {
    customElements.define('flptm-player', FlptmPlayerElement);
  }
})();
</script>
</body>
</html>
"""


def render_standalone_html(blob: bytes, payload: Dict[str, Any]) -> str:
    """Render a zero-dependency offline HTML5 replay embedding the .flptm blob."""
    book_title = str((payload.get("book") or {}).get("title") or "FleshNote")
    doc_title = html.escape(f"{book_title} — Pentimento Replay", quote=True)
    mode = str(payload.get("mode") or "replay")
    dl_name = html.escape(f"{_safe_slug(book_title)}_{mode}.flptm", quote=True)
    b64 = base64.b64encode(blob).decode("ascii")
    return (
        _HTML_TEMPLATE
        .replace("__FONT_FACES__", _rune_font_face_css())
        .replace("__DOC_TITLE__", doc_title)
        .replace("__DOWNLOAD_NAME__", dl_name)
        .replace("__PAYLOAD_B64__", b64)
    )
