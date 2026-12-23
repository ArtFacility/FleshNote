"""Tests for .flptm v1 portable replay exporter, rune redaction, verification, and routes."""
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import db_setup
import flptm
import sync_core
from routes import chapter_history, pentimento as pent


class FlptmTests(unittest.TestCase):
    def setUp(self):
        self._orig_device = sync_core.DEVICE_ID
        sync_core.DEVICE_ID = "desk-flptm-test"
        self.root = tempfile.mkdtemp(prefix="fn_flptm_")
        self.proj = os.path.join(self.root, "Book")
        os.makedirs(os.path.join(self.proj, "md"), exist_ok=True)
        db_setup.generate_project_db(self.proj, {"project_name": "Starship Novel", "genre": "scifi"})
        with open(os.path.join(self.proj, "fleshnote_project.json"), "w", encoding="utf-8") as f:
            json.dump({"project_id": "proj-flptm", "schema_version": 2}, f)

        conn = sqlite3.connect(os.path.join(self.proj, "fleshnote.db"))
        conn.execute("DELETE FROM chapters")
        conn.execute(
            "INSERT INTO chapters (id, chapter_number, title, word_count, md_filename, deleted) "
            "VALUES ('1', 1, 'Chapter One', 6, 'chapter_1.md', 0)"
        )
        conn.execute(
            "INSERT INTO chapters (id, chapter_number, title, word_count, md_filename, deleted) "
            "VALUES ('2', 2, 'Chapter Two', 4, 'chapter_2.md', 0)"
        )
        with open(os.path.join(self.proj, "md", "chapter_1.md"), "w", encoding="utf-8") as f:
            f.write("")
        with open(os.path.join(self.proj, "md", "chapter_2.md"), "w", encoding="utf-8") as f:
            f.write("Chapter two surviving prose.")
        conn.commit()
        conn.close()
        self.md1 = os.path.join(self.proj, "md", "chapter_1.md")
        pent._SCHEMA_READY.clear()

        # Build multi-session history on Chapter 1 including:
        # - Session 1: draft with a SECRET_TWIST paragraph + WPM trace + ms-precision timestamp
        s1 = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="1", snapshot_html="<p></p>"))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s1["session_id"],
            chapter_id="1",
            ops=[
                pent.Op(
                    timestamp="2026-12-01T10:00:00.125Z",
                    op_type="insert",
                    para_index=0,
                    char_offset=0,
                    length=28,
                    text_content="SECRET_TWIST_ALPHA begins.",
                    duration_ms=800,
                    source="human",
                ),
            ],
            wpm_trace=[[0, 0, 72], [0, 1, 84]],
        ))
        with open(self.md1, "w", encoding="utf-8") as f:
            f.write("SECRET_TWIST_ALPHA begins.\n\nFinal surviving opening line.")
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s1["session_id"]))

        # Pin a manual snapshot with a private draft note
        chapter_history.history_pin(chapter_history.PinRequest(
            project_path=self.proj, chapter_id="1", label="PRIVATE_PIN_NOTE_XYZ",
        ))

        # - Session 2: Kamikaze session with machine deletes + rewriting away SECRET_TWIST_ALPHA
        s2 = pent.session_start(pent.SessionStart(
            project_path=self.proj, chapter_id="1",
            focus_mode="kamikaze", focus_goal=200,
        ))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s2["session_id"],
            chapter_id="1",
            ops=[
                pent.Op(
                    timestamp="2026-12-01T11:00:00Z",  # non-.000Z timestamp format
                    op_type="delete",
                    para_index=0,
                    char_offset=0,
                    length=28,
                    text_content="SECRET_TWIST_ALPHA begins.",
                    duration_ms=0,
                    source="human",
                ),
                pent.Op(
                    timestamp="2026-12-01T11:01:05.500Z",
                    op_type="delete",
                    para_index=0,
                    char_offset=20,
                    length=15,
                    text_content="DOOMED_KAMIKAZE",
                    duration_ms=0,
                    source="machine",
                ),
            ],
            wpm_trace=[[0, 0, 90], [0, 2, 110]],
        ))
        with open(self.md1, "w", encoding="utf-8") as f:
            f.write("Final surviving opening line.")
        pent.session_end(pent.SessionEnd(
            project_path=self.proj, session_id=s2["session_id"], focus_completed=True,
        ))

        # Simulate unsaved/live edit after Session 2 (or extra paragraph on disk)
        with open(self.md1, "w", encoding="utf-8") as f:
            f.write("Final surviving opening line.\n\nSecond final paragraph.")

    def tearDown(self):
        sync_core.DEVICE_ID = self._orig_device
        shutil.rmtree(self.root, ignore_errors=True)

    def test_replay_mode_round_trip_and_focus_metadata(self):
        out_file = os.path.join(self.root, "book.flptm")
        res = flptm.export_flptm(self.proj, dest_path=out_file, mode="replay")
        self.assertEqual(res["status"], "ok")
        self.assertEqual(res["chapters"], 2)
        self.assertFalse(res["redacted"])
        self.assertTrue(os.path.exists(out_file))

        with open(out_file, "rb") as f:
            blob = f.read()
        self.assertTrue(blob.startswith(flptm.MAGIC))
        payload = flptm.decode_flptm(blob)
        self.assertEqual(payload["v"], 1)
        self.assertEqual(payload["book"]["title"], "Starship Novel")
        self.assertEqual(payload["book"]["scope"], "book")
        self.assertNotIn("proof", payload["chapters"][0])

        # Frame reconstruction for Chapter 1 ends with live prose & keeps historical frames
        ch1 = payload["chapters"][0]
        expanded = flptm.reconstruct_chapter_frames(ch1)
        self.assertEqual(expanded[0], [""])
        self.assertIn("SECRET_TWIST_ALPHA begins.", expanded[1])
        self.assertEqual(expanded[-1], ["Final surviving opening line.", "Second final paragraph."])

        # Chapter 2 had 0 snapshots -> falls back cleanly to single live frame
        ch2 = payload["chapters"][1]
        self.assertEqual(flptm.reconstruct_chapter_frames(ch2), [["Chapter two surviving prose."]])

        # WPM trace unpack round-trip + Kamikaze metadata
        s2_meta = ch1["sessions"][1]
        self.assertEqual(s2_meta["fm"], "kamikaze")
        self.assertEqual(s2_meta["fc"], "punishing")
        self.assertTrue(s2_meta["ok"])
        self.assertEqual(s2_meta["kd"], 1)
        self.assertEqual(s2_meta["kb"], [[0, "DOOMED_KAMIKAZE", 20]])
        self.assertEqual(flptm.unpack_wpm_trace(s2_meta["w"]), [[0, 0, 90], [0, 2, 110]])

    def test_censored_mode_redacts_all_scrapped_text_and_labels(self):
        out_file = os.path.join(self.root, "ch1_censored.flptm")
        res = flptm.export_flptm(self.proj, dest_path=out_file, chapter_id="1", mode="censored")
        self.assertTrue(res["redacted"])
        self.assertEqual(res["chapters"], 1)

        with open(out_file, "rb") as f:
            payload = flptm.decode_flptm(f.read())

        dumped = json.dumps(payload, ensure_ascii=False)
        # Zero scrapped tokens, Kamikaze wiped words, or private pin notes may leak
        self.assertNotIn("SECRET_TWIST_ALPHA", dumped)
        self.assertNotIn("DOOMED_KAMIKAZE", dumped)
        self.assertNotIn("PRIVATE_PIN_NOTE_XYZ", dumped)
        self.assertNotIn("desk-flptm-test", dumped)  # device id anonymized

        ch1 = payload["chapters"][0]
        expanded = flptm.reconstruct_chapter_frames(ch1)
        # Final frame survives completely unredacted
        self.assertEqual(expanded[-1], ["Final surviving opening line.", "Second final paragraph."])
        # Historical frames contain Old Hungarian runes instead of scrapped word
        hist_joined = "\n".join("\n".join(fr) for fr in expanded[1:-1])
        self.assertTrue(any(0x10C80 <= ord(c) <= 0x10CB2 for c in hist_joined))

    def test_verifiable_mode_recomputes_chain_hash_and_detects_tamper(self):
        out_file = os.path.join(self.root, "ch1_verifiable.flptm")
        flptm.export_flptm(self.proj, dest_path=out_file, chapter_id="1", mode="verifiable")

        with open(out_file, "rb") as f:
            payload = flptm.decode_flptm(f.read())

        report = flptm.verify_flptm(payload)
        self.assertTrue(report["ok"], report)
        self.assertTrue(report["verifiable"])
        self.assertEqual(report["verified_sessions"], 2)
        self.assertEqual(report["issues"], [])

        # Tamper one op in proof -> verification fails
        payload["chapters"][0]["proof"]["ops"]["s0"]["rows"][0][5] = "TAMPERED"
        bad_report = flptm.verify_flptm(payload)
        self.assertFalse(bad_report["ok"])
        self.assertEqual(len(bad_report["issues"]), 1)

    def test_routes_export_and_inspect(self):
        out_file = os.path.join(self.root, "route_test.flptm")
        res = pent.export_flptm_route(pent.ExportFlptmRequest(
            project_path=self.proj, dest_path=out_file, chapter_id="1", mode="verifiable",
        ))
        self.assertEqual(res["status"], "ok")
        insp = pent.inspect_flptm_route(pent.InspectFlptmRequest(file_path=out_file))
        self.assertEqual(insp["status"], "ok")
        self.assertTrue(insp["verification"]["ok"])

        with self.assertRaises(Exception):
            pent.export_flptm_route(pent.ExportFlptmRequest(
                project_path=self.proj, dest_path=out_file, mode="bogus",
            ))

    def test_manual_pin_does_not_dedup_session_snapshot_and_paste_ranges_export(self):
        # Chapter 2 starts empty and gets a typed intro + <br>-separated paste + manual pin before session_end
        s = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="2", snapshot_html="<p></p>"))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T12:00:00Z", op_type="insert", para_index=0, char_offset=0, length=6, text_content="Intro:", source="human"),
                pent.Op(timestamp="2026-12-01T12:00:05Z", op_type="paste", para_index=0, char_offset=7, length=46, text_content="Pasted line alpha here\ufffcPasted line beta here", source="paste"),
            ],
        ))
        md2 = os.path.join(self.proj, "md", "chapter_2.md")
        with open(md2, "w", encoding="utf-8") as f:
            f.write("Intro:\n\nPasted line alpha here\nPasted line beta here")
        chapter_history.history_pin(chapter_history.PinRequest(project_path=self.proj, chapter_id="2", label="Mid pin"))
        end_res = pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s["session_id"]))
        # Manual pin must NOT prevent the session from getting its own closing snapshot
        self.assertIsNotNone(end_res["snapshot_id"])

        out_file = os.path.join(self.root, "ch2_paste.flptm")
        flptm.export_flptm(self.proj, dest_path=out_file, chapter_id="2", mode="censored")
        with open(out_file, "rb") as f:
            payload = flptm.decode_flptm(f.read())
        ch2 = payload["chapters"][0]
        self.assertEqual(ch2["sessions"][0]["pd"], 8)
        self.assertTrue(any(fr.get("pf") for fr in ch2["frames"]))

    def test_pf_detects_pasted_line_edited_at_both_start_and_end(self):
        s = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="2", snapshot_html="<p></p>"))
        original = "She walked slowly across the quiet courtyard toward the eastern gate before dusk."
        edited = "Ethel walked slowly across the quiet courtyard toward the eastern gate at midnight."
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T12:10:00Z", op_type="paste", para_index=0, char_offset=0, length=len(original), text_content=original, source="paste"),
            ],
        ))
        md2 = os.path.join(self.proj, "md", "chapter_2.md")
        with open(md2, "w", encoding="utf-8") as f:
            f.write(edited)
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s["session_id"]))

        out_file = os.path.join(self.root, "ch2_edited_paste.flptm")
        flptm.export_flptm(self.proj, dest_path=out_file, chapter_id="2", mode="censored")
        with open(out_file, "rb") as f:
            payload = flptm.decode_flptm(f.read())
        ch2 = payload["chapters"][0]
        self.assertTrue(any(fr.get("pf") == [[0, 0]] for fr in ch2["frames"]))

    def test_standalone_html_export_across_modes_and_route(self):
        import flptm_html

        for mode in ("replay", "censored", "verifiable"):
            out_html = os.path.join(self.root, f"ch1_{mode}.html")
            res = flptm.export_flptm(
                self.proj,
                dest_path=out_html,
                chapter_id="1",
                mode=mode,
                export_format="html",
            )
            self.assertEqual(res["status"], "ok")
            self.assertEqual(res["format"], "html")
            self.assertGreater(res["byte_size"], res["flptm_byte_size"])

            with open(out_html, "r", encoding="utf-8") as f:
                html_text = f.read()

            self.assertTrue(html_text.startswith("<!DOCTYPE html>"))
            self.assertIn("<flptm-player", html_text)
            self.assertNotIn("http://", html_text.lower())
            self.assertNotIn("https://", html_text.lower())

            extracted_blob = flptm_html.extract_flptm_bytes_from_html(html_text)
            payload = flptm.decode_flptm(extracted_blob)
            self.assertEqual(payload["mode"], mode)
            if mode == "verifiable":
                report = flptm.verify_flptm(payload)
                self.assertTrue(report["ok"], report)
                self.assertEqual(report["verified_sessions"], 2)
            elif mode == "censored":
                self.assertNotIn("SECRET_TWIST_ALPHA", html_text)
                self.assertNotIn("DOOMED_KAMIKAZE", html_text)
                self.assertNotIn("PRIVATE_PIN_NOTE_XYZ", html_text)

        # Route format='html' round-trip
        route_html = os.path.join(self.root, "route_ch1.html")
        rres = pent.export_flptm_route(pent.ExportFlptmRequest(
            project_path=self.proj,
            dest_path=route_html,
            chapter_id="1",
            mode="verifiable",
            format="html",
        ))
        self.assertEqual(rres["format"], "html")
        with open(route_html, "r", encoding="utf-8") as f:
            self.assertIn("<flptm-player", f.read())

    def test_chapter_ids_subset_export_and_route(self):
        import flptm_html

        # Single chapter subset from a multi-chapter book -> scope 'chapter'
        out_ch2 = os.path.join(self.root, "subset_ch2.flptm")
        res = flptm.export_flptm(self.proj, dest_path=out_ch2, chapter_ids=["2"], mode="replay")
        self.assertEqual(res["chapters"], 1)
        with open(out_ch2, "rb") as f:
            p2 = flptm.decode_flptm(f.read())
        self.assertEqual(p2["book"]["scope"], "chapter")
        self.assertEqual([c["id"] for c in p2["chapters"]], ["2"])

        # All chapters selected explicitly -> scope 'book', ordered by chapter_number
        out_all = os.path.join(self.root, "subset_all.flptm")
        res_all = flptm.export_flptm(self.proj, dest_path=out_all, chapter_ids=["2", "1"], mode="replay")
        self.assertEqual(res_all["chapters"], 2)
        with open(out_all, "rb") as f:
            pall = flptm.decode_flptm(f.read())
        self.assertEqual(pall["book"]["scope"], "book")
        self.assertEqual([c["id"] for c in pall["chapters"]], ["1", "2"])

        # Empty chapter_ids -> ValueError
        with self.assertRaises(ValueError):
            flptm.export_flptm(self.proj, dest_path=os.path.join(self.root, "empty.flptm"), chapter_ids=[])

        # Route with chapter_ids + standalone HTML
        out_route = os.path.join(self.root, "subset_route.html")
        rres = pent.export_flptm_route(pent.ExportFlptmRequest(
            project_path=self.proj,
            dest_path=out_route,
            chapter_ids=["2"],
            mode="censored",
            format="html",
        ))
        self.assertEqual(rres["chapters"], 1)
        self.assertEqual(rres["format"], "html")
        with open(out_route, "r", encoding="utf-8") as f:
            payload = flptm.decode_flptm(flptm_html.extract_flptm_bytes_from_html(f.read()))
        self.assertEqual([c["id"] for c in payload["chapters"]], ["2"])

    def test_censored_verifiable_mode_redacts_drafts_and_verifies_receipts(self):
        import flptm_html

        conn = sqlite3.connect(os.path.join(self.proj, "fleshnote.db"))
        row = conn.execute(
            "SELECT id, session_hash, previous_session_hash FROM pentimento_sessions "
            "WHERE chapter_id='1' ORDER BY session_num DESC LIMIT 1"
        ).fetchone()
        self.assertIsNotNone(row)
        s2_id, s2_hash, s2_prev = row
        conn.execute(
            "INSERT INTO server_receipts "
            "(id, session_id, chapter_id, kind, anchored_hash, previous_hash, client_time, server_time, server_signature, key_id, status, tsa_token) "
            "VALUES (?, ?, '1', 'seal', ?, ?, '2026-12-01T11:02:00Z', '2026-12-01T11:02:01Z', 'sig_ok', 'key1', 'anchored', 'tsa_tok')",
            ("rcpt-1", s2_id, s2_hash, s2_prev),
        )
        conn.commit()
        conn.close()

        out_flptm = os.path.join(self.root, "ch1_cv.flptm")
        res = flptm.export_flptm(self.proj, dest_path=out_flptm, chapter_id="1", mode="censored_verifiable")
        self.assertEqual(res["mode"], "censored_verifiable")
        self.assertTrue(res["redacted"])

        with open(out_flptm, "rb") as f:
            payload = flptm.decode_flptm(f.read())
        self.assertEqual(payload["mode"], "censored_verifiable")
        self.assertTrue(payload["redacted"])
        raw_dump = json.dumps(payload)
        self.assertNotIn("SECRET_TWIST_ALPHA", raw_dump)
        self.assertNotIn("DOOMED_KAMIKAZE", raw_dump)
        self.assertNotIn("PRIVATE_PIN_NOTE_XYZ", raw_dump)

        ch1 = payload["chapters"][0]
        self.assertEqual(ch1["proof"]["kind"], "receipts_only")
        self.assertNotIn("ops", ch1["proof"])
        self.assertEqual(len(ch1["proof"]["receipts"]), 1)

        report = flptm.verify_flptm(payload)
        self.assertTrue(report["ok"], report)
        self.assertEqual(report["proof_kind"], "receipts_only")
        self.assertEqual(report["verified_sessions"], 2)
        self.assertEqual(report["anchored_receipts"], 1)

        # Standalone HTML + inspect route round-trip
        out_html = os.path.join(self.root, "ch1_cv.html")
        flptm.export_flptm(self.proj, dest_path=out_html, chapter_id="1", mode="censored_verifiable", export_format="html")
        with open(out_html, "r", encoding="utf-8") as f:
            html_txt = f.read()
        self.assertNotIn("SECRET_TWIST_ALPHA", html_txt)
        html_payload = flptm.decode_flptm(flptm_html.extract_flptm_bytes_from_html(html_txt))
        self.assertEqual(html_payload["mode"], "censored_verifiable")
        self.assertTrue(flptm.verify_flptm(html_payload)["ok"])

        inspect_res = pent.inspect_flptm_route(pent.InspectFlptmRequest(file_path=out_flptm))
        self.assertTrue(inspect_res["verification"]["ok"])

        # Tampered receipt hash must fail verification
        payload["chapters"][0]["proof"]["receipts"][0]["hash"] = "0" * 64
        bad_report = flptm.verify_flptm(payload)
        self.assertFalse(bad_report["ok"])

    def test_kamikaze_kb_preserves_offsets_rtl_order_and_separate_bursts(self):
        s = pent.session_start(pent.SessionStart(
            project_path=self.proj, chapter_id="2", focus_mode="kamikaze", focus_goal=50,
        ))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T13:00:00Z", op_type="insert", para_index=0, char_offset=0, length=6, text_content="Alpha ", source="human"),
                pent.Op(timestamp="2026-12-01T13:01:00Z", op_type="delete", para_index=0, char_offset=12, length=4, text_content="two", source="machine"),
                pent.Op(timestamp="2026-12-01T13:01:02Z", op_type="delete", para_index=0, char_offset=6, length=4, text_content="one ", source="machine"),
                pent.Op(timestamp="2026-12-01T13:02:00Z", op_type="insert", para_index=0, char_offset=6, length=7, text_content="middle ", source="human"),
                pent.Op(timestamp="2026-12-01T13:03:00Z", op_type="delete", para_index=0, char_offset=13, length=5, text_content="later", source="machine"),
                pent.Op(timestamp="2026-12-01T13:04:00Z", op_type="insert", para_index=0, char_offset=13, length=4, text_content="end.", source="human"),
            ],
        ))
        md2 = os.path.join(self.proj, "md", "chapter_2.md")
        with open(md2, "w", encoding="utf-8") as f:
            f.write("Alpha middle end.")
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s["session_id"], focus_completed=True))

        out_file = os.path.join(self.root, "ch2_kami_bursts.flptm")
        flptm.export_flptm(self.proj, dest_path=out_file, chapter_id="2", mode="replay")
        with open(out_file, "rb") as f:
            payload = flptm.decode_flptm(f.read())
        kb = payload["chapters"][0]["sessions"][-1]["kb"]
        self.assertEqual(kb, [[0, "one two", 6], [0, "later", 13]])

    def test_standalone_html_embeds_rune_font_and_scrollbars(self):
        out_html = os.path.join(self.root, "ch1_styled.html")
        flptm.export_flptm(
            self.proj,
            dest_path=out_html,
            chapter_id="1",
            mode="censored",
            export_format="html",
        )
        with open(out_html, "r", encoding="utf-8") as f:
            html_txt = f.read()

        self.assertIn("@font-face", html_txt)
        self.assertIn("font-family: 'NotoOldHungarian'", html_txt)
        self.assertIn("data:font/ttf;base64,", html_txt)
        self.assertIn("unicode-range: U+10C80-U+10CFF", html_txt)
        self.assertIn("--font-runes:", html_txt)
        self.assertIn("::-webkit-scrollbar", html_txt)
        self.assertIn("scrollbar-width: thin", html_txt)
        self.assertNotIn("http://", html_txt.lower())
        self.assertNotIn("https://", html_txt.lower())

    def test_in_session_deletions_mid_frames_all_modes_and_html(self):
        # Single-sitting session on Chapter 2 with an in-session write -> delete -> rewrite
        md2 = os.path.join(self.proj, "md", "chapter_2.md")
        with open(md2, "w", encoding="utf-8") as f:
            f.write("")
        s = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="2", snapshot_html="<p></p>"))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T14:00:00Z", op_type="insert", para_index=0, char_offset=0, length=24, text_content="Chapter two SECRET_DRAFT", source="human"),
                pent.Op(timestamp="2026-12-01T14:00:05Z", op_type="delete", para_index=0, char_offset=12, length=12, text_content="SECRET_DRAFT", source="human"),
                pent.Op(timestamp="2026-12-01T14:00:10Z", op_type="insert", para_index=0, char_offset=12, length=16, text_content="surviving prose.", source="human"),
            ],
        ))
        with open(md2, "w", encoding="utf-8") as f:
            f.write("Chapter two surviving prose.")
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s["session_id"]))

        for mode in ("replay", "censored", "verifiable", "censored_verifiable"):
            out_file = os.path.join(self.root, f"ch2_mid_{mode}.flptm")
            flptm.export_flptm(self.proj, dest_path=out_file, chapter_id="2", mode=mode)
            with open(out_file, "rb") as f:
                payload = flptm.decode_flptm(f.read())
            ch = payload["chapters"][0]
            mid_indices = [idx for idx, fr in enumerate(ch["frames"]) if fr.get("k") == "mid"]
            self.assertGreaterEqual(len(mid_indices), 1, f"expected mid frames in {mode}")
            expanded = flptm.reconstruct_chapter_frames(ch)
            self.assertEqual(expanded[-1], ["Chapter two surviving prose."])

            if mode in ("replay", "verifiable"):
                self.assertIn("Chapter two SECRET_DRAFT", expanded[mid_indices[0]])
            else:
                raw_json = json.dumps(payload, ensure_ascii=False)
                self.assertNotIn("SECRET_DRAFT", raw_json)
                mid_line = expanded[mid_indices[0]][0]
                self.assertTrue(mid_line.startswith("Chapter two "))
                tail = mid_line[len("Chapter two "):]
                self.assertTrue(all(0x10C80 <= ord(c) <= 0x10CB2 for c in tail), mid_line)

            if mode in ("verifiable", "censored_verifiable"):
                rep = flptm.verify_flptm(payload)
                self.assertTrue(rep["ok"], rep)

        # Opting out via include_in_session=False omits mid frames
        out_off = os.path.join(self.root, "ch2_no_mid.flptm")
        flptm.export_flptm(self.proj, dest_path=out_off, chapter_id="2", mode="replay", include_in_session=False)
        with open(out_off, "rb") as f:
            off_payload = flptm.decode_flptm(f.read())
        self.assertFalse(any(fr.get("k") == "mid" for fr in off_payload["chapters"][0]["frames"]))

        # Standalone HTML includes mid-frame handling in embedded player
        out_html = os.path.join(self.root, "ch2_mid.html")
        flptm.export_flptm(self.proj, dest_path=out_html, chapter_id="2", mode="censored", export_format="html")
        with open(out_html, "r", encoding="utf-8") as f:
            html_txt = f.read()
        self.assertNotIn("SECRET_DRAFT", html_txt)
        self.assertIn("isMidContinuation", html_txt)

    def test_in_session_zero_net_change_and_paragraph_jumps(self):
        # Zero-net-change sealed session still preserves peak frame
        md2 = os.path.join(self.proj, "md", "chapter_2.md")
        with open(md2, "w", encoding="utf-8") as f:
            f.write("")
        s0 = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="2", snapshot_html="<p></p>"))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s0["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T15:00:00Z", op_type="insert", para_index=0, char_offset=0, length=10, text_content="Temp draft", source="human"),
                pent.Op(timestamp="2026-12-01T15:00:05Z", op_type="delete", para_index=0, char_offset=0, length=10, text_content="Temp draft", source="human"),
            ],
        ))
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s0["session_id"]))

        out_zero = os.path.join(self.root, "ch2_zero.flptm")
        flptm.export_flptm(self.proj, dest_path=out_zero, chapter_id="2", mode="censored")
        with open(out_zero, "rb") as f:
            z_payload = flptm.decode_flptm(f.read())
        ch0 = z_payload["chapters"][0]
        self.assertTrue(any(fr.get("k") == "mid" for fr in ch0["frames"]))
        self.assertNotIn("Temp draft", json.dumps(z_payload, ensure_ascii=False))
        self.assertEqual(flptm.reconstruct_chapter_frames(ch0)[-1], [""])

        # Paragraph jumps preserve chronological order
        md2 = os.path.join(self.proj, "md", "chapter_2.md")
        with open(md2, "w", encoding="utf-8") as f:
            f.write("P0\n\nP1\n\nP2\n\nP3")
        s1 = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="2"))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s1["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T16:00:00Z", op_type="insert", para_index=3, char_offset=2, length=4, text_content=" one", source="human"),
                pent.Op(timestamp="2026-12-01T16:00:05Z", op_type="insert", para_index=0, char_offset=2, length=4, text_content=" two", source="human"),
                pent.Op(timestamp="2026-12-01T16:00:10Z", op_type="insert", para_index=3, char_offset=6, length=6, text_content=" three", source="human"),
            ],
        ))
        with open(md2, "w", encoding="utf-8") as f:
            f.write("P0 two\n\nP1\n\nP2\n\nP3 one three")
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s1["session_id"]))

        out_jump = os.path.join(self.root, "ch2_jump.flptm")
        flptm.export_flptm(self.proj, dest_path=out_jump, chapter_id="2", mode="replay")
        with open(out_jump, "rb") as f:
            j_payload = flptm.decode_flptm(f.read())
        expanded = flptm.reconstruct_chapter_frames(j_payload["chapters"][0])
        self.assertIn(["P0", "P1", "P2", "P3 one"], expanded)
        self.assertIn(["P0 two", "P1", "P2", "P3 one"], expanded)
        self.assertEqual(expanded[-1], ["P0 two", "P1", "P2", "P3 one three"])

    def test_snapshotless_zero_net_change_session_after_existing_session(self):
        # Session 1 establishes "Opening line." with snapshots
        md2 = os.path.join(self.proj, "md", "chapter_2.md")
        with open(md2, "w", encoding="utf-8") as f:
            f.write("")
        s1 = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="2", snapshot_html="<p></p>"))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s1["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T17:00:00Z", op_type="insert", para_index=0, char_offset=0, length=13, text_content="Opening line.", source="human"),
            ],
        ))
        with open(md2, "w", encoding="utf-8") as f:
            f.write("Opening line.")
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s1["session_id"]))

        # Session 2 starts on "Opening line.", writes + deletes everything back to "Opening line."
        # Both start and end snapshots dedupe against Session 1's prose_hash -> 0 snapshot rows for s2.
        s2 = pent.session_start(pent.SessionStart(project_path=self.proj, chapter_id="2"))
        pent.flush(pent.FlushRequest(
            project_path=self.proj,
            session_id=s2["session_id"],
            chapter_id="2",
            ops=[
                pent.Op(timestamp="2026-12-01T17:05:00Z", op_type="insert", para_index=0, char_offset=13, length=19, text_content=" SCRAPPED_SESSION_2", source="human"),
                pent.Op(timestamp="2026-12-01T17:05:05Z", op_type="delete", para_index=0, char_offset=13, length=19, text_content=" SCRAPPED_SESSION_2", source="human"),
            ],
        ))
        pent.session_end(pent.SessionEnd(project_path=self.proj, session_id=s2["session_id"]))

        # Confirm chapter_snapshots truly has 0 rows for s2
        conn = sqlite3.connect(os.path.join(self.proj, "fleshnote.db"))
        s2_snap_count = conn.execute(
            "SELECT COUNT(*) FROM chapter_snapshots WHERE chapter_id='2' AND session_id=?",
            (s2["session_id"],),
        ).fetchone()[0]
        conn.close()
        self.assertEqual(s2_snap_count, 0)

        for mode in ("replay", "censored", "verifiable", "censored_verifiable"):
            out_file = os.path.join(self.root, f"ch2_snapless_{mode}.flptm")
            flptm.export_flptm(self.proj, dest_path=out_file, chapter_id="2", mode=mode)
            with open(out_file, "rb") as f:
                payload = flptm.decode_flptm(f.read())
            ch = payload["chapters"][0]
            mid_indices = [idx for idx, fr in enumerate(ch["frames"]) if fr.get("k") == "mid"]
            self.assertEqual(len(mid_indices), 1, f"expected 1 mid frame for s2 in {mode}")
            expanded = flptm.reconstruct_chapter_frames(ch)
            self.assertEqual(expanded[-1], ["Opening line."])
            if mode in ("replay", "verifiable"):
                self.assertEqual(expanded[mid_indices[0]], ["Opening line. SCRAPPED_SESSION_2"])
            else:
                self.assertNotIn("SCRAPPED_SESSION_2", json.dumps(payload, ensure_ascii=False))
                mid_line = expanded[mid_indices[0]][0]
                self.assertTrue(mid_line.startswith("Opening line. "))
                tail = mid_line[len("Opening line. "):]
                self.assertTrue(all(0x10C80 <= ord(c) <= 0x10CB2 for c in tail), mid_line)
            if mode in ("verifiable", "censored_verifiable"):
                rep = flptm.verify_flptm(payload)
                self.assertTrue(rep["ok"], rep)

        out_off = os.path.join(self.root, "ch2_snapless_off.flptm")
        flptm.export_flptm(self.proj, dest_path=out_off, chapter_id="2", mode="replay", include_in_session=False)
        with open(out_off, "rb") as f:
            off_payload = flptm.decode_flptm(f.read())
        self.assertFalse(any(fr.get("k") == "mid" for fr in off_payload["chapters"][0]["frames"]))

    def test_html_export_includes_full_sha256_tsa_seals_ui(self):
        out_html = os.path.join(self.root, "verifiable.html")
        flptm.export_flptm(self.proj, dest_path=out_html, chapter_id="1", mode="verifiable", export_format="html")
        with open(out_html, encoding="utf-8") as f:
            html_text = f.read()
        self.assertIn("TSA Seals (SHA-256)", html_text)
        self.assertIn("Verify at fleshnote.org", html_text)
        self.assertIn("seal-hash", html_text)
        self.assertNotIn("https://", html_text.lower())


if __name__ == "__main__":
    unittest.main()
