"""
FleshNote API — Chapter Routes
CRUD operations for chapters: list, create, load content, save content.
"""

import html
import os
import sqlite3
import re
import uuid
from fastapi import APIRouter, HTTPException, BackgroundTasks
from pydantic import BaseModel
from project_io import safe_md_path
from routes.imports import _plain_text_to_html
from chapter_numbers import park_deleted_chapter_numbers, retire_chapter

router = APIRouter()


class ProjectPath(BaseModel):
    project_path: str


class ChapterCreate(BaseModel):
    project_path: str
    title: str = ""
    chapter_number: int | None = None
    pov_character_id: str | int | None = None
    target_word_count: int = 4000
    status: str = "planned"


class ChapterLoad(BaseModel):
    project_path: str
    chapter_id: str | int


class ChapterSave(BaseModel):
    project_path: str
    chapter_id: str | int
    content: str
    word_count: int = 0


class ChapterUpdate(BaseModel):
    project_path: str
    chapter_id: str | int
    pov_character_id: str | int | None = None
    status: str | None = None
    title: str | None = None
    world_time: str | None = None
    target_word_count: int | None = None


class BulkChapterCreate(BaseModel):
    project_path: str
    count: int
    pov_character_id: str | int | None = None
    target_word_count: int = 4000


def _get_db(project_path: str):
    db_path = os.path.join(project_path, "fleshnote.db")
    if not os.path.exists(db_path):
        raise HTTPException(status_code=404, detail="Database not found")
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    return conn


# ── Entity Link Serialization ────────────────────────────────────────────────
# Markdown format: {{char:5|Sophia}} {{loc:2|the Academy}} {{item:3|the Compass}}
# TipTap HTML:     <span data-entity-type="character" data-entity-id="5" class="entity-link character">Sophia</span>

_ENTITY_TYPE_TO_SHORT = {
    "character": "char",
    "location": "loc",
    "lore": "item",
    "group": "group",
    "quicknote": "quicknote",
    "annotation": "annotation",
}

_SHORT_TO_ENTITY_TYPE = {v: k for k, v in _ENTITY_TYPE_TO_SHORT.items()}


def _entity_md_to_html(content: str, quicknote_types: dict = None) -> str:
    """Convert {{type:id|text}} and {{type:id:extra|text}} markers to TipTap spans on load."""
    pattern = r'\{\{(char|loc|item|lore|group|quicknote|annotation):([^:|}]+)(?::([^|}]*))?\|([^}]+)\}\}'
    note_types = quicknote_types or {}

    def replacer(match):
        short_type = match.group(1)
        entity_id = match.group(2)
        entity_extra = match.group(3)
        text = match.group(4)
        full_type = _SHORT_TO_ENTITY_TYPE.get(short_type, short_type)
        extra = ''
        if full_type == 'quicknote' and entity_id in note_types:
            nt = note_types[entity_id]
            extra = f' data-note-type="{nt}"'
            css_class = f'entity-link {full_type} note-type-{nt.lower()}'
        else:
            css_class = f'entity-link {full_type}'
        if entity_extra:
            extra += f' data-entity-extra="{html.escape(entity_extra, quote=True)}"'
        return (
            f'<span data-entity-type="{full_type}" data-entity-id="{entity_id}"{extra} '
            f'class="{css_class}">{text}</span>'
        )

    return re.sub(pattern, replacer, content)


def _entity_html_to_md(content: str) -> str:
    """Convert TipTap entity-link spans to {{type:id|text}} or {{type:id:extra|text}} on save."""
    pattern = r'<span([^>]*?data-entity-type="[^"]+"[^>]*?)>([^<]+)</span>'

    def replacer(match):
        attrs = match.group(1)
        text = match.group(2)
        type_m = re.search(r'data-entity-type="([^"]+)"', attrs)
        id_m = re.search(r'data-entity-id="([^"]+)"', attrs)
        if not type_m or not id_m:
            return match.group(0)
        full_type = type_m.group(1)
        entity_id = id_m.group(1)
        extra_m = re.search(r'data-entity-extra="([^"]*)"', attrs)
        entity_extra = html.unescape(extra_m.group(1)) if extra_m and extra_m.group(1) else ""
        short_type = _ENTITY_TYPE_TO_SHORT.get(full_type, full_type)
        if entity_extra:
            return f'{{{{{short_type}:{entity_id}:{entity_extra}|{text}}}}}'
        return f'{{{{{short_type}:{entity_id}|{text}}}}}'

    return re.sub(pattern, replacer, content)


def _update_entity_appearances(cursor, chapter_id: int, md_content: str):
    """Scan markdown content for entity links and update both entity_appearances and entity_mentions."""
    cursor.execute("DELETE FROM entity_appearances WHERE chapter_id = ?", (chapter_id,))
    cursor.execute("DELETE FROM entity_mentions WHERE chapter_id = ?", (chapter_id,))

    # Strip HTML for proper word counting
    plain = re.sub(r'<[^>]+>', ' ', md_content)

    # IDs are UUIDs since the UUID migration; capture up to any trailing :extra
    # or the pipe (no int cast) exactly like _update_foreshadowings / _update_knowledge_offsets.
    pattern = r'\{\{(char|loc|item|lore|group|quicknote|annotation):([^:|}]+)(?::[^|}]*)?\|[^}]+\}\}'
    seen = set()
    for match in re.finditer(pattern, md_content):
        short_type = match.group(1)
        entity_id = match.group(2)
        entity_type = _SHORT_TO_ENTITY_TYPE.get(short_type, short_type)

        # Calculate word offset like we do for foreshadowing
        char_pos = match.start()
        text_before = re.sub(r'<[^>]+>', ' ', md_content[:char_pos])
        text_before = re.sub(r'\{\{[^}]+\}\}', '', text_before)
        word_offset = len(text_before.split())

        # Insert into entity_mentions
        cursor.execute("""
            INSERT INTO entity_mentions (entity_type, entity_id, chapter_id, word_offset)
            VALUES (?, ?, ?, ?)
        """, (entity_type, entity_id, chapter_id, word_offset))

        # First mention for entity_appearances
        key = (entity_type, entity_id)
        if key not in seen:
            seen.add(key)
            cursor.execute("""
                INSERT OR IGNORE INTO entity_appearances
                    (entity_type, entity_id, chapter_id, first_mention_offset)
                VALUES (?, ?, ?, ?)
            """, (entity_type, entity_id, chapter_id, word_offset))


# ── Twist / Foreshadow Link Serialization ────────────────────────────────────
# Markdown format: {{twist:5|the killer revealed}}  {{foreshadow:3|a glint of metal}}
# TipTap HTML:     <span data-twist-type="twist" data-twist-id="5" class="twist-link twist">the killer revealed</span>

_TWIST_TYPE_TO_SHORT = {"twist": "twist", "foreshadow": "foreshadow"}
_SHORT_TO_TWIST_TYPE = {v: k for k, v in _TWIST_TYPE_TO_SHORT.items()}


def _twist_md_to_html(content: str) -> str:
    """Convert {{twist:id|text}} / {{foreshadow:id|text}} markers to TipTap spans on load."""
    pattern = r'\{\{(twist|foreshadow):([^|]+)\|([^}]+)\}\}'

    def replacer(match):
        short_type = match.group(1)
        twist_id = match.group(2)
        text = match.group(3)
        return (
            f'<span data-twist-type="{short_type}" data-twist-id="{twist_id}" '
            f'class="twist-link {short_type}">{text}</span>'
        )

    return re.sub(pattern, replacer, content)


def _twist_html_to_md(content: str) -> str:
    """Convert TipTap twist/foreshadow spans to {{type:id|text}} markers on save."""
    pattern = r'<span[^>]*?data-twist-type="([^"]+)"[^>]*?data-twist-id="([^"]+)"[^>]*?>([^<]+)</span>'

    def replacer(match):
        twist_type = match.group(1)
        twist_id = match.group(2)
        text = match.group(3)
        return f'{{{{{twist_type}:{twist_id}|{text}}}}}'

    return re.sub(pattern, replacer, content)


def _update_foreshadowings(cursor, chapter_id: str | int, md_content: str):
    """Scan markdown for {{foreshadow:id|text}} and {{twist:id|text}} markers,
    calculate word offsets, and sync the foreshadowings table."""
    cursor.execute("DELETE FROM foreshadowings WHERE chapter_id = ?", (chapter_id,))

    # Strip all HTML tags to get plain text for word counting
    plain = re.sub(r'<[^>]+>', ' ', md_content)

    # Find all twist/foreshadow markers
    pattern = r'\{\{(twist|foreshadow):([^|]+)\|([^}]+)\}\}'
    for match in re.finditer(pattern, md_content):
        marker_type = match.group(1)
        twist_id = match.group(2)
        selected_text = match.group(3)

        # Calculate word offset: count words in plain text before the marker position
        # We need the position in the original md_content, then map to plain text
        char_pos = match.start()
        # Get the text before this marker, strip HTML, count words
        text_before = re.sub(r'<[^>]+>', ' ', md_content[:char_pos])
        # Also strip other markers from the word count
        text_before = re.sub(r'\{\{[^}]+\}\}', '', text_before)
        word_offset = len(text_before.split())

        if marker_type == "foreshadow":
            cursor.execute("""
                INSERT INTO foreshadowings (twist_id, chapter_id, word_offset, selected_text)
                VALUES (?, ?, ?, ?)
            """, (twist_id, chapter_id, word_offset, selected_text))
        elif marker_type == "twist":
            # Check if this twist already had a reveal in a DIFFERENT chapter
            cursor.execute("SELECT reveal_chapter_id FROM twists WHERE id = ?", (twist_id,))
            old_row = cursor.fetchone()
            if old_row and old_row["reveal_chapter_id"] and old_row["reveal_chapter_id"] != chapter_id:
                # Strip the old {{twist:ID|...}} marker from the previous chapter's file
                old_cid = old_row["reveal_chapter_id"]
                cursor.execute("SELECT md_filename FROM chapters WHERE id = ?", (old_cid,))
                old_ch = cursor.fetchone()
                if old_ch:
                    for row_info in cursor.execute("PRAGMA database_list").fetchall():
                        proj_dir = os.path.dirname(row_info[2])
                        old_md_path = safe_md_path(
                            os.path.join(proj_dir, "md"), old_ch["md_filename"])
                        if old_md_path and os.path.exists(old_md_path):
                            with open(old_md_path, "r", encoding="utf-8") as f:
                                old_content = f.read()
                            old_content = re.sub(
                                r'\{\{twist:' + re.escape(str(twist_id)) + r'\|([^}]+)\}\}',
                                r'\1', old_content
                            )
                            with open(old_md_path, "w", encoding="utf-8") as f:
                                f.write(old_content)
                        break

            # Update the twist's reveal info to point to this chapter + offset
            cursor.execute("""
                UPDATE twists SET reveal_chapter_id = ?, reveal_word_offset = ? WHERE id = ?
            """, (chapter_id, word_offset, twist_id))


# ── Knowledge / Relationship Link Serialization ──────────────────────────────
# Markdown format: {{knowledge:5:2|text}}  {{relationship:3:7|text}}
# TipTap HTML:     <span data-knowledge-id="5" data-character-id="2" class="knowledge-link">text</span>
#                  <span data-relationship-id="3" data-character-id="7" class="relationship-link">text</span>


def _knowledge_md_to_html(content: str) -> str:
    """Convert {{knowledge:id:charId|text}} markers to TipTap spans on load."""
    pattern = r'\{\{knowledge:([^:]+):([^|]+)\|([^}]+)\}\}'

    def replacer(match):
        knowledge_id = match.group(1)
        character_id = match.group(2)
        text = match.group(3)
        return (
            f'<span data-knowledge-id="{knowledge_id}" data-character-id="{character_id}" '
            f'class="knowledge-link">{text}</span>'
        )

    return re.sub(pattern, replacer, content)


def _knowledge_html_to_md(content: str) -> str:
    """Convert TipTap knowledge-link spans to {{knowledge:id:charId|text}} markers on save."""
    pattern = r'<span[^>]*?data-knowledge-id="([^"]+)"[^>]*?data-character-id="([^"]+)"[^>]*?>([^<]+)</span>'

    def replacer(match):
        knowledge_id = match.group(1)
        character_id = match.group(2)
        text = match.group(3)
        return f'{{{{knowledge:{knowledge_id}:{character_id}|{text}}}}}'

    return re.sub(pattern, replacer, content)


def _relationship_md_to_html(content: str) -> str:
    """Convert {{relationship:id:charId|text}} markers to TipTap spans on load."""
    pattern = r'\{\{relationship:([^:]+):([^|]+)\|([^}]+)\}\}'

    def replacer(match):
        rel_id = match.group(1)
        character_id = match.group(2)
        text = match.group(3)
        return (
            f'<span data-relationship-id="{rel_id}" data-character-id="{character_id}" '
            f'class="relationship-link">{text}</span>'
        )

    return re.sub(pattern, replacer, content)


def _relationship_html_to_md(content: str) -> str:
    """Convert TipTap relationship-link spans to {{relationship:id:charId|text}} markers on save."""
    pattern = r'<span[^>]*?data-relationship-id="([^"]+)"[^>]*?data-character-id="([^"]+)"[^>]*?>([^<]+)</span>'

    def replacer(match):
        rel_id = match.group(1)
        character_id = match.group(2)
        text = match.group(3)
        return f'{{{{relationship:{rel_id}:{character_id}|{text}}}}}'

    return re.sub(pattern, replacer, content)


def _time_md_to_html(content: str) -> str:
    """Convert {{time:ID:colorIndex|text}} markers to TipTap time-link spans on load."""
    pattern = r'\{\{time:([^:]+):([^|]+)\|([^}]*)\}\}'
    def replace(m):
        time_id = m.group(1)
        color_index = m.group(2)
        text = m.group(3)
        return f'<span data-time-id="{time_id}" data-color-index="{color_index}" class="time-link">{text}</span>'
    return re.sub(pattern, replace, content)


def _time_html_to_md(content: str) -> str:
    """Convert TipTap time-link spans to {{time:ID:colorIndex|text}} markers on save."""
    pattern = r'<span[^>]*?data-time-id="([^"]+)"[^>]*?data-color-index="([^"]+)"[^>]*?>([^<]*)</span>'
    def replace(m):
        time_id = m.group(1)
        color_index = m.group(2)
        text = m.group(3)
        return f'{{{{time:{time_id}:{color_index}|{text}}}}}'
    return re.sub(pattern, replace, content)


def _update_knowledge_offsets(cursor, chapter_id: str | int, md_content: str):
    """Scan markdown for {{knowledge:id:charId|text}} markers and update word offsets."""
    pattern = r'\{\{knowledge:([^:]+):([^|]+)\|([^}]+)\}\}'
    for match in re.finditer(pattern, md_content):
        knowledge_id = match.group(1)

        # Calculate word offset
        char_pos = match.start()
        text_before = re.sub(r'<[^>]+>', ' ', md_content[:char_pos])
        text_before = re.sub(r'\{\{[^}]+\}\}', '', text_before)
        word_offset = len(text_before.split())

        # Update the knowledge state with the word offset and chapter
        cursor.execute("""
            UPDATE knowledge_states
            SET word_offset = ?, learned_in_chapter = ?
            WHERE id = ?
        """, (word_offset, chapter_id, knowledge_id))


def _update_relationship_offsets(cursor, chapter_id: str | int, md_content: str):
    """Scan markdown for {{relationship:id:charId|text}} markers and update word offsets."""
    pattern = r'\{\{relationship:([^:]+):([^|]+)\|([^}]+)\}\}'
    for match in re.finditer(pattern, md_content):
        rel_id = match.group(1)

        # Calculate word offset
        char_pos = match.start()
        text_before = re.sub(r'<[^>]+>', ' ', md_content[:char_pos])
        text_before = re.sub(r'\{\{[^}]+\}\}', '', text_before)
        word_offset = len(text_before.split())

        # Update the relationship with the word offset and chapter
        cursor.execute("""
            UPDATE character_relationships
            SET word_offset = ?, chapter_id = ?
            WHERE id = ?
        """, (word_offset, chapter_id, rel_id))


def _milestone_md_to_html(content: str) -> str:
    """Convert {{milestone:id:groupId|text}} markers to TipTap spans on load."""
    pattern = r'\{\{milestone:([^:]+):([^|]+)\|([^}]*)\}\}'
    def replacer(match):
        milestone_id = match.group(1)
        group_id = match.group(2)
        text = match.group(3)
        return (
            f'<span data-milestone-id="{milestone_id}" data-group-id="{group_id}" '
            f'class="milestone-link">{text}</span>'
        )
    return re.sub(pattern, replacer, content)


def _milestone_html_to_md(content: str) -> str:
    """Convert TipTap milestone-link spans to {{milestone:id:groupId|text}} markers on save."""
    pattern = r'<span[^>]*?(?:data-milestone-id="([^"]+)"[^>]*?data-group-id="([^"]+)"|data-group-id="([^"]+)"[^>]*?data-milestone-id="([^"]+)")(?:\s+[^>]*)?>([^<]*)</span>'
    def replacer(match):
        if match.group(1) is not None:
            milestone_id = match.group(1)
            group_id = match.group(2)
        else:
            milestone_id = match.group(4)
            group_id = match.group(3)
        text = match.group(5)
        return f'{{{{milestone:{milestone_id}:{group_id}|{text}}}}}'
    return re.sub(pattern, replacer, content)


def _update_milestone_offsets(cursor, chapter_id: str | int, md_content: str):
    """Scan markdown for {{milestone:id:groupId|text}} markers and update word offsets in history_entries."""
    pattern = r'\{\{milestone:([^:]+):([^|]+)\|([^}]*)\}\}'
    for match in re.finditer(pattern, md_content):
        milestone_id = match.group(1)

        char_pos = match.start()
        text_before = re.sub(r'<[^>]+>', ' ', md_content[:char_pos])
        text_before = re.sub(r'\{\{[^}]+\}\}', '', text_before)
        word_offset = len(text_before.split())

        cursor.execute("""
            UPDATE history_entries
            SET word_offset = ?, chapter_id = ?
            WHERE id = ?
        """, (word_offset, chapter_id, milestone_id))


def _slugify(text: str) -> str:
    """Convert text to a filename-safe slug."""
    text = text.lower().strip()
    text = re.sub(r'[^\w\s-]', '', text)
    text = re.sub(r'[\s_]+', '_', text)
    return text[:50]


@router.post("/api/project/chapters")
def get_chapters(req: ProjectPath):
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    cursor.execute("""
        SELECT c.*, ch.name as pov_name
        FROM chapters c
        LEFT JOIN characters ch ON c.pov_character_id = ch.id
        WHERE c.deleted = 0
        ORDER BY c.chapter_number ASC
    """)
    rows = cursor.fetchall()
    conn.close()

    chapters = []
    for row in rows:
        chapters.append({
            "id": row["id"],
            "chapter_number": row["chapter_number"],
            "title": row["title"],
            "status": row["status"],
            "pov_character_id": row["pov_character_id"],
            "pov_name": row["pov_name"],
            "world_time": row["world_time"],
            "narrative_time": row["narrative_time"],
            "word_count": row["word_count"],
            "target_word_count": row["target_word_count"],
            "md_filename": row["md_filename"],
            "synopsis": row["synopsis"],
            "notes": row["notes"],
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        })

    return {"chapters": chapters}


@router.post("/api/project/chapter/create")
def create_chapter(req: ChapterCreate):
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    park_deleted_chapter_numbers(cursor)
    # Auto-determine chapter number if not provided
    if req.chapter_number is None:
        cursor.execute("SELECT COALESCE(MAX(chapter_number), 0) + 1 FROM chapters WHERE deleted = 0")
        req.chapter_number = cursor.fetchone()[0]

    # Generate md filename
    title_slug = _slugify(req.title) if req.title else "untitled"
    md_filename = f"ch_{req.chapter_number:03d}_{title_slug}_{uuid.uuid4().hex[:8]}.md"

    chapter_id = str(uuid.uuid4())
    cursor.execute("""
        INSERT INTO chapters (id, chapter_number, title, status, pov_character_id,
                              target_word_count, md_filename, word_count)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0)
    """, (chapter_id, req.chapter_number, req.title or f"Chapter {req.chapter_number}",
          req.status, req.pov_character_id, req.target_word_count, md_filename))

    from sync_core import log_change
    log_change(cursor, "chapters", chapter_id, {
        "chapter_number": req.chapter_number,
        "title": req.title or f"Chapter {req.chapter_number}",
        "status": req.status,
        "pov_character_id": req.pov_character_id,
        "target_word_count": req.target_word_count,
        "md_filename": md_filename,
        "word_count": 0
    })

    conn.commit()

    # Create the empty md file
    md_dir = os.path.join(req.project_path, "md")
    os.makedirs(md_dir, exist_ok=True)
    md_path = os.path.join(md_dir, md_filename)
    if not os.path.exists(md_path):
        with open(md_path, "w", encoding="utf-8") as f:
            f.write("")

    # Fetch the created chapter
    cursor.execute("""
        SELECT c.*, ch.name as pov_name
        FROM chapters c
        LEFT JOIN characters ch ON c.pov_character_id = ch.id
        WHERE c.id = ?
    """, (chapter_id,))
    row = cursor.fetchone()
    conn.close()

    return {
        "chapter": {
            "id": row["id"],
            "chapter_number": row["chapter_number"],
            "title": row["title"],
            "status": row["status"],
            "pov_character_id": row["pov_character_id"],
            "pov_name": row["pov_name"],
            "word_count": row["word_count"],
            "target_word_count": row["target_word_count"],
            "md_filename": row["md_filename"],
        }
    }


@router.post("/api/project/chapter/update")
def update_chapter(req: ChapterUpdate):
    """Update chapter metadata: POV, status, title, world_time."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    updates = []
    params = []
    changes = {}

    # Only include fields that were explicitly sent
    if req.pov_character_id is not None:
        # Allow unsetting POV with 0
        updates.append("pov_character_id = ?")
        val = req.pov_character_id if req.pov_character_id != 0 else None
        params.append(val)
        changes["pov_character_id"] = val
    if req.status is not None:
        updates.append("status = ?")
        params.append(req.status)
        changes["status"] = req.status
    if req.title is not None:
        updates.append("title = ?")
        params.append(req.title)
        changes["title"] = req.title
    if req.world_time is not None:
        updates.append("world_time = ?")
        params.append(req.world_time)
        changes["world_time"] = req.world_time
    if req.target_word_count is not None:
        updates.append("target_word_count = ?")
        params.append(req.target_word_count)
        changes["target_word_count"] = req.target_word_count

    if not updates:
        conn.close()
        return {"status": "no changes"}

    updates.append("updated_at = CURRENT_TIMESTAMP")
    params.append(req.chapter_id)

    cursor.execute(
        f"UPDATE chapters SET {', '.join(updates)} WHERE id = ?", params
    )

    from sync_core import log_change
    log_change(cursor, "chapters", req.chapter_id, changes)

    conn.commit()

    # Re-fetch with POV name
    cursor.execute("""
        SELECT c.*, ch.name as pov_name
        FROM chapters c
        LEFT JOIN characters ch ON c.pov_character_id = ch.id
        WHERE c.id = ?
    """, (req.chapter_id,))
    row = cursor.fetchone()
    conn.close()

    if not row:
        raise HTTPException(status_code=404, detail="Chapter not found")

    return {
        "chapter": {
            "id": row["id"],
            "chapter_number": row["chapter_number"],
            "title": row["title"],
            "status": row["status"],
            "pov_character_id": row["pov_character_id"],
            "pov_name": row["pov_name"],
            "word_count": row["word_count"],
            "target_word_count": row["target_word_count"],
            "md_filename": row["md_filename"],
            "world_time": row["world_time"],
        }
    }


@router.post("/api/project/chapters/bulk-create")
def bulk_create_chapters(req: BulkChapterCreate):
    """Create multiple chapters at once (used by story scope wizard)."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()

    park_deleted_chapter_numbers(cursor)
    cursor.execute("SELECT COALESCE(MAX(chapter_number), 0) FROM chapters WHERE deleted = 0")
    start_num = cursor.fetchone()[0] + 1

    md_dir = os.path.join(req.project_path, "md")
    os.makedirs(md_dir, exist_ok=True)

    from sync_core import log_change
    created = []
    for i in range(req.count):
        num = start_num + i
        title = f"Chapter {num}"
        md_filename = f"ch_{num:03d}_untitled_{uuid.uuid4().hex[:8]}.md"
        status = "writing" if i == 0 else "planned"
        pov_id = req.pov_character_id if i == 0 else None

        chap_id = str(uuid.uuid4())
        cursor.execute("""
            INSERT INTO chapters (id, chapter_number, title, status, pov_character_id,
                                  target_word_count, md_filename, word_count)
            VALUES (?, ?, ?, ?, ?, ?, ?, 0)
        """, (chap_id, num, title, status, pov_id, req.target_word_count, md_filename))

        log_change(cursor, "chapters", chap_id, {
            "chapter_number": num,
            "title": title,
            "status": status,
            "pov_character_id": pov_id,
            "target_word_count": req.target_word_count,
            "md_filename": md_filename,
            "word_count": 0
        })

        # Create empty md file
        md_path = os.path.join(md_dir, md_filename)
        with open(md_path, "w", encoding="utf-8") as f:
            f.write("")

        created.append({
            "id": chap_id,
            "chapter_number": num,
            "title": title,
            "status": status,
            "md_filename": md_filename,
        })

    conn.commit()
    conn.close()
    return {"chapters": created}


@router.post("/api/project/chapter/load")
def load_chapter_content(req: ChapterLoad):
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    cursor.execute("SELECT md_filename FROM chapters WHERE id = ? AND deleted = 0", (req.chapter_id,))
    row = cursor.fetchone()
    # Fetch quicknote types for note-type coloring
    quicknote_types = {}
    try:
        cursor.execute("SELECT id, note_type FROM quick_notes WHERE deleted = 0")
        for qn in cursor.fetchall():
            quicknote_types[str(qn["id"])] = qn["note_type"] or "Note"
    except Exception:
        pass
    conn.close()

    if not row:
        raise HTTPException(status_code=404, detail="Chapter not found")

    md_path = safe_md_path(os.path.join(req.project_path, "md"), row["md_filename"])
    content = ""
    unsafe_file = False
    if md_path and os.path.exists(md_path):
        with open(md_path, "r", encoding="utf-8") as f:
            content = f.read()
    elif md_path is None:
        unsafe_file = True   # poisoned md_filename row — fail closed, show nothing

    return {"content": md_to_editor_html(content, quicknote_types), "md_filename": row["md_filename"],
            "unsafe_file": unsafe_file}


def md_to_editor_html(content: str, quicknote_types: dict = None) -> str:
    """A chapter file's text as the HTML the editor loads. The Janitor's
    Stats overview uses it too, so its paragraphs match the ones the editor
    sends (and hit the same analysis cache)."""
    # Safety net: if content is plain text (no HTML tags), convert to <p> tags
    # so TipTap renders line breaks correctly
    content = _plain_text_to_html(content)

    # Convert entity markers {{char:5|Name}} to TipTap HTML spans
    content = _entity_md_to_html(content, quicknote_types or {})

    # Convert twist/foreshadow markers to TipTap spans
    content = _twist_md_to_html(content)

    # Convert knowledge/relationship markers to TipTap spans
    content = _knowledge_md_to_html(content)
    content = _relationship_md_to_html(content)
    content = _milestone_md_to_html(content)
    return _time_md_to_html(content)


def content_html_to_md(content: str) -> str:
    """Convert editor HTML (with entity/twist/knowledge/relationship/milestone/time spans) to markdown."""
    md_content = _entity_html_to_md(content)
    md_content = _twist_html_to_md(md_content)
    md_content = _knowledge_html_to_md(md_content)
    md_content = _relationship_html_to_md(md_content)
    md_content = _milestone_html_to_md(md_content)
    return _time_html_to_md(md_content)


@router.post("/api/project/chapter/save")
def save_chapter_content(req: ChapterSave, background_tasks: BackgroundTasks):
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    cursor.execute("SELECT md_filename, word_count FROM chapters WHERE id = ? AND deleted = 0", (req.chapter_id,))
    row = cursor.fetchone()

    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="Chapter not found")

    old_word_count = row["word_count"] or 0

    md_content = content_html_to_md(req.content)

    # Write the md file — but never through a poisoned (traversal) filename
    md_path = safe_md_path(os.path.join(req.project_path, "md"), row["md_filename"])
    if not md_path:
        conn.close()
        raise HTTPException(status_code=409,
                            detail="Chapter has an unsafe filename; refusing to write. "
                                   "Rename or re-sync the chapter first.")
    os.makedirs(os.path.dirname(md_path), exist_ok=True)
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(md_content)

    # Track which entities appear in this chapter
    _update_entity_appearances(cursor, req.chapter_id, md_content)

    # Track twist/foreshadow markers and calculate word offsets
    _update_foreshadowings(cursor, req.chapter_id, md_content)

    # Track knowledge/relationship markers and update word offsets
    _update_knowledge_offsets(cursor, req.chapter_id, md_content)
    _update_relationship_offsets(cursor, req.chapter_id, md_content)
    _update_milestone_offsets(cursor, req.chapter_id, md_content)

    # Update word count and timestamp
    cursor.execute("""
        UPDATE chapters
        SET word_count = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
    """, (req.word_count, req.chapter_id))

    # Log difference in words
    word_diff = req.word_count - old_word_count
    
    # Calculate SHA256 of the markdown content for synchronization tracking
    import hashlib
    prose_hash = hashlib.sha256(md_content.encode("utf-8")).hexdigest()

    from sync_core import log_change
    log_change(cursor, "chapters", req.chapter_id, {
        "word_count": req.word_count,
        "prose_hash": prose_hash
    })

    if word_diff > 0:
        cursor.execute("SELECT stat_value FROM stats WHERE stat_key = 'words_since_last_top_words_update'")
        stat_row = cursor.fetchone()
        current_words = int(stat_row["stat_value"]) if (stat_row and stat_row["stat_value"].isdigit()) else 0
        current_words += word_diff
        
        if current_words >= 100:
            current_words = 0
            from routes.stats import _calculate_top_words
            background_tasks.add_task(_calculate_top_words, req.project_path)
            
        if stat_row:
            cursor.execute("UPDATE stats SET stat_value = ? WHERE stat_key = 'words_since_last_top_words_update'", (str(current_words),))
        else:
            cursor.execute("INSERT INTO stats (stat_key, stat_value) VALUES ('words_since_last_top_words_update', ?)", (str(current_words),))

    if word_diff != 0:
        new_words = word_diff if word_diff > 0 else 0
        deleted_words = abs(word_diff) if word_diff < 0 else 0
        event_ctx = f"chapter_save:{req.chapter_id}"

        # Get the most recent log entry for this context
        cursor.execute("""
            SELECT id, timestamp, new_words, deleted_words
            FROM stat_logs
            WHERE event_context = ?
            ORDER BY timestamp DESC
            LIMIT 1
        """, (event_ctx,))
        last_log = cursor.fetchone()

        import datetime

        if last_log and last_log["timestamp"]:
            # Check if this log is less than 60 seconds old
            diff_seconds = 999
            try:
                raw_ts = str(last_log["timestamp"]).strip().replace(" ", "T")
                if raw_ts.endswith(("Z", "z")):
                    raw_ts = raw_ts[:-1] + "+00:00"
                log_time = datetime.datetime.fromisoformat(raw_ts)
                if log_time.tzinfo is not None:
                    log_time = log_time.astimezone(datetime.timezone.utc).replace(tzinfo=None)
                now = datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None)
                diff_seconds = (now - log_time).total_seconds()
            except ValueError:
                diff_seconds = 999

            if 0 <= diff_seconds < 60:
                # Update existing row instead of spamming new rows
                updated_new_words = last_log["new_words"] + new_words
                updated_deleted_words = last_log["deleted_words"] + deleted_words
                
                cursor.execute("""
                    UPDATE stat_logs
                    SET new_words = ?, deleted_words = ?, timestamp = CURRENT_TIMESTAMP
                    WHERE id = ?
                """, (updated_new_words, updated_deleted_words, last_log["id"]))
            else:
                # 60s passed, create a new row
                cursor.execute("""
                    INSERT INTO stat_logs (new_words, deleted_words, event_context)
                    VALUES (?, ?, ?)
                """, (new_words, deleted_words, event_ctx))
        else:
             cursor.execute("""
                INSERT INTO stat_logs (new_words, deleted_words, event_context)
                VALUES (?, ?, ?)
            """, (new_words, deleted_words, event_ctx))

    conn.commit()
    conn.close()

    return {"status": "ok"}


class ChapterDelete(BaseModel):
    project_path: str
    chapter_id: str | int

@router.post("/api/project/chapter/delete")
def delete_chapter(req: ChapterDelete):
    conn = _get_db(req.project_path)
    try:
        cursor = conn.cursor()
        
        # 1. Look up the chapter to get its number
        cursor.execute("SELECT chapter_number FROM chapters WHERE id = ? AND deleted = 0", (req.chapter_id,))
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Chapter not found")
            
        chap_num = row["chapter_number"]
        
        # 2. Soft delete chapter (do NOT delete file from disk so we can restore/sync it!).
        #    Its number is freed so the chapters after it can move down.
        from sync_core import log_change
        park_deleted_chapter_numbers(cursor)
        retire_chapter(cursor, req.chapter_id)
        
        # 3. Shift all subsequent chapters' numbering down by 1 in sequential order
        cursor.execute("SELECT id, chapter_number FROM chapters WHERE chapter_number > ? AND deleted = 0 ORDER BY chapter_number ASC", (chap_num,))
        for r in cursor.fetchall():
            new_num = r["chapter_number"] - 1
            cursor.execute("UPDATE chapters SET chapter_number = ? WHERE id = ?", (new_num, r["id"]))
            log_change(cursor, "chapters", r["id"], {"chapter_number": new_num})
        
        conn.commit()
        return {"status": "ok", "deleted_number": chap_num}
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        conn.close()


class ChapterInsert(BaseModel):
    project_path: str
    anchor_chapter_id: str | int
    direction: str  # "above" or "below"

@router.post("/api/project/chapter/insert")
def insert_chapter(req: ChapterInsert):
    conn = _get_db(req.project_path)
    try:
        cursor = conn.cursor()
        
        cursor.execute("SELECT chapter_number FROM chapters WHERE id = ? AND deleted = 0", (req.anchor_chapter_id,))
        row = cursor.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Anchor chapter not found")
            
        anchor_num = row["chapter_number"]
        park_deleted_chapter_numbers(cursor)

        # Calculate new chapter number based on direction
        new_num = anchor_num if req.direction == "above" else anchor_num + 1
        
        from sync_core import log_change
        # Shift existing chapters up to make room, looping from highest to lowest 
        # so SQLite unique constraint check doesn't trip on overlapping numbers
        cursor.execute("SELECT id, chapter_number FROM chapters WHERE chapter_number >= ? AND deleted = 0 ORDER BY chapter_number DESC", (new_num,))
        for r in cursor.fetchall():
            newer_num = r["chapter_number"] + 1
            cursor.execute("UPDATE chapters SET chapter_number = ? WHERE id = ?", (newer_num, r["id"]))
            log_change(cursor, "chapters", r["id"], {"chapter_number": newer_num})
        
        title = f"Chapter {new_num}"
        md_filename = f"ch_{new_num:03d}_untitled_{uuid.uuid4().hex[:8]}.md"
        
        # Insert new
        new_id = str(uuid.uuid4())
        cursor.execute("""
            INSERT INTO chapters (id, chapter_number, title, status, target_word_count, md_filename, word_count)
            VALUES (?, ?, ?, ?, ?, ?, 0)
        """, (new_id, new_num, title, "planned", 4000, md_filename))
        
        log_change(cursor, "chapters", new_id, {
            "chapter_number": new_num,
            "title": title,
            "status": "planned",
            "target_word_count": 4000,
            "md_filename": md_filename,
            "word_count": 0
        })

        conn.commit()
        
        # Create empty md file
        md_dir = os.path.join(req.project_path, "md")
        os.makedirs(md_dir, exist_ok=True)
        md_path = os.path.join(md_dir, md_filename)
        if not os.path.exists(md_path):
            with open(md_path, "w", encoding="utf-8") as f:
                f.write("")
                
        # Return full object matches previous creates
        cursor.execute("""
            SELECT c.*, ch.name as pov_name
            FROM chapters c
            LEFT JOIN characters ch ON c.pov_character_id = ch.id
            WHERE c.id = ?
        """, (new_id,))
        new_row = cursor.fetchone()
        
        return {
            "chapter": {
                "id": new_row["id"],
                "chapter_number": new_row["chapter_number"],
                "title": new_row["title"],
                "status": new_row["status"],
                "pov_character_id": new_row["pov_character_id"],
                "pov_name": new_row["pov_name"],
                "word_count": new_row["word_count"],
                "target_word_count": new_row["target_word_count"],
                "md_filename": new_row["md_filename"],
            }
        }
    except Exception as e:
        conn.rollback()
        raise e
    finally:
        conn.close()


@router.post("/api/project/todos")
def get_todos(req: ProjectPath):
    """Scan all chapter markdown files for TODO markers."""
    conn = _get_db(req.project_path)
    cursor = conn.cursor()
    cursor.execute("SELECT id, chapter_number, title, md_filename FROM chapters WHERE deleted = 0 ORDER BY chapter_number ASC")
    db_chapters = cursor.fetchall()
    conn.close()

    import html
    # Use regular string (no 'r') so \u200b is interpreted as a unicode character
    pattern = re.compile('#TODO(.*?)(?=\u200b|\n|$)', re.IGNORECASE)
    todos = []

    for ch in db_chapters:
        md_filename = ch["md_filename"]
        if not md_filename:
            continue
        md_path = safe_md_path(os.path.join(req.project_path, "md"), md_filename)
        if not md_path or not os.path.exists(md_path):
            continue

        with open(md_path, "r", encoding="utf-8") as f:
            content = f.read()

        # Preserve paragraph breaks as newlines before stripping other HTML tags
        plain = re.sub(r'</(p|div|h[1-6])>', '\n', content, flags=re.IGNORECASE)
        plain = re.sub(r'<br\s*/?>', '\n', plain, flags=re.IGNORECASE)
        plain = html.unescape(re.sub(r'<[^>]+>', ' ', plain))

        for match in pattern.finditer(plain):
            text = match.group(1).strip()
            if not text:
                continue
            
            # Calculate word offset
            text_before = plain[:match.start()]
            word_offset = len(text_before.split())

            todos.append({
                "id": f"todo-{ch['id']}-{match.start()}",
                "type": "todo",
                "chapter_id": ch["id"],
                "chapter_number": ch["chapter_number"],
                "chapter_title": ch["title"],
                "content": text,
                "word_offset": word_offset,
                "name": text[:60] + ("..." if len(text) > 60 else "")
            })

    return {"todos": todos}
