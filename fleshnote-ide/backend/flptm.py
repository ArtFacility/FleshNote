"""
.flptm v1 — Portable, Delta-Compressed Pentimento Replay & Proof Container.

Binary envelope:
  6-byte magic header: b"FLPTM\\x01"
  followed by gzip-compressed UTF-8 JSON (v: 1).

Three base export modes (plus combined privacy + receipts):
  - "replay"              : Lossless delta-framed visual replay, WPM traces, focus flags, Kamikaze bursts.
  - "censored"            : Non-final draft prose / cut words / pin labels replaced with Old Hungarian
                            runes (U+10C80..U+10CB2) at export time so scrapped text never leaves disk.
  - "verifiable"          : Full Replay + compact columnar ops + server receipts so SHA-256 chain
                            hashes recompute and verify without needing fleshnote.db.
  - "censored_verifiable" : Censored Runes + sealed session hashes & server/TSA receipts (raw ops
                            omitted so scrapped drafts never leave the machine).
"""

from __future__ import annotations

import datetime
import difflib
import gzip
import hashlib
import html as html_mod
import io
import json
import os
import random
import re
import sqlite3
from typing import Any, Dict, List, Optional, Tuple

import sync_core
from process_history import (
    FIND_REPLACE_OP,
    MARKER_OPS,
    MERGE_OP,
    RESTORE_OP,
    chain_hash,
    device_directory,
    parse_find_replace_payload,
    parse_merge_payload,
    parse_restore_payload,
)
from project_io import safe_md_path

MAGIC = b"FLPTM\x01"
FORMAT_VERSION = 1
EXPORT_FORMATS = ("flptm", "html")
MODES = ("replay", "censored", "verifiable", "censored_verifiable")
MAX_FLPTM_JSON_BYTES = 128 * 1024 * 1024  # 128 MB decompressed safety cap
_HEX64_RE = re.compile(r"^[0-9a-f]{64}$")

OP_TYPES = ("insert", "delete", "paste", "pause", MERGE_OP, RESTORE_OP, FIND_REPLACE_OP)
OP_CODE = {name: i for i, name in enumerate(OP_TYPES)}
CODE_OP = {i: name for i, name in enumerate(OP_TYPES)}

SRC_TYPES = ("human", "paste", "machine")
SRC_CODE = {name: i for i, name in enumerate(SRC_TYPES)}
CODE_SRC = {i: name for i, name in enumerate(SRC_TYPES)}

# Old Hungarian runes (U+10C80..U+10CB2)
RUNES = [chr(cp) for cp in range(0x10C80, 0x10CB3)]

_BLOCK_CONTAINER_TAGS = {
    "p", "div", "ul", "ol", "li", "blockquote", "pre",
    "h1", "h2", "h3", "h4", "h5", "h6", "table",
}
_VOID_TOP_BLOCK_TAGS = {"hr"}
_NEWLINE_CLOSE_TAGS = {"p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote"}
_TAG_RE = re.compile(r"<([^>]+)>")
_TAG_NAME_RE = re.compile(r"^(\/?)([a-z][a-z0-9]*)(?:\s[\s\S]*?)?(\/?)$", re.I)
_MARKER_RE = re.compile(r"\{\{[a-z_]+:[^|}]+\|([^}]*)\}\}", re.I)
_HAS_BLOCK_BREAKS_RE = re.compile(r"<p>|<div|<li|<h[1-6]|<blockquote", re.I)
_HAS_ANY_BLOCK_RE = re.compile(r"<(p|div|li|ul|ol|h[1-6]|blockquote|pre|hr)\b", re.I)
_WORD_RE = re.compile(r"[^\W_]+(?:'[^\W_]+)*", re.U)
_KAMIKAZE_WORD_CAP_PER_PARA = 25
MIN_MID_DELETE_CHARS = 4
MAX_MID_FRAMES_PER_SESSION = 60
_HTML_IMG_OR_BR_RE = re.compile(r"<br\s*/?>|<img\b[^>]*>", re.I)
_HAS_FLAT_BLOCK_RE = re.compile(r"<(p|div|li|ul|ol|h[1-6]|blockquote|pre|hr|table)\b", re.I)


# ── Prose / Block Cleaning (exact parity with proseDiff.js cleanProseWithBlocks) ──

def clean_prose_with_blocks(md: str) -> Tuple[List[str], List[int], List[int]]:
    """Convert stored HTML/markdown to readable paragraph lines plus block & word offsets."""
    if not md:
        return [""], [0], [0]

    has_block_breaks = bool(_HAS_BLOCK_BREAKS_RE.search(md))
    has_any_block = has_block_breaks or bool(_HAS_ANY_BLOCK_RE.search(md))
    if not has_any_block:
        text = _MARKER_RE.sub(r"\1", md)
        text = re.sub(r"<[^>]+>", "", text)
        text = text.replace("\r\n", "\n")
        text = re.sub(r"[ \t]+\n", "\n", text).strip()
        lines = text.split("\n")
        return lines, list(range(len(lines))), [0] * len(lines)

    chars: List[str] = []
    char_blocks: List[int] = []
    depth = 0
    current_block = -1

    def push_text(chunk: str, block: int):
        cleaned = _MARKER_RE.sub(r"\1", chunk).replace("\r\n", "\n")
        for ch in cleaned:
            chars.append(ch)
            char_blocks.append(block)

    last_idx = 0
    for m in _TAG_RE.finditer(md):
        if m.start() > last_idx:
            push_text(md[last_idx:m.start()], max(0, current_block))
        last_idx = m.end()

        raw = m.group(1).strip()
        tm = _TAG_NAME_RE.match(raw)
        if not tm:
            continue
        is_close = tm.group(1) == "/"
        tag = tm.group(2).lower()
        is_self_close = tm.group(3) == "/"

        if not is_close and tag in _VOID_TOP_BLOCK_TAGS:
            if depth == 0:
                current_block += 1
        elif tag in _BLOCK_CONTAINER_TAGS and not is_self_close:
            if not is_close:
                if depth == 0:
                    current_block += 1
                depth += 1
            else:
                depth = max(0, depth - 1)
                if has_block_breaks and tag in _NEWLINE_CLOSE_TAGS:
                    chars.append("\n")
                    char_blocks.append(max(0, current_block))
        elif has_block_breaks and tag == "br" and not is_close:
            chars.append("\n")
            char_blocks.append(max(0, current_block))
        elif is_close and has_block_breaks and tag in _NEWLINE_CLOSE_TAGS:
            chars.append("\n")
            char_blocks.append(max(0, current_block))

    if last_idx < len(md):
        push_text(md[last_idx:], max(0, current_block))

    compact_chars: List[str] = []
    compact_blocks: List[int] = []
    i = 0
    n_chars = len(chars)
    while i < n_chars:
        if chars[i] in (" ", "\t"):
            j = i + 1
            while j < n_chars and chars[j] in (" ", "\t"):
                j += 1
            if j < n_chars and chars[j] == "\n":
                i = j
                continue
        compact_chars.append(chars[i])
        compact_blocks.append(char_blocks[i])
        i += 1

    start = 0
    end = len(compact_chars) - 1
    while start <= end and compact_chars[start].isspace():
        start += 1
    while end >= start and compact_chars[end].isspace():
        end -= 1

    if start > end:
        return [""], [0], [0]

    trimmed_chars = compact_chars[start:end + 1]
    trimmed_blocks = compact_blocks[start:end + 1]

    lines: List[str] = []
    line_to_block: List[int] = []
    line_start = 0
    t_len = len(trimmed_chars)
    for idx in range(t_len + 1):
        if idx == t_len or trimmed_chars[idx] == "\n":
            lines.append("".join(trimmed_chars[line_start:idx]))
            if line_start < idx:
                blk = trimmed_blocks[line_start]
            elif idx < t_len:
                blk = trimmed_blocks[idx]
            else:
                blk = line_to_block[-1] if line_to_block else 0
            line_to_block.append(blk)
            line_start = idx + 1

    line_word_base: List[int] = []
    block_words: Dict[int, int] = {}
    for idx, line in enumerate(lines):
        blk = line_to_block[idx]
        prev_cnt = block_words.get(blk, 0)
        line_word_base.append(prev_cnt)
        cnt = len(re.findall(r"\S+", line))
        block_words[blk] = prev_cnt + cnt

    return lines, line_to_block, line_word_base


def html_to_flat(html_text: str) -> str:
    """Convert editor HTML/markdown into TipTap flatInfo text (blocks joined by \\n, leaves as \\uFFFC)."""
    if not html_text:
        return ""
    if not _HAS_FLAT_BLOCK_RE.search(html_text):
        text = _MARKER_RE.sub(r"\1", html_text)
        text = _HTML_IMG_OR_BR_RE.sub("\ufffc", text)
        text = re.sub(r"<[^>]+>", "", text)
        return html_mod.unescape(text).replace("\r\n", "\n")

    blocks: List[str] = []
    cur: Optional[List[str]] = None
    depth = 0
    last_idx = 0

    def push_text(chunk: str) -> None:
        nonlocal cur
        cleaned = html_mod.unescape(_MARKER_RE.sub(r"\1", chunk)).replace("\r\n", "\n")
        if depth > 0 and cur is not None:
            cur.append(cleaned)
        elif cleaned.strip():
            if cur is not None:
                cur.append(cleaned)
            else:
                blocks.append(cleaned)

    for m in _TAG_RE.finditer(html_text):
        if m.start() > last_idx:
            push_text(html_text[last_idx:m.start()])
        last_idx = m.end()

        raw = m.group(1).strip()
        tm = _TAG_NAME_RE.match(raw)
        if not tm:
            continue
        is_close = tm.group(1) == "/"
        tag = tm.group(2).lower()
        is_self_close = tm.group(3) == "/"

        if not is_close and tag in _VOID_TOP_BLOCK_TAGS:
            if depth == 0:
                blocks.append("")
        elif tag in _BLOCK_CONTAINER_TAGS and not is_self_close:
            if not is_close:
                if depth == 0:
                    cur = []
                depth += 1
            else:
                depth = max(0, depth - 1)
                if depth == 0 and cur is not None:
                    blocks.append("".join(cur))
                    cur = None
        elif not is_close and tag in ("br", "img"):
            if depth > 0 and cur is not None:
                cur.append("\ufffc")

    if last_idx < len(html_text):
        push_text(html_text[last_idx:])
    if cur is not None:
        blocks.append("".join(cur))
    return "\n".join(blocks)


def flat_to_display_with_blocks(flat: str) -> Tuple[List[str], List[int], List[int]]:
    """Convert flatInfo text into readable lines + block & word offsets matching clean_prose_with_blocks."""
    if not flat:
        return [""], [0], [0]
    norm = flat.replace("\r\n", "\n")
    chars: List[str] = []
    char_blocks: List[int] = []
    block_idx = 0
    for ch in norm:
        if ch == "\n":
            chars.append("\n")
            char_blocks.append(block_idx)
            block_idx += 1
        elif ch == "\ufffc":
            chars.append("\n")
            char_blocks.append(block_idx)
        else:
            chars.append(ch)
            char_blocks.append(block_idx)

    compact_chars: List[str] = []
    compact_blocks: List[int] = []
    i = 0
    n_chars = len(chars)
    while i < n_chars:
        if chars[i] in (" ", "\t"):
            j = i + 1
            while j < n_chars and chars[j] in (" ", "\t"):
                j += 1
            if j < n_chars and chars[j] == "\n":
                i = j
                continue
        compact_chars.append(chars[i])
        compact_blocks.append(char_blocks[i])
        i += 1

    start = 0
    end = len(compact_chars) - 1
    while start <= end and compact_chars[start].isspace():
        start += 1
    while end >= start and compact_chars[end].isspace():
        end -= 1
    if start > end:
        return [""], [0], [0]

    trimmed_chars = compact_chars[start:end + 1]
    trimmed_blocks = compact_blocks[start:end + 1]
    lines: List[str] = []
    line_to_block: List[int] = []
    line_start = 0
    t_len = len(trimmed_chars)
    for idx in range(t_len + 1):
        if idx == t_len or trimmed_chars[idx] == "\n":
            lines.append("".join(trimmed_chars[line_start:idx]))
            if line_start < idx:
                blk = trimmed_blocks[line_start]
            elif idx < t_len:
                blk = trimmed_blocks[idx]
            else:
                blk = line_to_block[-1] if line_to_block else 0
            line_to_block.append(blk)
            line_start = idx + 1

    line_word_base: List[int] = []
    block_words: Dict[int, int] = {}
    for idx, line in enumerate(lines):
        blk = line_to_block[idx]
        prev_cnt = block_words.get(blk, 0)
        line_word_base.append(prev_cnt)
        cnt = len(re.findall(r"\S+", line))
        block_words[blk] = prev_cnt + cnt

    return lines, line_to_block, line_word_base


def apply_flat_op(flat: str, op: Dict[str, Any]) -> Optional[str]:
    """Apply one pentimento_ops row to a flat text string, returning None on mismatch."""
    otype = op.get("op_type")
    if not otype or otype == "pause" or otype in MARKER_OPS:
        return flat
    para = int(op.get("para_index") or 0)
    offset = int(op.get("char_offset") or 0)
    if para < 0 or offset < 0:
        return None
    lines = flat.split("\n")
    if para >= len(lines):
        return None
    at = sum(len(lines[k]) + 1 for k in range(para)) + offset

    if otype == "delete":
        txt = op.get("text_content") or ""
        ln = int(op.get("length") or len(txt))
        if at + ln > len(flat):
            return None
        got = flat[at:at + ln]
        if got != txt and got.replace("\u00a0", " ") != txt.replace("\u00a0", " "):
            return None
        return flat[:at] + flat[at + ln:]
    if otype in ("insert", "paste"):
        if at > len(flat):
            return None
        txt = op.get("text_content") or ""
        return flat[:at] + txt + flat[at:]
    return flat


def _is_nbsp_swap_delete(ops: List[Dict[str, Any]], idx: int) -> bool:
    o = ops[idx]
    if not o or o.get("op_type") != "delete" or o.get("text_content") != "\u00a0":
        return False
    for j in range(idx + 1, len(ops)):
        nxt = ops[j]
        nt = nxt.get("op_type") if nxt else None
        if not nt or nt == "pause" or nt in MARKER_OPS:
            continue
        txt = nxt.get("text_content") or ""
        return nt in ("insert", "paste") and txt.startswith(" ") and len(txt) <= 2
    return False


def build_mid_session_frames(
    start_html: str,
    end_html: str,
    session_ops: List[Dict[str, Any]],
    start_lines: Optional[List[str]] = None,
    end_lines: Optional[List[str]] = None,
    max_frames: int = MAX_MID_FRAMES_PER_SESSION,
) -> List[Dict[str, Any]]:
    """Reconstruct intermediate peak frames for in-session deletions/rewrites (Method A)."""
    _ = end_html
    if not session_ops:
        return []

    start_flat = html_to_flat(start_html or "")
    start_disp_lines, _, _ = flat_to_display_with_blocks(start_flat)
    if start_lines is not None and start_disp_lines != start_lines:
        return []

    cur_flat = start_flat
    last_emitted_flat = start_flat
    dirty_para: Optional[int] = None
    had_insert_since_emit = False
    candidates: List[str] = []

    for i, o in enumerate(session_ops):
        otype = o.get("op_type") if o else None
        if not otype or otype == "pause" or otype in MARKER_OPS:
            continue

        para = int(o.get("para_index") or 0)
        is_nbsp = _is_nbsp_swap_delete(session_ops, i)

        if dirty_para is not None and (para < dirty_para or abs(para - dirty_para) > 1) and cur_flat != last_emitted_flat:
            candidates.append(cur_flat)
            last_emitted_flat = cur_flat
            had_insert_since_emit = False
        elif otype == "delete" and not is_nbsp and had_insert_since_emit and cur_flat != last_emitted_flat:
            run_del_len = 0
            run_has_nl = False
            for j in range(i, len(session_ops)):
                nxt = session_ops[j]
                nt = nxt.get("op_type") if nxt else None
                if not nt or nt == "pause" or nt in MARKER_OPS:
                    continue
                if nt != "delete" or _is_nbsp_swap_delete(session_ops, j):
                    break
                txt = nxt.get("text_content") or ""
                run_del_len += int(nxt.get("length") or len(txt))
                if "\n" in txt:
                    run_has_nl = True
                if run_del_len >= MIN_MID_DELETE_CHARS or run_has_nl:
                    break
            if run_del_len >= MIN_MID_DELETE_CHARS or run_has_nl:
                candidates.append(cur_flat)
                last_emitted_flat = cur_flat
                had_insert_since_emit = False

        next_flat = apply_flat_op(cur_flat, o)
        if next_flat is None:
            return []
        cur_flat = next_flat

        if otype in ("insert", "paste"):
            had_insert_since_emit = True
            dirty_para = para + (o.get("text_content") or "").count("\n")
        elif otype == "delete":
            dirty_para = para

    end_disp_lines, _, _ = flat_to_display_with_blocks(cur_flat)
    if end_lines is not None and end_disp_lines != end_lines:
        return []

    filtered: List[Dict[str, Any]] = []
    prev_lines = list(start_lines) if start_lines is not None else start_disp_lines
    for cand_flat in candidates:
        lines, l2b, lwb = flat_to_display_with_blocks(cand_flat)
        if lines == prev_lines:
            continue
        filtered.append({
            "lines": lines,
            "line_to_block": l2b,
            "line_word_base": lwb,
        })
        prev_lines = lines

    final_end_lines = list(end_lines) if end_lines is not None else end_disp_lines
    orig_start_lines = list(start_lines) if start_lines is not None else start_disp_lines
    if filtered and orig_start_lines != final_end_lines and filtered[-1]["lines"] == final_end_lines:
        filtered.pop()

    if len(filtered) > max_frames:
        step = len(filtered) / max_frames
        return [filtered[min(len(filtered) - 1, int(k * step))] for k in range(max_frames)]
    return filtered


# ── Delta & WPM Packing ─────────────────────────────────────────────────────

def diff_paras_compact(prev_paras: List[str], next_paras: List[str]) -> List[list]:
    """Minimal lossless delta turning prev_paras into next_paras."""
    sm = difflib.SequenceMatcher(None, prev_paras, next_paras, autojunk=False)
    edits: List[list] = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal":
            edits.append(["=", i2 - i1])
        elif tag == "delete":
            edits.append(["-", i2 - i1])
        elif tag == "insert":
            for k in range(j1, j2):
                edits.append(["+", next_paras[k]])
        elif tag == "replace":
            common = min(i2 - i1, j2 - j1)
            for off in range(common):
                a = prev_paras[i1 + off]
                b = next_paras[j1 + off]
                min_len = min(len(a), len(b))
                p = 0
                while p < min_len and a[p] == b[p]:
                    p += 1
                s = 0
                while s < min_len - p and a[len(a) - 1 - s] == b[len(b) - 1 - s]:
                    s += 1
                edits.append(["~", p, s, b[p:len(b) - s]])
            if (i2 - i1) > common:
                edits.append(["-", (i2 - i1) - common])
            for off in range(common, j2 - j1):
                edits.append(["+", next_paras[j1 + off]])
    return edits


def apply_paras_compact(prev_paras: List[str], delta: List[list]) -> List[str]:
    """Reconstruct next_paras from prev_paras and a compact delta."""
    out: List[str] = []
    idx = 0
    for e in delta:
        op = e[0]
        if op == "=":
            n = int(e[1])
            out.extend(prev_paras[idx:idx + n])
            idx += n
        elif op == "-":
            idx += int(e[1])
        elif op == "+":
            out.append(e[1])
        elif op == "~":
            a = prev_paras[idx]
            idx += 1
            p, s, mid = int(e[1]), int(e[2]), e[3]
            tail = a[len(a) - s:] if s else ""
            out.append(a[:p] + mid + tail)
        else:
            raise ValueError(f"Unknown flptm delta op: {op!r}")
    return out


def pack_wpm_trace(trace: Optional[List]) -> List[int]:
    """Delta-pack [[para, word, wpm], ...] into flat [dp, dw_or_w, wpm, ...]."""
    if not trace:
        return []
    out: List[int] = []
    prev_p = 0
    prev_w = 0
    for item in trace:
        if not isinstance(item, (list, tuple)) or len(item) < 3:
            continue
        p, w, s = int(item[0]), int(item[1]), int(item[2])
        out.append(p - prev_p)
        out.append(w - prev_w if p == prev_p else w)
        out.append(s)
        prev_p = p
        prev_w = w
    return out


def unpack_wpm_trace(packed: Optional[List[int]]) -> List[List[int]]:
    """Unpack flat delta-encoded WPM ints back to [[para, word, wpm], ...]."""
    if not packed:
        return []
    out: List[List[int]] = []
    prev_p = 0
    prev_w = 0
    for i in range(0, len(packed) - 2, 3):
        dp = int(packed[i])
        dw = int(packed[i + 1])
        s = int(packed[i + 2])
        p = prev_p + dp
        w = (prev_w + dw) if dp == 0 else dw
        out.append([p, w, s])
        prev_p = p
        prev_w = w
    return out


# ── Rune Redaction (Censored Mode) ──────────────────────────────────────────

def _rune_word(word: str, salt: bytes) -> str:
    digest = hashlib.sha256(salt + word.encode("utf-8")).digest()
    rng = random.Random(int.from_bytes(digest[:8], "big"))
    return "".join(RUNES[rng.randrange(len(RUNES))] for _ in word)


def censor_text_to_runes(text: str, final_word_set: set, salt: bytes) -> str:
    """Replace non-surviving words with salted Old Hungarian runes, preserving layout."""
    if not text:
        return text
    parts = re.split(r"(\s+)", text)
    out: List[str] = []
    for tok in parts:
        if not tok or tok.isspace():
            out.append(tok)
            continue
        # Keep leading/trailing punctuation intact while redacting non-surviving core words.
        m = re.match(r"^([^\w]*)(.*?)([^\w]*)$", tok, re.U)
        if not m:
            out.append(_rune_word(tok, salt))
            continue
        pre, core, post = m.groups()
        if not core:
            out.append(tok)
        elif core.lower() in final_word_set:
            out.append(tok)
        else:
            out.append(pre + _rune_word(core, salt) + post)
    return "".join(out)


def censor_paras_against_final(
    paras: List[str],
    final_para_set: set,
    final_word_set: set,
    salt: bytes,
) -> List[str]:
    out: List[str] = []
    for p in paras:
        if p in final_para_set:
            out.append(p)
        else:
            out.append(censor_text_to_runes(p, final_word_set, salt))
    return out


# ── Parent Frame Resolution (mirrors pentimentoReplay.js replayParents) ──────

def compute_frame_parents(
    frames: List[Dict[str, Any]],
    sessions: List[Dict[str, Any]],
    current_device: Optional[str],
) -> List[int]:
    by_id = {s["id"]: s for s in sessions if s.get("id")}
    by_hash = {s["session_hash"]: s for s in sessions if s.get("session_hash")}

    def latest_before(i: int, pred) -> int:
        for j in range(i - 1, -1, -1):
            if pred(frames[j], j):
                return j
        return -1

    parents: List[int] = []
    for i, f in enumerate(frames):
        if i == 0:
            parents.append(-1)
            continue
        dev = current_device if f.get("is_live") else f.get("device_id")
        p_hash = f.get("prose_hash")
        if p_hash:
            j = latest_before(i, lambda g, _idx: g.get("prose_hash") == p_hash and g.get("device_id") and g.get("device_id") != dev)
            if j >= 0:
                parents.append(j)
                continue
        sid = f.get("session_id")
        if sid:
            j = latest_before(i, lambda g, _idx: g.get("session_id") == sid)
            if j >= 0:
                parents.append(j)
                continue
            s = by_id.get(sid)
            seen = set()
            found = -1
            while s and s.get("previous_session_hash") and s["id"] not in seen:
                seen.add(s["id"])
                parent_s = by_hash.get(s["previous_session_hash"])
                if not parent_s:
                    break
                k = latest_before(i, lambda g, _idx, pid=parent_s["id"]: g.get("session_id") == pid)
                if k >= 0:
                    found = k
                    break
                s = parent_s
            if found >= 0:
                if dev:
                    newer = latest_before(
                        i,
                        lambda g, idx: idx > found and (current_device if g.get("is_live") else g.get("device_id")) == dev,
                    )
                    if newer > found:
                        found = newer
                parents.append(found)
                continue
        if dev:
            j = latest_before(i, lambda g, _idx: (current_device if g.get("is_live") else g.get("device_id")) == dev)
            if j >= 0:
                parents.append(j)
                continue
        parents.append(i - 1)
    return parents


def resolve_frame_session_id(
    frames: List[Dict[str, Any]],
    parents: List[int],
    i: int,
) -> Optional[str]:
    """Attach orphaned session ops to a manual pin when session_end was deduped against it."""
    f = frames[i]
    if f.get("session_id"):
        return f["session_id"]
    if f.get("kind") != "manual" or f.get("is_live"):
        return None
    p = parents[i] if i < len(parents) else -1
    if p < 0:
        return None
    parent_sid = frames[p].get("session_id")
    if not parent_sid:
        return None
    for j in range(p + 1, len(frames)):
        if frames[j].get("session_id") == parent_sid:
            return None
    return parent_sid


# ── Timestamp Helpers (exact round-trip for SHA-256 chain verification) ──────

def _try_parse_utc_ms(ts: str) -> Optional[int]:
    if not isinstance(ts, str) or not ts.endswith("Z"):
        return None
    try:
        dt = datetime.datetime.strptime(ts, "%Y-%m-%dT%H:%M:%S.%fZ")
        return int(round(dt.replace(tzinfo=datetime.timezone.utc).timestamp() * 1000))
    except ValueError:
        return None


def _fmt_utc_ms(ms: int) -> str:
    dt = datetime.datetime.fromtimestamp(ms / 1000.0, tz=datetime.timezone.utc)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{ms % 1000:03d}Z"


# ── Binary Encode / Decode / Reconstruct / Verify ────────────────────────────

def encode_flptm(payload: Dict[str, Any]) -> bytes:
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return MAGIC + gzip.compress(raw, compresslevel=6)


def decode_flptm(blob: bytes) -> Dict[str, Any]:
    if not isinstance(blob, (bytes, bytearray)):
        raise ValueError("Invalid .flptm payload type")
    raw_bytes = bytes(blob)
    if raw_bytes.startswith(MAGIC):
        gz = raw_bytes[len(MAGIC):]
    elif raw_bytes.startswith(b"\x1f\x8b"):
        gz = raw_bytes
    else:
        raise ValueError("Not a valid .flptm file (invalid header)")

    with gzip.GzipFile(fileobj=io.BytesIO(gz)) as gf:
        chunks = []
        total = 0
        while True:
            buf = gf.read(65536)
            if not buf:
                break
            total += len(buf)
            if total > MAX_FLPTM_JSON_BYTES:
                raise ValueError(".flptm decompressed size exceeds safety limit")
            chunks.append(buf)
    data = json.loads(b"".join(chunks).decode("utf-8"))
    if not isinstance(data, dict) or data.get("v") != FORMAT_VERSION:
        raise ValueError("Unsupported .flptm format version")
    if not isinstance(data.get("chapters"), list):
        raise ValueError("Malformed .flptm file: missing chapters")
    return data


def reconstruct_chapter_frames(chapter: Dict[str, Any]) -> List[List[str]]:
    """Expand delta-compressed chapter.frames back into per-frame paragraph arrays."""
    frames = chapter.get("frames") or []
    expanded: List[List[str]] = []
    for i, fr in enumerate(frames):
        if "b" in fr:
            expanded.append(list(fr["b"]))
        else:
            parent_idx = fr.get("p", i - 1)
            base = expanded[parent_idx] if 0 <= parent_idx < len(expanded) else []
            expanded.append(apply_paras_compact(base, fr.get("d") or []))
    return expanded


def _verify_receipts_only(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Verify sealed session hashes & server/TSA receipt bindings for 'censored_verifiable' payloads."""
    verified = 0
    anchored_receipts = 0
    total_receipts = 0
    issues: List[str] = []

    for ch in payload.get("chapters") or []:
        cid = ch.get("id")
        proof = ch.get("proof")
        if not isinstance(proof, dict) or not isinstance(proof.get("receipts"), list):
            issues.append(f"chapter {cid}: missing proof receipts")
            continue
        sessions = ch.get("sessions") or []
        sess_by_id = {s.get("id"): s for s in sessions if s.get("id")}

        for s in sessions:
            sid = s.get("id")
            shash = s.get("h")
            if not shash:
                continue
            if not isinstance(shash, str) or not _HEX64_RE.match(shash):
                issues.append(f"chapter {cid} session {sid}: invalid session hash format")
                continue
            ph = s.get("ph")
            if ph is not None and (not isinstance(ph, str) or not _HEX64_RE.match(ph)):
                issues.append(f"chapter {cid} session {sid}: invalid previous hash format")
                continue
            verified += 1

        for r in proof.get("receipts") or []:
            if not isinstance(r, dict):
                issues.append(f"chapter {cid}: malformed receipt entry")
                continue
            total_receipts += 1
            if r.get("status") == "anchored":
                anchored_receipts += 1
            ref_s = sess_by_id.get(r.get("s"))
            if not ref_s:
                continue
            if ref_s.get("h") and r.get("hash") != ref_s.get("h"):
                issues.append(f"chapter {cid} receipt for {r.get('s')}: hash mismatch")
            if r.get("prev") and ref_s.get("ph") and r.get("prev") != ref_s.get("ph"):
                issues.append(f"chapter {cid} receipt for {r.get('s')}: prev hash mismatch")

    return {
        "ok": len(issues) == 0,
        "verifiable": True,
        "proof_kind": "receipts_only",
        "verified_sessions": verified,
        "anchored_receipts": anchored_receipts,
        "total_receipts": total_receipts,
        "issues": issues,
    }


def verify_flptm(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Verify SHA-256 session chains or receipt bindings inside a verifiable .flptm payload."""
    mode = payload.get("mode")
    if mode == "censored_verifiable":
        return _verify_receipts_only(payload)
    if mode != "verifiable":
        return {
            "ok": False,
            "verifiable": False,
            "verified_sessions": 0,
            "issues": [f"Payload mode is '{mode}', not 'verifiable'"],
        }

    verified = 0
    issues: List[str] = []
    for ch in payload.get("chapters") or []:
        cid = ch.get("id")
        proof = ch.get("proof") or {}
        ops_map = proof.get("ops") or {}
        sessions = ch.get("sessions") or []
        by_hash = {s["h"]: s for s in sessions if s.get("h")}

        for s in sessions:
            sid = s.get("id")
            shash = s.get("h")
            if not shash:
                continue  # unsealed open session
            op_bundle = ops_map.get(sid)
            if op_bundle is None:
                issues.append(f"chapter {cid} session {sid}: missing proof ops")
                continue
            rows = op_bundle.get("rows") or []
            cur_ms = op_bundle.get("t0_ms")
            re_ops = []
            for r in rows:
                t_slot = r[0]
                if isinstance(t_slot, int) and cur_ms is not None:
                    cur_ms += t_slot
                    ts = _fmt_utc_ms(cur_ms)
                else:
                    ts = str(t_slot)
                    parsed = _try_parse_utc_ms(ts)
                    if parsed is not None:
                        cur_ms = parsed
                re_ops.append({
                    "op_type": CODE_OP.get(r[1], str(r[1])),
                    "para_index": r[2],
                    "char_offset": r[3],
                    "length": r[4],
                    "text_content": r[5],
                    "timestamp": ts,
                })
            expected = chain_hash(s.get("ph"), re_ops)
            if expected != shash:
                issues.append(f"chapter {cid} session {sid}: chain hash mismatch")
            else:
                verified += 1

            # Verify prev link exists within chapter if chained to same-chapter session
            ph = s.get("ph")
            if ph and ph not in by_hash and s.get("n", 1) > 1:
                # Could be cross-device fork before import, only note if unexpected
                pass

    return {
        "ok": len(issues) == 0,
        "verifiable": True,
        "proof_kind": "full",
        "verified_sessions": verified,
        "issues": issues,
    }


# ── Export Builder ───────────────────────────────────────────────────────────

def _word_count(text: Optional[str]) -> int:
    return len(text.split()) if text else 0


def _build_chapter_export(
    cur: sqlite3.Cursor,
    project_path: str,
    chap_row: sqlite3.Row,
    mode: str,
    device_aliases: Dict[str, str],
    salt: bytes,
    include_in_session: bool = True,
) -> Tuple[Dict[str, Any], Dict[str, int]]:
    from routes.chapter_history import _md_to_html, _read_chapter_md
    import zlib

    cid = str(chap_row["id"])
    cur.execute(
        "SELECT id, device_id, device_kind, session_num, start_time, end_time, "
        "       session_hash, previous_session_hash, summary_json, wpm_trace, "
        "       focus_mode, focus_category, focus_goal, focus_completed "
        "FROM pentimento_sessions WHERE chapter_id=? "
        "ORDER BY session_num, start_time, rowid",
        (cid,),
    )
    sess_rows = [dict(r) for r in cur.fetchall()]
    sess_alias = {r["id"]: f"s{idx}" for idx, r in enumerate(sess_rows)}

    cur.execute(
        "SELECT session_id, timestamp, op_type, para_index, char_offset, length, "
        "       text_content, duration_ms, source "
        "FROM pentimento_ops WHERE chapter_id=? ORDER BY timestamp, rowid",
        (cid,),
    )
    ops_by_sess: Dict[str, List[Dict[str, Any]]] = {}
    for r in cur.fetchall():
        ops_by_sess.setdefault(r["session_id"], []).append(dict(r))

    cur.execute(
        "SELECT id, created_at, kind, label, word_count, prose_hash, content_gz, "
        "       session_id, session_hash, device_id "
        "FROM chapter_snapshots WHERE chapter_id=? "
        "ORDER BY created_at ASC, rowid ASC",
        (cid,),
    )
    snap_rows = [dict(r) for r in cur.fetchall()]

    # Live prose on disk
    live_md = _read_chapter_md(project_path, chap_row["md_filename"])
    live_html = _md_to_html(cur, live_md) if live_md else ""
    live_lines, live_blocks, live_word_base = clean_prose_with_blocks(live_html)
    final_text = "\n".join(live_lines)
    final_para_set = set(live_lines)
    final_word_set = {w.lower() for w in _WORD_RE.findall(final_text)}

    # Build raw frame list (snapshots oldest->newest, plus live if different or empty)
    raw_frames: List[Dict[str, Any]] = []
    sess_by_id = {r["id"]: r for r in sess_rows}
    for sr in snap_rows:
        md_text = zlib.decompress(sr["content_gz"]).decode("utf-8")
        html = _md_to_html(cur, md_text) if md_text else ""
        lines, line_to_block, line_word_base = clean_prose_with_blocks(html)
        s_row = sess_by_id.get(sr["session_id"])
        raw_dev = (s_row["device_id"] if s_row else None) or sr["device_id"]
        raw_frames.append({
            "session_id": sr["session_id"],
            "kind": sr["kind"],
            "label": sr["label"],
            "device_id": raw_dev,
            "prose_hash": sr["prose_hash"],
            "is_live": False,
            "html": html,
            "lines": lines,
            "line_to_block": line_to_block,
            "line_word_base": line_word_base,
        })

    # Splice synthetic closing frames for sealed zero-net-change sessions whose start and
    # end snapshots were both deduped against their predecessor's prose_hash.
    if include_in_session and raw_frames:
        has_frame = {f["session_id"] for f in raw_frames if f.get("session_id")}
        latest_idx_by_sid: Dict[str, int] = {}
        for idx, rf in enumerate(raw_frames):
            if rf.get("session_id"):
                latest_idx_by_sid[rf["session_id"]] = idx
        sess_by_hash = {s["session_hash"]: s for s in sess_rows if s.get("session_hash")}

        for s in sess_rows:
            sid = s["id"]
            if sid in has_frame or not s.get("session_hash") or s.get("focus_mode") == "kamikaze":
                continue
            s_ops = ops_by_sess.get(sid, [])
            if not s_ops or any(o.get("op_type") in MARKER_OPS for o in s_ops):
                continue

            anchor_idx = -1
            prev_s = sess_by_hash.get(s.get("previous_session_hash")) if s.get("previous_session_hash") else None
            if prev_s and prev_s["id"] in latest_idx_by_sid:
                anchor_idx = latest_idx_by_sid[prev_s["id"]]
            elif s.get("device_id"):
                for j in range(len(raw_frames) - 1, -1, -1):
                    if raw_frames[j].get("device_id") == s["device_id"]:
                        anchor_idx = j
                        break
            if anchor_idx < 0 and raw_frames:
                anchor_idx = len(raw_frames) - 1
            if anchor_idx < 0:
                continue

            anchor = raw_frames[anchor_idx]
            if not build_mid_session_frames(
                anchor["html"], anchor["html"], s_ops, anchor["lines"], anchor["lines"]
            ):
                continue

            insert_at = anchor_idx + 1
            raw_frames.insert(insert_at, {
                "session_id": sid,
                "kind": "session",
                "label": None,
                "device_id": s.get("device_id") or anchor["device_id"],
                "prose_hash": anchor["prose_hash"],
                "is_live": False,
                "html": anchor["html"],
                "lines": list(anchor["lines"]),
                "line_to_block": list(anchor["line_to_block"]),
                "line_word_base": list(anchor["line_word_base"]),
            })
            for existing_sid, existing_idx in list(latest_idx_by_sid.items()):
                if existing_idx >= insert_at:
                    latest_idx_by_sid[existing_sid] = existing_idx + 1
            latest_idx_by_sid[sid] = insert_at
            has_frame.add(sid)

    # Find an open unsealed session on this device if live text extends past last snapshot
    open_sess = None
    for s in reversed(sess_rows):
        if not s["session_hash"] and s["device_id"] == sync_core.DEVICE_ID:
            open_sess = s
            break
    append_live = (not raw_frames or raw_frames[-1]["lines"] != live_lines)
    if not append_live and include_in_session and open_sess and open_sess.get("focus_mode") != "kamikaze":
        open_ops = ops_by_sess.get(open_sess["id"], [])
        if open_ops and build_mid_session_frames(
            raw_frames[-1]["html"], live_html, open_ops, raw_frames[-1]["lines"], live_lines
        ):
            append_live = True
    if append_live:
        raw_frames.append({
            "session_id": open_sess["id"] if open_sess else None,
            "kind": "live",
            "label": None,
            "device_id": sync_core.DEVICE_ID,
            "prose_hash": hashlib.sha256(live_md.encode("utf-8")).hexdigest(),
            "is_live": True,
            "html": live_html,
            "lines": live_lines,
            "line_to_block": live_blocks,
            "line_word_base": live_word_base,
        })

    parents = compute_frame_parents(raw_frames, sess_rows, sync_core.DEVICE_ID)
    for fi, rf in enumerate(raw_frames):
        rf["eff_sid"] = resolve_frame_session_id(raw_frames, parents, fi)

    if include_in_session and raw_frames:
        expanded_raw: List[Dict[str, Any]] = []
        expanded_parents: List[int] = []
        idx_map: Dict[int, int] = {}

        for fi, rf in enumerate(raw_frames):
            p_orig = parents[fi]
            p_mapped = idx_map.get(p_orig, -1) if p_orig >= 0 else -1
            eff_sid = rf.get("eff_sid")
            sr = sess_by_id.get(eff_sid) if eff_sid else None
            is_start = (
                fi + 1 < len(raw_frames)
                and rf["kind"] != "live"
                and raw_frames[fi + 1]["kind"] != "live"
                and bool(eff_sid)
                and eff_sid == raw_frames[fi + 1].get("eff_sid")
            )
            eligible = (
                fi > 0
                and not is_start
                and bool(eff_sid)
                and sr is not None
                and sr.get("focus_mode") != "kamikaze"
                and rf["kind"] not in ("restore", "find_replace", "merge")
                and p_orig >= 0
                and bool(ops_by_sess.get(eff_sid))
            )
            if eligible:
                mids = build_mid_session_frames(
                    raw_frames[p_orig]["html"],
                    rf["html"],
                    ops_by_sess[eff_sid],
                    raw_frames[p_orig]["lines"],
                    rf["lines"],
                )
                for m in mids:
                    expanded_raw.append({
                        "session_id": eff_sid,
                        "eff_sid": eff_sid,
                        "kind": "mid",
                        "label": None,
                        "device_id": rf["device_id"],
                        "prose_hash": None,
                        "is_live": False,
                        "html": "",
                        "lines": m["lines"],
                        "line_to_block": m["line_to_block"],
                        "line_word_base": m["line_word_base"],
                    })
                    expanded_parents.append(p_mapped)
                    p_mapped = len(expanded_raw) - 1

            expanded_raw.append(rf)
            expanded_parents.append(p_mapped)
            end_idx = len(expanded_raw) - 1

            # Zero-net-change sealed session at frame 0 (session_end deduped against start)
            if (
                fi == 0
                and not is_start
                and rf["kind"] == "session"
                and bool(eff_sid)
                and sr is not None
                and sr.get("focus_mode") != "kamikaze"
                and bool(ops_by_sess.get(eff_sid))
            ):
                mids = build_mid_session_frames(
                    rf["html"], rf["html"], ops_by_sess[eff_sid], rf["lines"], rf["lines"]
                )
                if mids:
                    p_cur = end_idx
                    for m in mids:
                        expanded_raw.append({
                            "session_id": eff_sid,
                            "eff_sid": eff_sid,
                            "kind": "mid",
                            "label": None,
                            "device_id": rf["device_id"],
                            "prose_hash": None,
                            "is_live": False,
                            "html": "",
                            "lines": m["lines"],
                            "line_to_block": m["line_to_block"],
                            "line_word_base": m["line_word_base"],
                        })
                        expanded_parents.append(p_cur)
                        p_cur = len(expanded_raw) - 1
                    expanded_raw.append({
                        **rf,
                        "lines": list(rf["lines"]),
                        "line_to_block": list(rf["line_to_block"]),
                        "line_word_base": list(rf["line_word_base"]),
                    })
                    expanded_parents.append(p_cur)
                    end_idx = len(expanded_raw) - 1

            idx_map[fi] = end_idx

        raw_frames = expanded_raw
        parents = expanded_parents

    # Detect pasted line ranges BEFORE rune redaction so paste replay & badges work in censored mode too.
    for fi, rf in enumerate(raw_frames):
        eff_sid = rf.get("eff_sid")
        if fi == 0 or not eff_sid or rf["kind"] in ("restore", "find_replace", "merge"):
            continue
        p_idx = parents[fi]
        if p_idx < 0:
            continue
        s_ops = ops_by_sess.get(eff_sid, [])
        paste_lines = set()
        paste_pieces = []
        human_lines = set()
        for o in s_ops:
            raw_txt = (o["text_content"] or "").replace("\r\n", "\n").replace("\ufffc", "\n").replace("\u00a0", " ")
            if o["op_type"] == "paste" or o["source"] == "paste":
                for ln in raw_txt.split("\n"):
                    t = ln.strip()
                    if t:
                        paste_lines.add(t)
                        if len(t) >= 16:
                            paste_pieces.append(t)
            elif o["op_type"] == "insert" and o["source"] != "paste":
                t = raw_txt.strip()
                if t:
                    human_lines.add(t)
        if not paste_lines:
            continue
        prev_lines = raw_frames[p_idx]["lines"]
        cur_lines = rf["lines"]
        sm = difflib.SequenceMatcher(None, prev_lines, cur_lines, autojunk=False)
        matched_indices: List[int] = []
        for tag, _i1, _i2, j1, j2 in sm.get_opcodes():
            if tag not in ("insert", "replace"):
                continue
            for li in range(j1, j2):
                norm_ln = cur_lines[li].replace("\u00a0", " ").strip()
                if not norm_ln:
                    continue
                is_paste = (
                    (norm_ln in paste_lines and (len(norm_ln) >= 16 or norm_ln not in human_lines))
                    or (len(norm_ln) >= 24 and any(piece in norm_ln or norm_ln in piece for piece in paste_pieces))
                    or (len(norm_ln) >= 14 and norm_ln not in human_lines and any(
                        piece.startswith(norm_ln[:14]) or piece.endswith(norm_ln[-14:])
                        for piece in paste_pieces
                    ))
                    or (len(norm_ln) >= 28 and norm_ln not in human_lines and any(
                        norm_ln[len(norm_ln) // 4 : len(norm_ln) // 4 + 16] in piece
                        for piece in paste_pieces
                    ))
                )
                if is_paste:
                    matched_indices.append(li)
        if matched_indices:
            ranges: List[List[int]] = []
            for li in matched_indices:
                if ranges and ranges[-1][1] + 1 == li:
                    ranges[-1][1] = li
                else:
                    ranges.append([li, li])
            rf["pf"] = ranges

    is_censored = mode in ("censored", "censored_verifiable")
    include_ops = mode == "verifiable"
    include_receipts = mode in ("verifiable", "censored_verifiable")

    # Redact historical frames if censored mode (keep final frame unredacted)
    if is_censored and len(raw_frames) > 1:
        for fi in range(len(raw_frames) - 1):
            raw_frames[fi]["lines"] = censor_paras_against_final(
                raw_frames[fi]["lines"], final_para_set, final_word_set, salt
            )

    frames_out: List[Dict[str, Any]] = []
    for fi, rf in enumerate(raw_frames):
        p_idx = parents[fi]
        fobj: Dict[str, Any] = {"k": rf["kind"], "p": p_idx}
        eff_sid = rf.get("eff_sid") or rf.get("session_id")
        if eff_sid and eff_sid in sess_alias:
            fobj["s"] = sess_alias[eff_sid]
        if rf["device_id"] and rf["device_id"] in device_aliases:
            fobj["dev"] = device_aliases[rf["device_id"]]
        if rf["label"] and not is_censored:
            fobj["l"] = rf["label"]
        if rf.get("pf"):
            fobj["pf"] = rf["pf"]

        lines = rf["lines"]
        n_lines = len(lines)
        if rf["line_to_block"] != list(range(n_lines)) or any(w != 0 for w in rf["line_word_base"]):
            fobj["m"] = {"b": rf["line_to_block"], "w": rf["line_word_base"]}

        if fi == 0 or p_idx < 0:
            fobj["b"] = lines
        else:
            fobj["d"] = diff_paras_compact(raw_frames[p_idx]["lines"], lines)
        frames_out.append(fobj)

    # Sessions + stats + proof
    typed_words = 0
    deleted_words = 0
    total_time_ms = 0
    sessions_out: List[Dict[str, Any]] = []
    proof_ops: Dict[str, Any] = {}

    for sr in sess_rows:
        sid = sr["id"]
        s_alias = sess_alias[sid]
        d_alias = device_aliases.get(sr["device_id"], "d0")
        s_ops = ops_by_sess.get(sid, [])

        sobj: Dict[str, Any] = {
            "id": s_alias,
            "n": sr["session_num"],
            "dev": d_alias,
            "t0": sr["start_time"],
        }
        if sr["end_time"]:
            sobj["t1"] = sr["end_time"]
        if sr["focus_mode"]:
            sobj["fm"] = sr["focus_mode"]
            if sr["focus_category"]:
                sobj["fc"] = sr["focus_category"]
            if sr["focus_goal"] is not None:
                sobj["fg"] = sr["focus_goal"]
            if sr["focus_completed"] is not None:
                sobj["ok"] = bool(sr["focus_completed"])
        if sr["session_hash"]:
            sobj["h"] = sr["session_hash"]
        if sr["previous_session_hash"]:
            sobj["ph"] = sr["previous_session_hash"]

        if sr["wpm_trace"]:
            try:
                wpm_raw = json.loads(sr["wpm_trace"])
                packed_wpm = pack_wpm_trace(wpm_raw)
                if packed_wpm:
                    sobj["w"] = packed_wpm
            except Exception:
                pass

        # Provenance tally + Kamikaze bursts + paste count + marker event + session stats
        src_tally: Dict[str, List[int]] = {}
        kami_bursts: List[Dict[str, Any]] = []
        active_kami: Optional[Dict[str, Any]] = None
        kami_del_words = 0
        pasted_words = 0
        marker_ev: Optional[Dict[str, Any]] = None

        if s_ops:
            for o in s_ops:
                otype = o["op_type"]
                if otype in MARKER_OPS:
                    if otype == RESTORE_OP:
                        rp = parse_restore_payload(o["text_content"]) or {}
                        marker_ev = {"kind": "restore", "from_time": rp.get("from_time")}
                    elif otype == FIND_REPLACE_OP:
                        fp = parse_find_replace_payload(o["text_content"]) or {}
                        q = fp.get("query") or ""
                        rep = fp.get("replacement") or ""
                        if is_censored:
                            if q and q.lower() not in final_text.lower():
                                q = censor_text_to_runes(q, final_word_set, salt)
                            if rep and rep.lower() not in final_text.lower():
                                rep = censor_text_to_runes(rep, final_word_set, salt)
                        marker_ev = {
                            "kind": "find_replace",
                            "query": q,
                            "replacement": rep,
                            "count": fp.get("count", 0),
                            "origin": fp.get("origin"),
                            "undone": bool(fp.get("undone")),
                        }
                    elif otype == MERGE_OP:
                        mp = parse_merge_payload(o["text_content"]) or {}
                        marker_ev = {"kind": "merge", "resolution": mp.get("resolution")}
                    continue

                dur = o["duration_ms"] or 0
                total_time_ms += dur
                if otype in ("insert", "paste"):
                    if active_kami and active_kami["words"]:
                        kami_bursts.append(active_kami)
                    active_kami = None
                    typed_words += _word_count(o["text_content"])
                    n_ch = len(o["text_content"] or "") or (o["length"] or 0)
                    src = o["source"] or ("paste" if otype == "paste" else "human")
                    if otype == "paste" or src == "paste":
                        pasted_words += _word_count((o["text_content"] or "").replace("\ufffc", " "))
                    if n_ch > 0:
                        pk = str(o["para_index"] or 0)
                        arr = src_tally.setdefault(pk, [0, 0, 0])
                        slot = 1 if src == "paste" else (2 if src == "machine" else 0)
                        arr[slot] += n_ch
                elif otype == "delete":
                    deleted_words += _word_count(o["text_content"])
                    if sr["focus_mode"] == "kamikaze" and o["source"] == "machine" and (o["text_content"] or "").strip():
                        toks = (o["text_content"] or "").strip().split()
                        kami_del_words += len(toks)
                        p_i = int(o["para_index"] or 0)
                        raw_off = o["char_offset"]
                        off = int(raw_off) if raw_off is not None else None
                        if active_kami and active_kami["para"] == p_i and active_kami["offset"] is not None and off is not None and off <= active_kami["offset"]:
                            active_kami["words"] = (toks + active_kami["words"])[:_KAMIKAZE_WORD_CAP_PER_PARA]
                            active_kami["offset"] = off
                        else:
                            if active_kami and active_kami["words"]:
                                kami_bursts.append(active_kami)
                            active_kami = {
                                "para": p_i,
                                "offset": off,
                                "words": toks[:_KAMIKAZE_WORD_CAP_PER_PARA],
                            }
                    else:
                        if active_kami and active_kami["words"]:
                            kami_bursts.append(active_kami)
                        active_kami = None
            if active_kami and active_kami["words"]:
                kami_bursts.append(active_kami)
                active_kami = None
        elif sr["summary_json"]:
            try:
                tot = (json.loads(sr["summary_json"]) or {}).get("totals") or {}
                typed_words += int(tot.get("typed_words", 0))
                deleted_words += int(tot.get("deleted_words", 0))
                total_time_ms += int(tot.get("time_ms", 0))
            except Exception:
                pass

        if src_tally:
            sobj["src"] = src_tally
        if kami_bursts:
            bursts = []
            for b in kami_bursts:
                txt = " ".join(b["words"])
                if is_censored:
                    txt = censor_text_to_runes(txt, final_word_set, salt)
                if b["offset"] is not None:
                    bursts.append([b["para"], txt, b["offset"]])
                else:
                    bursts.append([b["para"], txt])
            sobj["kb"] = bursts
            sobj["kd"] = kami_del_words
        if pasted_words > 0:
            sobj["pd"] = pasted_words
        if marker_ev:
            sobj["ev"] = marker_ev

        sessions_out.append(sobj)

        if include_ops:
            t0_ms = _try_parse_utc_ms(s_ops[0]["timestamp"]) if s_ops else None
            if t0_ms is not None and _fmt_utc_ms(t0_ms) != s_ops[0]["timestamp"]:
                t0_ms = None
            prev_ms = t0_ms
            packed_rows = []
            for o in s_ops:
                ts = o["timestamp"]
                p_ms = _try_parse_utc_ms(ts)
                if prev_ms is not None and p_ms is not None and _fmt_utc_ms(p_ms) == ts:
                    t_slot: Any = p_ms - prev_ms
                    prev_ms = p_ms
                else:
                    t_slot = ts
                    if p_ms is not None and _fmt_utc_ms(p_ms) == ts:
                        prev_ms = p_ms
                src_str = o["source"] or ("paste" if o["op_type"] == "paste" else "human")
                packed_rows.append([
                    t_slot,
                    OP_CODE.get(o["op_type"], o["op_type"]),
                    int(o["para_index"] or 0),
                    int(o["char_offset"] or 0),
                    int(o["length"] or 0),
                    o["text_content"],
                    int(o["duration_ms"] or 0),
                    SRC_CODE.get(src_str, 0),
                ])
            proof_ops[s_alias] = {"t0_ms": t0_ms, "rows": packed_rows}

    ch_obj: Dict[str, Any] = {
        "id": cid,
        "num": chap_row["chapter_number"] or 0,
        "title": chap_row["title"] or f"Chapter {cid}",
        "words_final": len(final_text.split()),
        "sessions": sessions_out,
        "frames": frames_out,
    }

    if include_receipts:
        cur.execute(
            "SELECT session_id, kind, anchored_hash, previous_hash, client_time, "
            "       server_time, server_signature, key_id, status, tsa_token "
            "FROM server_receipts WHERE chapter_id=? ORDER BY created_at ASC, rowid ASC",
            (cid,),
        )
        receipts_out = [{
            "s": sess_alias.get(r["session_id"], r["session_id"]),
            "kind": r["kind"],
            "hash": r["anchored_hash"],
            "prev": r["previous_hash"],
            "client_time": r["client_time"],
            "server_time": r["server_time"],
            "sig": r["server_signature"],
            "key_id": r["key_id"],
            "status": r["status"],
            "tsa_token": r["tsa_token"],
        } for r in cur.fetchall()]
        if include_ops:
            ch_obj["proof"] = {"ops": proof_ops, "receipts": receipts_out}
        else:
            ch_obj["proof"] = {"kind": "receipts_only", "receipts": receipts_out}

    ch_stats = {
        "sessions": len(sessions_out),
        "frames": len(frames_out),
        "words_final": ch_obj["words_final"],
        "typed_words": typed_words,
        "deleted_words": deleted_words,
        "time_ms": total_time_ms,
    }
    return ch_obj, ch_stats


def export_flptm(
    project_path: str,
    dest_path: Optional[str] = None,
    chapter_id: Optional[str] = None,
    mode: str = "replay",
    export_format: str = "flptm",
    chapter_ids: Optional[List[Any]] = None,
    include_in_session: bool = True,
) -> Dict[str, Any]:
    """Build (and optionally write) a .flptm v1 replay package or standalone .html for one chapter, selected chapters, or the whole book."""
    mode_norm = (mode or "replay").strip().lower()
    if mode_norm not in MODES:
        raise ValueError(f"Unsupported .flptm mode: {mode!r} (expected replay, censored, verifiable, or censored_verifiable)")
    fmt_norm = (export_format or "flptm").strip().lower()
    if fmt_norm not in EXPORT_FORMATS:
        raise ValueError(f"Unsupported .flptm export format: {export_format!r} (expected flptm or html)")

    from routes.pentimento import _get_db as _pentimento_db

    conn = _pentimento_db(project_path)
    cur = conn.cursor()

    try:
        # Project title
        title = os.path.basename(os.path.abspath(project_path)) or "FleshNote"
        try:
            cur.execute("SELECT config_value FROM project_config WHERE config_key='project_name'")
            row = cur.fetchone()
            if row and str(row["config_value"]).strip():
                title = str(row["config_value"]).strip()
        except Exception:
            pass

        if chapter_id is not None:
            cur.execute(
                "SELECT id, chapter_number, title, md_filename, word_count "
                "FROM chapters WHERE id=? AND deleted=0",
                (str(chapter_id),),
            )
            chap_rows = cur.fetchall()
            if not chap_rows:
                raise FileNotFoundError(f"Chapter {chapter_id} not found")
            scope = "chapter"
        else:
            cur.execute(
                "SELECT id, chapter_number, title, md_filename, word_count "
                "FROM chapters WHERE deleted=0 ORDER BY chapter_number ASC, id ASC"
            )
            all_rows = cur.fetchall()
            if chapter_ids is not None:
                wanted = {str(c) for c in chapter_ids}
                chap_rows = [r for r in all_rows if str(r["id"]) in wanted]
                if not chap_rows:
                    raise ValueError("No matching chapters selected for export")
                if len(chap_rows) == 1 and len(all_rows) > 1:
                    scope = "chapter"
                elif len(chap_rows) < len(all_rows):
                    scope = "selection"
                else:
                    scope = "book"
            else:
                chap_rows = all_rows
                scope = "book"

        dir_map = device_directory(cur)
        # Ensure current device is included even if only live frames exist
        if sync_core.DEVICE_ID not in dir_map:
            dir_map[sync_core.DEVICE_ID] = {"kind": "desktop", "ordinal": len(dir_map) + 1}

        device_aliases: Dict[str, str] = {}
        devices_out: Dict[str, Dict[str, Any]] = {}
        sorted_devs = sorted(dir_map.keys(), key=lambda d: (dir_map[d].get("ordinal") or 999, d))
        for idx, raw_dev in enumerate(sorted_devs):
            alias = f"d{idx}"
            device_aliases[raw_dev] = alias
            devices_out[alias] = {
                "kind": dir_map[raw_dev].get("kind") or "desktop",
                "ordinal": dir_map[raw_dev].get("ordinal") or (idx + 1),
            }

        salt = os.urandom(16)
        chapters_out: List[Dict[str, Any]] = []
        totals = {
            "chapters": 0,
            "sessions": 0,
            "frames": 0,
            "words_final": 0,
            "typed_words": 0,
            "deleted_words": 0,
            "time_ms": 0,
        }

        for crow in chap_rows:
            ch_obj, ch_stats = _build_chapter_export(
                cur, project_path, crow, mode_norm, device_aliases, salt,
                include_in_session=include_in_session,
            )
            chapters_out.append(ch_obj)
            totals["chapters"] += 1
            for k in ("sessions", "frames", "words_final", "typed_words", "deleted_words", "time_ms"):
                totals[k] += ch_stats[k]
    finally:
        conn.close()

    is_censored = mode_norm in ("censored", "censored_verifiable")
    payload: Dict[str, Any] = {
        "v": FORMAT_VERSION,
        "mode": mode_norm,
        "redacted": is_censored,
        "created_at": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "book": {
            "title": title,
            "scope": scope,
            "totals": totals,
        },
        "devices": devices_out,
        "chapters": chapters_out,
    }

    blob = encode_flptm(payload)
    if fmt_norm == "html":
        import flptm_html
        out_bytes = flptm_html.render_standalone_html(blob, payload).encode("utf-8")
    else:
        out_bytes = blob

    if dest_path:
        parent = os.path.dirname(os.path.abspath(dest_path))
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp_path = f"{dest_path}.tmp"
        with open(tmp_path, "wb") as f:
            f.write(out_bytes)
        os.replace(tmp_path, dest_path)

    res: Dict[str, Any] = {
        "status": "ok",
        "path": dest_path,
        "byte_size": len(out_bytes),
        "format": fmt_norm,
        "mode": mode_norm,
        "redacted": is_censored,
        "chapters": totals["chapters"],
        "sessions": totals["sessions"],
        "frames": totals["frames"],
    }
    if fmt_norm == "html":
        res["flptm_byte_size"] = len(blob)
    return res
