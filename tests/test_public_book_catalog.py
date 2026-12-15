from __future__ import annotations

import sqlite3
import subprocess
import sys
import io
import json
import tempfile
import unittest
import importlib.util
from contextlib import redirect_stdout
from unittest.mock import patch
from pathlib import Path
from types import SimpleNamespace


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))

from public_book_catalog import build_catalog_documents, load_tag_graph_payload, load_tag_slots_export  # noqa: E402
from public_book_discovery import build_discovery, build_discovery_details, discovery_bytes, discovery_tag_graph  # noqa: E402

PUBLISHER_SPEC = importlib.util.spec_from_file_location(
    "publish_book_metadata",
    Path(__file__).resolve().parents[1] / "scripts" / "publish-book-metadata.py",
)
if PUBLISHER_SPEC is None or PUBLISHER_SPEC.loader is None:
    raise RuntimeError("publisher module could not be loaded")
PUBLISHER = importlib.util.module_from_spec(PUBLISHER_SPEC)
PUBLISHER_SPEC.loader.exec_module(PUBLISHER)


PREVIEW_SPEC = importlib.util.spec_from_file_location(
    "publish_book_metadata_preview",
    Path(__file__).resolve().parents[1] / "scripts" / "publish-book-metadata-preview.py",
)
if PREVIEW_SPEC is None or PREVIEW_SPEC.loader is None:
    raise RuntimeError("preview publisher module could not be loaded")
PREVIEW = importlib.util.module_from_spec(PREVIEW_SPEC)
PREVIEW_SPEC.loader.exec_module(PREVIEW)


TAG_GRAPH_PAYLOAD = {
    "version": "v1", "schema_version": 1, "expansion_rules_version": 1, "synonym_weight": 0.95,
    "concepts": [
        {"label": "공포", "aliases": ["호러"], "relations": [
            {"to": "괴담", "kind": "narrower", "weight": 0.8},
            {"to": "퇴마", "kind": "related", "weight": 0.55},
        ]},
        {"label": "괴담", "aliases": ["괴담물"], "relations": []},
        {"label": "퇴마", "aliases": [], "relations": []},
    ],
}

TAG_SLOTS_PAYLOAD = {
    "version": "slot-v1",
    "schema_version": 1,
    "search_rules_version": 2,
    "slots": [
        {"name": "무대", "max": 1, "searchable": True},
        {"name": "분위기", "max": 1, "searchable": True},
        {"name": "줄기", "max": 1, "searchable": False},
    ],
    "values": [
        {"slot": 0, "label": "오컬트·괴담물", "search_keys": ["오컬트·괴담물"], "under": ["공포"]},
        {"slot": 1, "label": "공포", "search_keys": ["공포"], "under": []},
        {"slot": 2, "label": "복수", "search_keys": ["복수"], "under": []},
    ],
}


class FileCoverTests(unittest.TestCase):
    def test_serial_registration_requires_unchanged_plan_and_matching_cdn(self):
        import serial_covers as sc
        url = "https://novelpia.com/cover/1"
        data = dict(generation="one", books=[["id", "title", url, [["novelpia", "link"]]]])
        with tempfile.TemporaryDirectory() as temp, patch.object(sc, "INDEX", Path(temp) / "keys.json"), \
                patch.object(sc, "fetch", return_value=b"source"), patch.object(sc, "convert", return_value=b"image"):
            sc.INDEX.write_text("[]")
            root = Path(temp) / "stage"
            sc.process("prepare", data, root)
            with self.assertRaisesRegex(ValueError, "stale"):
                sc.process("verify", dict(data, generation="two"), root)
            with patch.object(sc, "compare_image", side_effect=ValueError("mismatch")):
                with self.assertRaisesRegex(ValueError, "mismatch"):
                    sc.process("verify", data, root)
            self.assertEqual(sc.INDEX.read_text(), "[]")
            with patch.object(sc, "compare_image"):
                sc.process("verify", data, root)
            self.assertEqual(sc.INDEX.read_text(), "[]")
            (root / sc.INDEX.name).replace(sc.INDEX)
            self.assertEqual(json.loads(sc.INDEX.read_bytes()), [sc.digest(url.encode())[:12]])
            self.assertFalse(sc.pending(data["books"], set(json.loads(sc.INDEX.read_bytes()))))

    def test_handoff_blocks_stale_and_private_changes(self):
        snapshot = dict(generation="one", snapshot_sha256="original")
        handoff = dict(snapshot, held_updates=[dict(id="held")], local_only=[dict(id="local")],
                       platform_links=[dict(id="ok")], first_fill=[dict(id="ok")], nonblank_repairs=[])
        old = [[i, i, None, []] for i in ("held", "local", "ok")]
        new = [old[1], ["ok", "ok", "cover", [["series", "url"]]]]
        check = PUBLISHER.verify_handoff
        self.assertEqual(check(handoff, snapshot, old, new)["removed"], 1)
        with self.assertRaisesRegex(ValueError, "stale"):
            check(handoff, dict(snapshot, snapshot_sha256="changed"), old, new)
        for name in ("held", "local"):
            with self.assertRaisesRegex(ValueError, "local-only"):
                check(handoff, snapshot, old, new + [[name, name, "private", []]])

    def test_unreadable_first_volume_and_conflict(self):
        import file_covers as fc
        def entry(volume, fid, pin=None):
            return ((None, volume), fid, "/api/general-books/cover", pin, None)
        rows = [entry(None, 0), entry(1, 1), entry(2, 2)]
        def read(fid):
            return {0: b"unknown", 2: b"second", 3: b"other"}[fid]
        with tempfile.TemporaryDirectory() as temp, patch.object(fc, "convert", side_effect=lambda b: b):
            root = Path(temp)
            for folder in ("upload", "original"):
                (root / folder).mkdir()
            selection = {}
            def run(entries):
                return fc.prepare({"id": entries}, read, root, fc.Counter(), {}, selection)
            self.assertEqual(run(rows), {"id": [fc.digest(b"second"), None]})
            self.assertEqual(selection["id"], dict(part=None, volume=2, fallback=True))
            self.assertFalse(run(rows + [entry(2, 3)]))
            self.assertFalse(run(rows + [entry(1, 3, fc.digest(b"expected"))]))


    def test_only_current_reviewed_public_gaps_are_selected(self):
        from file_covers import candidates
        with sqlite3.connect(":memory:") as db:
            db.row_factory = sqlite3.Row
            db.executescript("""
                CREATE TABLE general_book_metadata(file_id, status, metadata_json);
                CREATE TABLE file_analysis(file_id, core_title, normalizer_version);
                CREATE TABLE files(file_id, active);
            """)
            books = []
            for key in ("public", "private", "stale", "managed", "linked", "unreviewed", "inactive"):
                review = {"version": "general-book-ai-v1", "scope": "local_file_cover", "cover": "internal"}
                meta = {"ai_review": review if key != "unreviewed" else {}, "cover_url": "/api/general-books/x/cover"}
                db.execute("INSERT INTO general_book_metadata VALUES (?, 'complete', ?)", (key, json.dumps(meta)))
                db.execute("INSERT INTO file_analysis VALUES (?, ?, 1)", (key, key))
                db.execute("INSERT INTO files VALUES (?, ?)", (key, key != "inactive"))
                if key != "private":
                    books.append([key, key, "https://example.org/a" if key == "linked" else None, []])
            gm = SimpleNamespace(NORMALIZER_VERSION=1, _file=lambda db, key: {"part_num": 0, "volume_num": None},
                                 _current_attempt=lambda file, row: row["file_id"] != "stale")
            groups, _ = candidates(db, gm, books, {"managed"})
            self.assertEqual(list(groups), ["public"])

    def test_review_is_bound_to_title_product_source_and_image_bytes(self):
        import file_covers as fc
        url = "https://image.novelpia.com/cover.png"
        product = "https://novelpia.com/novel/100"
        ref = dict(title="작품(完)", source="novelpia", url=product, cover_url=url)
        review = dict(version="general-book-ai-v1", cover="representative", cover_reference=ref)
        row = dict(core_title="work", file_id="local", metadata_json=json.dumps(dict(ai_review=review, cover_url=url)))
        db = SimpleNamespace(execute=lambda *args: [row])
        gm = SimpleNamespace(NORMALIZER_VERSION=1, _file=lambda *_: dict(part_num=None, volume_num=None),
                             _current_attempt=lambda *_: True, _eligible=lambda _: True, titles_match=lambda *_: False)
        books = [["work", "작품", None, []]]
        evidence = dict(title="작품", referenceTitle=ref["title"], source="novelpia",
                        product=product, image=url, sha256=fc.digest(b"verified"))
        def select(**changes):
            return fc.candidates(db, gm, books, set(), {"work": {**evidence, **changes}})[0]
        self.assertFalse(fc.candidates(db, gm, books, set())[0])
        self.assertFalse(select(referenceTitle="작품"))
        self.assertFalse(select(product=product + "1"))
        self.assertFalse(select(image=url + "?changed"))
        groups = select()
        self.assertEqual(groups["work"][0][-1], "novelpia")
        with patch.object(fc, "fetch", return_value=b"changed"), tempfile.TemporaryDirectory() as temp:
            stats = fc.Counter()
            self.assertEqual(fc.prepare(groups, None, Path(temp), stats, {}), {})
            self.assertEqual(stats["ValueError"], 1)
        books.append(["other", "동명 작품", None, [["novelpia", product]]])
        self.assertFalse(select())

    def test_volume_order_and_explicit_legacy_epub_review(self):
        import file_covers as fc
        rows = [dict(core_title="book", file_id=i, metadata_json=json.dumps(
            dict(title="작품", cover_url=f"/api/general-books/{i}/cover"))) for i in (2, 1)]
        db = SimpleNamespace(execute=lambda *_: rows)
        gm = SimpleNamespace(NORMALIZER_VERSION=1, _file=lambda _, i: dict(part_num=None, volume_num=i),
                             _current_attempt=lambda *_: True, _eligible=lambda _: True)
        books = [["book", "작품", None, []]]
        self.assertFalse(fc.candidates(db, gm, books, set())[0])
        approvals = {"book": dict(title="작품", referenceTitle="작품", source="epub",
                                  product=None, image=None, sha256=fc.digest(b"one"))}
        groups, _ = fc.candidates(db, gm, books, set(), approvals)
        with tempfile.TemporaryDirectory() as temp, patch.object(fc, "convert", side_effect=lambda b: b):
            root = Path(temp)
            for folder in ("upload", "original"):
                (root / folder).mkdir()
            result = fc.prepare(groups, {1: b"one", 2: b"two"}.__getitem__, root, fc.Counter(), {})
            self.assertEqual(result, {"book": [fc.digest(b"one"), None]})

    def test_rejected_cdn_image_leaves_manifest_untouched(self):
        import file_covers
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            index = root / "index.json"
            index.write_text("{}")
            plan = {"work": ["a" * 64, None]}
            (root / "plan.json").write_text(json.dumps(plan))
            with patch.object(file_covers, "INDEX", index), patch.object(file_covers, "prepare", return_value=plan), \
                    patch.object(file_covers, "verify", side_effect=ValueError("mismatch")):
                with self.assertRaisesRegex(ValueError, "mismatch"):
                    file_covers.publish(root, {"work": []}, None, {}, {})
            self.assertEqual(index.read_text(), "{}")


class DiscoveryPreviewPublishTests(unittest.TestCase):
    def test_retries_the_published_index_after_push_rejection(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            remote = root / "remote.git"
            repo = root / "repo"
            PREVIEW.git("init", "--bare", str(remote), cwd=root)
            PREVIEW.git("init", str(repo), cwd=root)
            PREVIEW.git("config", "user.name", "Catalog test", cwd=repo)
            PREVIEW.git("config", "user.email", "catalog@example.test", cwd=repo)
            PREVIEW.git("remote", "add", "origin", str(remote), cwd=repo)
            index = repo / PREVIEW.INDEX
            index.parent.mkdir(parents=True)
            index.write_text("old")
            shelf_manifest = repo / PREVIEW.SHELF_MANIFEST
            shelf_manifest.write_text("old")
            consumer = repo / "src/lib/bookDiscovery.ts"
            consumer.parent.mkdir(parents=True)
            consumer.write_text("export const aiSecondary = []")
            old_shard = repo / PREVIEW.SYNOPSES / ("a" * 64 + ".json")
            old_shard.parent.mkdir()
            old_shard.write_text("{}")
            publisher = repo / "scripts/publish-book-metadata.py"
            publisher.parent.mkdir()
            publisher.write_text("raise AssertionError('remote publisher must not run')\n")
            PREVIEW.git("add", ".", cwd=repo)
            PREVIEW.git("commit", "-m", "Fixture", cwd=repo)
            PREVIEW.git("push", "origin", "HEAD:refs/heads/main", f"HEAD:{PREVIEW.BRANCH}", cwd=repo)

            gh = root / "gh"
            gh.write_text(
                "#!/bin/sh\n"
                'test -z "${FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON-}${GOOGLE_APPLICATION_CREDENTIALS-}"\n'
            )
            gh.chmod(0o700)
            hook = remote / "hooks/pre-receive"
            hook.write_text(
                "#!/bin/sh\n"
                'test -z "${FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON-}${GOOGLE_APPLICATION_CREDENTIALS-}" && '
                'test "${CATALOG_TEST_REJECT_PUSH-}" != yes\n'
            )
            hook.chmod(0o700)

            publisher.write_text(
                "from pathlib import Path\n"
                "import os, sys\n"
                "assert sys.argv[3] == '--shelf-manifest-output'\n"
                "if sys.argv[5:]:\n"
                "    assert sys.argv[5:] == ['--apply', '--project', 'web-novel-viewer']\n"
                "    assert os.environ['GOOGLE_APPLICATION_CREDENTIALS'] == 'fixture-credentials'\n"
                "else: assert 'GOOGLE_APPLICATION_CREDENTIALS' not in os.environ\n"
                "index = Path(sys.argv[2])\n"
                "index.parent.mkdir(parents=True)\n"
                "index.write_bytes(Path('source.txt').read_bytes())\n"
                "Path(sys.argv[4]).write_bytes(Path('shelf-source.txt').read_bytes())\n"
                "shards = index.parent / 'synopses'\n"
                "shards.mkdir()\n"
                "(shards / ('b' * 64 + '.json')).write_text('published synopsis')\n"
                "raise SystemExit(1 if Path('reject-publish').exists() else 0)\n"
            )
            source = repo / "source.txt"
            published_index = json.dumps({"generation": "fixture-generation", "synopsisShards": ["b" * 64]})
            published_shelf_manifest = json.dumps({"discoveryGeneration": "fixture-generation", "manifest": {"generation": "shelf"}})
            source.write_text(published_index)
            (repo / "shelf-source.txt").write_text(published_shelf_manifest)
            reject_publish = repo / "reject-publish"
            reject_publish.touch()
            pending = repo / ".git/book-metadata-preview-pending"

            def tip(ref):
                return PREVIEW.git("rev-parse", ref, cwd=remote, capture=True).stdout.strip()

            original = tip(PREVIEW.BRANCH)
            with patch.object(PREVIEW, "ROOT", repo), patch.object(PREVIEW.shutil, "which", return_value=str(gh)), \
                 patch.object(PREVIEW, "wait_for_preview") as verify, \
                 patch.dict("os.environ", {"GOOGLE_APPLICATION_CREDENTIALS": "fixture-credentials",
                                           "FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON": "fixture",
                                           "CATALOG_TEST_REJECT_PUSH": "yes"}):
                with self.assertRaises(subprocess.CalledProcessError):
                    PREVIEW.run(preview_only=False)
                self.assertFalse(pending.exists())
                self.assertEqual(tip(PREVIEW.BRANCH), original)
                reject_publish.unlink()
                with self.assertRaises(subprocess.CalledProcessError):
                    PREVIEW.run(preview_only=False)
                self.assertEqual((pending / "discovery.json").read_text(), published_index)
                self.assertEqual((pending / shelf_manifest.name).read_text(), published_shelf_manifest)
                self.assertEqual(tip(PREVIEW.BRANCH), original)
                verify.assert_not_called()
                source.write_text("changed after Firestore publish")
                with self.assertRaisesRegex(RuntimeError, "현재 검수 결과"):
                    PREVIEW.run(preview_only=False)
                self.assertEqual(tip(PREVIEW.BRANCH), original)
                source.write_text(published_index)
                (repo / "shelf-source.txt").write_text(published_shelf_manifest.replace("shelf", "next"))
                with self.assertRaisesRegex(RuntimeError, "현재 검수 결과"):
                    PREVIEW.run(preview_only=False)
                (repo / "shelf-source.txt").write_text(published_shelf_manifest)
                verify.side_effect = [RuntimeError("build failed"), None]
                with patch.dict("os.environ", {"CATALOG_TEST_REJECT_PUSH": "no"}):
                    with self.assertRaisesRegex(RuntimeError, "build failed"):
                        PREVIEW.run(preview_only=False)
                    self.assertEqual((pending / "discovery.json").read_text(), published_index)
                    commit = tip(PREVIEW.BRANCH)
                    PREVIEW.run(preview_only=False)
                self.assertEqual(tip(PREVIEW.BRANCH), commit)
                self.assertEqual(verify.call_count, 2)
                verify.assert_called_with(str(gh), commit)

            self.assertFalse(pending.exists())
            self.assertEqual(tip("refs/heads/main"), original)
            published = PREVIEW.git("show", f"{commit}:{PREVIEW.INDEX}", cwd=remote, capture=True)
            self.assertEqual(published.stdout, published_index)
            pinned = PREVIEW.git("show", f"{commit}:{PREVIEW.SHELF_MANIFEST}", cwd=remote, capture=True)
            self.assertEqual(pinned.stdout, published_shelf_manifest)
            new_shard_path = f"{PREVIEW.SYNOPSES}/{'b' * 64}.json"
            synopsis = PREVIEW.git("show", f"{commit}:{new_shard_path}", cwd=remote, capture=True)
            self.assertEqual(synopsis.stdout, "published synopsis")
            committed = PREVIEW.git("diff-tree", "--no-commit-id", "--name-only", "-r", commit, cwd=remote, capture=True)
            self.assertCountEqual(committed.stdout.splitlines(), [
                PREVIEW.INDEX, PREVIEW.SHELF_MANIFEST, new_shard_path, str(old_shard.relative_to(repo)),
            ])
            self.assertEqual(index.read_text(), "old")

    def test_retries_status_errors_and_rejects_a_stale_preview_commit(self):
        failed_status = subprocess.CalledProcessError(1, ["gh", "api"])
        successful_status = SimpleNamespace(stdout="success\n")
        with patch.object(PREVIEW.subprocess, "run", side_effect=[failed_status, successful_status]) as status, \
             patch.object(PREVIEW, "git", return_value=SimpleNamespace(stdout="newer\trefs/heads/preview/mypage\n")), \
             patch.object(PREVIEW.time, "sleep"):
            with self.assertRaisesRegex(RuntimeError, "프리뷰 브랜치가 변경"):
                PREVIEW.wait_for_preview("gh", "published")
            self.assertEqual(status.call_count, 2)


class FileCheckTagGraphLoaderTests(unittest.TestCase):
    """The publisher loads file_check's dictionary from beside the state database."""

    def _repository(self, root: Path, tag_graph_source: str | None) -> Path:
        (root / ".dedup_state").mkdir()
        database = root / ".dedup_state" / "state.sqlite3"
        if tag_graph_source is not None:
            (root / "backend").mkdir()
            (root / "backend" / "tag_graph.py").write_text(tag_graph_source, encoding="utf-8")
        return database

    def tearDown(self) -> None:
        sys.modules.pop("file_check_tag_graph", None)

    def test_loads_the_payload_from_the_sibling_backend(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = self._repository(Path(directory), (
                "class _Graph:\n"
                "    def to_payload(self):\n"
                "        return {'version': 'v-test', 'concepts': []}\n"
                "def load_tag_graph():\n"
                "    return _Graph()\n"
            ))
            self.assertEqual(load_tag_graph_payload(database), {"version": "v-test", "concepts": []})

    def test_a_missing_module_fails_loudly(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = self._repository(Path(directory), None)
            with self.assertRaisesRegex(RuntimeError, "tag relation dictionary is missing"):
                load_tag_graph_payload(database)

    def test_a_broken_dictionary_fails_and_leaves_no_half_loaded_module(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = self._repository(Path(directory), "raise ValueError('dictionary: bad relation')\n")
            with self.assertRaisesRegex(ValueError, "bad relation"):
                load_tag_graph_payload(database)
            self.assertNotIn("file_check_tag_graph", sys.modules)

    def test_a_module_without_the_loader_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            database = self._repository(Path(directory), "VERSION = 1\n")
            with self.assertRaisesRegex(RuntimeError, "loader is unavailable"):
                load_tag_graph_payload(database)


class PublicBookCatalogPublisherTests(unittest.TestCase):
    def setUp(self) -> None:
        self.connection = sqlite3.connect(":memory:")
        self.connection.row_factory = sqlite3.Row
        self.connection.executescript(
            """
            CREATE TABLE catalog_platform_stats (
                title_key TEXT NOT NULL,
                platform TEXT NOT NULL,
                genre TEXT
            );
            CREATE TABLE catalog_platform_tags (
                title_key TEXT NOT NULL,
                platform TEXT NOT NULL,
                tag TEXT NOT NULL,
                position INTEGER NOT NULL
            );
            """
        )
        self.connection.executemany(
            "INSERT INTO catalog_platform_stats VALUES (?, ?, ?)",
            [
                ("가", "series", "판타지"),
                ("나", "series", "현판"),
                ("나", "kakao", "현대판타지"),
            ],
        )
        self.connection.executemany(
            "INSERT INTO catalog_platform_tags VALUES (?, ?, ?, ?)",
            [
                ("가", "series", "하렘", 0),
                ("가", "series", "성장", 1),
                ("나", "series", "성장", 0),
                ("나", "kakao", "회귀", 0),
            ],
        )
        self.aliases = [
            {
                "documentId": "0" * 64,
                "titleKey": "가",
                "displayTitle": "첫 번째",
                "platforms": [{
                    "platform": "series",
                    "url": "https://series.example/1",
                    "coverUrl": "https://series.example/cover",
                    "downloadCount": 100,
                    "viewCount": None,
                }],
            },
            {
                "documentId": "f" * 64,
                "titleKey": "나",
                "displayTitle": "두 번째",
                "platforms": [
                    {
                        "platform": "series",
                        "url": "https://series.example/2",
                        "downloadCount": 300,
                        "viewCount": None,
                    },
                    {
                        "platform": "kakao",
                        "url": "https://kakao.example/2",
                        "coverUrl": "https://kakao.example/cover",
                        "downloadCount": None,
                        "viewCount": 1_000,
                    },
                ],
            },
        ]

    def tearDown(self) -> None:
        self.connection.close()

    @staticmethod
    def resolve_genre(sources):
        genres = [str(genre) for _, genre, _ in sources if genre]
        return SimpleNamespace(canonical_genre=genres[0] if genres else None)

    def build(self, published_at: str):
        return build_catalog_documents(
            self.connection,
            self.aliases,
            published_at=published_at,
            normalizer_version="1.3.3",
            excluded_alias_collisions=1,
            resolve_genre=self.resolve_genre,
        )

    def test_ai_only_publishing_requires_approved_tags_and_preserves_id_on_upgrade(self):
        aliases = []
        slots = {"primary": [0], "secondary": [1]}
        PUBLISHER.add_ai_titles(aliases, {"개미": "개미", "제외": "제외", "보류": "보류"},
                                {"개미": slots, "보류": slots}, {"보류"}, "2026-12-14", "1.3.4")
        self.assertEqual([a["titleKey"] for a in aliases], ["개미"])
        self.assertEqual(aliases[0]["platforms"], [])
        docs, manifest, _ = build_catalog_documents(
            self.connection, aliases, published_at="now", normalizer_version="1.3.4",
            excluded_alias_collisions=0, resolve_genre=self.resolve_genre,
            tag_slots=TAG_SLOTS_PAYLOAD, ai_slots_by_title={"개미": slots})
        index = build_discovery(aliases, docs, manifest, tag_slots=TAG_SLOTS_PAYLOAD, ai_slots=[[0]])
        self.assertEqual(index["books"][0][:4], ["개미", "개미", None, []])
        self.assertEqual(index["aiSecondary"], [[1]])
        aliases[0].update(displayTitle="개미 1", platforms=[{"platform": "general", "url": "https://example.test/1"}])
        PUBLISHER.stable_work_ids(aliases, {}, {"개미"})
        self.assertEqual(aliases[0]["titleKey"], "개미")

    def test_general_product_is_public_only_and_has_no_view_rank(self):
        url = "https://www.yes24.com/product/goods/123"
        product = {"title": "서점 도서", "isbn": "9781234567890", "author": "작가",
                   "cover_url": "https://image.yes24.com/goods/123/xl", "description": "소개"}
        rows = [(key, url, product["isbn"], "2026-12-01") for key in ("가", "서점도서", "동명")]
        rows += [("동명", url + "4", "other", "date"), ("불일치", url, "other", "date")]
        selected = PUBLISHER.select_products(rows, {"가"}, {url: product})
        self.assertEqual(list(selected), ["서점도서"])
        self.aliases.append({"documentId": "a" * 64, "titleKey": "서점도서",
                             "displayTitle": "서점 도서", "platforms": [selected["서점도서"]]})
        documents, manifest, _ = self.build("2026-12-01")
        record = next(d["records"]["2"] for d in documents if "2" in d.get("records", {}))
        self.assertEqual((record["p"], record["s"], record["c"]), (8, None, [None]*3))
        index = build_discovery(self.aliases, documents, manifest)
        files = build_discovery_details(self.connection, index, {url: product})
        self.assertEqual(index["books"][2][3], [["general", url]])
        self.assertEqual(index["details"][2][0], "작가")
        self.assertEqual(json.loads(next(iter(files.values()))), {"서점도서": "소개"})

    def test_builds_content_addressed_shards_with_source_counts_and_tags(self) -> None:
        documents, manifest, summary = self.build("2026-08-17T00:00:00+00:00")
        self.assertEqual(len(documents), 24)
        self.assertEqual(summary["documents"], 25)
        self.assertLess(summary["maxDocumentBytes"], 900_000)
        self.assertEqual(manifest["aliasCount"], 2)
        self.assertEqual(manifest["titleCount"], 2)
        catalog_zero = next(
            document for document in documents
            if document["documentId"].endswith("_catalog_0")
        )
        records = {
            record_id: record
            for document in documents
            if document.get("kind") == "catalog"
            for record_id, record in document["records"].items()
        }
        self.assertEqual(records["0"]["c"], [100, None, None])
        self.assertEqual(records["1"]["c"], [300, 1_000, None])
        self.assertLess(records["0"]["r"][0], records["1"]["r"][0])
        tags = {value["l"]: value["n"] for value in catalog_zero["tags"].values()}
        self.assertEqual(tags, {"성장": 2, "하렘": 1, "회귀": 1})

    def test_generation_is_stable_when_only_publish_time_changes(self) -> None:
        first_documents, first_manifest, _ = self.build("2026-08-17T00:00:00+00:00")
        second_documents, second_manifest, _ = self.build("2026-08-18T00:00:00+00:00")
        self.assertEqual(first_manifest["generation"], second_manifest["generation"])
        self.assertEqual(first_documents, second_documents)
        self.assertNotEqual(first_manifest["publishedAt"], second_manifest["publishedAt"])

    def test_discovery_joins_deduplicates_and_hashes_projected_fields(self) -> None:
        self.aliases.append({**self.aliases[0], "documentId": "a" * 64})
        documents, manifest, _ = self.build("first")
        first = build_discovery(self.aliases, documents, manifest)
        self.assertEqual(set(first), {"schemaVersion", "generation", "genres", "tags", "books"})
        self.assertEqual(first["genres"], ["판타지", "현판"])
        self.assertEqual(first["tags"], ["성장", "하렘", "회귀"])
        self.assertEqual(first["books"][0], ["가", "첫 번째", "https://series.example/cover",
                         [["series", "https://series.example/1"]], 0, [1, 0], 2500, 100])
        self.assertEqual(first["books"][1], ["나", "두 번째", "https://kakao.example/cover",
                         [["series", "https://series.example/2"], ["kakao", "https://kakao.example/2"]],
                         1, [0, 2], 6250, 1000])
        self.assertNotIn("documentId", discovery_bytes(first).decode())
        self.assertNotIn("a" * 64, discovery_bytes(first).decode())
        later_docs, later_manifest, _ = self.build("later")
        self.assertEqual(discovery_bytes(first), discovery_bytes(build_discovery(self.aliases, later_docs, later_manifest)))
        for field, value in (("displayTitle", "다른 제목"),):
            self.aliases[1][field] = value
            changed = build_discovery(self.aliases, documents, manifest)
            self.assertNotEqual(first["generation"], changed["generation"])
            self.aliases[1][field] = "두 번째"
        for field, value in (("url", "https://series.example/new"), ("coverUrl", "https://series.example/new-cover")):
            platform = self.aliases[1]["platforms"][0]
            old = platform.get(field)
            platform[field] = value
            self.assertNotEqual(first["generation"], build_discovery(self.aliases, documents, manifest)["generation"])
            if old is None:
                del platform[field]
            else:
                platform[field] = old

    def test_discovery_carries_the_tag_graph_by_index_and_hashes_it(self) -> None:
        documents, manifest, _ = self.build("first")
        plain = build_discovery(self.aliases, documents, manifest)
        with_graph = build_discovery(self.aliases, documents, manifest, tag_graph=TAG_GRAPH_PAYLOAD)
        self.assertEqual(with_graph["tagGraph"], {
            "version": "v1", "synonymWeight": 0.95,
            "concepts": [["공포", ["호러"], [[1, 2, 0.8], [2, 3, 0.55]]], ["괴담", ["괴담물"], []], ["퇴마", [], []]],
        })
        self.assertEqual(with_graph["books"], plain["books"])
        self.assertNotEqual(with_graph["generation"], plain["generation"])
        edited = json.loads(json.dumps(TAG_GRAPH_PAYLOAD))
        edited["version"] = "v2"
        self.assertNotEqual(with_graph["generation"],
                            build_discovery(self.aliases, documents, manifest, tag_graph=edited)["generation"])
        for field, value in (("expansion_rules_version", 2), ("schema_version", 2)):
            with self.subTest(field=field), self.assertRaises(ValueError):
                discovery_tag_graph({**TAG_GRAPH_PAYLOAD, field: value})

    def test_discovery_rejects_invalid_urls_and_incomplete_cli_modes(self) -> None:
        documents, manifest, _ = self.build("first")
        self.aliases[0]["platforms"][0]["url"] = "https://user:secret@example.com/"
        with self.assertRaises(ValueError):
            build_discovery(self.aliases, documents, manifest)
        for option in ("--skip-catalog", "--limit=1"):
            with self.subTest(option=option), patch.object(sys, "argv", ["publisher", "--discovery-output", "out", option]):
                with self.assertRaises(ValueError):
                    PUBLISHER.main()

    def test_synopsis_shards_follow_popularity_and_reference_only_published_works(self) -> None:
        self.connection.executescript("""
            CREATE TABLE catalog_platform_authors(title_key, platform, author);
            CREATE TABLE catalog_platform_synopses(title_key, platform, synopsis);
            INSERT INTO catalog_platform_authors VALUES ('가', 'series', '첫 작가'), ('나', 'kakao', '둘째 작가');
            INSERT INTO catalog_platform_synopses VALUES
                ('가', 'series', '첫 소개'), ('나', 'series', '시리즈 소개'), ('나', 'kakao', '카카오 소개'),
                ('가', 'novelpia', '게시되지 않은 플랫폼 소개');
        """)
        documents, manifest, _ = self.build("first")
        discovery = build_discovery(self.aliases, documents, manifest)
        with patch("public_book_discovery.SYNOPSIS_TARGET_BYTES", 30):
            files = build_discovery_details(self.connection, discovery)
        self.assertEqual(discovery["details"], [["첫 작가", 1], ["둘째 작가", 0]])
        self.assertEqual(list(map(json.loads, files.values())), [{"나": "시리즈 소개"}, {"가": "첫 소개"}])
        self.assertEqual([f"{key}.json" for key in discovery["synopsisShards"]], list(files))
        self.assertTrue(all(len(row) == 8 for row in discovery["books"]))
        previous = discovery["synopsisShards"]
        self.connection.execute("UPDATE catalog_platform_synopses SET synopsis = '수정 소개' WHERE title_key = '가' AND platform = 'series'")
        with patch("public_book_discovery.SYNOPSIS_TARGET_BYTES", 30):
            build_discovery_details(self.connection, discovery)
        self.assertEqual(discovery["synopsisShards"][0], previous[0])
        self.assertNotEqual(discovery["synopsisShards"][1], previous[1])

    def test_catalog_and_discovery_embed_tag_slots_and_omit_unjudged(self) -> None:
        docs, manifest, summary = build_catalog_documents(
            self.connection,
            self.aliases,
            published_at="first",
            normalizer_version="1.3.3",
            excluded_alias_collisions=0,
            resolve_genre=self.resolve_genre,
            tag_graph=TAG_GRAPH_PAYLOAD,
            tag_slots=TAG_SLOTS_PAYLOAD,
            ai_slots_by_title={"가": [0, 1], "나": None},
        )
        shard0 = next(doc for doc in docs if doc.get("kind") == "catalog" and doc["shard"] == 0)
        firestore_shard = PUBLISHER.firestore_value(shard0)["mapValue"]["fields"]
        self.assertEqual(json.loads(firestore_shard["tagSlots"]["stringValue"])["searchRulesVersion"], 2)
        self.assertEqual(json.loads(firestore_shard["tagGraph"]["stringValue"])["version"], "v1")
        self.assertEqual(summary["tagSlotsVersion"], "slot-v1")
        self.assertEqual(summary["aiJudgedTitles"], 1)
        all_records = {
            rid: rec for doc in docs if doc.get("kind") == "catalog" for rid, rec in doc["records"].items()
        }
        self.assertEqual(all_records["0"]["a"], [0, 1])
        self.assertNotIn("a", all_records["1"])

        with_slots = build_discovery(
            self.aliases, docs, manifest,
            tag_graph=TAG_GRAPH_PAYLOAD,
            tag_slots=TAG_SLOTS_PAYLOAD,
            ai_slots=[[0, 1], None],
        )
        self.assertEqual(with_slots["tagSlots"]["version"], "slot-v1")
        self.assertEqual(with_slots["aiSlots"], [[0, 1], None])
        self.assertTrue(all(len(row) == 8 for row in with_slots["books"]))
        with self.assertRaises(ValueError):
            build_discovery(self.aliases, docs, manifest, tag_slots=TAG_SLOTS_PAYLOAD, ai_slots=[[99], None])
        with self.assertRaises(ValueError):
            build_discovery(self.aliases, docs, manifest, ai_slots=[[0], None])

    def test_transitive_platform_conflicts_withhold_both_tiers(self):
        self.aliases[0]["platforms"][0]["url"] = "https://series.example/2"
        self.aliases.append({"titleKey": "다", "platforms": [{"platform": "kakao", "url": "https://kakao.example/2"}]})
        assignments = {k: {"primary": [0], "secondary": [1]} for k in "가나다라"}
        self.assertEqual(PUBLISHER.reconcile_work_tags(self.aliases, assignments), 0)
        assignments["다"] = {"primary": [1], "secondary": [0]}
        self.assertEqual(PUBLISHER.reconcile_work_tags(self.aliases, assignments), 1)
        self.assertEqual([assignments[k] for k in "가나다"], [None] * 3)
        self.assertEqual(assignments["라"]["primary"], [0])

    def test_load_tag_slots_export_handles_optional_and_explicit_missing_db(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            db = Path(directory) / ".dedup_state" / "dedup.sqlite3"
            db.parent.mkdir(parents=True)
            self.assertIsNone(load_tag_slots_export(db, ["가"]))
            with self.assertRaisesRegex(RuntimeError, "missing"):
                load_tag_slots_export(db, ["가"], slots_database=Path(directory) / "missing.sqlite3")

    def test_refuses_output_paths_colliding_with_database_or_slots_database(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            db = root / "dedup_decisions.sqlite3"
            default_slots = root / "ai_tag_slots.sqlite3"
            explicit_slots = root / "custom_slots.sqlite3"
            db.write_bytes(b"db-sentinel")
            default_slots.write_bytes(b"default-slots-sentinel")
            explicit_slots.write_bytes(b"explicit-slots-sentinel")

            cases = [
                (["--database", str(db), "--discovery-output", str(default_slots)], default_slots, b"default-slots-sentinel"),
                (["--database", str(db), "--slots-database", str(explicit_slots), "--discovery-output", str(explicit_slots)], explicit_slots, b"explicit-slots-sentinel"),
                (["--database", str(db), "--slots-database", str(explicit_slots), "--output", str(explicit_slots)], explicit_slots, b"explicit-slots-sentinel"),
                (["--database", str(db), "--slots-database", str(explicit_slots), "--catalog-output", str(db)], db, b"db-sentinel"),
            ]
            for cli_args, target, expected in cases:
                with self.subTest(cli_args=cli_args):
                    with patch.object(sys, "argv", ["publisher", *cli_args]):
                        with self.assertRaisesRegex(ValueError, "must differ"):
                            PUBLISHER.main()
                    self.assertEqual(target.read_bytes(), expected)

    def test_publication_stops_before_writing_when_ai_disappears(self) -> None:
        self.connection.commit()
        for slots, error, exception in [
            (None, "AI slot database", RuntimeError),
            ((TAG_SLOTS_PAYLOAD, [None, None]), "No eligible AI", RuntimeError),
            ((TAG_SLOTS_PAYLOAD, [None]), "slot count", ValueError),
            ((TAG_SLOTS_PAYLOAD, [None, None, None]), "slot count", ValueError),
        ]:
            with self.subTest(error=error), patch.object(sys, "argv", ["publisher", "--apply", "--project", "fixture"]), \
                 patch.object(PUBLISHER, "open_readonly", return_value=self.connection), \
                 patch.object(PUBLISHER, "require_schema"), \
                 patch.object(PUBLISHER, "build_documents", return_value=(self.aliases, 0)), \
                 patch.object(PUBLISHER, "bucket_documents", return_value=[]), \
                 patch.object(PUBLISHER, "load_tag_graph_payload", return_value=TAG_GRAPH_PAYLOAD), \
                 patch.object(PUBLISHER, "load_tag_slots_export", return_value=slots), \
                 patch.object(PUBLISHER, "publish_documents") as write:
                with self.assertRaisesRegex(exception, error):
                    PUBLISHER.main()
                write.assert_not_called()

    def test_cli_writes_discovery_and_reports_counts(self) -> None:
        self.connection.commit()
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "index.json"
            shelf_manifest = Path(directory) / "shelf-manifest.v1.json"
            output.write_text("old", encoding="utf-8")
            stdout = io.StringIO()
            with patch.object(sys, "argv", ["publisher", "--discovery-output", str(output),
                                           "--shelf-manifest-output", str(shelf_manifest)]), \
                 patch.object(PUBLISHER, "open_readonly", return_value=self.connection), \
                 patch.object(PUBLISHER, "require_schema"), \
                 patch.object(PUBLISHER, "build_documents", return_value=(self.aliases, 0)), \
                 patch.object(PUBLISHER, "bucket_documents", return_value=[]), \
                 patch.object(PUBLISHER, "load_genre_resolver", return_value=self.resolve_genre), \
                 patch.object(PUBLISHER, "load_tag_graph_payload", return_value=TAG_GRAPH_PAYLOAD), \
                 patch.object(PUBLISHER, "load_tag_slots_export", return_value=(TAG_SLOTS_PAYLOAD, [{"primary": [0], "secondary": [1]}, None])), \
                 redirect_stdout(stdout):
                self.assertEqual(PUBLISHER.main(), 0)
            data = output.read_bytes()
            result = json.loads(data)
            report = json.loads(stdout.getvalue())
            summary = report["discoveryOutput"]
            self.assertEqual(summary["books"], 2)
            self.assertEqual(result["tagGraph"]["version"], "v1")
            self.assertEqual(summary["tagGraphVersion"], "v1")
            self.assertEqual(summary["tagSlotsVersion"], "slot-v1")
            self.assertEqual(summary["aiJudgedBooks"], 1)
            self.assertEqual(result["aiSlots"], [[0], None])
            self.assertEqual(result["aiSecondary"], [[1], None])
            self.assertEqual(summary["bytes"], len(data))
            self.assertEqual(summary["generation"], result["generation"])
            pinned = json.loads(shelf_manifest.read_bytes())
            self.assertEqual(pinned["discoveryGeneration"], result["generation"])
            self.assertEqual(pinned["manifest"]["generation"], report["catalog"]["generation"])
            self.assertEqual(len(pinned["manifest"]["checksums"]), 24)
            self.assertNotIn("aliasEntries", pinned["manifest"])
            self.assertEqual(set(Path(directory).iterdir()), {output, shelf_manifest})

    def test_decodes_firestore_readback_with_omitted_empty_containers(self) -> None:
        document = {
            "fields": {
                "count": {"integerValue": "12"},
                "tags": {"arrayValue": {}},
                "records": {"mapValue": {}},
                "nested": {"mapValue": {"fields": {
                    "enabled": {"booleanValue": True},
                    "missing": {"nullValue": None},
                }}},
            },
        }
        self.assertEqual(PUBLISHER.firestore_document_payload(document), {
            "count": 12,
            "tags": [],
            "records": {},
            "nested": {"enabled": True, "missing": None},
        })


if __name__ == "__main__":
    unittest.main()
