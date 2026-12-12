"""Pentimento session sealing after crashes and late flushes:
- starting a session seals the chapter's latest unsealed one (crash/kill) and chains to it
- an older unsealed session that already has a successor is left alone
- flushing into a sealed session is refused
- recovered ops already stored are skipped
- ending an already sealed session changes nothing
- night writing is judged by local hour, while ops are stamped in UTC
"""
import os
import sys
import shutil
import tempfile
import sqlite3
import json
import datetime
import uuid
import unittest
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "..", "tools"))

from fastapi import HTTPException
from db_setup import generate_project_db
from routes import pentimento as pent
import verify_pentimento


def _op(text, ts, para=0, offset=0, op_type="insert"):
    return {"timestamp": ts, "op_type": op_type, "para_index": para, "char_offset": offset,
            "length": len(text), "text_content": text, "duration_ms": 400, "source": "human"}


class TestPentimentoSealing(unittest.TestCase):
    def setUp(self):
        self.project = os.path.join(tempfile.gettempdir(), "fn_pent_seal_" + uuid.uuid4().hex[:8])
        os.makedirs(self.project)
        generate_project_db(self.project, {"project_name": "Seal", "genre": "fantasy"})
        self.db_path = os.path.join(self.project, "fleshnote.db")
        conn = sqlite3.connect(self.db_path)
        self.ch = conn.execute("SELECT id FROM chapters WHERE chapter_number=1").fetchone()[0]
        conn.close()

    def tearDown(self):
        shutil.rmtree(self.project, ignore_errors=True)

    def _start(self):
        return pent.session_start(pent.SessionStart(project_path=self.project, chapter_id=self.ch))

    def _flush(self, sid, ops, recovery=False):
        return pent.flush(pent.FlushRequest(project_path=self.project, session_id=sid,
                                            chapter_id=self.ch, ops=ops, recovery=recovery))

    def _session(self, sid):
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM pentimento_sessions WHERE id=?", (sid,)).fetchone()
        conn.close()
        return row

    def _chain_issues(self):
        # no receipts here, so any placeholder key will do
        keys = os.path.join(self.project, "keys.json")
        with open(keys, "w", encoding="utf-8") as f:
            f.write('{"key_id": "test", "public_key": "00"}')
        report = verify_pentimento.verify_project(self.project, None, keys)
        return [i for ch in report["chapters"].values() for i in ch["issues"]
                if "receipt" not in i]

    def test_next_start_seals_crashed_session(self):
        s1 = self._start()["session_id"]
        self._flush(s1, [_op("Hello", "2026-10-04T08:00:01.000Z")])
        # no session/end: the app was killed
        res = self._start()
        sealed = self._session(s1)
        self.assertTrue(sealed["session_hash"])
        self.assertEqual(res["previous_session_hash"], sealed["session_hash"])
        self.assertEqual(self._session(res["session_id"])["previous_session_hash"], sealed["session_hash"])
        # closed at its last op (local time), not at the moment it was found
        self.assertEqual(sealed["end_time"], pent._local_iso("2026-10-04T08:00:01.000Z"))
        pent.session_end(pent.SessionEnd(project_path=self.project, session_id=res["session_id"]))
        self.assertEqual(self._chain_issues(), [])

    def test_older_unsealed_session_is_not_backfilled(self):
        s1 = self._start()["session_id"]
        conn = sqlite3.connect(self.db_path)
        # a successor on the same device that chained to nothing, as older versions
        # did after a crash
        s2 = str(uuid.uuid4())
        conn.execute(
            "INSERT INTO pentimento_sessions (id, chapter_id, device_id, session_num, start_time, "
            "end_time, session_hash) VALUES (?,?,?,?,?,?,?)",
            (s2, self.ch, pent.sync_core.DEVICE_ID, 2, "2026-10-04T09:00:00",
             "2026-10-04T09:10:00", "ab" * 32))
        conn.commit()
        conn.close()
        self._start()
        self.assertIsNone(self._session(s1)["session_hash"])

    def test_flush_into_sealed_session_is_refused(self):
        s1 = self._start()["session_id"]
        self._flush(s1, [_op("Hi", "2026-10-04T08:00:01.000Z")])
        pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s1))
        with self.assertRaises(HTTPException) as cm:
            self._flush(s1, [_op("late", "2026-10-04T08:00:09.000Z")])
        self.assertEqual(cm.exception.status_code, 409)

    def test_recovery_skips_ops_already_stored(self):
        s1 = self._start()["session_id"]
        a = _op("Hello", "2026-10-04T08:00:01.000Z")
        b = _op(" there", "2026-10-04T08:00:02.000Z", offset=5)
        c = _op(" friend", "2026-10-04T08:00:03.000Z", offset=11)
        self._flush(s1, [a, b])
        out = self._flush(s1, [a, b, c], recovery=True)
        self.assertEqual(out["written"], 1)
        conn = sqlite3.connect(self.db_path)
        n = conn.execute("SELECT COUNT(*) FROM pentimento_ops WHERE session_id=?", (s1,)).fetchone()[0]
        conn.close()
        self.assertEqual(n, 3)

    def test_ending_a_sealed_session_changes_nothing(self):
        s1 = self._start()["session_id"]
        self._flush(s1, [_op("Hi", "2026-10-04T08:00:01.000Z")])
        first = pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s1))
        again = pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s1))
        self.assertTrue(again.get("already_sealed"))
        self.assertEqual(again["session_hash"], first["session_hash"])

    def test_night_hour_is_local(self):
        ts = "2026-10-04T21:30:00.000Z"
        local = datetime.datetime(2026, 10, 4, 21, 30, tzinfo=datetime.timezone.utc).astimezone()
        self.assertEqual(pent._hour(ts), local.hour)
        # timestamps without an offset are already local
        self.assertEqual(pent._hour("2026-10-04T23:15:00"), 23)

    def _enable_verification(self):
        conn = sqlite3.connect(self.db_path)
        conn.execute(
            "INSERT OR REPLACE INTO project_config (config_key, config_value, config_type) "
            "VALUES ('pentimento_verification', 'true', 'string')"
        )
        conn.commit()
        conn.close()

    def test_empty_session_is_dropped_not_sealed(self):
        self._enable_verification()
        s1 = self._start()["session_id"]
        with mock.patch.object(pent, "_spawn_anchor") as spawn:
            end = pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s1))
        self.assertTrue(end.get("dropped"))
        self.assertIsNone(end.get("session_hash"))
        self.assertIsNone(end.get("receipt_id"))
        spawn.assert_not_called()
        self.assertIsNone(self._session(s1))
        conn = sqlite3.connect(self.db_path)
        receipts = conn.execute("SELECT COUNT(*) FROM server_receipts").fetchone()[0]
        conn.close()
        self.assertEqual(receipts, 0)
        self.assertEqual(self._chain_issues(), [])

    def test_pause_only_session_is_dropped_not_sealed(self):
        self._enable_verification()
        s1 = self._start()["session_id"]
        self._flush(s1, [{"timestamp": "2026-10-04T08:00:05.000Z", "op_type": "pause",
                          "para_index": 0, "char_offset": 0, "length": 0,
                          "text_content": None, "duration_ms": 5000, "source": "human"}])
        with mock.patch.object(pent, "_spawn_anchor") as spawn:
            end = pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s1))
        self.assertTrue(end.get("dropped"))
        self.assertIsNone(end.get("session_hash"))
        spawn.assert_not_called()
        self.assertIsNone(self._session(s1))
        conn = sqlite3.connect(self.db_path)
        ops = conn.execute("SELECT COUNT(*) FROM pentimento_ops WHERE session_id=?", (s1,)).fetchone()[0]
        receipts = conn.execute("SELECT COUNT(*) FROM server_receipts").fetchone()[0]
        conn.close()
        self.assertEqual(ops, 0)
        self.assertEqual(receipts, 0)

    def test_dangling_empty_session_is_dropped_preserving_chain(self):
        self._enable_verification()
        s1 = self._start()["session_id"]
        self._flush(s1, [_op("Hello", "2026-10-04T08:00:01.000Z")])
        with mock.patch.object(pent, "_spawn_anchor"):
            end1 = pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s1))
        # Empty session left dangling (e.g., crash before typing)
        s2 = self._start()["session_id"]
        with mock.patch.object(pent, "_spawn_anchor") as spawn:
            res3 = self._start()
        spawn.assert_not_called()
        self.assertIsNone(self._session(s2))
        self.assertEqual(res3["previous_session_hash"], end1["session_hash"])
        self.assertEqual(res3["session_num"], 2)
        s3 = res3["session_id"]
        self._flush(s3, [_op(" world", "2026-10-04T08:05:01.000Z", offset=5)])
        with mock.patch.object(pent, "_spawn_anchor"):
            pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s3))
        self.assertEqual(self._chain_issues(), [])
        conn = sqlite3.connect(self.db_path)
        n_sess = conn.execute("SELECT COUNT(*) FROM pentimento_sessions WHERE chapter_id=?", (self.ch,)).fetchone()[0]
        conn.close()
        self.assertEqual(n_sess, 2)

    def test_anchor_head_skips_empty_chain_hash(self):
        self._enable_verification()
        s1 = self._start()["session_id"]
        for h in (
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
            "cd372fb85148700fa88095e3492d3f9f5beb43e555e5ff26d95f5a6adc36f8e6",
        ):
            with mock.patch.object(pent, "_spawn_anchor") as spawn:
                out = pent.anchor_head(pent.HeadAnchorRequest(
                    project_path=self.project, session_id=s1, chapter_id=self.ch,
                    rolling_head=h))
            self.assertEqual(out["status"], "skipped")
            spawn.assert_not_called()
        conn = sqlite3.connect(self.db_path)
        receipts = conn.execute("SELECT COUNT(*) FROM server_receipts").fetchone()[0]
        conn.close()
        self.assertEqual(receipts, 0)

    def test_tutorial_project_never_queues_receipts(self):
        self._enable_verification()
        with open(os.path.join(self.project, "fleshnote_project.json"), "w", encoding="utf-8") as f:
            json.dump({"project_name": "Tutorial", "schema_version": 2,
                       "project_id": pent._TUTORIAL_PROJECT_ID}, f)
        s1 = self._start()["session_id"]
        self._flush(s1, [_op("Notes", "2026-10-04T08:00:01.000Z")])
        with mock.patch.object(pent, "_spawn_anchor") as spawn:
            end = pent.session_end(pent.SessionEnd(project_path=self.project, session_id=s1))
            head = pent.anchor_head(pent.HeadAnchorRequest(
                project_path=self.project, session_id=s1, chapter_id=self.ch,
                rolling_head=end["session_hash"]))
        self.assertIsNone(end.get("receipt_id"))
        self.assertEqual(head["status"], "disabled")
        spawn.assert_not_called()
        conn = sqlite3.connect(self.db_path)
        receipts = conn.execute("SELECT COUNT(*) FROM server_receipts").fetchone()[0]
        conn.close()
        self.assertEqual(receipts, 0)


if __name__ == "__main__":
    unittest.main()
