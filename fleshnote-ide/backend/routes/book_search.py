"""Find and replace text across every chapter of a book."""

import hashlib
import html
import os
import re
import uuid

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

import sync_core
from process_history import finalize_chapter_replace, prepare_chapter_for_replace
from project_io import safe_md_path
from routes.pentimento import _get_db as _pentimento_db, _spawn_anchor

router = APIRouter()

MAX_RESULTS = 2000
CONTEXT_CHARS = 90
MAX_UNDO_RECORDS = 20

_undo_records = {}

_MARKER_RE = re.compile(r'\{\{[^{}|]+\|[^{}]*\}\}')
_TAG_RE = re.compile(r'<[^>]+>')
_BLOCK_TAG_RE = re.compile(r'</?(p|div|h[1-6]|li|blockquote)\b', re.IGNORECASE)
_BR_TAG_RE = re.compile(r'<br\s*/?>', re.IGNORECASE)
_ENTITY_RE = re.compile(r'&(#\d+|#x[0-9a-fA-F]+|[a-zA-Z]+);')


class BookSearchRequest(BaseModel):
    project_path: str
    query: str
    case_sensitive: bool = False


class BookReplaceRequest(BaseModel):
    project_path: str
    query: str
    replacement: str = ""
    case_sensitive: bool = False
    preserve_case: bool = False
    match_ids: list[str] = []
    chapter_ids: list[str] | None = None


class BookUndoRequest(BaseModel):
    project_path: str
    undo_token: str


def _display_text(md: str):
    """Build the text a reader sees, with markdown offsets and markup segments.

    Entity/twist markers contribute only their visible label, HTML tags contribute
    nothing (block tags become a newline). `seg_ids` changes whenever entering or
    leaving a marker or crossing an HTML tag so replacements never cut across
    markup boundaries. `markers` maps each visible index inside a marker label
    to (marker_start, marker_end, label_start, label_end).
    """
    chars = []
    starts = []
    ends = []
    seg_ids = []
    markers = []
    seg = 0
    i = 0
    n = len(md)
    while i < n:
        if md.startswith('{{', i):
            marker = _MARKER_RE.match(md, i)
            if marker:
                seg += 1
                raw = marker.group(0)
                pipe = raw.find('|')
                m_start = i
                m_end = i + len(raw)
                label_md_start = i + pipe + 1
                label_md_end = m_end - 2
                marker_meta = (m_start, m_end, label_md_start, label_md_end)
                j = label_md_start
                while j < label_md_end:
                    if md[j] == '&':
                        ent = _ENTITY_RE.match(md, j, label_md_end)
                        if ent:
                            raw_ent = ent.group(0)
                            for ch in html.unescape(raw_ent):
                                chars.append(ch)
                                starts.append(j)
                                ends.append(j + len(raw_ent))
                                seg_ids.append(seg)
                                markers.append(marker_meta)
                            j += len(raw_ent)
                            continue
                    chars.append(md[j])
                    starts.append(j)
                    ends.append(j + 1)
                    seg_ids.append(seg)
                    markers.append(marker_meta)
                    j += 1
                seg += 1
                i = m_end
                continue
        if md[i] == '<':
            tag = _TAG_RE.match(md, i)
            if tag:
                raw = tag.group(0)
                seg += 1
                if _BLOCK_TAG_RE.match(raw) or _BR_TAG_RE.match(raw):
                    if chars and chars[-1] != '\n':
                        chars.append('\n')
                        starts.append(i)
                        ends.append(i + len(raw))
                        seg_ids.append(seg)
                        markers.append(None)
                        seg += 1
                i += len(raw)
                continue
        if md[i] == '&':
            entity = _ENTITY_RE.match(md, i)
            if entity:
                raw = entity.group(0)
                for ch in html.unescape(raw):
                    chars.append(ch)
                    starts.append(i)
                    ends.append(i + len(raw))
                    seg_ids.append(seg)
                    markers.append(None)
                i += len(raw)
                continue
        chars.append(md[i])
        starts.append(i)
        ends.append(i + 1)
        seg_ids.append(seg)
        markers.append(None)
        i += 1
    return ''.join(chars), starts, ends, seg_ids, markers


def _iter_chapters(project_path: str):
    """Yield (chapter row, safe md path, file content) for every live chapter."""
    conn = _pentimento_db(project_path)
    try:
        rows = conn.execute(
            "SELECT id, chapter_number, title, md_filename FROM chapters "
            "WHERE deleted = 0 ORDER BY chapter_number ASC"
        ).fetchall()
    finally:
        conn.close()

    for row in rows:
        if not row["md_filename"]:
            continue
        path = safe_md_path(os.path.join(project_path, "md"), row["md_filename"])
        if not path or not os.path.exists(path):
            continue
        with open(path, "r", encoding="utf-8") as f:
            yield row, path, f.read()


def _match_regex(query: str, case_sensitive: bool):
    return re.compile(re.escape(query), 0 if case_sensitive else re.IGNORECASE)


def _apply_case(matched: str, replacement: str) -> str:
    """Adapt `replacement` capitalization to mirror `matched` when keep-capitalization is on."""
    if not replacement or not matched:
        return replacement
    cased = [ch for ch in matched if ch.isalpha()]
    if not cased:
        return replacement
    if matched.isupper():
        return replacement.upper()
    if matched.islower():
        return replacement.lower()
    words = [w for w in re.split(r'\s+', matched.strip()) if any(c.isalpha() for c in w)]
    if len(words) > 1 and all(w[0].isupper() and (len(w) == 1 or w[1:].islower()) for w in words):
        return re.sub(r'(\S+)', lambda m: m.group(1)[0].upper() + m.group(1)[1:].lower(), replacement)
    first_alpha = next((i for i, ch in enumerate(matched) if ch.isalpha()), None)
    if first_alpha is not None and matched[first_alpha].isupper() and matched[first_alpha + 1:].islower():
        for idx, ch in enumerate(replacement):
            if ch.isalpha():
                return replacement[:idx] + ch.upper() + replacement[idx + 1:]
    return replacement


def _escape_for_md(text: str, in_marker: bool) -> str:
    escaped = html.escape(text, quote=False)
    if in_marker:
        escaped = escaped.replace("}", "&#125;")
    return escaped


def _apply_replacements(content: str, matches, replacement: str, preserve_case: bool):
    """Apply matched spans in `content` without splitting tags or {{...|...}} markers.

    Returns (new_content, applied_map) where `applied_map` maps match_id -> visible
    replacement string used for that match.
    """
    _, starts, ends, seg_ids, markers = _display_text(content)
    edits = []
    touched_markers = set()
    applied_map = {}

    for match_id, m_start, m_end, matched_text in matches:
        vis_rep = _apply_case(matched_text, replacement) if preserve_case else replacement
        applied_map[match_id] = vis_rep

        # Split [m_start, m_end) into contiguous markup segments so no tag or
        # {{type:id|...}} delimiter is ever overwritten.
        runs = []
        pos = m_start
        while pos < m_end:
            cur_seg = seg_ids[pos]
            r_end = pos + 1
            while r_end < m_end and seg_ids[r_end] == cur_seg:
                r_end += 1
            runs.append((pos, r_end))
            pos = r_end

        for idx, (r_start, r_end) in enumerate(runs):
            md_start = starts[r_start]
            md_end = ends[r_end - 1]
            marker_meta = markers[r_start]
            if marker_meta is not None:
                touched_markers.add(marker_meta)
            chunk = _escape_for_md(vis_rep, marker_meta is not None) if idx == 0 else ""
            edits.append((md_start, md_end, chunk))

    # Apply edits right-to-left, and unwrap any marker whose label became empty
    # (empty {{char:id|}} fails _entity_md_to_html on reload).
    new_content = content
    for md_start, md_end, chunk in sorted(edits, key=lambda e: (e[0], e[1]), reverse=True):
        new_content = new_content[:md_start] + chunk + new_content[md_end:]

    # Re-scan any empty {{type:id|}} markers created by clearing a label.
    if touched_markers:
        new_content = re.sub(
            r'\{\{(?:char|loc|item|lore|group|quicknote|annotation|twist|foreshadow|knowledge|relationship|milestone|time):[^|}]+\|\}\}',
            '',
            new_content,
        )

    return new_content, applied_map


def _sync_chapter_prose(cursor, chapter_id, content):
    from routes.chapters import (
        _update_entity_appearances,
        _update_foreshadowings,
        _update_knowledge_offsets,
        _update_relationship_offsets,
        _update_milestone_offsets,
    )

    _update_entity_appearances(cursor, chapter_id, content)
    _update_foreshadowings(cursor, chapter_id, content)
    _update_knowledge_offsets(cursor, chapter_id, content)
    _update_relationship_offsets(cursor, chapter_id, content)
    _update_milestone_offsets(cursor, chapter_id, content)

    text, _, _, _, _ = _display_text(content)
    word_count = len(text.split())
    cursor.execute(
        "UPDATE chapters SET word_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        (word_count, chapter_id),
    )
    prose_hash = hashlib.sha256(content.encode("utf-8")).hexdigest()
    sync_core.log_change(cursor, "chapters", chapter_id, {
        "word_count": word_count,
        "prose_hash": prose_hash,
    })


@router.post("/api/project/book/search")
def search_book(req: BookSearchRequest):
    """Search the visible prose of every chapter, with a little context either side."""
    if not req.query:
        return {"results": [], "total": 0, "truncated": False}

    results = []
    truncated = False
    regex = _match_regex(req.query, req.case_sensitive)
    for row, _, content in _iter_chapters(req.project_path):
        text, _, _, _, _ = _display_text(content)
        for match in regex.finditer(text):
            if len(results) >= MAX_RESULTS:
                truncated = True
                break
            before = text[max(0, match.start() - CONTEXT_CHARS):match.start()].replace('\n', ' ')
            after = text[match.end():match.end() + CONTEXT_CHARS].replace('\n', ' ')
            results.append({
                "id": f"{row['id']}:{match.start()}",
                "chapter_id": row["id"],
                "chapter_number": row["chapter_number"],
                "chapter_title": row["title"] or "",
                "match": text[match.start():match.end()],
                "before": before,
                "after": after,
                "word_offset": len(text[:match.start()].split()),
                "char_offset": len(text[:match.start()].replace('\n', '')),
            })
        if truncated:
            break

    return {"results": results, "total": len(results), "truncated": truncated}


@router.post("/api/project/book/replace")
def replace_book(req: BookReplaceRequest):
    """Replace matches across selected chapters. `match_ids` further restricts
    the batch; an empty list replaces every match in the selected chapters."""
    if not req.query:
        raise HTTPException(status_code=400, detail="Search term is required")

    allowed_ids = set(req.match_ids) if req.match_ids else None
    allowed_chapters = {str(cid) for cid in req.chapter_ids} if req.chapter_ids is not None else None
    regex = _match_regex(req.query, req.case_sensitive)

    # Compute all replacements in memory first so no disk write happens if anything raises.
    pending = []
    applied_all = {}
    for row, path, content in _iter_chapters(req.project_path):
        if allowed_chapters is not None and str(row["id"]) not in allowed_chapters:
            continue
        text, _, _, _, _ = _display_text(content)
        ch_matches = []
        for match in regex.finditer(text):
            match_id = f"{row['id']}:{match.start()}"
            if allowed_ids is not None and match_id not in allowed_ids:
                continue
            ch_matches.append((match_id, match.start(), match.end(), text[match.start():match.end()]))
        if not ch_matches:
            continue

        new_content, ch_applied = _apply_replacements(
            content, ch_matches, req.replacement, req.preserve_case
        )
        applied_all.update(ch_applied)
        pending.append({
            "chapter_id": row["id"],
            "path": path,
            "before": content,
            "after": new_content,
            "count": len(ch_matches),
        })

    replaced = sum(p["count"] for p in pending)
    touched_chapters = [p["chapter_id"] for p in pending]
    undo_patches = [
        {"chapter_id": p["chapter_id"], "before": p["before"], "after": p["after"], "count": p["count"]}
        for p in pending
    ]

    receipts_to_anchor = []
    written_files = []
    if pending:
        conn = _pentimento_db(req.project_path)
        try:
            cursor = conn.cursor()
            for item in pending:
                receipts_to_anchor.extend(
                    prepare_chapter_for_replace(cursor, req.project_path, item["chapter_id"], sync_core.DEVICE_ID)
                )
                with open(item["path"], "w", encoding="utf-8") as f:
                    f.write(item["after"])
                written_files.append((item["path"], item["before"]))

                _sync_chapter_prose(cursor, item["chapter_id"], item["after"])

                receipts_to_anchor.extend(
                    finalize_chapter_replace(
                        cursor,
                        req.project_path,
                        item["chapter_id"],
                        sync_core.DEVICE_ID,
                        req.query,
                        req.replacement,
                        item["count"],
                        item["after"],
                        item["before"],
                        origin="book_search",
                        undone=False,
                    )
                )
            conn.commit()
        except Exception:
            conn.rollback()
            for p_path, old_text in reversed(written_files):
                try:
                    with open(p_path, "w", encoding="utf-8") as f:
                        f.write(old_text)
                except OSError:
                    pass
            raise
        finally:
            conn.close()

        for rid in receipts_to_anchor:
            _spawn_anchor(req.project_path, rid)

    undo_token = None
    if undo_patches:
        undo_token = uuid.uuid4().hex
        _undo_records[undo_token] = {
            "project_path": os.path.realpath(req.project_path),
            "query": req.query,
            "replacement": req.replacement,
            "patches": undo_patches,
        }
        while len(_undo_records) > MAX_UNDO_RECORDS:
            _undo_records.pop(next(iter(_undo_records)))

    return {
        "status": "ok",
        "replaced": replaced,
        "chapters": touched_chapters,
        "undo_token": undo_token,
        "applied_replacements": applied_all,
    }


@router.post("/api/project/book/undo/status")
def undo_status(req: BookUndoRequest):
    rec = _undo_records.get(req.undo_token)
    available = bool(rec and rec["project_path"] == os.path.realpath(req.project_path))
    return {"available": available}


@router.post("/api/project/book/undo")
def undo_book_replace(req: BookUndoRequest):
    """Restore the chapter snapshots captured by a Replace All.

    Chapters edited since the replace are left alone so a newer edit is never
    overwritten by an undo.
    """
    rec = _undo_records.get(req.undo_token)
    if rec is None or rec["project_path"] != os.path.realpath(req.project_path):
        raise HTTPException(status_code=404, detail="Undo is no longer available")
    _undo_records.pop(req.undo_token, None)

    conn = _pentimento_db(req.project_path)
    undone = 0
    skipped = 0
    receipts_to_anchor = []
    written_files = []
    try:
        cursor = conn.cursor()
        for patch in rec["patches"]:
            row = cursor.execute(
                "SELECT md_filename FROM chapters WHERE id = ? AND deleted = 0",
                (patch["chapter_id"],),
            ).fetchone()
            if not row or not row["md_filename"]:
                skipped += 1
                continue
            path = safe_md_path(os.path.join(req.project_path, "md"), row["md_filename"])
            if not path or not os.path.exists(path):
                skipped += 1
                continue
            with open(path, "r", encoding="utf-8") as f:
                current = f.read()
            if current != patch["after"]:
                skipped += 1
                continue

            receipts_to_anchor.extend(
                prepare_chapter_for_replace(cursor, req.project_path, patch["chapter_id"], sync_core.DEVICE_ID)
            )
            with open(path, "w", encoding="utf-8") as f:
                f.write(patch["before"])
            written_files.append((path, current))

            _sync_chapter_prose(cursor, patch["chapter_id"], patch["before"])

            receipts_to_anchor.extend(
                finalize_chapter_replace(
                    cursor,
                    req.project_path,
                    patch["chapter_id"],
                    sync_core.DEVICE_ID,
                    rec["replacement"],
                    rec["query"],
                    patch.get("count", 1),
                    patch["before"],
                    patch["after"],
                    origin="undo",
                    undone=True,
                )
            )
            undone += 1
        conn.commit()
    except Exception:
        conn.rollback()
        for p_path, after_text in reversed(written_files):
            try:
                with open(p_path, "w", encoding="utf-8") as f:
                    f.write(after_text)
            except OSError:
                pass
        raise
    finally:
        conn.close()

    for rid in receipts_to_anchor:
        _spawn_anchor(req.project_path, rid)

    return {"status": "ok", "undone": undone, "skipped": skipped}
