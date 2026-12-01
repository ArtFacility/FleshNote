"""Tests for the spellcheck ignore list and native/menu spellcheck checks."""
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest
import warnings

from fastapi import HTTPException

backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from routes import spellcheck as SC

try:
    import phunspell
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", ResourceWarning)
        phunspell.Phunspell("en_US")
    _HAS_EN_DICT = True
except Exception:
    _HAS_EN_DICT = False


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
        routes = {
            (method, route.path): route.endpoint
            for route in SC.router.routes
            for method in (getattr(route, "methods", None) or ())
        }
        self.assertIn(("POST", "/api/project/spellcheck/ignore"), routes)
        self.assertIn(("GET", "/api/project/spellcheck/ignore"), routes)

        posted = routes[("POST", "/api/project/spellcheck/ignore")](
            SC.AddIgnoreRequest(project_path=self.dir, word="Zzqword")
        )
        self.assertEqual(posted["status"], "ok")
        self.assertIn("zzqword", posted["ignore_list"])

        listed = routes[("GET", "/api/project/spellcheck/ignore")](project_path=self.dir)
        self.assertEqual(listed["status"], "ok")
        self.assertEqual(listed["ignore_list"], ["zzqword"])

    def test_missing_database_raises_404_without_creating_db_file(self):
        missing_dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, missing_dir, ignore_errors=True)
        with self.assertRaises(HTTPException) as ctx:
            SC.get_ignore_list(missing_dir)
        self.assertEqual(ctx.exception.status_code, 404)
        self.assertFalse(os.path.exists(os.path.join(missing_dir, "fleshnote.db")))

    def test_spell_check_treats_ignored_words_as_correct(self):
        self.add("zzqword")
        result = SC.spell_check(SC.SpellCheckRequest(project_path=self.dir, word="ZZQWORD"))
        self.assertTrue(result["is_correct"])
        self.assertEqual(result["suggestions"], [])

    @unittest.skipUnless(_HAS_EN_DICT, "English Hunspell dictionary not available")
    def test_spell_check_preserves_casing_for_proper_nouns(self):
        capitalized = SC.spell_check(SC.SpellCheckRequest(project_path=self.dir, word="Saturday"))
        self.assertTrue(capitalized["is_correct"])

        lowercase = SC.spell_check(SC.SpellCheckRequest(project_path=self.dir, word="saturday"))
        self.assertFalse(lowercase["is_correct"])
        self.assertIn("Saturday", lowercase["suggestions"])


if __name__ == "__main__":
    unittest.main()
