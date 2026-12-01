import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

import db_setup
from export.strip import resolve_markers
from export.vault import _FLESHNOTE_MARKER_PATTERN as VAULT_MARKER_PATTERN
from routes import book_search, chapters, entities, entity_manager, review_export


class EntityLinkToleranceTests(unittest.TestCase):
    def test_roundtrip_two_part_unchanged(self):
        md = "<p>{{char:c1|Sophia}} walked to {{loc:l1|Oakhaven}}.</p>"
        html_out = chapters._entity_md_to_html(md)
        self.assertNotIn("data-entity-extra", html_out)
        self.assertEqual(
            html_out,
            '<p><span data-entity-type="character" data-entity-id="c1" class="entity-link character">Sophia</span> '
            'walked to <span data-entity-type="location" data-entity-id="l1" class="entity-link location">Oakhaven</span>.</p>',
        )
        self.assertEqual(chapters._entity_html_to_md(html_out), md)

    def test_roundtrip_three_part_and_multi_part(self):
        md = "<p>{{char:c1:loc-42|Sophia}} and {{char:c2:loc-42:v2|Marcus}} waited.</p>"
        html_out = chapters._entity_md_to_html(md)
        self.assertIn('data-entity-id="c1"', html_out)
        self.assertIn('data-entity-extra="loc-42"', html_out)
        self.assertIn('data-entity-id="c2"', html_out)
        self.assertIn('data-entity-extra="loc-42:v2"', html_out)
        self.assertEqual(chapters._entity_html_to_md(html_out), md)

    def test_html_to_md_arbitrary_attribute_order_and_escaping(self):
        reordered = (
            '<p><span data-entity-extra="loc&amp;42" class="entity-link character" '
            'data-entity-id="c1" data-entity-type="character">Sophia</span></p>'
        )
        self.assertEqual(chapters._entity_html_to_md(reordered), "<p>{{char:c1:loc&42|Sophia}}</p>")

        escaped_md = '<p>{{char:c1:a"b&c|Sophia}}</p>'
        html_out = chapters._entity_md_to_html(escaped_md)
        self.assertIn('data-entity-extra="a&quot;b&amp;c"', html_out)
        self.assertEqual(chapters._entity_html_to_md(html_out), escaped_md)

        qn_md = "<p>{{quicknote:q1:ctx-1|Look closer}}</p>"
        qn_html = chapters._entity_md_to_html(qn_md, {"q1": "Note"})
        self.assertIn('data-note-type="Note"', qn_html)
        self.assertIn('data-entity-extra="ctx-1"', qn_html)
        self.assertEqual(chapters._entity_html_to_md(qn_html), qn_md)

    def test_update_entity_appearances_strips_extra(self):
        conn = sqlite3.connect(":memory:")
        cur = conn.cursor()
        cur.execute("""
            CREATE TABLE entity_appearances (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                entity_type TEXT,
                entity_id TEXT NOT NULL,
                chapter_id TEXT NOT NULL,
                first_mention_offset INTEGER,
                UNIQUE(entity_type, entity_id, chapter_id)
            )
        """)
        cur.execute("""
            CREATE TABLE entity_mentions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                entity_type TEXT,
                entity_id TEXT NOT NULL,
                chapter_id TEXT NOT NULL,
                word_offset INTEGER
            )
        """)
        md = "<p>{{char:c1:loc-42|Sophia}} visited {{loc:loc-42:north|Oakhaven}}.</p>"
        chapters._update_entity_appearances(cur, "ch-1", md)
        appearances = cur.execute(
            "SELECT entity_type, entity_id FROM entity_appearances ORDER BY entity_type"
        ).fetchall()
        mentions = cur.execute(
            "SELECT entity_type, entity_id FROM entity_mentions ORDER BY entity_type"
        ).fetchall()
        conn.close()
        self.assertEqual(appearances, [("character", "c1"), ("location", "loc-42")])
        self.assertEqual(mentions, [("character", "c1"), ("location", "loc-42")])

    def test_strip_resolve_markers_all_modes_and_raw_fallback(self):
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE annotations (id TEXT PRIMARY KEY, content TEXT)")
        conn.execute("CREATE TABLE lore_entities (id TEXT PRIMARY KEY, description TEXT)")
        conn.execute("INSERT INTO annotations VALUES ('a1', 'Check timeline')")
        conn.execute("INSERT INTO lore_entities VALUES ('i1', 'Ancient compass')")

        md = (
            "<p>{{char:c1:loc-42|Sophia}} held {{item:i1:belt|the Orb}}"
            "{{annotation:a1:meta| note}} and "
            '<span data-entity-type="character" data-entity-id="c2" data-entity-extra="loc-9">Marcus</span>.</p>'
        )

        prose_html, prose_notes = resolve_markers(md, conn, "prose")
        self.assertEqual(prose_notes, [])
        self.assertEqual(prose_html, "<p>Sophia held the Orb note and Marcus.</p>")

        notes_html, notes_list = resolve_markers(md, conn, "notes")
        self.assertEqual(notes_list, ["Check timeline"])
        self.assertEqual(notes_html, '<p>Sophia held the Orb note<fn-ref n="1"></fn-ref> and Marcus.</p>')

        full_html, full_notes = resolve_markers(md, conn, "full")
        self.assertEqual(full_notes, ["Check timeline"])
        self.assertIn('<x-ref kind="entity" type="char" desc="">Sophia</x-ref>', full_html)
        self.assertIn('<x-ref kind="entity" type="item" desc="Ancient compass">the Orb</x-ref>', full_html)
        self.assertIn('<x-ref kind="entity" type="char" desc="">Marcus</x-ref>', full_html)
        conn.close()

    def test_vault_marker_pattern_matches_three_part(self):
        m = VAULT_MARKER_PATTERN.search("{{char:c1:loc-42|Sophia}}")
        self.assertIsNotNone(m)
        self.assertEqual((m.group(1), m.group(2), m.group(3)), ("char", "c1", "Sophia"))

    def test_entities_scan_and_replace_preserves_extra(self):
        project = tempfile.mkdtemp(prefix="fn_marker_rename_")
        try:
            os.makedirs(os.path.join(project, "md"))
            db_setup.generate_project_db(project, {"project_name": "Rename Test"})
            conn = sqlite3.connect(os.path.join(project, "fleshnote.db"))
            conn.execute("DELETE FROM chapters")
            conn.execute(
                "INSERT INTO chapters (id, chapter_number, title, md_filename, word_count, deleted) "
                "VALUES ('ch-1', 1, 'One', 'ch-1.md', 0, 0)"
            )
            conn.commit()
            conn.close()

            md_path = os.path.join(project, "md", "ch-1.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write("<p>{{char:c1:loc-42|Sophia}} met {{char:c1|Sophia's}} brother.</p>")

            scan = entities.scan_entity_references(
                entities.ScanReferencesRequest(
                    project_path=project,
                    entity_type="character",
                    entity_id="c1",
                    old_name="Sophia",
                    new_name="Elena",
                )
            )
            self.assertEqual(scan["exactMatches"]["count"], 1)
            self.assertEqual(len(scan["uniqueMatches"]), 1)
            self.assertEqual(scan["uniqueMatches"][0]["linkedString"], "Sophia's")
            self.assertEqual(scan["uniqueMatches"][0]["count"], 1)

            entities.replace_entity_references(
                entities.ReplaceReferencesRequest(
                    project_path=project,
                    entity_type="character",
                    entity_id="c1",
                    replacements={
                        "Sophia": {"new_text": "Elena", "add_alias": False},
                        "Sophia's": {"new_text": "Elena's", "add_alias": False},
                    },
                )
            )
            with open(md_path, "r", encoding="utf-8") as f:
                updated = f.read()
            self.assertEqual(updated, "<p>{{char:c1:loc-42|Elena}} met {{char:c1|Elena's}} brother.</p>")
        finally:
            shutil.rmtree(project, ignore_errors=True)

    def test_entity_manager_merge_rewrite_preserves_extra(self):
        project = tempfile.mkdtemp(prefix="fn_marker_merge_")
        try:
            md_dir = os.path.join(project, "md")
            os.makedirs(md_dir)
            md_path = os.path.join(md_dir, "ch1.md")
            with open(md_path, "w", encoding="utf-8") as f:
                f.write("<p>{{char:old:loc-42|Sophia}} and {{char:old|Sophie}} and {{char:old2:loc-42|Other}}.</p>")

            entity_manager._rewrite_markdown_links(project, "char", "keep", ["old"])
            with open(md_path, "r", encoding="utf-8") as f:
                updated = f.read()
            self.assertEqual(
                updated,
                "<p>{{char:keep:loc-42|Sophia}} and {{char:keep|Sophie}} and {{char:old2:loc-42|Other}}.</p>",
            )
        finally:
            shutil.rmtree(project, ignore_errors=True)

    def test_book_search_display_and_replace_preserves_extra(self):
        md = "<p>{{char:c1:loc-42|Sophia}} smiled.</p>"
        visible, _, _, _, _ = book_search._display_text(md)
        self.assertEqual(visible, "Sophia smiled.\n")

        replaced, _ = book_search._apply_replacements(md, [("m1", 0, 6, "Sophia")], "Elena", False)
        self.assertEqual(replaced, "<p>{{char:c1:loc-42|Elena}} smiled.</p>")

        cleared, _ = book_search._apply_replacements(md, [("m1", 0, 6, "Sophia")], "", False)
        self.assertEqual(cleared, "<p> smiled.</p>")

    def test_review_export_entity_marker_regex(self):
        m = review_export.ENTITY_MARKER_RE.match("{{char:c1:loc-42|Sophia}}")
        self.assertIsNotNone(m)
        self.assertEqual((m.group(1), m.group(2)), ("c1", "Sophia"))
        self.assertEqual(
            review_export.ENTITY_MARKER_RE.sub(r"\2", "{{char:c1:loc-42|Sophia}} arrived."),
            "Sophia arrived.",
        )


if __name__ == "__main__":
    unittest.main()
