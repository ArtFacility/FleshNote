"""Tests for stat_logs sync import, UTC/localtime stats safety, and achievements deleted=0 guards."""
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import db_setup
from routes.achievements import get_achievements
from routes.stats import StatUpdateRequest, get_stats, update_stat
from routes.sync import _import_stat_logs


class TestStatLogsSyncAndFixes(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="fn_stat_logs_")
        self.local = os.path.join(self.root, "local")
        self.remote = os.path.join(self.root, "remote")
        os.makedirs(self.local, exist_ok=True)
        os.makedirs(self.remote, exist_ok=True)
        db_setup.generate_project_db(self.local, {"project_name": "Local"})
        db_setup.generate_project_db(self.remote, {"project_name": "Remote"})
        self.local_db = os.path.join(self.local, "fleshnote.db")
        self.remote_db = os.path.join(self.remote, "fleshnote.db")

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_import_stat_logs_merges_valid_rows_and_skips_stale_or_bad(self):
        id_shared = "11111111-1111-4111-8111-111111111111"
        id_new = "22222222-2222-4222-8222-222222222222"
        id_older = "33333333-3333-4333-8333-333333333333"

        lc = sqlite3.connect(self.local_db)
        lc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_words, event_context) VALUES (?,?,?,?)",
            (id_shared, "2026-12-20T10:00:00Z", 50, "mobile"),
        )
        lc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_words, event_context) VALUES (?,?,?,?)",
            (id_older, "2026-12-20T10:05:00Z", 90, "desktop"),
        )
        lc.commit()

        rc = sqlite3.connect(self.remote_db)
        rc.row_factory = sqlite3.Row
        rc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_words, event_context) VALUES (?,?,?,?)",
            (id_shared, "2026-12-20T10:00:30Z", 85, "mobile"),
        )
        rc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_words, deleted_words, event_context) VALUES (?,?,?,?,?)",
            (id_new, "2026-12-21T12:00:00Z", 120, 15, "mobile"),
        )
        rc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_words, event_context) VALUES (?,?,?,?)",
            (id_older, "2026-12-20T10:01:00Z", 10, "desktop"),
        )
        # Invalid rows that must be ignored
        rc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_words) VALUES (?,?,?)",
            ("not-a-uuid", "2026-12-21T12:00:00Z", 10),
        )
        rc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_words) VALUES (?,?,?)",
            ("44444444-4444-4444-8444-444444444444", "2026-12-21T12:00:00Z", -5),
        )
        rc.commit()

        written = _import_stat_logs(lc.cursor(), rc.cursor())
        lc.commit()
        self.assertEqual(written, 2)

        rows = {r[0]: r for r in lc.execute("SELECT id, timestamp, new_words, deleted_words FROM stat_logs").fetchall()}
        self.assertEqual(rows[id_shared][2], 85)
        self.assertEqual(rows[id_new][2], 120)
        self.assertEqual(rows[id_new][3], 15)
        self.assertEqual(rows[id_older][2], 90)
        self.assertNotIn("not-a-uuid", rows)
        self.assertNotIn("44444444-4444-4444-8444-444444444444", rows)
        lc.close()
        rc.close()

    def test_import_stat_logs_skips_integer_id_tables(self):
        lc = sqlite3.connect(self.local_db)
        rc = sqlite3.connect(":memory:")
        rc.execute("CREATE TABLE stat_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT, new_words INTEGER, deleted_words INTEGER, new_entities INTEGER, deleted_entities INTEGER, new_twists INTEGER, event_context TEXT)")
        rc.execute("INSERT INTO stat_logs (timestamp, new_words) VALUES ('2026-12-20T10:00:00Z', 40)")
        self.assertEqual(_import_stat_logs(lc.cursor(), rc.cursor()), 0)
        lc.close()
        rc.close()

    def test_update_stat_handles_z_suffix_and_get_stats_rolls_up(self):
        lc = sqlite3.connect(self.local_db)
        now_z = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        lc.execute(
            "INSERT INTO stat_logs (id, timestamp, new_entities, event_context) VALUES (?,?,?,?)",
            ("55555555-5555-4555-8555-555555555555", now_z, 1, "system_action"),
        )
        lc.commit()
        lc.close()

        res = update_stat(StatUpdateRequest(project_path=self.local, stat_key="new_entities", increment_by=1))
        self.assertEqual(res["status"], "ok")
        stats_res = get_stats(type("Req", (), {"project_path": self.local})())
        self.assertTrue(len(stats_res["stat_logs"]["daily"]) >= 1)

    def test_achievements_ignores_soft_deleted_items_and_uses_localtime(self):
        conn = sqlite3.connect(self.local_db)
        conn.execute("DELETE FROM chapters")
        conn.execute(
            "INSERT INTO chapters (id, chapter_number, title, status, word_count, deleted) "
            "VALUES ('c-del', 1, 'Ghost', 'draft', 5000, 1)"
        )
        conn.execute(
            "INSERT INTO characters (id, name, deleted) VALUES ('k-del-1', 'Steve', 1), ('k-del-2', 'Steve', 1), ('k-del-3', 'Steve', 1)"
        )
        conn.execute(
            "INSERT INTO twists (id, title, deleted) VALUES ('t-del', 'Secret', 1)"
        )
        conn.commit()
        conn.close()

        ach = get_achievements(type("Req", (), {"project_path": self.local})())
        by_type = {}
        for item in ach["achievements"]:
            by_type.setdefault(item["type"], []).append(item["currentProgress"])
        self.assertEqual(max(by_type["words"]), 0)
        self.assertEqual(max(by_type["entities"]), 0)
        self.assertEqual(max(by_type["twists"]), 0)
        self.assertEqual(max(by_type["steves"]), 0)
        self.assertEqual(max(by_type["beta"]), 0)


if __name__ == "__main__":
    unittest.main()
