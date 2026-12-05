"""
FleshNote API — Chapter History (prose rollback / "Edit History")

Pentimento ops are deltas with no anchor text and can't reconstruct past prose, and the
change_log stores only prose *hashes*. So rollback stores real snapshots: the full
zlib-compressed markdown of a chapter at a checkpoint. Snapshots are auto-taken when a
writing session ends (see pentimento.session_end), manually "pinned", or captured just
before a restore (so a restore is itself undoable).

Endpoints:
  history/list     — snapshot timeline for one chapter (no blobs)
  history/preview  — decompress one snapshot → editor HTML (for read-only preview + diff)
  history/pin      — manual snapshot of the current state
  history/restore  — write a snapshot back to disk, return editor HTML (with safety copy)
  history/storage  — snapshot count + bytes for the settings UI
  history/prune    — keep the newest N per chapter (never deletes manual pins)
  history/clear    — wipe snapshots for a chapter or the whole project
"""

import os
import re
import zlib
import uuid
import hashlib
import datetime
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from typing import List, Optional

import sync_core
from sync_core import log_change
from project_io import safe_md_path
from process_history import (FIND_REPLACE_OP, RESTORE_OP, parse_find_replace_payload,
                             parse_restore_payload, record_restore,
                             remember_removed, seal_own_dangling)
from routes.chapters import (
    _get_db,
    _entity_md_to_html, _twist_md_to_html, _knowledge_md_to_html,
    _relationship_md_to_html, _time_md_to_html, _plain_text_to_html,
    _update_entity_appearances, _update_foreshadowings,
    _update_knowledge_offsets, _update_relationship_offsets,
)

router = APIRouter()


# ── Models ──────────────────────────────────────────────────────────────────

class ChapterScoped(BaseModel):
    project_path: str
    chapter_id: str


class SnapshotScoped(BaseModel):
    project_path: str
    snapshot_id: str


class PinRequest(BaseModel):
    project_path: str
    chapter_id: str
    label: Optional[str] = None


class ProjectScoped(BaseModel):
    project_path: str


class PruneRequest(BaseModel):
    project_path: str
    keep_per_chapter: int = 20
    older_than_days: Optional[int] = None


class ClearRequest(BaseModel):
    project_path: str
    chapter_id: Optional[str] = None   # None → whole project


# ── Helpers ─────────────────────────────────────────────────────────────────

def _md_to_html(cursor, md: str) -> str:
    """Rebuild editor HTML from stored markdown — same pipeline as chapter/load."""
    quicknote_types = {}
    try:
        cursor.execute("SELECT id, note_type FROM quick_notes WHERE deleted = 0")
        for qn in cursor.fetchall():
            quicknote_types[str(qn["id"])] = qn["note_type"] or "Note"
    except Exception:
        pass
    content = _plain_text_to_html(md)
    content = _entity_md_to_html(content, quicknote_types)
    content = _twist_md_to_html(content)
    content = _knowledge_md_to_html(content)
    content = _relationship_md_to_html(content)
    content = _time_md_to_html(content)
    return content


def _read_chapter_md(project_path: str, md_filename: Optional[str]) -> str:
    if not md_filename:
        return ""
    md_path = safe_md_path(os.path.join(project_path, "md"), md_filename)
    if md_path and os.path.exists(md_path):
        with open(md_path, "r", encoding="utf-8") as f:
            return f.read()
    return ""


def _create_snapshot(cursor, project_path: str, chapter_id: str, kind: str,
                     label: Optional[str] = None, session_id: Optional[str] = None,
                     session_hash: Optional[str] = None,
                     snapshot_html: Optional[str] = None,
                     force_snapshot: bool = False) -> Optional[str]:
    """Snapshot the chapter's prose (or provided HTML before later auto-saves).
    Returns snapshot id, or None if skipped (unchanged content for a non-manual snapshot,
    or missing chapter)."""
    cursor.execute(
        "SELECT md_filename, word_count FROM chapters WHERE id=? AND deleted=0", (chapter_id,))
    row = cursor.fetchone()
    if not row:
        return None

    if snapshot_html is not None:
        from routes.chapters import content_html_to_md
        md = content_html_to_md(snapshot_html)
        words = len(re.sub(r"<[^>]+>", " ", snapshot_html).split())
    else:
        md = _read_chapter_md(project_path, row["md_filename"])
        words = row["word_count"] or 0
    prose_hash = hashlib.sha256(md.encode("utf-8")).hexdigest()

    # Dedup only auto session snapshots that match this device's most recent one, so
    # idle sessions don't pile up dupes. Manual pins (writer asked) and pre_restore
    # safety copies (must give Undo a deterministic target) are always kept. Frames
    # from other devices (imported by a sync) don't count: a session that starts from
    # text a sync brought in still gets its own start frame, which the replay needs
    # to tell where that session picked up.
    if kind == "session" and not force_snapshot:
        cursor.execute(
            "SELECT prose_hash FROM chapter_snapshots WHERE chapter_id=? AND device_id=? "
            "AND kind NOT IN ('manual', 'pre_restore', 'pre_replace', 'pre_link') "
            "ORDER BY created_at DESC, rowid DESC LIMIT 1", (chapter_id, sync_core.DEVICE_ID))
        last = cursor.fetchone()
        if last and last["prose_hash"] == prose_hash:
            return None

    gz = zlib.compress(md.encode("utf-8"))
    snap_id = str(uuid.uuid4())
    cursor.execute(
        "INSERT INTO chapter_snapshots "
        "(id, chapter_id, created_at, kind, label, word_count, prose_hash, content_gz, "
        " byte_size, session_id, session_hash, device_id) "
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        (snap_id, str(chapter_id), datetime.datetime.now().isoformat(), kind, label,
         words, prose_hash, gz, len(gz), session_id, session_hash,
         sync_core.DEVICE_ID))
    return snap_id


# ── Endpoints ───────────────────────────────────────────────────────────────

@router.post("/api/project/chapter/history/list")
def history_list(req: ChapterScoped):
    """Snapshot timeline for one chapter, newest first, plus the chapter's sessions
    (every device's chain, linked by previous_session_hash) and the device list, so
    the replay can play each session from the frame it actually started from."""
    from routes.pentimento import _get_db as _pentimento_db
    from process_history import device_directory
    conn = _pentimento_db(req.project_path)
    cur = conn.cursor()
    cur.execute(
        "SELECT s.id, s.created_at, s.kind, s.label, s.word_count, s.byte_size, "
        "       s.prose_hash, s.session_id, s.session_hash, s.device_id AS snapshot_device_id, "
        "       ps.session_num AS session_num, ps.device_id AS device_id, "
        "       ps.focus_mode AS focus_mode, ps.focus_category AS focus_category, "
        "       ps.focus_goal AS focus_goal, ps.focus_completed AS focus_completed "
        "FROM chapter_snapshots s "
        "LEFT JOIN pentimento_sessions ps ON ps.id = s.session_id "
        "WHERE s.chapter_id=? ORDER BY s.created_at DESC, s.rowid DESC", (req.chapter_id,))
    snaps = [{
        "id": r["id"], "created_at": r["created_at"], "kind": r["kind"],
        "label": r["label"], "word_count": r["word_count"] or 0,
        "byte_size": r["byte_size"] or 0, "prose_hash": r["prose_hash"],
        "session_id": r["session_id"], "session_num": r["session_num"],
        "session_hash": r["session_hash"],
        "device_id": r["device_id"], "snapshot_device_id": r["snapshot_device_id"],
        "focus_mode": r["focus_mode"], "focus_category": r["focus_category"],
        "focus_goal": r["focus_goal"],
        "focus_completed": bool(r["focus_completed"]) if r["focus_completed"] is not None else None,
    } for r in cur.fetchall()]
    cur.execute(
        "SELECT session_id, text_content FROM pentimento_ops WHERE chapter_id=? AND op_type=?",
        (req.chapter_id, RESTORE_OP))
    restores = {r["session_id"]: parse_restore_payload(r["text_content"]) or {}
                for r in cur.fetchall()}
    cur.execute(
        "SELECT session_id, text_content FROM pentimento_ops WHERE chapter_id=? AND op_type=?",
        (req.chapter_id, FIND_REPLACE_OP))
    find_replaces = {r["session_id"]: parse_find_replace_payload(r["text_content"]) or {}
                     for r in cur.fetchall()}
    cur.execute(
        "SELECT ps.id, ps.device_id, ps.device_kind, ps.session_num, ps.start_time, ps.end_time, "
        "       ps.session_hash, ps.previous_session_hash, "
        "       ps.focus_mode, ps.focus_category, ps.focus_goal, ps.focus_completed, "
        "       EXISTS(SELECT 1 FROM pentimento_ops o WHERE o.session_id = ps.id "
        "              AND o.op_type='merge') AS is_merge "
        "FROM pentimento_sessions ps WHERE ps.chapter_id=? "
        "ORDER BY ps.session_num, ps.start_time", (req.chapter_id,))
    sessions = [{
        "id": r["id"], "device_id": r["device_id"], "device_kind": r["device_kind"],
        "session_num": r["session_num"], "start_time": r["start_time"],
        "end_time": r["end_time"], "session_hash": r["session_hash"],
        "previous_session_hash": r["previous_session_hash"], "is_merge": bool(r["is_merge"]),
        "is_restore": r["id"] in restores,
        "restored_from": restores.get(r["id"], {}).get("from_time"),
        "is_find_replace": r["id"] in find_replaces,
        "find_replace": find_replaces.get(r["id"]),
        "focus_mode": r["focus_mode"], "focus_category": r["focus_category"],
        "focus_goal": r["focus_goal"],
        "focus_completed": bool(r["focus_completed"]) if r["focus_completed"] is not None else None,
    } for r in cur.fetchall()]
    devices = device_directory(cur)
    conn.close()
    return {"snapshots": snaps, "sessions": sessions, "devices": devices,
            "current_device": sync_core.DEVICE_ID}


@router.post("/api/project/chapter/history/preview")
def history_preview(req: SnapshotScoped):
    conn = _get_db(req.project_path)
    cur = conn.cursor()
    cur.execute(
        "SELECT content_gz, word_count FROM chapter_snapshots WHERE id=?", (req.snapshot_id,))
    row = cur.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Snapshot not found")
    md = zlib.decompress(row["content_gz"]).decode("utf-8")
    html = _md_to_html(cur, md)
    conn.close()
    return {"content_html": html, "word_count": row["word_count"] or 0}


@router.post("/api/project/chapter/history/pin")
def history_pin(req: PinRequest):
    conn = _get_db(req.project_path)
    cur = conn.cursor()
    snap_id = _create_snapshot(cur, req.project_path, req.chapter_id, "manual", label=req.label)
    conn.commit()
    conn.close()
    return {"status": "ok", "snapshot_id": snap_id}


@router.post("/api/project/chapter/history/restore")
def history_restore(req: SnapshotScoped):
    conn = _get_db(req.project_path)
    cur = conn.cursor()
    cur.execute(
        "SELECT chapter_id, content_gz, word_count, prose_hash, created_at "
        "FROM chapter_snapshots WHERE id=?", (req.snapshot_id,))
    snap = cur.fetchone()
    if not snap:
        conn.close()
        raise HTTPException(status_code=404, detail="Snapshot not found")

    chapter_id = snap["chapter_id"]
    md = zlib.decompress(snap["content_gz"]).decode("utf-8")
    word_count = snap["word_count"] or 0
    prose_hash = snap["prose_hash"]

    cur.execute("SELECT md_filename FROM chapters WHERE id=? AND deleted=0", (chapter_id,))
    chap = cur.fetchone()
    if not chap or not chap["md_filename"]:
        conn.close()
        raise HTTPException(status_code=404, detail="Chapter not found")

    md_path = safe_md_path(os.path.join(req.project_path, "md"), chap["md_filename"])
    if not md_path:
        conn.close()
        raise HTTPException(status_code=409,
                            detail="Chapter has an unsafe filename; refusing to restore.")

    # A session still open here ends with the text it was writing (the editor seals its
    # own first; this catches anything left open), so the jump isn't recorded as typing.
    receipts = []
    dangling = seal_own_dangling(cur, req.project_path, chapter_id, sync_core.DEVICE_ID)
    if dangling:
        receipts.append(dangling)

    replaced_hash = hashlib.sha256(
        _read_chapter_md(req.project_path, chap["md_filename"]).encode("utf-8")).hexdigest()

    # Safety snapshot of the CURRENT state so this restore can itself be undone.
    _create_snapshot(cur, req.project_path, chapter_id, "pre_restore")

    # Write the snapshot markdown back to disk.
    os.makedirs(os.path.dirname(md_path), exist_ok=True)
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(md)

    # Re-run the same trackers chapter/save uses so appearances/foreshadowings/knowledge
    # offsets match the restored prose.
    _update_entity_appearances(cur, chapter_id, md)
    _update_foreshadowings(cur, chapter_id, md)
    _update_knowledge_offsets(cur, chapter_id, md)
    _update_relationship_offsets(cur, chapter_id, md)

    cur.execute(
        "UPDATE chapters SET word_count=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
        (word_count, chapter_id))

    # Log the restored hash so sync's prose-hash ancestry recognises this state.
    log_change(cur, "chapters", chapter_id, {"word_count": word_count, "prose_hash": prose_hash})

    # Mark the jump in the process history, so a replay shows it as a jump. With capture
    # off there is no session to add, and the snapshot's kind alone marks it.
    cur.execute("SELECT config_value FROM project_config WHERE config_key='pentimento_capture'")
    capture = cur.fetchone()
    if capture is not None and str(capture["config_value"]).lower() == "false":
        _create_snapshot(cur, req.project_path, chapter_id, RESTORE_OP)
    else:
        _session_id, marker_receipts = record_restore(
            cur, req.project_path, chapter_id, sync_core.DEVICE_ID,
            req.snapshot_id, snap["created_at"], prose_hash, replaced_hash)
        receipts.extend(marker_receipts)

    conn.commit()
    html = _md_to_html(cur, md)
    conn.close()
    if receipts:
        from routes.pentimento import _spawn_anchor
        for rid in receipts:
            _spawn_anchor(req.project_path, rid)
    return {"status": "ok", "chapter_id": chapter_id,
            "content_html": html, "word_count": word_count}


@router.post("/api/project/chapter/history/storage")
def history_storage(req: ProjectScoped):
    conn = _get_db(req.project_path)
    cur = conn.cursor()
    cur.execute("SELECT COUNT(*) AS c, COALESCE(SUM(byte_size),0) AS b FROM chapter_snapshots")
    row = cur.fetchone()
    conn.close()
    b = row["b"] or 0
    return {"snapshot_count": row["c"] or 0, "estimated_bytes": b,
            "estimated_mb": round(b / (1024 * 1024), 2)}


@router.post("/api/project/chapter/history/prune")
def history_prune(req: PruneRequest):
    conn = _get_db(req.project_path)
    cur = conn.cursor()
    cur.execute("SELECT DISTINCT chapter_id FROM chapter_snapshots")
    chapter_ids = [r["chapter_id"] for r in cur.fetchall()]
    removed = 0
    keep = max(1, req.keep_per_chapter)
    for cid in chapter_ids:
        # Never prune manual pins; keep the newest `keep` of the rest.
        cur.execute(
            "SELECT id FROM chapter_snapshots WHERE chapter_id=? AND kind!='manual' "
            "ORDER BY created_at DESC, rowid DESC", (cid,))
        ids = [r["id"] for r in cur.fetchall()]
        # pruned snapshots stay pruned: a sync never imports them again
        remember_removed(cur, "chapter_snapshots", ids[keep:])
        for sid in ids[keep:]:
            cur.execute("DELETE FROM chapter_snapshots WHERE id=?", (sid,))
            removed += 1
    conn.commit()
    conn.close()
    return {"status": "ok", "removed": removed}


@router.post("/api/project/chapter/history/clear")
def history_clear(req: ClearRequest):
    conn = _get_db(req.project_path)
    cur = conn.cursor()
    # cleared snapshots stay cleared: a sync never imports them again
    if req.chapter_id:
        cur.execute("SELECT id FROM chapter_snapshots WHERE chapter_id=?", (req.chapter_id,))
    else:
        cur.execute("SELECT id FROM chapter_snapshots")
    remember_removed(cur, "chapter_snapshots", [r["id"] for r in cur.fetchall()])
    if req.chapter_id:
        cur.execute("DELETE FROM chapter_snapshots WHERE chapter_id=?", (req.chapter_id,))
    else:
        cur.execute("DELETE FROM chapter_snapshots")
    conn.commit()
    conn.close()
    return {"status": "ok"}
