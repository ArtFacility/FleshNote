"""
FleshNote API — Calendar Routes
Custom calendar configuration and age calculation for worldbuilding.
"""

import os
import json
import sqlite3
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

router = APIRouter()


import re

def extract_year(text: str):
    """Extract the most likely year number from a date string.

    The canonical FleshNote world-date format is "DD MonthName, YYYY [epoch]".
    We try that first, then fall back to other common patterns.
    """
    if not text: return None

    # Pattern 0: "DD MonthName, YYYY" or "MonthName, YYYY" — canonical format
    #   Match the number AFTER the comma (that's the year)
    comma_match = re.search(r',\s*(-?\d+)', text)
    if comma_match:
        return int(comma_match.group(1))

    patterns = [
        r'[Yy]ear\s+(-?\d+)',           # "Year 314"
        r'(-?\d+)\s*[Ee]',              # "4E" (epoch number)
        r'[Ee]\s*-?\s*(\d+)',           # "E-314"
        r'\b(\d{3,})\b',               # Any 3+ digit number (likely a year, not a day)
    ]
    for pattern in patterns:
        match = re.search(pattern, text)
        if match:
            return int(match.group(1))

    # Fallback to the first number found (for things like "Year 42")
    match = re.search(r'-?\d+', text)
    if match:
        return int(match.group())

    return None

class ProjectPath(BaseModel):
    project_path: str


class CalendarUpdate(BaseModel):
    project_path: str
    updates: dict  # { config_key: config_value, ... }


class RenameMonthsRequest(BaseModel):
    project_path: str
    renames: dict[str, str]
    dry_run: bool = False


_DATE_COLUMNS = (
    ("chapters", "world_time"),
    ("characters", "birth_date"),
    ("groups", "founded_date"),
    ("group_memberships", "joined_date"),
    ("group_memberships", "left_date"),
    ("location_weather_states", "world_time"),
    ("knowledge_states", "world_time"),
    ("character_relationships", "world_time"),
    ("world_times", "world_date"),
    ("image_references", "world_time"),
)
_MONTH_IN_DATE_RE = re.compile(r"^(\s*(?:\d+\s+)?)([^,]+?)(\s*,\s*-?\d.*)$")


def rename_month_in_date(date_str: str | None, renames_lower: dict[str, str]) -> str | None:
    """Rewrite the month name inside a canonical world date string using a
    lowercase-old -> new mapping, returning None if unchanged or unparsed."""
    if not date_str or not renames_lower:
        return None
    m = _MONTH_IN_DATE_RE.match(date_str)
    if not m:
        return None
    old_key = m.group(2).strip().lower()
    new_name = renames_lower.get(old_key)
    if not new_name:
        return None
    rewritten = f"{m.group(1)}{new_name}{m.group(3)}"
    return rewritten if rewritten != date_str else None


class AgeCalculation(BaseModel):
    project_path: str
    birth_date: str     # Free-text birth date string
    world_time: str     # Free-text current world time string


def _get_db(project_path: str):
    db_path = os.path.join(project_path, "fleshnote.db")
    if not os.path.exists(db_path):
        raise HTTPException(status_code=404, detail="Database not found")
    conn = sqlite3.connect(db_path, timeout=30.0)
    conn.execute("PRAGMA busy_timeout = 30000;")
    conn.row_factory = sqlite3.Row
    return conn


@router.post("/api/project/calendar/config")
def get_calendar_config(req: ProjectPath):
    """Get the full calendar configuration."""
    conn = _get_db(req.project_path)
    try:
        cursor = conn.cursor()

        # Check if calendar_config table exists (for older projects)
        cursor.execute("""
            SELECT name FROM sqlite_master
            WHERE type='table' AND name='calendar_config'
        """)
        if not cursor.fetchone():
            return {"config": {"calendar_enabled": "false"}}

        cursor.execute("SELECT config_key, config_value FROM calendar_config")
        rows = cursor.fetchall()
    finally:
        conn.close()

    config = {}
    for row in rows:
        key = row["config_key"]
        val = row["config_value"]
        # Try to parse JSON values
        try:
            config[key] = json.loads(val)
        except (json.JSONDecodeError, TypeError):
            config[key] = val

    return {"config": config}


@router.post("/api/project/calendar/rename-months")
def rename_calendar_months(req: RenameMonthsRequest):
    """Count or rewrite saved world-date strings across project tables when
    calendar months are renamed. Applies all renames in one transaction so
    swapped names never chase each other."""
    renames_lower: dict[str, str] = {}
    for k, v in (req.renames or {}).items():
        old_clean = str(k or "").strip()
        new_clean = str(v or "").strip()
        if old_clean and new_clean and old_clean.lower() != new_clean.lower():
            renames_lower[old_clean.lower()] = new_clean
    if not renames_lower:
        return {"status": "ok", "count": 0, "updated": 0}

    conn = _get_db(req.project_path)
    try:
        cursor = conn.cursor()
        existing_tables = {
            r[0] for r in cursor.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        from sync_core import log_change

        count = 0
        updated = 0
        for table, column in _DATE_COLUMNS:
            if table not in existing_tables:
                continue
            cols = {r[1] for r in cursor.execute(f"PRAGMA table_info({table})").fetchall()}
            if "id" not in cols or column not in cols:
                continue
            rows = cursor.execute(
                f"SELECT id, {column} FROM {table} WHERE {column} IS NOT NULL AND {column} != ''"
            ).fetchall()
            for row in rows:
                rewritten = rename_month_in_date(row[column], renames_lower)
                if rewritten is None:
                    continue
                count += 1
                if not req.dry_run:
                    cursor.execute(f"UPDATE {table} SET {column} = ? WHERE id = ?", (rewritten, row["id"]))
                    log_change(cursor, table, str(row["id"]), {column: rewritten})
                    updated += 1
        if not req.dry_run:
            conn.commit()
        return {"status": "ok", "count": count, "updated": updated}
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        conn.close()


@router.post("/api/project/calendar/update")
def update_calendar_config(req: CalendarUpdate):
    """Update one or more calendar config entries."""
    conn = _get_db(req.project_path)
    try:
        cursor = conn.cursor()

        # Ensure calendar_config table exists
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS calendar_config (
                config_key   TEXT PRIMARY KEY,
                config_value TEXT
            )
        """)

        from sync_core import log_change
        for key, value in req.updates.items():
            if isinstance(value, (list, dict)):
                store_value = json.dumps(value)
            elif isinstance(value, bool):
                store_value = str(value).lower()
            else:
                store_value = str(value)

            cursor.execute(
                "INSERT OR REPLACE INTO calendar_config (config_key, config_value) VALUES (?, ?)",
                (key, store_value)
            )

            log_change(cursor, "calendar_config", key, {
                "config_value": store_value
            })

        conn.commit()

        # Return updated config
        cursor.execute("SELECT config_key, config_value FROM calendar_config")
        rows = cursor.fetchall()
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        conn.close()

    config = {}
    for row in rows:
        key = row["config_key"]
        val = row["config_value"]
        try:
            config[key] = json.loads(val)
        except (json.JSONDecodeError, TypeError):
            config[key] = val

    return {"config": config}


@router.post("/api/project/calendar/rename-months")
def rename_calendar_months(req: RenameMonthsRequest):
    """Count or rewrite saved world-date strings across project tables when
    calendar months are renamed. Applies all renames in one transaction so
    swapped names never chase each other."""
    renames_lower: dict[str, str] = {}
    for k, v in (req.renames or {}).items():
        old_clean = str(k or "").strip()
        new_clean = str(v or "").strip()
        if old_clean and new_clean and old_clean.lower() != new_clean.lower():
            renames_lower[old_clean.lower()] = new_clean
    if not renames_lower:
        return {"status": "ok", "count": 0, "updated": 0}

    conn = _get_db(req.project_path)
    try:
        cursor = conn.cursor()
        existing_tables = {
            r[0] for r in cursor.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        from sync_core import log_change

        count = 0
        updated = 0
        for table, column in _DATE_COLUMNS:
            if table not in existing_tables:
                continue
            cols = {r[1] for r in cursor.execute(f"PRAGMA table_info({table})").fetchall()}
            if "id" not in cols or column not in cols:
                continue
            rows = cursor.execute(
                f"SELECT id, {column} FROM {table} WHERE {column} IS NOT NULL AND {column} != ''"
            ).fetchall()
            for row in rows:
                rewritten = rename_month_in_date(row[column], renames_lower)
                if rewritten is None:
                    continue
                count += 1
                if not req.dry_run:
                    cursor.execute(f"UPDATE {table} SET {column} = ? WHERE id = ?", (rewritten, row["id"]))
                    log_change(cursor, table, str(row["id"]), {column: rewritten})
                    updated += 1
        if not req.dry_run:
            conn.commit()
        return {"status": "ok", "count": count, "updated": updated}
    except Exception:
        try:
            conn.rollback()
        except Exception:
            pass
        raise
    finally:
        conn.close()


@router.post("/api/project/calendar/calculate-age")
def calculate_age(req: AgeCalculation):
    """
    Calculate age based on birth_date and world_time strings.

    This is a best-effort calculation. If the calendar has structured
    month data, we try to compute in custom calendar years. Otherwise,
    we return a simple text comparison.

    For the MVP, birth_date and world_time are free-text strings.
    We attempt to extract numeric year values for basic age calculation.
    """
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    # Load calendar config
    cursor.execute("""
        SELECT name FROM sqlite_master
        WHERE type='table' AND name='calendar_config'
    """)
    has_table = cursor.fetchone()

    calendar_config = {}
    if has_table:
        cursor.execute("SELECT config_key, config_value FROM calendar_config")
        for row in cursor.fetchall():
            try:
                calendar_config[row["config_key"]] = json.loads(row["config_value"])
            except (json.JSONDecodeError, TypeError):
                calendar_config[row["config_key"]] = row["config_value"]

    conn.close()

    birth_year = extract_year(req.birth_date)
    current_year = extract_year(req.world_time)

    if birth_year is not None and current_year is not None:
        age = current_year - birth_year
        epoch_label = calendar_config.get("epoch_label", "years")
        return {
            "age": age,
            "age_text": f"{age} {epoch_label.lower()}" if age >= 0 else "Not yet born",
            "birth_year": birth_year,
            "current_year": current_year,
            "calculated": True,
        }

    return {
        "age": None,
        "age_text": "Cannot calculate (free-text dates)",
        "birth_year": birth_year,
        "current_year": current_year,
        "calculated": False,
    }
