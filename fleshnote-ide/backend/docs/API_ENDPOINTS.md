# FleshNote API Endpoints

All endpoints use **POST** method. Request bodies are JSON with `project_path` identifying the active project. Backend runs at `http://127.0.0.1:8000`.

---

## Project Management

Defined in `backend/main.py`.

### `POST /api/projects`

Scan a workspace directory for FleshNote projects.

**Request:**

```json
{ "workspace_path": "C:/Users/name/FleshNote" }
```

**Response:**

```json
{
  "projects": [{ "name": "My Novel", "path": "C:/.../My Novel", "lastModified": "2026-02-20T..." }]
}
```

---

### `POST /api/project/init`

Create a new project: directory structure, SQLite database, config entries.

**Request:**

```json
{
  "workspace_path": "C:/Users/name/FleshNote",
  "project_name": "My Novel",
  "questionnaire": {
    "genre": "fantasy",
    "author_name": "Author",
    "track_species": true,
    "core_mechanic": "magic",
    "mechanic_label": "Magic System",
    "track_groups": true,
    "group_label": "Faction",
    "track_milestones": true,
    "track_knowledge": true,
    "track_dual_timeline": true,
    "default_chapter_target": 4000,
    "lore_categories": ["mechanic", "item", "artifact", "creature", "material"]
  }
}
```

**Response:**

```json
{ "status": "ok", "project_path": "C:/.../My Novel", "db_path": "C:/.../fleshnote.db" }
```

**Side effects:** Creates `fleshnote.db` with all 10 tables, `md/` directory, populates `project_config` table.

---

### `POST /api/project/load`

Load an existing project's configuration.

**Request:**

```json
{ "project_path": "C:/.../My Novel" }
```

**Response:**

```json
{
  "status": "ok",
  "config": {
    "project_name": "My Novel",
    "genre": "fantasy",
    "track_species": true,
    "species_label": "Species",
    "lore_categories": ["mechanic", "item", "artifact"],
    "default_chapter_target": 4000
  }
}
```

Config values are auto-typed: `"true"`/`"false"` become booleans, JSON strings are parsed, numeric strings become integers.

---

## Chapters

Defined in `backend/routes/chapters.py`.

### `POST /api/project/chapters`

List all chapters ordered by chapter number, joined with POV character name.

**Request:**

```json
{ "project_path": "C:/.../My Novel" }
```

**Response:**

```json
{
  "chapters": [
    {
      "id": 1,
      "chapter_number": 1,
      "title": "Chapter 1",
      "status": "writing",
      "pov_character_id": 1,
      "pov_name": "Ren",
      "world_time": "4E-314, 3rd Moon, Day 17",
      "narrative_time": 1,
      "word_count": 2450,
      "target_word_count": 4000,
      "md_filename": "ch_001_chapter_1.md",
      "synopsis": null,
      "notes": null,
      "created_at": "2026-02-20T...",
      "updated_at": "2026-02-20T..."
    }
  ]
}
```

---

### `POST /api/project/chapter/create`

Create a single chapter with an empty markdown file.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "title": "The Arrival",
  "chapter_number": 2,
  "pov_character_id": 1,
  "target_word_count": 4000,
  "status": "writing"
}
```

- `chapter_number` auto-increments if omitted.
- `title` defaults to `"Chapter N"` if empty.

**Response:**

```json
{
  "chapter": {
    "id": 2,
    "chapter_number": 2,
    "title": "The Arrival",
    "status": "writing",
    "pov_character_id": 1,
    "pov_name": "Ren",
    "word_count": 0,
    "target_word_count": 4000,
    "md_filename": "ch_002_the_arrival.md"
  }
}
```

**Side effects:** Creates empty file at `{project_path}/md/ch_002_the_arrival.md`.

---

### `POST /api/project/chapters/bulk-create`

Create multiple chapters at once (used by Story Scope wizard).

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "count": 10,
  "pov_character_id": 1,
  "target_word_count": 4000
}
```

**Response:**

```json
{
  "chapters": [
    {
      "id": 3,
      "chapter_number": 3,
      "title": "Chapter 3",
      "status": "planned",
      "md_filename": "ch_003_untitled.md"
    }
  ]
}
```

First chapter gets `status: "writing"` and the provided `pov_character_id`. Rest get `status: "planned"` with no POV.

---

### `POST /api/project/chapter/load`

Load a chapter's content from its markdown file, converting entity markers to TipTap HTML.

**Request:**

```json
{ "project_path": "C:/.../My Novel", "chapter_id": 1 }
```

**Response:**

```json
{
  "content": "<p>Sophia walked into <span data-entity-type=\"location\" data-entity-id=\"2\" class=\"entity-link location\">the Academy</span>.</p>",
  "md_filename": "ch_001_chapter_1.md"
}
```

**Processing pipeline:**

1. Read raw markdown from disk
2. `_plain_text_to_html()` — convert plain text paragraphs to `<p>` tags
3. `_entity_md_to_html()` — convert `{{char:5|Sophia}}` to entity-link spans

---

### `POST /api/project/chapter/save`

Save chapter content, converting entity HTML back to markdown markers, and tracking entity appearances.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "chapter_id": 1,
  "content": "<p><span data-entity-type=\"character\" data-entity-id=\"5\">Sophia</span> arrived.</p>",
  "word_count": 2450
}
```

**Response:**

```json
{ "status": "saved", "word_count": 2450 }
```

**Processing pipeline:**

1. `_entity_html_to_md()` — convert entity-link spans to `{{char:5|Sophia}}`
2. Write markdown to disk
3. `_update_entity_appearances()` — scan for `{{type:id|text}}` markers, upsert into `entity_appearances`
4. Update `chapters.word_count` and `chapters.updated_at`

---

### `POST /api/project/chapter/update`

Update chapter metadata (POV, status, title, world time).

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "chapter_id": 1,
  "pov_character_id": 2,
  "status": "draft"
}
```

All fields except `project_path` and `chapter_id` are optional. Only provided fields are updated. Setting `pov_character_id` to `0` clears the POV.

**Response:**

```json
{
  "chapter": {
    "id": 1,
    "chapter_number": 1,
    "title": "Chapter 1",
    "status": "draft",
    "pov_character_id": 2,
    "pov_name": "Sophia",
    "word_count": 2450,
    "target_word_count": 4000,
    "md_filename": "ch_001_chapter_1.md",
    "world_time": null
  }
}
```

---

### `POST /api/project/chapter/delete`

Delete a chapter from the database and remove its markdown file. Shifts all subsequent chapters down by 1 to heal the numbering gap.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "chapter_id": 1
}
```

**Response:**

```json
{
  "status": "ok",
  "deleted_number": 1
}
```

---

### `POST /api/project/chapter/insert`

Insert a new blank chapter chronologically relative to an anchor chapter. Shifts all subsequent chapters up by 1 to make room.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "anchor_chapter_id": 1,
  "direction": "above" // can be "above" or "below"
}
```

**Response:**

```json
{
  "chapter": {
    "id": 5,
    "chapter_number": 1,
    "title": "Chapter 1",
    "status": "planned",
    "pov_character_id": null,
    "pov_name": null,
    "word_count": 0,
    "target_word_count": 4000,
    "md_filename": "ch_001_untitled_a1b2c3d4.md"
  }
}
```

---

## Characters

Defined in `backend/routes/characters.py`.

### `POST /api/project/characters`

List all characters.

**Request:**

```json
{ "project_path": "C:/.../My Novel" }
```

**Response:**

```json
{
  "characters": [
    {
      "id": 1,
      "name": "Ren",
      "aliases": ["the Magistra"],
      "role": "Protagonist",
      "status": "Alive",
      "species": "Human",
      "group_id": null,
      "surface_goal": "Graduate from the Academy",
      "true_goal": "Find out what happened to her mother",
      "bio": "A first-year student at the Academy...",
      "notes": "Secretly has latent abilities"
    }
  ]
}
```

---

### `POST /api/project/character/create`

Create a single character.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "name": "Sophia",
  "role": "Supporting",
  "status": "Alive",
  "species": "Human",
  "bio": "Ren's roommate and closest friend.",
  "aliases": ["Sophie"],
  "surface_goal": "Protect Ren",
  "true_goal": "Report to the Council",
  "notes": ""
}
```

All fields except `project_path` and `name` have defaults (empty strings/null).

**Response:**

```json
{
  "character": {
    "id": 2,
    "name": "Sophia",
    "role": "Supporting",
    "status": "Alive",
    "species": "Human",
    "bio": "Ren's roommate and closest friend."
  }
}
```

---

### `POST /api/project/characters/bulk-create`

Create multiple characters at once (used during import/onboarding).

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "characters": [
    { "name": "Ren", "role": "Protagonist", "species": "Human", "bio": "..." },
    { "name": "Sophia", "role": "Supporting" }
  ]
}
```

**Response:**

```json
{
  "characters": [
    { "id": 1, "name": "Ren", "role": "Protagonist" },
    { "id": 2, "name": "Sophia", "role": "Supporting" }
  ]
}
```

---

## Locations

Defined in `backend/routes/locations.py`.

### `POST /api/project/locations`

List all locations.

**Request:**

```json
{ "project_path": "C:/.../My Novel" }
```

**Response:**

```json
{
  "locations": [
    {
      "id": 1,
      "name": "The Academy",
      "aliases": ["Academis Arcana"],
      "region": "Central District",
      "parent_location_id": null,
      "description": "The premier institution for magical study.",
      "notes": ""
    }
  ]
}
```

---

### `POST /api/project/location/create`

Create a single location.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "name": "The Academy",
  "region": "Central District",
  "description": "The premier institution for magical study.",
  "parent_location_id": null,
  "aliases": ["Academis Arcana"],
  "notes": ""
}
```

**Response:**

```json
{
  "location": { "id": 1, "name": "The Academy", "region": "Central District" }
}
```

---

### `POST /api/project/location/weather`

List all weather states for a specific location.

**Request:**

```json
{ "project_path": "C:/.../My Novel", "location_id": 1 }
```

**Response:**

```json
{
  "weather_states": [
    {
      "id": 1,
      "location_id": 1,
      "world_time": "4E-314, Day 17",
      "weather": "Sunny",
      "temperature": "24°C",
      "moisture": "Dry"
    }
  ]
}
```

---

### `POST /api/project/location/weather/create`

Create a new weather state entry.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "location_id": 1,
  "world_time": "4E-314, Day 18",
  "weather": "Rainy",
  "temperature": "18°C",
  "moisture": "Humid"
}
```

**Response:**

```json
{
  "weather_state": { "id": 2, "location_id": 1, "world_time": "4E-314, Day 18" }
}
```

---

### `POST /api/project/location/weather/update`

Update an existing weather state.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "weather_state_id": 2,
  "weather": "Thunderstorm"
}
```

**Response:**

```json
{
  "weather_state": { "id": 2, "weather": "Thunderstorm", ... }
}
```

---

### `POST /api/project/location/weather/delete`

Delete a weather state.

**Request:**

```json
{ "project_path": "C:/.../My Novel", "weather_state_id": 2 }
```

**Response:**

```json
{ "status": "ok" }
```

---

## Entities

Defined in `backend/routes/entities.py`.

### `POST /api/project/entities`

Get all entities (characters, locations, lore entities, groups) for the linkification engine. Returns names and aliases for matching.

**Request:**

```json
{ "project_path": "C:/.../My Novel" }
```

**Response:**

```json
{
  "entities": [
    { "id": 1, "type": "character", "name": "Sophia", "aliases": ["Sophie"] },
    { "id": 1, "type": "lore", "name": "Etheric Compass", "aliases": [], "category": "item" },
    { "id": 1, "type": "location", "name": "The Academy", "aliases": ["Academis Arcana"] },
    { "id": 1, "type": "group", "name": "The Council", "aliases": ["High Council"] }
  ]
}
```

---

### `POST /api/project/lore-entity/create`

Create a lore entity (item, magic system, artifact, creature, etc.).

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "name": "Etheric Compass",
  "category": "item",
  "aliases": ["the Compass"],
  "description": "A standard-issue navigation device."
}
```

**Response:**

```json
{
  "entity": {
    "id": 1,
    "type": "lore",
    "name": "Etheric Compass",
    "category": "item",
    "aliases": ["the Compass"]
  }
}
```

---

## Import

Defined in `backend/routes/imports.py`.

### `POST /api/project/import/split-preview`

Analyze a manuscript file and propose chapter splits using heuristic detection.

**Request:**

```json
{ "project_path": "C:/.../My Novel", "file_path": "C:/Documents/manuscript.docx" }
```

Supported formats: `.txt`, `.md`, `.docx`

**Response:**

```json
{
  "splits": [
    {
      "title": "Chapter 1: The Beginning",
      "content": "Full chapter text...",
      "preview": "First 150 characters...",
      "word_count": 3200
    }
  ],
  "total_words": 48000,
  "total_chapters": 15
}
```

**Split heuristics (priority order):**

1. Markdown headings (`# Chapter`, `## Title`)
2. DOCX headings (converted to `#` internally)
3. Regex patterns: `Chapter/Prologue/Epilogue/Part/Act/Book` + number words or digits
4. Delimiter patterns: `---`, `***`, `###`, `===`
5. Large whitespace gaps (4+ blank lines)

---

### `POST /api/project/import/confirm-splits`

Commit the approved chapter splits to the database and create markdown files.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "splits": [{ "title": "Chapter 1", "content": "Raw text..." }],
  "pov_character_id": 1,
  "target_word_count": 4000
}
```

**Response:**

```json
{
  "chapters": [
    {
      "id": 1,
      "chapter_number": 1,
      "title": "Chapter 1",
      "status": "draft",
      "word_count": 3200,
      "md_filename": "ch_001_chapter_1.md"
    }
  ]
}
```

**Side effects:** Converts plain text to HTML `<p>` tags, writes to `{project_path}/md/{filename}`.

---

### `POST /api/project/import/ner-extract`

Run spaCy Named Entity Recognition on text.

**Request:**

```json
{ "text": "Sophia walked through Ironhaven toward the Academy of Stars." }
```

**Response:**

```json
{
  "entities": [
    { "text": "Sophia", "type": "character", "label": "PERSON", "start": 0, "end": 6 },
    { "text": "Ironhaven", "type": "location", "label": "GPE", "start": 22, "end": 31 },
    { "text": "the Academy of Stars", "type": "location", "label": "FAC", "start": 39, "end": 59 }
  ]
}
```

**Label mapping:** `PERSON` -> character, `GPE`/`LOC`/`FAC` -> location, `ORG` -> group.

**Dependency:** Requires `spacy` and `en_core_web_sm` model installed in `backend/.venv/`.

---

## Analytics & Telemetry

Defined in `backend/routes/stats.py`.

### `POST /api/project/stats`

Retrieve global writing statistics, daily logs, and entity mention offsets for the Analytics Dashboard.

**Request:**

```json
{ "project_path": "C:/.../My Novel" }
```

**Response:**

```json
{
  "global_stats": {
    "sprints_started": "12",
    "sprints_completed": "9",
    "sprints_abandoned": "3",
    "time_editor_minutes": "145",
    "time_planner_minutes": "20"
  },
  "stat_logs": [
    {
      "log_date": "2026-03-08",
      "new_words": 1500,
      "deleted_words": 300,
      "new_entities": 2,
      "deleted_entities": 0,
      "new_twists": 0
    }
  ],
  "entity_mentions": [
    {
      "id": 1,
      "entity_type": "character",
      "entity_id": 5,
      "chapter_id": 2,
      "word_offset": 124,
      "created_at": "2026-03-08T..."
    }
  ]
}
```

---

### `POST /api/project/stats/update`

Increment or set a global key-value statistic directly in the SQLite schema over IPC bindings. Solves race conditions by avoiding overlapping saves.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "stat_key": "time_editor_minutes",
  "increment_by": 1,
  "set_value": ""
}
```

If `increment_by` is not 0, it adds to the existing value (falling back to setting it if not numeric). Otherwise, it sets the value equal to `set_value`.

**Response:**

```json
{ 
  "status": "ok", 
  "stat_key": "time_editor_minutes", 
  "new_value": "12" 
}
```

---

## Annotations

Defined in `backend/routes/annotations.py`.

### `POST /api/project/annotations/list`
Fetch all generic annotations for a chapter.
**Request:** `{ "project_path": "...", "chapter_id": 1 }`
**Response:** `{ "annotations": [ { "id": 1, ... } ] }`

### `POST /api/project/annotations/create`
Create a new annotation linked to a specific text offset.
**Request:** `{ "project_path": "...", "chapter_id": 1, "text_quote": "...", "note": "...", "word_offset": 100 }`
**Response:** `{ "annotation": { ... } }`

### `POST /api/project/annotations/update`
Update an annotation's note text.
**Request:** `{ "project_path": "...", "annotation_id": 1, "note": "Updated note" }`
**Response:** `{ "status": "ok" }`

### `POST /api/project/annotations/delete`
Delete an annotation by ID.
**Request:** `{ "project_path": "...", "annotation_id": 1 }`
**Response:** `{ "status": "ok" }`

---

## Sketchboards

Defined in `backend/routes/boards.py`. See `backend/docs/SKETCHBOARDS.md` for the model.

- `POST /api/project/boards/list`: every board, with `settings` parsed.
- `POST /api/project/boards/create`: `{ name, board_type, icon }`. `board_type` is `custom`, a template id (`magic_system`, `tech_tree`, `power_structure`, `economy`) or a live board (`gen_relationships`, `gen_factions`).
- `POST /api/project/boards/update`: name, icon, board type, `settings` (synced); zoom and pan (this device only).
- `POST /api/project/boards/delete`: deletes the board and everything on it, legend included.
- `POST /api/project/boards/load`: `{ board, items, connections, types, kinds }`. Nodes carry `entity_name` and `entity_missing` (live) and `first_chapter_id` (the first chapter that mentions a linked entity). A type or kind deleted elsewhere reads as `null`.
- `POST /api/project/boards/batch`: `{ board_id, ops: [{ op, id, fields }] }`, applied in order, all or nothing (at most 2000 ops).
  - Ops: `put_node`, `put_edge`, `put_type`, `put_kind` (create, update or revive) and `del_node`, `del_edge`, `del_type`, `del_kind`.
  - A connection's ends, `type_id` and a node's `kind_id` must be live rows of the same board.
- `POST /api/project/boards/for-entity`: `{ entity_type, entity_id }` → `{ boards: [{ board_id, name, icon, node_ids }] }`.
- `POST /api/project/boards/generated`: `{ board_id }` for a live board.
  - Relationships: `{ kind: "relationships", entities, pairs: [{ from, to, history }] }`. `history` is the relationship tracker's turning points per direction, in its order, each with its chapter number and world day.
  - Factions: `{ kind: "factions", entities, links, parents }`. `links` are memberships with joined/left dates and days; `parents` says which faction is part of which.

---

## Twists & Foreshadowing

Defined in `backend/routes/twists.py`.

- `POST /api/project/twists`: Lists all twists.
- `POST /api/project/twist/create`: Creates a twist (requires `title`, `reveal_chapter_id`).
- `POST /api/project/twist/update`: Updates twist metadata or status (`planned`, `hinted`, `revealed`).
- `POST /api/project/twist/delete`: Deletes a twist (cascades to foreshadowings).
- `POST /api/project/foreshadows`: Lists all foreshadowing hints for the project.
- `POST /api/project/foreshadow/create`: Creates a new hint linking a target twist to a specific chapter/offset.
- `POST /api/project/foreshadow/update`: Updates a hint's exact offset or text selection.
- `POST /api/project/foreshadow/delete`: Removes a hint.
- `POST /api/project/twists/stats`: Computes spacing and density metrics (e.g., detecting missing clues or bad spacing).

---

## Planner Integration

Defined in `backend/routes/planner.py`.

- `POST /api/project/planner/settings/get`: Gets singleton planner UI settings (theme, cursor_pct).
- `POST /api/project/planner/settings/update`: Saves toggles (e.g., `shadow_visible`).
- `POST /api/project/planner/blocks`: Lists all surface and shadow blocks.
- `POST /api/project/planner/block/save`: Creates or updates a plot block. Returns row status.
- `POST /api/project/planner/block/delete`: Deletes a plot block via UUID.
- `POST /api/project/planner/arcs`: Lists all character/narrative arcs.
- `POST /api/project/planner/arc/save`: Creates/updates arc lines.
- `POST /api/project/planner/arc/delete`: Remvoes an arc layer via UUID.

---

## Achievements

Defined in `backend/routes/achievements.py`. Computes and awards gamification badges.

- `POST /api/project/achievements/progress`: Computes current unlock percentages for all badges based on SQLite aggregates (e.g., total words written, items deleted).
- `POST /api/project/achievements/award`: Explictly persists a newly unlocked tier into the database to prevent re-triggering animations.

---

## Calendar & Time

Defined in `backend/routes/calendar.py` and `backend/routes/world_times.py`.

- `POST /api/project/calendar/config/get`: Retrieves the custom world-building calendar configuration (months, days, seasons).
- `POST /api/project/calendar/config/update`: Updates calendar structure keys.
- `POST /api/project/calendar/rename-months`: `{ project_path, renames, dry_run? }` — counts or atomically rewrites saved world-date strings across chapters, characters, groups, memberships, weather states, knowledge states, relationships, world_times, and image_references when calendar months are renamed (and logs updates to `change_log`).
- `POST /api/project/calendar/age`: Computes a character's exact age in years based on a custom `birth_date` string and a target `current_date` string.
- `POST /api/project/world-times/list`: Gets paragraph-level time overrides (flashbacks, memories) for a specific chapter.
- `POST /api/project/world-times/create`: Creates a time override marker linked to a chapter.
- `POST /api/project/world-times/update`: Modifies an override's label or assigned color.
- `POST /api/project/world-times/delete`: Deletes a time override marker.

---

## Entity Manager & Groups

Defined in `backend/routes/entity_manager.py` and `backend/routes/groups.py`.

- `POST /api/project/entities/bulk-delete`: Deletes multiple entities mapping across characters, lore, and locations. Cleans up dependent tables safely.
- `POST /api/project/entities/merge`: Consolidates duplicate entities. Rewrites `entity_mentions` and inline markdown links inside chapters. Absorbs distinct aliases and notes.
- `POST /api/project/groups`: Lists all factions/groups.
- `POST /api/project/group/create`: Creates a new group.
- `POST /api/project/group/update`: Updates group metadata (true_agenda, surface_agenda).
- `POST /api/project/group/delete`: Deletes a group.

---

## History Timeline (World Events)

Defined in `backend/routes/history.py`.

- `POST /api/project/history/entries`: Fetches all timeline events, filterable by `entity_type`, `entity_id`, or `event_type`.
- `POST /api/project/history/entry/create`: Adds a discrete event tied to an in-universe year/date.
- `POST /api/project/history/entry/update`: Modifies event properties.
- `POST /api/project/history/entry/delete`: Deletes a timeline event.

---

## Knowledge States (Epistemic Filtering)

Defined in `backend/routes/knowledge.py`.

- `POST /api/project/knowledge`: Lists all known facts for a project.
- `POST /api/project/knowledge/create`: Asserts that a Character learned a Fact about a Source Entity. Optionally pins this to a `learned_in_chapter` or `world_time`.
- `POST /api/project/knowledge/update`: Modifies fact text, secret status, or learned locations.
- `POST /api/project/knowledge/delete`: Removes a fact.
- `POST /api/project/knowledge/for_character`: Retrieves filtered knowledge for the Entity POV inspector, dynamically constrained by `narrative_time` (chapter limits) or `world_time`.

---

## Quick Notes & Secrets

Defined in `backend/routes/quick_notes.py` and `backend/routes/secrets.py`.

- `POST /api/project/quick-notes`: Lists all floating sticky notes.
- `POST /api/project/quick-note/create`: Creates a note of a specific `note_type` (e.g., TODO, Note).
- `POST /api/project/quick-note/update`: Re-categorizes a note's type.
- `POST /api/project/quick-note/delete`: Deletes a note.
- `POST /api/project/secrets`: Lists all author-level secrets.
- `POST /api/project/secret/create`: Creates a secret tracked via `characters_who_know` and `danger_phrases`.
- `POST /api/project/secret/update`: Updates secret status (`hidden`, `hinted`, `revealed`) or linked reveal chapters.

---

## NLP Utilities (Spellcheck & Synonyms)

Defined in `backend/routes/spellcheck.py` and `backend/routes/synonyms.py`.

- `POST /api/project/spellcheck`: Checks a single word against local dictionaries `(OOMW / Hunspell)` and project `ignore_list`. Returns top 6 typo suggestions.
- `POST /api/project/spellcheck/ignore`: Appends a valid custom word to the project's permanent safe-list.
- `POST /api/synonyms/lookup`: Returns WordNet synsets (definitions and synonyms) for a selected word, falling back to English automatically if language-specific data yields nothing.
- `POST /api/synonyms/check-data`: Checks if NLTK `omw-1.4` and extended data is downloaded.
- `POST /api/synonyms/ensure-data`: Non-blocking endpoint to kick off NLTK corpus downloads into the user's `AppData`.

---

## Image References

Defined in `backend/routes/image_references.py`. Manages per-entity reference images (concept art, mood boards) and portrait icons. All images are stored in the project's `assets/` directory. See `backend/docs/IMAGE_REFERENCES.md` for the full design document.

### `POST /api/project/image-ref/upload`

Copy an image file from the local filesystem into the project's `assets/` directory. Returns a relative path for use in subsequent DB operations. **Does not create a database record.**

**Request:**

```json
{ "project_path": "C:/.../My Novel", "source_path": "C:/Users/name/Pictures/face.jpg" }
```

**Response:**

```json
{ "image_path": "assets/img_a2f3c91e8b1a.jpg" }
```

---

### `POST /api/project/image-ref/save-icon`

Save a cropped icon from base64 PNG data (produced by the frontend canvas cropper). Atomically deletes the previous icon file and DB row for the entity before creating the new one.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "entity_id": 5,
  "entity_type": "char",
  "image_data": "data:image/png;base64,iVBORw0KGgo..."
}
```

**Response:**

```json
{ "image_path": "assets/icon_char_5_3f9a2b1c.png" }
```

**Side effects:** Deletes the old icon file from disk, deletes its `image_references` row, writes a new `256×256 PNG` file, inserts a new row with `is_icon = 1`.

---

### `POST /api/project/image-ref/create`

Add a gallery image reference for an entity. If this is the entity's first image, it is automatically promoted to icon (`is_icon = 1`) regardless of the provided value.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "entity_id": 5,
  "entity_type": "char",
  "image_path": "assets/img_a2f3c91e8b1a.jpg",
  "is_icon": 0,
  "world_time": "4E-314, Day 17",
  "caption": "Concept art from prologue"
}
```

**Response:**

```json
{ "image_ref": { "id": 3, "entity_id": 5, "entity_type": "char", "image_path": "assets/...", ... } }
```

---

### `POST /api/project/image-ref/update`

Update any combination of `caption`, `world_time`, `is_icon`, or `sort_order`. Only non-null fields are written. If `is_icon` is set to `1`, all other icons for the entity are first cleared.

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "image_ref_id": 3,
  "caption": "Night market scene",
  "world_time": "4E-315, Day 3"
}
```

**Response:**

```json
{ "image_ref": { "id": 3, "caption": "Night market scene", ... } }
```

---

### `POST /api/project/image-ref/delete`

Delete an image reference. When `delete_file: true`, also removes the physical file from `assets/`. If the deleted image was an icon, the next available image is automatically promoted.

**Request:**

```json
{ "project_path": "C:/.../My Novel", "image_ref_id": 3, "delete_file": true }
```

**Response:**

```json
{ "ok": true }
```

---

### `POST /api/project/image-refs/for-entity`

Get all images for a specific entity, ordered by `sort_order, id`. Supports `"author"` mode (all images) or `"world_time"` mode (images filtered by in-universe year).

**Request:**

```json
{
  "project_path": "C:/.../My Novel",
  "entity_type": "char",
  "entity_id": 5,
  "filter_mode": "world_time",
  "current_world_time": "4E-315, Day 10"
}
```

**Response:**

```json
{
  "image_refs": [
    {
      "id": 2,
      "entity_id": 5,
      "entity_type": "char",
      "image_path": "assets/img_a2f3c91e8b1a.jpg",
      "is_icon": 0,
      "world_time": "4E-314, Day 12",
      "caption": "Pre-war portrait",
      "sort_order": 0
    }
  ]
}
```

---

### `POST /api/project/image-refs/bulk-icons`

Return a flat dictionary of all current entity icons across the project in a single query. Used by inspector panels to efficiently load portraits on startup.

**Request:**

```json
{ "project_path": "C:/.../My Novel" }
```

**Response:**

```json
{
  "icons": {
    "char:5":  "assets/icon_char_5_3f9a2b1c.png",
    "loc:12":  "assets/icon_loc_12_91aef230.png",
    "item:3":  "assets/icon_item_3_aa20bc11.png"
  }
}
```

Icon keys follow the format `"{entity_type}:{entity_id}"`.

---

## Electron-Only: Asset File Deletion

**IPC channel: `api:deleteAssetFile`**

Defined in `src/main/index.ts` (not a Python backend route). Directly deletes a file from the project's `assets/` directory using `fs.unlinkSync`. Includes a safety check that rejects paths that do not contain `/assets/`.

Used by `ImageGallery.jsx` to clean up the temporary full-resolution upload after a successful icon crop or a cancelled crop.

**Payload:**

```json
{ "project_path": "C:/.../My Novel", "image_path": "assets/img_a2f3c91e8b1a.jpg" }
```

**Response:**

```json
{ "status": "ok" }
// or
{ "status": "error", "msg": "File not found" }
```

---

## Pentimento (Writing Process Telemetry)

Defined in `backend/routes/pentimento.py`. Records coalesced writing ops into sealed,
hash-chained sessions and aggregates them. See `backend/docs/PENTIMENTO.md`.

- `POST /api/project/pentimento/session/start`: Opens a writing session for a chapter (returns `session_id`, `session_num`, `previous_session_hash`). If the chapter's latest session was never sealed (a crash), seals it first and chains onto it. Best-effort captures a baseline `session` prose snapshot of the pre-session state (deduped, gated by `prose_history`) so the replay can interpolate from it.
- `POST /api/project/pentimento/flush`: Ingests a batch of coalesced ops (runs, not keystrokes, each tagged with an input-provenance `source`) and optionally stores `wpm_trace` ([para, word_offset, wpm] triples, recorder-authoritative full replacement). `recovery: true` (ops from a crash backup) skips ops the session already holds. 404 for an unknown session, 409 once it is sealed.
- `POST /api/project/pentimento/session/end`: Seals the session with a SHA-256 chain hash; auto-creates a `session` prose snapshot when `prose_history` is on. Ending an already sealed session returns its hash with `already_sealed: true` and changes nothing.
- `POST /api/project/pentimento/heatmap`: Returns per-paragraph effort metrics (time, inserted/deleted, churn, night ratio, normalized `heat`) + `session_count`.
- `POST /api/project/pentimento/ops`: Returns raw ops for a chapter grouped by `session_id`, plus `wpm_by_session` (per-word typing-speed traces) — used to pace the replay simulation.
- `POST /api/project/pentimento/summary`: Whole-project totals (typed/deleted/kept words, time, day/night split, chain head hash).
- `POST /api/project/pentimento/compact`: Prunes old raw ops into per-session `summary_json` aggregates.
- `POST /api/project/pentimento/clear`: Deletes all telemetry (sessions + ops).
- `POST /api/project/pentimento/storage`: Telemetry storage accounting.

---

## Chapter History (Prose Snapshots & Rollback)

Defined in `backend/routes/chapter_history.py`. Full-text prose snapshots powering the
History panel and the replay base. See `backend/docs/PENTIMENTO.md`.

- `POST /api/project/chapter/history/list`: Snapshots for a chapter (metadata only, newest first) — `id`, `created_at`, `kind` (`session`/`manual`/`pre_restore`), `label`, `word_count`, `byte_size`, `prose_hash`, `session_num`, `session_id`.
- `POST /api/project/chapter/history/preview`: Decompresses one snapshot `{ snapshot_id }` → `{ content_html, word_count }`.
- `POST /api/project/chapter/history/pin`: Creates a `manual` snapshot of the current prose (optional `label`).
- `POST /api/project/chapter/history/restore`: Restores a snapshot — takes a `pre_restore` safety copy, rewrites the `md/` file, re-runs entity/foreshadow/knowledge trackers, logs `prose_hash` to `change_log`, returns `{ content_html }`.
- `POST /api/project/chapter/history/storage`: Snapshot count + total bytes for the settings UI.
- `POST /api/project/chapter/history/prune`: Keeps the last N `session` snapshots per chapter; never prunes `manual` pins.
- `POST /api/project/chapter/history/clear`: Deletes a chapter's snapshots.

---

## Sync Engine (Local Cross-Device Merge)

Defined in `backend/routes/sync.py` (with primitives in `backend/sync_core.py`). Serverless,
user-initiated merge between two copies of the same project. See `backend/docs/SYNC.md`.

### `POST /api/project/sync/preview`

Read-only. Compares a local and a remote copy and reports what a sync would change. Guards
that both folders share the same `project_id` (from `fleshnote_project.json`).

**Request:** `{ "local_path": "...", "remote_path": "..." }`

**Response:**

```json
{
  "status": "ok",
  "project_id": "...",
  "project_name": "My Novel",
  "entity_changes": [
    { "table": "characters", "row_id": "...", "column": "bio",
      "display_name": "Sophia", "action": "update", "value": "..." }
  ],
  "prose_takes": [
    { "chapter_id": "...", "title": "Chapter 5", "direction": "remote_to_local", "md_filename": "ch_005_....md" }
  ],
  "prose_conflicts": [
    { "chapter_id": "...", "title": "...", "md_filename": "...", "local_text": "...", "remote_text": "..." }
  ],
  "summary": {
    "entity_creates": 0, "entity_updates": 3, "entity_deletes": 1,
    "prose_takes_remote": 2, "prose_takes_local": 0, "prose_conflicts": 1
  }
}
```

Returns `{ "status": "error", "message": "..." }` if the two folders are different projects.

### `POST /api/project/sync/apply`

Pulls the remote changes into the local project. Backs up `fleshnote.db` → `.bak` first,
applies entity field changes + prose takes + conflict resolutions in one transaction,
recomputes derived data for touched chapters, advances the version vector, and **restores the
backup on any error**.

**Request:**

```json
{
  "local_path": "...",
  "remote_path": "...",
  "resolutions": { "<chapter_id>": "local | remote | <merged text>" }
}
```

**Response:** `{ "status": "ok" }` (or HTTP 400/500 on a rejected/failed sync — local DB is rolled back and restored).


## Manuscript export (`routes/export.py`, `export/`)

### `POST /api/project/export`
Exports the selected chapters to a new file in the project's `exports/` folder: `{ project_path, content_mode: "prose" | "notes" | "full", format: "txt" | "md" | "html" | "ao3" | "royalroad" | "docx" | "pdf" | "epub", book_ready, trim: "pocket" | "standard" | "large", font_size, gutter, outer, chapter_ids, proof_url? }` → `{ status, filepath, warnings? }`.
- `book_ready` applies to PDF and DOCX: a trim-size book (mirrored margins with `gutter` on the binding side, page numbers) when true, standard manuscript format (US Letter, 1-inch margins, 12 pt double-spaced, "Surname / TITLE / page" header) when false.
- `ao3` emits an AO3-allowlisted HTML fragment (no `<style>`, `<script>`, `<span>`, `class=`, or `id=` attributes) saved as `{Title}_{mode}_ao3_{timestamp}.html`, optionally appending a plain Pentimento replay link when a valid `http(s)://` `proof_url` is supplied.
- `royalroad` emits a TinyMCE-safe HTML fragment (`style="text-align: center;"`, `<u>`, `<hr />`) saved as `{Title}_{mode}_royalroad_{timestamp}.html` and supports rich clipboard copy (`text/html` + `text/plain`) plus optional `proof_url`.
- `proof_url` is also accepted by `md` (appended as a Markdown link) and `epub` (appended on the title page XHTML).
- Deleted chapters are never exported. `chapter_ids: null` means all chapters.
- File names are `{Title}_{mode}_{timestamp}.{ext}` (or `{Title}_{mode}_{ao3|royalroad}_{timestamp}.html`) and never overwrite an earlier export.
- **PDF:** the backend writes nothing. It answers `{ status: "print", filepath, html }`; the Electron main process prints `html` with Chromium (`printToPDF`, `preferCSSPageSize`) to `filepath` and returns `status: "success"` to the renderer.
- `warnings` reports how many `#TODO` notes were left out.

### `POST /api/project/export/print-preview`
Same body; `{ status, html }`: the PDF print document for the selected chapters, nothing written. The main process (`api:exportPrintPreview`) prints it in memory and hands the PDF bytes to the export window, which draws the real pages with pdf.js.

### `POST /api/project/export/preview`
Same body (plus optional `all_chapters: bool`); `{ status, html, raw? }` showing the first selected chapter (HTML formats as the reading view; TXT and MD as plain text; `ao3` and `royalroad` render reading previews in `html` and also return the pasteable fragment in `raw` for one-click clipboard copy).

## Book cover, alpha (`routes/cover.py`)

The cover document lives in `project_config` under `cover` (it syncs like other settings); its images are in `assets/cover/`. Documents are validated on every read and write (they can come from shared projects): only `assets/cover/(img|front|spine)_<hex>.<ext>` paths that exist, hex colours, known fonts, capped text and field counts.

### `POST /api/project/cover/get`
`{ project_path }` → `{ status, cover }` (`null` when the book has no cover).

### `POST /api/project/cover/add-image`
`{ project_path, source_path }` → `{ status, path }`. Copies a PNG, JPEG, WebP, GIF or BMP image (≤ 40 MB) into `assets/cover/`.

### `POST /api/project/cover/save`
`{ project_path, cover, front_png, spine_png }` → `{ status, cover }`. `front_png` / `spine_png` are PNG data URLs the editor drew; they are stored under new names and set as `cover.render`. Cover files no longer referenced are removed. `cover: null` removes the cover. The project list (`/api/projects`) reports `cover_image` (absolute path of the front render) for the bookshelf, and EPUB exports use it as the cover image.

## Reviews (`.flreview` files for beta readers)

A review file (`format: "fleshnote-review/1"`, JSON) carries a pruned snapshot of the chosen chapters plus the reviewer's notes and scores. The author makes one, a reviewer reads it in FleshNote and leaves notes, and the author imports the copy that comes back. All fields added after the first version (`review_id`, `copy_id`, `author_label`, `message`, `created_at`, `finished_at`, note `suggestion` / `updated_at`) are optional, so older files still open.

The reviewer never writes to the file they were sent: notes go to a working copy in `<userData>/reviews/`. Electron passes that folder as `store_dir`, and the save, finish and discard routes refuse any path outside it.

**Locked copies** (`format: "fleshnote-review-sealed/1"`) stop opening after a date. See `backend/review_crypto.py`.
- **How the lock works:** the content is AES-256-GCM encrypted under `HKDF(file half + server half)`.
  - The file half is in `crypto.file_half`.
  - The server half is stored on a FleshNote key server until `crypto.expires_at`.
  - The header fields that never change are authenticated as additional data.
- **What stays readable without the key:** `format`, `crypto`, `review_id`, `created_at`, `title`, `author_label`, `desktop_id`, `copy_id`, `finished_at`. Everything else, including the author's message and the reviewer's notes, is encrypted.
- **Which servers are contacted:** only the default server (`FLESHNOTE_REVIEW_KEY_SERVER`, default `https://api.fleshnote.org/tsa`) and any listed in `FLESHNOTE_REVIEW_KEY_SERVERS`. The server named in a file is never trusted on its own.
- **Reviewer caching:** the reviewer's app caches the server half in `store_dir/keys.json` until the expiry the server reported, so reviews read offline. A 404 from the server deletes the cached half.

### `POST /api/review/export`
Writes a review file. `{ project_path, dest_path, scope: { entities, with_secrets, plot, chapter_ids }, reviewer_label, author_label, message, expires_days, key_server }` → `{ status, path, review_id, expires_at }`.
- The manuscript is always included. Author-only fields need `entities` and `with_secrets`, and plot twists need `plot`.
- With `expires_days` 1–365 the copy is locked: a key is created on the key server (with proof-of-work) and the copy is recorded in `review_copies`. If the server can't be reached, the response is `{ status: "error", error: "key_server_unreachable" }` and no file is written.
- With `expires_days` 0 you get a plain copy that never expires.

### `POST /api/review/open`
What a review or feedback file shows without its key: `{ path }` → `{ status, path, peek: { sealed, source, title, desktop_id, author_label, reviewer_label, notes, finished_at, expires_at } }`. Accepts `.flreview` (`fleshnote-review/1`, `fleshnote-review-sealed/1`) and platform feedback JSON exports (`fleshnote-feedback/1`). For locked copies, `reviewer_label` is `""` and `notes` is `null`.

### `POST /api/review/start`
Starts or resumes reviewing: `{ path, store_dir }` → `{ status, path, package, resumed }`.
- The first open copies the file into `store_dir` with a new `copy_id`. Opening the same file again (same `review_id`) returns the existing working copy.
- For locked copies the key server is asked first, so an expired or withdrawn copy stops opening. The cached half is used only when the server can't be reached.
- Other statuses: `expired`, `offline` (never opened, and the server is unreachable), `untrusted` (the file names an unknown server), and `error` (the file was altered).

### `POST /api/review/list`
Reviews in progress: `{ store_dir }` → `{ reviews: [{ path, review_id, title, author_label, reviewer_label, chapters, notes, finished_at, updated_at }] }`.

### `POST /api/review/save`
Saves the reviewer's fields into a working copy: `{ path, package: { reviewer_label, notes, scores }, store_dir }`. The snapshot is never replaced. Notes are cleaned: known fields only, known categories, capped lengths.

### `POST /api/review/finish`
Writes the copy that goes back to the author and stamps `finished_at`: `{ path, dest_path, store_dir }` → `{ status, path }`.

### `POST /api/review/discard`
Deletes a working copy: `{ path, store_dir }`.

### `POST /api/review/import`
Imports returned `.flreview` files or `fleshnote-feedback/1` `.json` files exported from `app.fleshnote.org` into a project: `{ project_path, package_paths }` → `{ status, results: [{ path, status, id, reviewer_label, added, updated, unanchored, skipped }] }`. When a platform feedback file carries per-reviewer `link_id` or `reviewer_label` entries, each reviewer is imported into a separate `received_reviews` group. A file made from another project returns `status: "error", error: "wrong_project"` and imports nothing. See `received_reviews` / `review_notes` in DATABASE_SCHEMA.md.

### `POST /api/review/import-payload`
Imports an already-fetched `fleshnote-feedback/1` JSON payload (used by direct `app.fleshnote.org` feedback pulls): `{ project_path, payload, source? }` → `{ status, results }`.

### `POST /api/review/notes`
`{ project_path }` → `{ reviews: [{ id, reviewer_label, finished_at, imported_at, scores }], notes: [...] }` (not deleted).

### `POST /api/review/note/status`
`{ project_path, id, status }`, where status is `open`, `resolved` or `dismissed`.

### `POST /api/review/copies`
Copies sent from this project: `{ project_path }` → `{ copies: [{ id, reviewer_label, chapter_count, key_id, expires_at, revoked_at, created_at, locked }] }`.

### `POST /api/review/copy/revoke`
Withdraws a locked copy on the key server, so it stops opening for everyone: `{ project_path, id }` → `{ status, revoked_at }`, or `{ status: "error", error: "key_server_unreachable" }`. Returned copies still import, because the project keeps the server half.

### `POST /api/review/received/delete`
Removes one returned review and its notes (soft delete, synced): `{ project_path, id }`.
