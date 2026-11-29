"""Tests for the spellcheck ignore list that is mirrored into Chromium's dictionary."""
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from routes import spellcheck as SC


class TestSpellcheckIgnoreList(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        conn = sqlite3.connect(os.path.join(self.dir, "fleshnote.db"))
        conn.execute("CREATE TABLE project_config (config_key TEXT PRIMARY KEY, config_value TEXT, config_type TEXT)")
        conn.commit()
        conn.close()

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def add(self, word):
        SC.add_to_ignore_list(SC.AddIgnoreRequest(project_path=self.dir, word=word))

    def test_ignore_list_is_persisted_and_readable(self):
        self.assertEqual(SC.get_ignore_list(self.dir)["ignore_list"], [])
        self.add("  Thal-Kir  ")
        self.add("Eldoria")
        self.add("ELDORIA")
        self.assertEqual(SC.get_ignore_list(self.dir)["ignore_list"], ["eldoria", "thal-kir"])

    def test_endpoints_used_by_the_native_spellchecker_sync(self):
        from fastapi import FastAPI
        from fastapi.testclient import TestClient

        app = FastAPI()
        app.include_router(SC.router)
        with TestClient(app) as client:
            response = client.post(
                "/api/project/spellcheck/ignore",
                json={"project_path": self.dir, "word": "Zzqword"}
            )
            self.assertEqual(response.status_code, 200)
            listed = client.get(
                "/api/project/spellcheck/ignore",
                params={"project_path": self.dir}
            )
            self.assertEqual(listed.status_code, 200)
            self.assertEqual(listed.json()["ignore_list"], ["zzqword"])

    def test_spell_check_treats_ignored_words_as_correct(self):
        self.add("zzqword")
        result = SC.spell_check(SC.SpellCheckRequest(project_path=self.dir, word="ZZQWORD"))
        self.assertTrue(result["is_correct"])
        self.assertEqual(result["suggestions"], [])


if __name__ == "__main__":
    unittest.main()
