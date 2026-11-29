import json
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)
tools_dir = os.path.join(os.path.dirname(backend_dir), "tools")
if tools_dir not in sys.path:
    sys.path.insert(0, tools_dir)

import db_setup
import sync_core
import verify_pentimento
from process_history import FIND_REPLACE_OP
from routes import chapter_history as hist, entities as entities_route, pentimento as pent
from routes.book_search import (
    BookReplaceRequest,
    BookSearchRequest,
    BookUndoRequest,
    _display_text,
    replace_book,
    search_book,
    undo_book_replace,
    undo_status,
)


class TestBookSearch(unittest.TestCase):
    def setUp(self):
        self.project = tempfile.mkdtemp(prefix="fn_book_search_")
        os.makedirs(os.path.join(self.project, "md"))
        db_setup.generate_project_db(self.project, {"project_name": "Search Test"})
        conn = sqlite3.connect(os.path.join(self.project, "fleshnote.db"))
        conn.execute("DELETE FROM chapters")
        for cid, number, title, deleted in (
            ("ch-1", 1, "First", 0),
            ("ch-2", 2, "Second", 0),
            ("ch-3", 3, "Deleted", 1),
        ):
            conn.execute(
                "INSERT INTO chapters (id, chapter_number, title, md_filename, word_count, deleted) "
                "VALUES (?,?,?,?,?,?)",
                (cid, number, title, f"{cid}.md", 0, deleted),
            )
        conn.commit()
        conn.close()
        self.write_chapter("ch-1", "<p>The black cat sat on a mat with another cat.</p><p>{{char:c1|Sophia}} purred.</p>")
        self.write_chapter("ch-2", "<p>Another CAT watched her.</p>")
        self.write_chapter("ch-3", "<p>A deleted cat must stay untouched.</p>")
        self.original = {cid: self.read_chapter(cid) for cid in ("ch-1", "ch-2", "ch-3")}

    def tearDown(self):
        shutil.rmtree(self.project, ignore_errors=True)

    def write_chapter(self, cid, content):
        with open(os.path.join(self.project, "md", f"{cid}.md"), "w", encoding="utf-8") as f:
            f.write(content)

    def read_chapter(self, cid):
        with open(os.path.join(self.project, "md", f"{cid}.md"), "r", encoding="utf-8") as f:
            return f.read()

    def search(self, query, case_sensitive=False):
        return search_book(BookSearchRequest(
            project_path=self.project, query=query, case_sensitive=case_sensitive
        ))

    def test_display_text_maps_labels_and_tags_back_to_markdown(self):
        md = '<p>{{char:c1|Sophia}} saw a cat.</p>'
        text, starts, ends, _, _ = _display_text(md)
        self.assertIn("Sophia saw a cat.", text)
        cat = text.index("cat")
        self.assertEqual(md[starts[cat]:ends[cat + 2]], "cat")
        sophia = text.index("Sophia")
        self.assertEqual(md[starts[sophia]:ends[sophia]], "S")

    def test_search_finds_all_live_chapters_with_context(self):
        response = self.search("cat")
        self.assertEqual(response["total"], 3)
        first = response["results"][0]
        self.assertEqual(first["chapter_id"], "ch-1")
        self.assertEqual(first["match"], "cat")
        self.assertIn("black", first["before"])
        self.assertIn("sat on a mat", first["after"])
        self.assertTrue(first["word_offset"] >= 2)
        self.assertEqual([r["chapter_id"] for r in response["results"]].count("ch-1"), 2)

    def test_search_is_case_insensitive_by_default_and_can_be_exact(self):
        self.assertEqual(self.search("cat")["total"], 3)
        self.assertEqual(self.search("cat", case_sensitive=True)["total"], 2)

    def test_empty_query_returns_no_results(self):
        self.assertEqual(self.search("")["results"], [])

    def test_replace_all_updates_every_live_chapter(self):
        result = replace_book(BookReplaceRequest(
            project_path=self.project, query="cat", replacement="fox"
        ))
        self.assertEqual(result["replaced"], 3)
        self.assertEqual(set(result["chapters"]), {"ch-1", "ch-2"})
        self.assertIn("black fox sat", self.read_chapter("ch-1"))
        self.assertIn("Another fox watched", self.read_chapter("ch-2"))
        self.assertIn("deleted cat", self.read_chapter("ch-3"))
        self.assertIn("{{char:c1|Sophia}}", self.read_chapter("ch-1"))
        self.assertEqual(self.search("cat")["total"], 0)
        self.assertEqual(self.search("fox")["total"], 3)

    def test_replace_only_selected_matches(self):
        found = self.search("cat")["results"]
        target = [r["id"] for r in found if r["chapter_id"] == "ch-1"][0]
        result = replace_book(BookReplaceRequest(
            project_path=self.project, query="cat", replacement="fox", match_ids=[target]
        ))
        self.assertEqual(result["replaced"], 1)
        self.assertIn("black fox sat", self.read_chapter("ch-1"))
        self.assertIn("{{char:c1|Sophia}} purred", self.read_chapter("ch-1"))
        self.assertEqual(self.read_chapter("ch-2"), "<p>Another CAT watched her.</p>")

    def test_replace_inside_entity_label_keeps_marker_intact(self):
        result = replace_book(BookReplaceRequest(
            project_path=self.project, query="Sophia", replacement="Dora"
        ))
        self.assertEqual(result["replaced"], 1)
        self.assertIn("{{char:c1|Dora}}", self.read_chapter("ch-1"))
        self.assertEqual(self.search("Sophia")["total"], 0)
        self.assertEqual(self.search("Dora")["total"], 1)

    def test_undo_replace_all_restores_every_touched_chapter(self):
        replaced = replace_book(BookReplaceRequest(
            project_path=self.project, query="cat", replacement="fox"
        ))
        self.assertTrue(replaced["undo_token"])
        status_req = BookUndoRequest(
            project_path=self.project, undo_token=replaced["undo_token"]
        )
        self.assertTrue(undo_status(status_req)["available"])
        undone = undo_book_replace(status_req)
        self.assertEqual(undone["undone"], 2)
        self.assertEqual(undone["skipped"], 0)
        for cid in ("ch-1", "ch-2", "ch-3"):
            self.assertEqual(self.read_chapter(cid), self.original[cid])
        self.assertEqual(self.search("cat")["total"], 3)
        self.assertFalse(undo_status(status_req)["available"])
        with self.assertRaises(Exception) as ctx:
            undo_book_replace(status_req)
        self.assertEqual(ctx.exception.status_code, 404)

    def test_undo_does_not_overwrite_later_edits(self):
        replaced = replace_book(BookReplaceRequest(
            project_path=self.project, query="cat", replacement="fox"
        ))
        edited = "<p>Another fox watched her. New sentence.</p>"
        self.write_chapter("ch-2", edited)
        undone = undo_book_replace(BookUndoRequest(
            project_path=self.project, undo_token=replaced["undo_token"]
        ))
        self.assertEqual(undone["undone"], 1)
        self.assertEqual(undone["skipped"], 1)
        self.assertEqual(self.read_chapter("ch-1"), self.original["ch-1"])
        self.assertEqual(self.read_chapter("ch-2"), edited)

    def test_replace_updates_word_count(self):
        replace_book(BookReplaceRequest(
            project_path=self.project, query="cat", replacement="enormous fox"
        ))
        conn = sqlite3.connect(os.path.join(self.project, "fleshnote.db"))
        count = conn.execute("SELECT word_count FROM chapters WHERE id = 'ch-2'").fetchone()[0]
        conn.close()
        self.assertEqual(count, 5)

    def test_cross_boundary_replace_keeps_markers_and_tags_valid(self):
        self.write_chapter(
            "ch-1",
            "<p>{{char:c1|Sophia}} purred near <em>black</em> cat.</p>",
        )
        replace_book(BookReplaceRequest(
            project_path=self.project, query="Sophia purred", replacement="Dora smiled"
        ))
        replace_book(BookReplaceRequest(
            project_path=self.project, query="black cat", replacement="white fox"
        ))
        md = self.read_chapter("ch-1")
        self.assertIn("{{char:c1|Dora smiled}}", md)
        self.assertIn("<em>white fox</em>", md)
        self.assertNotIn("}}", md.replace("{{char:c1|Dora smiled}}", ""))

    def test_replacement_escapes_html_and_unwraps_empty_markers(self):
        replace_book(BookReplaceRequest(
            project_path=self.project, query="Sophia", replacement="A&B <C>}"
        ))
        md1 = self.read_chapter("ch-1")
        self.assertIn("{{char:c1|A&amp;B &lt;C&gt;&#125;}}", md1)
        # Replacing the full label with empty string removes the dead marker cleanly.
        self.write_chapter("ch-1", "<p>{{char:c1|Sophia}} left.</p>")
        replace_book(BookReplaceRequest(
            project_path=self.project, query="Sophia", replacement=""
        ))
        self.assertEqual(self.read_chapter("ch-1"), "<p> left.</p>")

    def test_preserve_case_and_chapter_selection(self):
        self.write_chapter("ch-1", "<p>Cat and cat and Black Cat.</p>")
        self.write_chapter("ch-2", "<p>Another CAT stayed untouched.</p>")
        res = replace_book(BookReplaceRequest(
            project_path=self.project,
            query="cat",
            replacement="fox",
            preserve_case=True,
            chapter_ids=["ch-1"],
        ))
        self.assertEqual(res["chapters"], ["ch-1"])
        self.assertEqual(self.read_chapter("ch-1"), "<p>Fox and fox and Black Fox.</p>")
        self.assertEqual(self.read_chapter("ch-2"), "<p>Another CAT stayed untouched.</p>")

        res2 = replace_book(BookReplaceRequest(
            project_path=self.project,
            query="black fox",
            replacement="white wolf",
            preserve_case=True,
            chapter_ids=["ch-1"],
        ))
        self.assertEqual(self.read_chapter("ch-1"), "<p>Fox and fox and White Wolf.</p>")
        self.assertIn("White Wolf", res2["applied_replacements"].values())

    def test_pentimento_find_replace_sessions_and_entity_rename(self):
        # Start an open typing session on ch-1 before replacing
        sid = pent.session_start(pent.SessionStart(
            project_path=self.project, chapter_id="ch-1"
        ))["session_id"]
        pent.flush(pent.FlushRequest(
            project_path=self.project,
            session_id=sid,
            chapter_id="ch-1",
            ops=[pent.Op(
                timestamp="2026-10-01T10:00:00.000Z",
                op_type="insert",
                para_index=0,
                char_offset=0,
                length=3,
                text_content="The",
                duration_ms=200,
                source="human",
            )],
        ))

        heat_before = pent.heatmap(pent.ChapterDeviceScoped(project_path=self.project, chapter_id="ch-1"))
        summary_before = pent.summary(pent.ProjectScoped(project_path=self.project))

        res = replace_book(BookReplaceRequest(
            project_path=self.project, query="cat", replacement="fox", chapter_ids=["ch-1"]
        ))
        self.assertEqual(res["chapters"], ["ch-1"])

        conn = sqlite3.connect(os.path.join(self.project, "fleshnote.db"))
        conn.row_factory = sqlite3.Row
        sessions = conn.execute(
            "SELECT * FROM pentimento_sessions WHERE chapter_id='ch-1' ORDER BY session_num, rowid"
        ).fetchall()
        # Session 1 was sealed before replace, Session 2 is the find_replace marker session
        self.assertEqual(len(sessions), 2)
        self.assertTrue(sessions[0]["session_hash"])
        self.assertEqual(sessions[1]["previous_session_hash"], sessions[0]["session_hash"])
        fr_ops = conn.execute(
            "SELECT * FROM pentimento_ops WHERE session_id=?", (sessions[1]["id"],)
        ).fetchall()
        self.assertEqual([o["op_type"] for o in fr_ops], [FIND_REPLACE_OP])
        payload = json.loads(fr_ops[0]["text_content"])
        self.assertEqual(payload["query"], "cat")
        self.assertEqual(payload["replacement"], "fox")
        self.assertEqual(payload["count"], 2)
        self.assertEqual(payload["origin"], "book_search")
        self.assertFalse(payload["undone"])

        # Excluded from heatmap, raw ops, and project summary totals
        self.assertEqual(
            pent.heatmap(pent.ChapterDeviceScoped(project_path=self.project, chapter_id="ch-1")),
            heat_before,
        )
        summary_after = pent.summary(pent.ProjectScoped(project_path=self.project))
        self.assertEqual(summary_after["typed_words"], summary_before["typed_words"])

        # Listed cleanly for Replay
        listed = hist.history_list(hist.ChapterScoped(project_path=self.project, chapter_id="ch-1"))
        fr_sessions = [s for s in listed["sessions"] if s["is_find_replace"]]
        self.assertEqual(len(fr_sessions), 1)
        self.assertEqual(fr_sessions[0]["find_replace"]["query"], "cat")

        # Entity rename wizard also emits a find_replace marker session
        entities_route.replace_entity_references(entities_route.ReplaceReferencesRequest(
            project_path=self.project,
            entity_type="character",
            entity_id="c1",
            replacements={"Sophia": {"new_text": "Elena", "add_alias": False}},
        ))
        self.assertIn("{{char:c1|Elena}}", self.read_chapter("ch-1"))
        fr_ops_after = conn.execute(
            "SELECT text_content FROM pentimento_ops WHERE chapter_id='ch-1' AND op_type=?",
            (FIND_REPLACE_OP,),
        ).fetchall()
        self.assertEqual(len(fr_ops_after), 2)
        rename_payload = json.loads(fr_ops_after[1]["text_content"])
        self.assertEqual(rename_payload["origin"], "entity_rename")
        self.assertEqual(rename_payload["query"], "Sophia")
        self.assertEqual(rename_payload["replacement"], "Elena")

        # Compaction never drops find_replace marker ops
        conn.execute("UPDATE pentimento_sessions SET start_time='2000-01-01T00:00:00'")
        conn.commit()
        conn.close()
        pent.compact(pent.CompactRequest(project_path=self.project, older_than_days=1))
        conn = sqlite3.connect(os.path.join(self.project, "fleshnote.db"))
        kept = conn.execute(
            "SELECT COUNT(*) FROM pentimento_ops WHERE chapter_id='ch-1' AND op_type=?",
            (FIND_REPLACE_OP,),
        ).fetchone()[0]
        conn.close()
        self.assertEqual(kept, 2)

        # Verifier checks chain hashes & find_replace snapshots cleanly
        keys_file = os.path.join(self.project, "_keys.json")
        with open(keys_file, "w", encoding="utf-8") as f:
            f.write('{"key_id": "test", "public_key": "00"}')
        report = verify_pentimento.verify_project(self.project, None, keys_file)
        ch_entry = report["chapters"]["ch-1"]
        real_issues = [i for i in ch_entry["issues"] if "receipt" not in i]
        self.assertEqual(real_issues, [])


if __name__ == "__main__":
    unittest.main()
