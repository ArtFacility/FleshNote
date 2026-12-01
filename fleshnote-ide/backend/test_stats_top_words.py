"""Tests for the Analytics & Habits top-words tokenization."""
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from routes import stats as S


class TestTopWordsTokenization(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.dir, "md"))
        self.conn = sqlite3.connect(os.path.join(self.dir, "fleshnote.db"))
        self.conn.row_factory = sqlite3.Row
        for table in ("characters", "locations", "lore_entities", "groups"):
            self.conn.execute(f"CREATE TABLE {table} (name TEXT)")
        self.conn.execute("CREATE TABLE project_config (config_key TEXT PRIMARY KEY, config_value TEXT)")
        self.conn.execute("CREATE TABLE chapters (id TEXT PRIMARY KEY, md_filename TEXT)")
        self.conn.execute("CREATE TABLE stats (stat_key TEXT PRIMARY KEY, stat_value TEXT)")
        self.conn.execute("CREATE TABLE stat_logs (timestamp TEXT, new_words INTEGER, deleted_words INTEGER, "
                          "new_entities INTEGER, deleted_entities INTEGER, new_twists INTEGER)")
        self.conn.execute("CREATE TABLE entity_mentions (id TEXT, entity_type TEXT, entity_id TEXT, "
                          "chapter_id TEXT, word_offset INTEGER, created_at TEXT)")
        self.conn.execute("INSERT INTO chapters VALUES ('c1', 'ch1.md')")
        self.conn.commit()
        self.conn.close()

        fake_nlp = types.ModuleType("nlp_manager")
        def no_nlp(lang):
            raise RuntimeError("no spaCy model in test")
        fake_nlp.get_nlp = no_nlp
        self.nlp_patch = patch.dict(sys.modules, {"nlp_manager": fake_nlp})
        self.nlp_patch.start()

    def tearDown(self):
        self.nlp_patch.stop()
        shutil.rmtree(self.dir, ignore_errors=True)

    def write_chapter(self, text):
        with open(os.path.join(self.dir, "md", "ch1.md"), "w", encoding="utf-8") as f:
            f.write(text)

    def top_words(self):
        S._calculate_top_words(self.dir)
        conn = sqlite3.connect(os.path.join(self.dir, "fleshnote.db"))
        raw = conn.execute("SELECT stat_value FROM stats WHERE stat_key = 'top_10_words'").fetchone()[0]
        conn.close()
        return {item["word"]: item["count"] for item in json.loads(raw)}

    def test_contractions_are_not_split_into_fragments_and_filtered_in_en(self):
        self.write_chapter("We'll walk home. I'll walk again. We'll walk together. Don't stop, don’t wait.")
        counts = self.top_words()
        self.assertNotIn("ll", counts)
        self.assertNotIn("don", counts)
        self.assertNotIn("we'll", counts)
        self.assertNotIn("don't", counts)
        self.assertNotIn("don’t", counts)
        self.assertEqual(counts.get("walk"), 3)

    def test_curly_and_straight_apostrophes_merge_for_content_words(self):
        self.write_chapter("At five o'clock we met. By six o’clock we left. We’ll walk again.")
        counts = self.top_words()
        self.assertNotIn("ll", counts)
        self.assertNotIn("we'll", counts)
        self.assertNotIn("we’ll", counts)
        self.assertEqual(counts.get("o'clock"), 2)

    def test_possessive_of_an_entity_is_filtered(self):
        conn = sqlite3.connect(os.path.join(self.dir, "fleshnote.db"))
        conn.execute("INSERT INTO characters VALUES ('Ahab')")
        conn.commit()
        conn.close()
        self.write_chapter("Ahab's ship sailed. Ahab’s ship returned.")
        counts = self.top_words()
        self.assertNotIn("ahab", counts)
        self.assertNotIn("ahab's", counts)
        self.assertNotIn("ahab’s", counts)
        self.assertNotIn("s", counts)
        self.assertEqual(counts.get("ship"), 2)

    def test_stale_cached_fragments_are_refreshed_on_stats_read(self):
        self.write_chapter("We'll walk home.")
        conn = sqlite3.connect(os.path.join(self.dir, "fleshnote.db"))
        conn.execute("INSERT INTO stats VALUES ('top_10_words', ?)",
                     (json.dumps([{"word": "ll", "count": 12}]),))
        conn.commit()
        conn.close()
        result = S.get_stats(S.ProjectPath(project_path=self.dir))
        words = {item["word"] for item in json.loads(result["global_stats"]["top_10_words"])}
        self.assertNotIn("ll", words)
        self.assertEqual(result["global_stats"]["top_10_words_version"], S._TOP_WORDS_VERSION)


if __name__ == "__main__":
    unittest.main()
