"""
FleshNote API — Entity Routes
Aggregated entity listing for the linkification engine.
"""

import os
import json
import sqlite3
import re
import hashlib
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from project_io import safe_md_path

router = APIRouter()


class ProjectPath(BaseModel):
    project_path: str


def _get_db(project_path: str):
    db_path = os.path.join(project_path, "fleshnote.db")
    if not os.path.exists(db_path):
        raise HTTPException(status_code=404, detail="Database not found")
    conn = sqlite3.connect(db_path, timeout=30.0)
    conn.execute("PRAGMA busy_timeout = 30000;")
    conn.row_factory = sqlite3.Row
    return conn


class LoreEntityCreate(BaseModel):
    project_path: str
    name: str
    category: str = "item"
    aliases: list[str] = []
    description: str = ""


class LoreEntityUpdate(BaseModel):
    project_path: str
    entity_id: str | int
    name: str | None = None
    category: str | None = None
    classification: str | None = None
    description: str | None = None
    rules: str | None = None
    limitations: str | None = None
    origin: str | None = None
    aliases: list[str] | None = None
    notes: str | None = None

class LoreEntityDelete(BaseModel):
    project_path: str
    entity_id: str | int


class AppendDescriptionRequest(BaseModel):
    project_path: str
    entity_type: str          # 'character', 'lore', 'location', 'group'
    entity_id: str | int
    text: str                 # The selected text to append
    target_field: str = "description"  # 'description' or 'notes'
    source_chapter_id: str | int | None = None

class AddAliasRequest(BaseModel):
    project_path: str
    entity_type: str
    entity_id: str | int
    alias: str

class EntitySearchRequest(BaseModel):
    project_path: str
    query: str = ""
    selected_text: str = ""
    limit: int = 20

class ScanReferencesRequest(BaseModel):
    project_path: str
    entity_type: str
    entity_id: str | int
    old_name: str
    new_name: str

class ReplaceReferencesRequest(BaseModel):
    project_path: str
    entity_type: str
    entity_id: str | int
    replacements: dict[str, dict] # maps linked_text to {"new_text": ..., "add_alias": bool}

_ENTITY_TYPE_TO_SHORT = {
    "character": "char",
    "location": "loc",
    "lore": "item",
    "group": "group",
    "quicknote": "quicknote",
    "annotation": "annotation",
}


@router.post("/api/project/lore-entity/create")
def create_lore_entity(req: LoreEntityCreate):
    """Create a lore entity (item, magic system, artifact, etc.)."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    
    # Deduplication guard: if an active lore entity with identical name was created in the last 5 seconds,
    # return it to protect against rapid multi-click/duplicate submission spikes
    cursor.execute("""
        SELECT id, name, category, aliases
        FROM lore_entities
        WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))
          AND deleted = 0
          AND datetime(created_at) >= datetime('now', '-5 seconds')
        ORDER BY created_at DESC
        LIMIT 1
    """, (req.name,))
    recent = cursor.fetchone()
    if recent:
        conn.close()
        return {
            "entity": {
                "id": recent["id"], "type": "lore",
                "name": recent["name"], "category": recent["category"],
                "aliases": json.loads(recent["aliases"]) if recent["aliases"] else [],
            }
        }

    import uuid
    entity_id = str(uuid.uuid4())
    cursor.execute("""
        INSERT INTO lore_entities (id, name, category, aliases, description)
        VALUES (?, ?, ?, ?, ?)
    """, (entity_id, req.name, req.category, json.dumps(req.aliases), req.description))

    from sync_core import log_change
    log_change(cursor, "lore_entities", entity_id, {
        "name": req.name,
        "category": req.category,
        "aliases": req.aliases,
        "description": req.description,
    })

    conn.commit()
    conn.close()
    return {
        "entity": {
            "id": entity_id, "type": "lore",
            "name": req.name, "category": req.category,
            "aliases": req.aliases,
        }
    }


@router.post("/api/project/lore-entity/update")
def update_lore_entity(req: LoreEntityUpdate):
    """Update a lore entity's fields. Only non-None fields are updated."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    fields = []
    values = []
    changes = {}

    for field_name in ["name", "category", "classification", "description",
                       "rules", "limitations", "origin", "notes"]:
        val = getattr(req, field_name)
        if val is not None:
            fields.append(f"{field_name} = ?")
            values.append(val)
            changes[field_name] = val

    if req.aliases is not None:
        fields.append("aliases = ?")
        values.append(json.dumps(req.aliases))
        changes["aliases"] = req.aliases

    if not fields:
        conn.close()
        raise HTTPException(status_code=400, detail="No fields to update")

    fields.append("updated_at = CURRENT_TIMESTAMP")
    values.append(req.entity_id)

    cursor.execute(
        f"UPDATE lore_entities SET {', '.join(fields)} WHERE id = ?",
        values
    )

    from sync_core import log_change
    log_change(cursor, "lore_entities", req.entity_id, changes)

    conn.commit()

    cursor.execute("SELECT * FROM lore_entities WHERE id = ?", (req.entity_id,))
    row = cursor.fetchone()
    conn.close()

    if not row:
        raise HTTPException(status_code=404, detail="Lore entity not found")

    return {
        "entity": {
            "id": row["id"], "type": "lore",
            "name": row["name"], "category": row["category"],
            "classification": row["classification"],
            "description": row["description"],
            "rules": row["rules"], "limitations": row["limitations"],
            "origin": row["origin"],
            "aliases": json.loads(row["aliases"]) if row["aliases"] else [],
            "notes": row["notes"],
        }
    }


@router.post("/api/project/lore-entity/delete")
def delete_lore_entity(req: LoreEntityDelete):
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    import datetime
    from sync_core import log_soft_delete
    now = datetime.datetime.utcnow().isoformat() + "Z"

    # Soft delete lore entity
    cursor.execute("UPDATE lore_entities SET deleted = 1, deleted_at = ? WHERE id = ?", (now, req.entity_id))
    log_soft_delete(cursor, "lore_entities", req.entity_id)

    # Cascade soft deletes: image references
    cursor.execute("""
        SELECT id FROM image_references 
        WHERE entity_type = 'item' AND entity_id = ? AND deleted = 0
    """, (req.entity_id,))
    img_rows = cursor.fetchall()
    for r in img_rows:
        cursor.execute("UPDATE image_references SET deleted = 1, deleted_at = ? WHERE id = ?", (now, r["id"]))
        log_soft_delete(cursor, "image_references", r["id"])

    conn.commit()
    conn.close()
    return {"status": "ok"}


@router.post("/api/project/entity/append-description")
def append_entity_description(req: AppendDescriptionRequest):
    """Append selected text to an entity's bio/description/notes field with chapter annotation."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    # Determine table and field based on entity_type
    table_map = {
        "character": ("characters", "bio" if req.target_field == "description" else "notes"),
        "lore": ("lore_entities", req.target_field),
        "location": ("locations", req.target_field),
        "group": ("groups", req.target_field),
    }

    if req.entity_type not in table_map:
        conn.close()
        raise HTTPException(status_code=400, detail=f"Unknown entity type: {req.entity_type}")

    table, field = table_map[req.entity_type]

    # Build chapter annotation
    chapter_label = ""
    if req.source_chapter_id:
        cursor.execute("SELECT chapter_number FROM chapters WHERE id = ?", (req.source_chapter_id,))
        ch_row = cursor.fetchone()
        if ch_row:
            chapter_label = f"[Ch.{ch_row['chapter_number']}] "

    # Read current value
    cursor.execute(f"SELECT {field} FROM {table} WHERE id = ?", (req.entity_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Entity not found")

    current = row[0] or ""
    appended = f"{current}\n\n{chapter_label}{req.text}".strip()

    # Update
    if table in ("characters", "lore_entities"):
        cursor.execute(
            f"UPDATE {table} SET {field} = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (appended, req.entity_id)
        )
    else:
        cursor.execute(
            f"UPDATE {table} SET {field} = ? WHERE id = ?",
            (appended, req.entity_id)
        )

    from sync_core import log_change
    log_change(cursor, table, req.entity_id, {field: appended})

    conn.commit()
    conn.close()

    return {"status": "ok", "field": field, "new_value": appended}


@router.post("/api/project/entity/add-alias")
def add_entity_alias(req: AddAliasRequest):
    """Adds a new alias to an entity."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    table_map = {
        "character": "characters",
        "lore": "lore_entities",
        "location": "locations",
        "group": "groups",
    }
    if req.entity_type not in table_map:
        conn.close()
        raise HTTPException(status_code=400, detail="Unknown type")

    table = table_map[req.entity_type]
    cursor.execute(f"SELECT aliases FROM {table} WHERE id = ?", (req.entity_id,))
    row = cursor.fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Not found")

    aliases = json.loads(row["aliases"]) if row["aliases"] else []
    if req.alias not in aliases:
        aliases.append(req.alias)
        cursor.execute(
            f"UPDATE {table} SET aliases = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            (json.dumps(aliases), req.entity_id)
        )
        from sync_core import log_change
        log_change(cursor, table, req.entity_id, {"aliases": aliases})
        conn.commit()

    conn.close()
    return {"status": "ok", "aliases": aliases}


@router.post("/api/project/entities/search")
def search_entities(req: EntitySearchRequest):
    """Search all entity tables by name/aliases. Returns ranked results."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    results = []
    query_lower = req.query.lower() if req.query else ""

    # Search across all entity tables
    tables = [
        ("characters", "character", ["id", "name", "aliases"]),
        ("lore_entities", "lore", ["id", "name", "aliases", "category"]),
        ("locations", "location", ["id", "name", "aliases", "region"]),
        ("groups", "group", ["id", "name", "aliases"]),
    ]

    for table, entity_type, cols in tables:
        cursor.execute(f"SELECT {', '.join(cols)} FROM {table} WHERE deleted = 0")
        for row in cursor.fetchall():
            name = row["name"]
            aliases = json.loads(row["aliases"]) if row["aliases"] else []
            name_lower = name.lower()

            # Ranking score:
            # 3 = Exact name match
            # 2 = Partial name match (starts with) or exact alias match
            # 1 = Contains query
            score = 0
            if name_lower == query_lower:
                score = 3
            elif name_lower.startswith(query_lower):
                score = 2
            elif query_lower in name_lower:
                score = 1

            for alias in aliases:
                alias_lower = alias.lower()
                if alias_lower == query_lower:
                    score = max(score, 2)
                elif query_lower in alias_lower:
                    score = max(score, 1)

            # If a selection context is provided, give a small boost for matching terms
            if req.selected_text and req.selected_text.lower() == name_lower:
                score += 1.5

            if score > 0:
                item = {
                    "id": row["id"],
                    "type": entity_type,
                    "name": name,
                    "aliases": aliases,
                    "score": score
                }
                if "category" in row.keys():
                    item["category"] = row["category"]
                if "region" in row.keys():
                    item["region"] = row["region"]
                results.append(item)

    conn.close()
    # Sort by score descending
    results.sort(key=lambda x: x["score"], reverse=True)
    return {"entities": results[:req.limit]}


@router.post("/api/project/entities")
def get_all_entities(req: ProjectPath):
    """
    Returns all entity names and aliases for the linkification engine.
    Called on chapter load to build the regex match list.
    """
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    entities = []

    # Characters
    cursor.execute("SELECT id, name, aliases, role, status, birth_date FROM characters WHERE deleted = 0")
    for row in cursor.fetchall():
        aliases = json.loads(row["aliases"]) if row["aliases"] else []
        entities.append({
            "id": row["id"], "type": "character",
            "name": row["name"], "aliases": aliases,
            "role": row["role"], "status": row["status"],
            "birth_date": row["birth_date"],
        })

    # Lore entities
    cursor.execute("SELECT * FROM lore_entities WHERE deleted = 0")
    for row in cursor.fetchall():
        aliases = json.loads(row["aliases"]) if row["aliases"] else []
        entities.append({
            "id": row["id"], "type": "lore",
            "name": row["name"], "aliases": aliases,
            "category": row["category"],
            "classification": row["classification"],
            "description": row["description"],
            "rules": row["rules"],
            "limitations": row["limitations"],
            "origin": row["origin"],
            "notes": row["notes"],
            "updated_at": row["updated_at"],
        })

    # Locations
    cursor.execute("SELECT * FROM locations WHERE deleted = 0")
    for row in cursor.fetchall():
        aliases = json.loads(row["aliases"]) if row["aliases"] else []
        entities.append({
            "id": row["id"], "type": "location",
            "name": row["name"], "aliases": aliases,
            "region": row["region"],
            "parent_location_id": row["parent_location_id"],
            "description": row["description"],
            "notes": row["notes"],
            "updated_at": row["updated_at"],
        })

    # Groups
    has_gm = cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='group_memberships'").fetchone()
    if has_gm:
        cursor.execute("""
            SELECT g.*, 
                   (SELECT COUNT(*) FROM group_memberships gm 
                    WHERE gm.group_id = g.id AND gm.deleted = 0 AND gm.left_date IS NULL) AS active_members_count
            FROM groups g 
            WHERE g.deleted = 0
        """)
    else:
        cursor.execute("SELECT * FROM groups WHERE deleted = 0")
    for row in cursor.fetchall():
        aliases = json.loads(row["aliases"]) if row["aliases"] else []
        keys = row.keys()
        entities.append({
            "id": row["id"], "type": "group",
            "name": row["name"], "aliases": aliases,
            "group_type": row["group_type"] if "group_type" in keys else "",
            "description": row["description"] if "description" in keys else "",
            "surface_agenda": row["surface_agenda"] if "surface_agenda" in keys else "",
            "true_agenda": row["true_agenda"] if "true_agenda" in keys else "",
            "notes": row["notes"] if "notes" in keys else "",
            "parent_group_id": row["parent_group_id"] if "parent_group_id" in keys else None,
            "philosophy": row["philosophy"] if "philosophy" in keys else "",
            "internal_rules": row["internal_rules"] if "internal_rules" in keys else "",
            "headquarters_location_id": row["headquarters_location_id"] if "headquarters_location_id" in keys else None,
            "faction_color": row["faction_color"] if "faction_color" in keys else "",
            "member_count": row["active_members_count"] if "active_members_count" in keys else 0,
            "updated_at": row["updated_at"] if "updated_at" in keys else None,
        })

    conn.close()
    return {"entities": entities}


@router.post("/api/project/entity/scan-references")
def scan_entity_references(req: ScanReferencesRequest):
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    cursor.execute("SELECT md_filename FROM chapters WHERE md_filename IS NOT NULL")
    files = cursor.fetchall()
    conn.close()

    short_type = _ENTITY_TYPE_TO_SHORT.get(req.entity_type, req.entity_type)
    # The markdown format is {{char:5|Text}} (with optional trailing :extra header segments)
    pattern = re.compile(r'\{\{' + re.escape(short_type) + r':' + re.escape(str(req.entity_id)) + r'(?::[^|}]*)?\|([^}]*)\}\}')
    
    unique_matches = {}

    for row in files:
        md_file = safe_md_path(os.path.join(req.project_path, "md"), row["md_filename"])
        if not md_file or not os.path.exists(md_file):
            continue
        with open(md_file, "r", encoding="utf-8") as f:
            content = f.read()

        for match in pattern.finditer(content):
            linked_text = match.group(1)
            unique_matches[linked_text] = unique_matches.get(linked_text, 0) + 1

    exact_matches = {"count": 0, "linkedString": req.old_name, "autoReplaceWith": req.new_name}
    if req.old_name in unique_matches:
        exact_matches["count"] = unique_matches.pop(req.old_name)

    unique_list = []
    import re as re_mod
    for text, count in unique_matches.items():
        # Heuristic for suggested text (e.g. for Jo's -> Richard's)
        suggested = re_mod.sub(re_mod.escape(req.old_name), req.new_name, text, flags=re_mod.IGNORECASE)
        # If no heuristic match overlap, default to entire new name to be safe
        if suggested.lower() == text.lower() and req.old_name.lower() not in text.lower():
            suggested = req.new_name
            
        unique_list.append({
            "linkedString": text,
            "count": count,
            "suggestedText": suggested
        })

    return {
        "exactMatches": exact_matches,
        "uniqueMatches": unique_list
    }


@router.post("/api/project/entity/replace-references")
def replace_entity_references(req: ReplaceReferencesRequest):
    import html as _html
    import sync_core
    from process_history import finalize_chapter_replace, prepare_chapter_for_replace
    from routes.book_search import _display_text
    from routes.chapters import (
        _update_entity_appearances,
        _update_foreshadowings,
        _update_knowledge_offsets,
        _update_milestone_offsets,
        _update_relationship_offsets,
    )
    from routes.pentimento import _get_db as _pentimento_db, _spawn_anchor

    conn = _pentimento_db(req.project_path)
    cursor = conn.cursor()
    cursor.execute("SELECT id, md_filename FROM chapters WHERE md_filename IS NOT NULL AND deleted = 0")
    files = cursor.fetchall()

    short_type = _ENTITY_TYPE_TO_SHORT.get(req.entity_type, req.entity_type)
    aliases_to_add = set()
    receipts_to_anchor = []

    for row in files:
        md_file = safe_md_path(os.path.join(req.project_path, "md"), row["md_filename"])
        if not md_file or not os.path.exists(md_file):
            continue

        with open(md_file, "r", encoding="utf-8") as f:
            content = f.read()

        ch_count = 0
        pairs = []

        def repl(match):
            nonlocal ch_count
            extra_suffix = match.group(1) or ""
            linked_text = match.group(2)
            if linked_text in req.replacements:
                rep_data = req.replacements[linked_text]
                if rep_data.get("add_alias"):
                    aliases_to_add.add(rep_data.get("new_text"))
                ch_count += 1
                new_text = rep_data.get("new_text", linked_text)
                safe_text = _html.escape(new_text, quote=False).replace("}", "&#125;")
                pairs.append((linked_text, new_text))
                return f'{{{{{short_type}:{req.entity_id}{extra_suffix}|{safe_text}}}}}'
            return match.group(0)

        pattern = re.compile(r'\{\{' + re.escape(short_type) + r':' + re.escape(str(req.entity_id)) + r'(:[^|}]*)?\|([^}]*)\}\}')
        new_content = pattern.sub(repl, content)

        if ch_count > 0 and new_content != content:
            receipts_to_anchor.extend(
                prepare_chapter_for_replace(cursor, req.project_path, row["id"], sync_core.DEVICE_ID)
            )
            with open(md_file, "w", encoding="utf-8") as f:
                f.write(new_content)

            visible_text, _, _, _, _ = _display_text(new_content)
            word_count = len(visible_text.split())

            _update_entity_appearances(cursor, row["id"], new_content)
            _update_foreshadowings(cursor, row["id"], new_content)
            _update_knowledge_offsets(cursor, row["id"], new_content)
            _update_relationship_offsets(cursor, row["id"], new_content)
            _update_milestone_offsets(cursor, row["id"], new_content)

            cursor.execute("UPDATE chapters SET word_count = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (word_count, row["id"]))
            prose_hash = hashlib.sha256(new_content.encode("utf-8")).hexdigest()
            sync_core.log_change(cursor, "chapters", row["id"], {
                "word_count": word_count,
                "prose_hash": prose_hash,
            })

            primary_old, primary_new = pairs[0]
            receipts_to_anchor.extend(
                finalize_chapter_replace(
                    cursor,
                    req.project_path,
                    row["id"],
                    sync_core.DEVICE_ID,
                    primary_old,
                    primary_new,
                    ch_count,
                    new_content,
                    content,
                    origin="entity_rename",
                    undone=False,
                )
            )

    aliases_to_add = {a.strip() for a in aliases_to_add if isinstance(a, str) and a.strip()}
    if aliases_to_add:
        table_map = {
            "character": "characters",
            "lore": "lore_entities",
            "location": "locations",
            "group": "groups",
        }
        if req.entity_type in table_map:
            table = table_map[req.entity_type]
            cursor.execute(f"SELECT aliases FROM {table} WHERE id = ?", (req.entity_id,))
            alias_row = cursor.fetchone()
            if alias_row:
                existing = json.loads(alias_row["aliases"]) if alias_row["aliases"] else []
                new_aliases = existing + [a for a in sorted(aliases_to_add) if a not in existing]
                if new_aliases != existing:
                    cursor.execute(
                        f"UPDATE {table} SET aliases = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                        (json.dumps(new_aliases), req.entity_id),
                    )
                    sync_core.log_change(cursor, table, req.entity_id, {"aliases": new_aliases})

    conn.commit()
    conn.close()
    for rid in receipts_to_anchor:
        _spawn_anchor(req.project_path, rid)
    return {"status": "ok"}
