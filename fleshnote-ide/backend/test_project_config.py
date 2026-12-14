import os
import sys
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

os.environ.setdefault("FLESHNOTE_DEVICE_ID", "test-device-config")

backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from fastapi import HTTPException
import db_setup
import main
import sync_core


def _create_minimal_project_db(project_dir: str) -> str:
    db_path = os.path.join(project_dir, "fleshnote.db")
    conn = sqlite3.connect(db_path)
    conn.execute("""
        CREATE TABLE IF NOT EXISTS project_config (
            config_key   TEXT PRIMARY KEY,
            config_value TEXT NOT NULL,
            config_type  TEXT DEFAULT 'text'
        )
    """)
    conn.commit()
    conn.close()
    return db_path


class TestProjectConfig(unittest.TestCase):
    def test_update_config_creates_missing_sync_tables(self):
        with tempfile.TemporaryDirectory(prefix="fn_cfg_missing_") as project_dir:
            db_path = _create_minimal_project_db(project_dir)

            updates = [
                ("pentimento_verification", "true", "string"),
                ("pentimento_external_tsa", "false", "string"),
                ("pentimento_tsa_url", "https://api.fleshnote.org/tsa", "string"),
            ]
            for key, value, ctype in updates:
                res = main.update_project_config(
                    main.ProjectConfigUpdateRequest(
                        project_path=project_dir,
                        config_key=key,
                        config_value=value,
                        config_type=ctype,
                    )
                )
                self.assertEqual(res, {"status": "success"})

            conn = sqlite3.connect(db_path)
            try:
                cfg_rows = dict(
                    conn.execute("SELECT config_key, config_value FROM project_config").fetchall()
                )
                self.assertEqual(cfg_rows["pentimento_verification"], "true")
                self.assertEqual(cfg_rows["pentimento_external_tsa"], "false")
                self.assertEqual(cfg_rows["pentimento_tsa_url"], "https://api.fleshnote.org/tsa")

                meta_row = conn.execute("SELECT last_hlc FROM sync_meta WHERE id=1").fetchone()
                self.assertIsNotNone(meta_row)
                self.assertTrue(meta_row[0])

                log_count = conn.execute(
                    "SELECT COUNT(DISTINCT row_id) FROM change_log WHERE table_name='project_config'"
                ).fetchone()[0]
                self.assertEqual(log_count, 3)
            finally:
                conn.close()

    def test_update_config_recovers_missing_sync_meta_row(self):
        with tempfile.TemporaryDirectory(prefix="fn_cfg_row_") as project_dir:
            db_path = _create_minimal_project_db(project_dir)
            conn = sqlite3.connect(db_path)
            try:
                sync_core.ensure_sync_tables(conn.cursor())
                conn.execute("DELETE FROM sync_meta WHERE id=1")
                conn.commit()
            finally:
                conn.close()

            res = main.update_project_config(
                main.ProjectConfigUpdateRequest(
                    project_path=project_dir,
                    config_key="pentimento_verification",
                    config_value="true",
                    config_type="string",
                )
            )
            self.assertEqual(res, {"status": "success"})

            conn = sqlite3.connect(db_path)
            try:
                meta_row = conn.execute("SELECT last_hlc FROM sync_meta WHERE id=1").fetchone()
                self.assertIsNotNone(meta_row)
                self.assertTrue(meta_row[0])
            finally:
                conn.close()

    def test_update_config_error_rolls_back_and_does_not_leak_lock(self):
        with tempfile.TemporaryDirectory(prefix="fn_cfg_lock_") as project_dir:
            db_path = _create_minimal_project_db(project_dir)

            with patch.object(sync_core, "log_change", side_effect=RuntimeError("boom")):
                with self.assertRaises(HTTPException) as ctx:
                    main.update_project_config(
                        main.ProjectConfigUpdateRequest(
                            project_path=project_dir,
                            config_key="pentimento_verification",
                            config_value="true",
                            config_type="string",
                        )
                    )
                self.assertEqual(ctx.exception.status_code, 500)
                self.assertIn("boom", str(ctx.exception.detail))

            # Verify no write lock was leaked and the failed key was rolled back.
            conn = sqlite3.connect(db_path, timeout=0.5)
            try:
                existing = conn.execute(
                    "SELECT config_value FROM project_config WHERE config_key='pentimento_verification'"
                ).fetchone()
                self.assertIsNone(existing)

                conn.execute(
                    "INSERT INTO project_config (config_key, config_value, config_type) VALUES (?, ?, ?)",
                    ("probe_after_error", "ok", "string"),
                )
                conn.commit()
            finally:
                conn.close()

    def test_apply_migrations_creates_sync_tables(self):
        with tempfile.TemporaryDirectory(prefix="fn_mig_sync_") as project_dir:
            db_setup.generate_project_db(
                project_dir,
                {"project_name": "Migration Test", "author_name": "Writer", "genre": "fantasy"},
            )
            db_path = os.path.join(project_dir, "fleshnote.db")
            conn = sqlite3.connect(db_path)
            try:
                conn.execute("DROP TABLE IF EXISTS sync_meta")
                conn.execute("DROP TABLE IF EXISTS change_log")
                conn.commit()
            finally:
                conn.close()

            db_setup.apply_migrations(db_path)

            conn = sqlite3.connect(db_path)
            try:
                tables = {
                    row[0]
                    for row in conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table'"
                    ).fetchall()
                }
                self.assertIn("sync_meta", tables)
                self.assertIn("change_log", tables)

                meta_row = conn.execute(
                    "SELECT id, version_vector FROM sync_meta WHERE id=1"
                ).fetchone()
                self.assertEqual(meta_row, (1, "{}"))
            finally:
                conn.close()


if __name__ == "__main__":
    unittest.main()
