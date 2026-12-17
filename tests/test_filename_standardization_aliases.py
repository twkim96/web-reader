"""Keep public lookup IDs across local renames without publishing local names."""
from pathlib import Path
import importlib.util
import json
import sqlite3
import sys
import unittest

SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
SPEC = importlib.util.spec_from_file_location("publisher", SCRIPTS / "publish-book-metadata.py")
PUBLISH = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PUBLISH)


class FilenameAliasTest(unittest.TestCase):
    def setUp(self):
        self.conn = sqlite3.connect(":memory:")
        self.conn.row_factory = sqlite3.Row
        self.addCleanup(self.conn.close)
        self.conn.executescript("""
        CREATE TABLE catalog_titles(title_key,display_title,normalizer_version);
        CREATE TABLE catalog_platform_stats(title_key,status,platform,remote_title,remote_url,
            last_success_at,cover_url,download_count,interest_count,view_count,recommend_count,rating,rating_count);
        CREATE TABLE file_analysis(file_id,core_title,analyzed_name,readable_title,catalog_query_title,normalizer_version);
        CREATE TABLE files(file_id,current_fingerprint_id,active,source,canonical_path);
        CREATE TABLE fingerprints(fingerprint_id,file_id,raw_sha256);
        CREATE TABLE operations(operation_id,file_id,expected_fingerprint_id,source_path,dest_path,state,
                                action,source_sha256,destination_sha256);
        """)
        self.old = "이전에 지은 이름 @사적 표시.txt"
        self.new = "공식 작품 @공식작가.txt"
        self.add_work("a", "공식 작품", "f", self.old, 11)

    def add_work(self, key, label, file_id, name, fingerprint):
        self.conn.execute("INSERT INTO catalog_titles VALUES(?,?,?)", (key, label, "1.3.4"))
        self.conn.execute("INSERT INTO catalog_platform_stats VALUES(?,?,?,?,?,?,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
            (key, "ok", "series", label, "https://series.naver.com/novel/detail.series?productNo=1234", "2026"))
        self.conn.execute("INSERT INTO file_analysis VALUES(?,?,?,?,?,?)",
            (file_id, key, name, label, label, "1.3.4"))
        self.conn.execute("INSERT INTO files VALUES(?,?,1,'house',?)",
                          (file_id, fingerprint, "/private/synthetic/" + name))
        self.conn.execute("INSERT INTO fingerprints VALUES(?,?,?)", (fingerprint, file_id, "original-sha"))

    def rename(self):
        self.conn.execute("UPDATE file_analysis SET analyzed_name=? WHERE file_id='f'", (self.new,))
        self.conn.executescript("""
        CREATE TABLE filename_standardization_history(operation_id,file_id,title_key,
                     previous_analyzed_name,new_analyzed_name,old_projection_marker,undo_of);
        """)
        old_path, new_path = ("/private/synthetic/" + name for name in (self.old, self.new))
        self.conn.execute("INSERT INTO operations VALUES(1,'f',11,?,?,'committed','library_file_relocate',?,?)",
                          (old_path, new_path, "original-sha", "original-sha"))
        self.conn.execute("UPDATE files SET canonical_path=? WHERE file_id='f'", (new_path,))
        self.conn.execute("INSERT INTO filename_standardization_history VALUES(1,'f','a',?,?,NULL,NULL)",
                          (self.old, self.new))

    def projection(self, *, ai_slots=None):
        providers, reserved, supplemental = {}, set(), {}
        a, collisions = PUBLISH.build_documents(
            self.conn, "2026-12-01", "1.3.4", ai_candidates=providers,
            primary_ids=reserved, supplemental=supplemental,
        )
        if ai_slots:
            PUBLISH.add_ai_titles(a, providers, ai_slots, set(), "2026-12-01", "1.3.4", primary_ids=reserved)
        collisions += PUBLISH.add_filename_aliases(a, supplemental, reserved)
        return {x["documentId"]: x for x in a}, collisions

    def test_previous_lookup_id_keeps_same_payload_without_local_name(self):
        before, collisions = self.projection()
        self.assertEqual(collisions, 0)
        self.rename()
        after, collisions = self.projection()
        self.assertEqual(collisions, 0)
        self.assertEqual({k: after[k] for k in before}, before)
        self.assertEqual(set(after) - set(before), {PUBLISH.alias_id(self.new)})
        exposed = json.dumps(after, ensure_ascii=False)
        self.assertNotIn(self.old, exposed)
        self.assertNotIn(self.new, exposed)
        self.assertNotIn("/private/synthetic/", exposed)

    def test_collision_blocks_old_lookup_instead_of_assigning_it(self):
        self.rename()
        self.add_work("b", "다른 공식 작품", "g", self.old, 22)
        result, collisions = self.projection()
        self.assertEqual(collisions, 1)
        self.assertNotIn(PUBLISH.alias_id(self.old), result)
        self.assertEqual(result[PUBLISH.alias_id(self.new)]["titleKey"], "a")
        self.assertEqual(result[PUBLISH.alias_id("다른 공식 작품")]["titleKey"], "b")

    def test_old_schema_and_invalid_or_empty_journal_leave_public_projection_unchanged(self):
        self.conn.execute("UPDATE file_analysis SET analyzed_name=? WHERE file_id='f'", (self.new,))
        no_journal = self.projection()
        self.rename()
        for field, bad, good in [("o.state", "planned", "committed"),
                                  ("o.expected_fingerprint_id", 14, 11),
                                  ("f.active", 0, 1), ("f.source", "temp", "house"),
                                  ("h.previous_analyzed_name", "../" + self.old, self.old),
                                  ("h.title_key", "b", "a"),
                                  ("o.destination_sha256", "changed bytes", "original-sha")]:
            alias, column = field.split(".")
            table = {"o": "operations", "f": "files", "h": "filename_standardization_history"}[alias]
            with self.subTest(column=field):
                self.conn.execute(f"UPDATE {table} SET {column}=?", (bad,))
                self.assertEqual(self.projection(), no_journal)
                self.conn.execute(f"UPDATE {table} SET {column}=?", (good,))
        self.conn.execute("DELETE FROM filename_standardization_history")
        self.assertEqual(self.projection(), no_journal)

    def test_new_auxiliary_alias_does_not_take_existing_ai_only_title(self):
        key = PUBLISH.alias_text(self.new)
        self.conn.execute("INSERT INTO catalog_titles VALUES(?,?,?)", (key, "AI 작품", "1.3.4"))
        slots = {key: {"primary": ["장르"], "secondary": []}}
        before, _ = self.projection(ai_slots=slots)
        canonical = PUBLISH.alias_id(self.new)
        self.assertEqual(before[canonical]["titleKey"], key)
        self.rename()
        after, collisions = self.projection(ai_slots=slots)
        self.assertEqual(before, after)
        self.assertEqual(collisions, 1)
        self.assertEqual(after[canonical]["titleKey"], key)

    def test_original_primary_alias_does_not_lose_existing_precedence_to_ai(self):
        key = PUBLISH.alias_text(self.old)
        self.conn.execute("INSERT INTO catalog_titles VALUES(?,?,?)", (key, "AI 작품", "1.3.4"))
        slots = {key: {"primary": ["장르"], "secondary": []}}
        before, _ = self.projection(ai_slots=slots)
        shared = PUBLISH.alias_id(self.old)
        self.assertEqual(before[shared]["titleKey"], "a")
        self.rename()
        after, _ = self.projection(ai_slots=slots)
        self.assertEqual(before, {k: after[k] for k in before})
        self.assertEqual(after[shared]["titleKey"], "a")

    def test_interrupted_rename_has_old_lookup_only_until_committed(self):
        before, _ = self.projection()
        self.rename()
        self.conn.execute("UPDATE operations SET state='db_done'")
        self.assertEqual(self.projection()[0], before)
        self.conn.execute("UPDATE operations SET state='committed'")
        self.assertIn(PUBLISH.alias_id(self.new), self.projection()[0])

    def test_same_byte_recovery_fingerprint_keeps_public_lookup(self):
        self.rename()
        before = self.projection()
        self.conn.execute("INSERT INTO fingerprints VALUES(15,'f','original-sha')")
        self.conn.execute("UPDATE files SET current_fingerprint_id=15")
        self.assertEqual(self.projection(), before)


if __name__ == "__main__":
    unittest.main()
