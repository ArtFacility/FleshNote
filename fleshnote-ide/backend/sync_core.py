import os
import sqlite3
import time
import uuid
import json
from datetime import datetime

# 1. Device identity loading
DEVICE_ID = os.environ.get("FLESHNOTE_DEVICE_ID")
if not DEVICE_ID:
    # Standalone script fallback to prevent crashes during direct script test runs
    DEVICE_ID = str(uuid.uuid4())
    print(f"WARNING: FLESHNOTE_DEVICE_ID not set. Using generated fallback: {DEVICE_ID}")

ORIGIN_DEFAULT = "desktop"


def _now_iso() -> str:
    return datetime.utcnow().isoformat() + "Z"


def _to_text(val) -> str | None:
    if val is None:
        return None
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (list, dict)):
        return json.dumps(val)
    return str(val)


def _parse_hlc(hlc_str: str) -> tuple[int, int]:
    parts = hlc_str.split(":")
    if len(parts) >= 2:
        try:
            return int(parts[0]), int(parts[1])
        except ValueError:
            pass
    return 0, 0


# 2. HLC Utilities
def ensure_sync_tables(cursor):
    """Ensure offline sync change_log and sync_meta tables and initial row exist."""
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS change_log (
            id TEXT PRIMARY KEY DEFAULT (
                lower(hex(randomblob(4))) || '-' || 
                lower(hex(randomblob(2))) || '-4' || 
                substr(lower(hex(randomblob(2))), 2) || '-' || 
                substr('89ab', abs(random()) % 4 + 1, 1) || 
                substr(lower(hex(randomblob(2))), 2) || '-' || 
                lower(hex(randomblob(6)))
            ),
            table_name TEXT NOT NULL,
            row_id TEXT NOT NULL,
            column_name TEXT NOT NULL,
            value TEXT,
            hlc TEXT NOT NULL,
            device_id TEXT NOT NULL,
            origin TEXT NOT NULL
        )
    """)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS sync_meta (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            last_hlc TEXT,
            version_vector TEXT DEFAULT '{}'
        )
    """)
    cursor.execute("""
        INSERT OR IGNORE INTO sync_meta (id, last_hlc, version_vector)
        VALUES (1, NULL, '{}')
    """)


def next_hlc(cursor) -> str:
    now_ms = int(time.time() * 1000)
    try:
        cursor.execute("SELECT last_hlc FROM sync_meta WHERE id=1")
    except sqlite3.OperationalError as e:
        if "no such table" in str(e).lower():
            ensure_sync_tables(cursor)
            cursor.execute("SELECT last_hlc FROM sync_meta WHERE id=1")
        else:
            raise
    row = cursor.fetchone()
    if row is None:
        cursor.execute("""
            INSERT OR IGNORE INTO sync_meta (id, last_hlc, version_vector)
            VALUES (1, NULL, '{}')
        """)
        last = None
    else:
        last = row[0] if row[0] else None
    
    last_ms, last_ctr = _parse_hlc(last) if last else (0, 0)
    if now_ms > last_ms:
        ms, ctr = now_ms, 0
    else:
        ms, ctr = last_ms, last_ctr + 1  # clock didn't advance, bump counter
        
    hlc = f"{ms:013d}:{ctr:05d}:{DEVICE_ID}"
    cursor.execute("UPDATE sync_meta SET last_hlc=? WHERE id=1", (hlc,))
    return hlc


# 3. Logging Helpers
def log_change(cursor, table_name: str, row_id: str, changes: dict, origin=ORIGIN_DEFAULT):
    """Append one change_log row per changed column. 
    Call INSIDE the route's active transaction, before conn.commit()."""
    if not changes:
        return
    hlc = next_hlc(cursor)
    for col, val in changes.items():
        params = (table_name, str(row_id), col, _to_text(val), hlc, DEVICE_ID, origin)
        try:
            cursor.execute("""
                INSERT INTO change_log (table_name, row_id, column_name, value, hlc, device_id, origin)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, params)
        except sqlite3.OperationalError as e:
            if "no such table" in str(e).lower():
                ensure_sync_tables(cursor)
                cursor.execute("""
                    INSERT INTO change_log (table_name, row_id, column_name, value, hlc, device_id, origin)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                """, params)
            else:
                raise


def log_soft_delete(cursor, table_name: str, row_id: str, origin=ORIGIN_DEFAULT):
    """Log a soft delete (tombstone) change."""
    log_change(cursor, table_name, row_id, {
        "deleted": 1,
        "deleted_at": _now_iso()
    }, origin)


def apply_update(cursor, table_name: str, row_id: str, candidate_fields: dict, origin=ORIGIN_DEFAULT):
    """Helper to update dynamic fields in a table and automatically emit change_log entries.
    Filters out None values, builds the SET clause, executes, and logs."""
    # Filter out None values (since None in update endpoints means "don't change")
    updates = {k: v for k, v in candidate_fields.items() if v is not None}
    if not updates:
        return
        
    # Build dynamic UPDATE query
    set_clause = ", ".join([f"{k} = ?" for k in updates.keys()])
    query = f"UPDATE {table_name} SET {set_clause} WHERE id = ?"
    params = list(updates.values()) + [row_id]
    
    cursor.execute(query, params)
    
    # Emit changes to change_log
    log_change(cursor, table_name, row_id, updates, origin)
