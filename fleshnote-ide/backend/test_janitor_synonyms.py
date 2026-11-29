"""Regression tests for grammatical synonym suggestions in the Janitor."""
import os
import sys
import types
import unittest
from unittest.mock import patch

backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

from routes import janitor as J


def analyze(text, groups):
    fake = types.ModuleType("nltk_manager")
    fake.get_synonyms = lambda word, lang: groups
    fake.check_wordnet_exists = lambda: True
    with patch.dict(sys.modules, {"nltk_manager": fake}):
        return J._analyze_synonym(text, "en", text)


def verb_group(*synonyms):
    return {"definition": "test", "pos": "v", "synonyms": list(synonyms)}


class TestGrammaticalSynonyms(unittest.TestCase):
    def test_base_form_of_past_tense_word_is_not_suggested(self):
        self.assertEqual(J._grammatical_synonym("walked", "walk", "v"), None)
        self.assertEqual(J._grammatical_synonym("said", "say", "v"), None)
        self.assertEqual(analyze("He walked home.", [verb_group("walk")]), [])

    def test_past_tense_word_gets_inflected_synonym(self):
        self.assertEqual(J._grammatical_synonym("walked", "stroll", "v"), "strolled")
        self.assertEqual(J._grammatical_synonym("looked", "glance", "v"), "glanced")
        self.assertEqual(J._grammatical_synonym("walked", "walk away", "v"), "walked away")

    def test_irregular_candidates_are_inflected_correctly_or_skipped(self):
        self.assertEqual(J._grammatical_synonym("said", "speak", "v"), "spoke")
        self.assertEqual(J._grammatical_synonym("said", "state", "v"), "stated")
        self.assertEqual(J._grammatical_synonym("went", "go", "v"), None)
        self.assertEqual(J._grammatical_synonym("went", "depart", "v"), "departed")

    def test_analyzer_picks_the_first_grammatical_candidate(self):
        groups = [verb_group("walk"), verb_group("stroll")]
        suggestions = analyze("He walked down the road.", groups)
        self.assertEqual(len(suggestions), 1)
        self.assertEqual(suggestions[0]["matched_text"], "walked")
        self.assertEqual(suggestions[0]["replacement"], "strolled")

    def test_single_word_synonym_is_preferred_over_a_phrasal_one(self):
        groups = [verb_group("walk away"), verb_group("stroll")]
        suggestions = analyze("He walked down the road.", groups)
        self.assertEqual(suggestions[0]["replacement"], "strolled")
        self.assertEqual(analyze("He walked off.", [verb_group("walk away")])[0]["replacement"], "walked away")

    def test_uninflected_weak_words_keep_uninflected_synonyms(self):
        self.assertEqual(J._grammatical_synonym("very", "extremely", "r"), "extremely")
        self.assertEqual(J._grammatical_synonym("good", "excellent", "a"), "excellent")
        self.assertEqual(J._grammatical_synonym("good", "betters", "a"), None)
        self.assertEqual(
            analyze("It was very good.", [{"pos": "r", "synonyms": ["extremely"]}])[0]["replacement"],
            "extremely"
        )


if __name__ == "__main__":
    unittest.main()
