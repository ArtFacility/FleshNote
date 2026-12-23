"""Tests for renaming world calendar months and rewriting saved world dates."""
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import db_setup
from routes.calendar import RenameMonthsRequest, rename_calendar_months, rename_month_in_date


class TestCalendarMonthRename(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="fn_cal_rename_")
        self.proj = os.path.join(self.root, "Book")
        os.makedirs(self.proj, exist_ok=True)
        db_setup.generate_project_db(self.proj, {"project_name": "Cal Book"})
        self.db_path = os.path.join(self.proj, "fleshnote.db")

        conn = sqlite3.connect(self.db_path)
        conn.execute("DELETE FROM chapters")
        conn.execute(
            "INSERT INTO chapters (id, chapter_number, title, md_filename, world_time, deleted) "
            "VALUES ('ch-1', 1, 'Ch1', 'c1.md', '17 Frostmere, 314 Age', 0)"
        )
        conn.execute(
            "INSERT INTO characters (id, name, birth_date, deleted) "
            "VALUES ('char-1', 'Mira', '3 sunpeak, 290 Age', 0)"
        )
        conn.execute(
            "INSERT INTO groups (id, name, founded_date, deleted) "
            "VALUES ('grp-1', 'Order', 'Frostmere, 120 Age', 0)"
        )
        conn.execute(
            "INSERT INTO group_memberships (id, group_id, character_id, joined_date, left_date, deleted) "
            "VALUES ('gm-1', 'grp-1', 'char-1', '1 Frostmere, 300 Age', '9 Sunpeak, 310 Age', 0)"
        )
        conn.execute(
            "INSERT INTO locations (id, name, deleted) VALUES ('loc-1', 'Harbor', 0)"
        )
        conn.execute(
            "INSERT INTO location_weather_states (id, location_id, world_time, weather, deleted) "
            "VALUES ('lws-1', 'loc-1', '12 frostmere, 314 Age', 'Snow', 0)"
        )
        conn.execute(
            "INSERT INTO knowledge_states (id, character_id, fact, source_entity_type, source_entity_id, world_time, deleted) "
            "VALUES ('ks-1', 'char-1', 'Knows harbor', 'location', 'loc-1', '5 Sunpeak, 314 Age', 0)"
        )
        conn.execute(
            "INSERT INTO characters (id, name, deleted) VALUES ('char-2', 'Bram', 0)"
        )
        conn.execute(
            "INSERT INTO character_relationships (id, character_id, target_character_id, rel_type, world_time, deleted) "
            "VALUES ('rel-1', 'char-1', 'char-2', 'ally', '2 Frostmere, 315 Age', 0)"
        )
        conn.execute(
            "INSERT INTO world_times (id, chapter_id, world_date, deleted) "
            "VALUES ('wt-1', 'ch-1', '20 Sunpeak, 314 Age', 0)"
        )
        conn.execute(
            "INSERT INTO image_references (id, entity_id, entity_type, image_path, world_time, deleted) "
            "VALUES ('img-1', 'char-1', 'character', 'assets/a.png', '8 Frostmere, 314 Age', 0)"
        )
        conn.commit()
        conn.close()

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_rename_month_in_date_helper_and_swap_safety(self):
        renames = {"frostmere": "Sunpeak", "sunpeak": "Frostmere"}
        self.assertEqual(rename_month_in_date("17 Frostmere, 314 Age", renames), "17 Sunpeak, 314 Age")
        self.assertEqual(rename_month_in_date("sunpeak, -40", renames), "Frostmere, -40")
        self.assertIsNone(rename_month_in_date("Year 314", renames))
        self.assertIsNone(rename_month_in_date("17 Embertide, 314 Age", renames))

    def test_dry_run_then_atomic_swap_across_all_columns(self):
        renames = {"Frostmere": "Sunpeak", "Sunpeak": "Frostmere"}
        dry = rename_calendar_months(RenameMonthsRequest(project_path=self.proj, renames=renames, dry_run=True))
        self.assertEqual(dry, {"status": "ok", "count": 10, "updated": 0})

        conn = sqlite3.connect(self.db_path)
        self.assertEqual(conn.execute("SELECT world_time FROM chapters WHERE id='ch-1'").fetchone()[0], "17 Frostmere, 314 Age")
        conn.close()

        res = rename_calendar_months(RenameMonthsRequest(project_path=self.proj, renames=renames, dry_run=False))
        self.assertEqual(res, {"status": "ok", "count": 10, "updated": 10})

        conn = sqlite3.connect(self.db_path)
        self.assertEqual(conn.execute("SELECT world_time FROM chapters WHERE id='ch-1'").fetchone()[0], "17 Sunpeak, 314 Age")
        self.assertEqual(conn.execute("SELECT birth_date FROM characters WHERE id='char-1'").fetchone()[0], "3 Frostmere, 290 Age")
        self.assertEqual(conn.execute("SELECT founded_date FROM groups WHERE id='grp-1'").fetchone()[0], "Sunpeak, 120 Age")
        self.assertEqual(conn.execute("SELECT joined_date, left_date FROM group_memberships WHERE id='gm-1'").fetchone(), ("1 Sunpeak, 300 Age", "9 Frostmere, 310 Age"))
        self.assertEqual(conn.execute("SELECT world_time FROM location_weather_states WHERE id='lws-1'").fetchone()[0], "12 Sunpeak, 314 Age")
        self.assertEqual(conn.execute("SELECT world_time FROM knowledge_states WHERE id='ks-1'").fetchone()[0], "5 Frostmere, 314 Age")
        self.assertEqual(conn.execute("SELECT world_time FROM character_relationships WHERE id='rel-1'").fetchone()[0], "2 Sunpeak, 315 Age")
        self.assertEqual(conn.execute("SELECT world_date FROM world_times WHERE id='wt-1'").fetchone()[0], "20 Frostmere, 314 Age")
        self.assertEqual(conn.execute("SELECT world_time FROM image_references WHERE id='img-1'").fetchone()[0], "8 Sunpeak, 314 Age")

        logged_tables = {r[0] for r in conn.execute("SELECT DISTINCT table_name FROM change_log").fetchall()}
        self.assertTrue({"chapters", "characters", "groups", "group_memberships", "world_times"} <= logged_tables)
        conn.close()


if __name__ == "__main__":
    unittest.main()
