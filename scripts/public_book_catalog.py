"""Build the immutable compact public catalog used by the Web Reader shelf."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import math
import sqlite3
import sys
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable, Iterable, Mapping, Optional, Sequence, Tuple


PLATFORMS = ("series", "kakao", "novelpia", "general")
PLATFORM_BITS = {"series": 1, "kakao": 2, "novelpia": 4, "general": 8}
SOURCE_METRICS = {
    "series": "downloadCount",
    "kakao": "viewCount",
    "novelpia": "viewCount",
}
ALIAS_SHARDS = 16
CATALOG_SHARDS = 8
SAFE_DOCUMENT_BYTES = 900_000
TAG_RELATION_TIERS = {"narrower": 2, "related": 3}

GenreResolver = Callable[
    [Iterable[Tuple[str, object, Optional[Sequence[object]]]]],
    object,
]


def _round_half_up(value: float) -> int:
    return math.floor(value + 0.5)


def stable_json(value: Any) -> str:
    return json.dumps(
        value,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )


def checksum(value: Any) -> str:
    return hashlib.sha256(stable_json(value).encode("utf-8")).hexdigest()


def encoded_size(value: Any) -> int:
    return len(stable_json(value).encode("utf-8"))


def _load_file_check_module(database: Path, filename: str, name: str, purpose: str):
    repository = database.resolve().parent.parent
    module_path = repository / "backend" / filename
    if not module_path.is_file():
        raise RuntimeError(f"file_check {purpose} is missing: {module_path}")
    spec = importlib.util.spec_from_file_location(name, module_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load file_check {purpose}: {module_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        # A half-run module must not answer the next load (or a retry) from the cache.
        sys.modules.pop(spec.name, None)
        raise
    return module


def load_genre_resolver(database: Path) -> GenreResolver:
    module = _load_file_check_module(
        database, "genre_flattening.py", "file_check_genre_flattening", "genre projection",
    )
    resolver = getattr(module, "resolve_canonical_genre", None)
    if not callable(resolver):
        raise RuntimeError("file_check genre resolver is unavailable")
    return resolver


def load_tag_graph_payload(database: Path) -> dict[str, Any]:
    """Search contract of file_check's tag relation dictionary (validated on load)."""
    module = _load_file_check_module(
        database, "tag_graph.py", "file_check_tag_graph", "tag relation dictionary",
    )
    loader = getattr(module, "load_tag_graph", None)
    if not callable(loader):
        raise RuntimeError("file_check tag relation loader is unavailable")
    return loader().to_payload()


def load_tag_slots_export(
    database: Path,
    title_keys: Sequence[str],
    *,
    slots_database: Path | None = None,
    source_conn=None, link_holds=None, provider_holds=None, exclusion_counts=None,
) -> tuple[dict[str, Any], list[dict[str, list[int]] | None]] | None:
    """Load file_check's AI slot vocabulary and export judgements aligned with ``title_keys``."""
    slots_path = (
        slots_database
        if slots_database is not None
        else database.resolve().parent / "ai_tag_slots.sqlite3"
    )
    if not slots_path.is_file():
        if slots_database is not None:
            raise RuntimeError(f"file_check AI tag slots database is missing: {slots_path}")
        return None
    backend_dir = database.resolve().parent.parent / "backend"
    for filename, purpose in (
        ("tag_graph.py", "tag relation dictionary"),
        ("tag_slots.py", "AI tag slots vocabulary"),
        ("tag_slot_store.py", "AI tag slots store"),
    ):
        if not (backend_dir / filename).is_file():
            raise RuntimeError(f"file_check {purpose} is missing: {backend_dir / filename}")

    module_names = ("tag_graph", "tag_slots", "tag_slot_pilot", "tag_slot_store")
    existing = {name for name in module_names if name in sys.modules}
    sys.path.insert(0, str(backend_dir))
    try:
        tag_graph_mod = __import__("tag_graph")
        tag_slots_mod = __import__("tag_slots")
        slot_store_mod = __import__("tag_slot_store")
        graph = tag_graph_mod.load_tag_graph()
        slots = tag_slots_mod.load_tag_slots(graph=graph)
        exported = slot_store_mod.export_public_slots_tiered(
            slots_path, slots, list(title_keys), strict=True, source_conn=source_conn,
            link_holds=link_holds, provider_holds=provider_holds, exclusion_counts=exclusion_counts,
        )
        return slots.to_payload(), exported
    except BaseException:
        for name in module_names:
            if name not in existing:
                sys.modules.pop(name, None)
        raise
    finally:
        try:
            sys.path.remove(str(backend_dir))
        except ValueError:
            pass


def _bounded_text(value: Any, limit: int) -> str:
    if not isinstance(value, str) or not value.strip() or len(value.encode("utf-16-le")) // 2 > limit:
        raise ValueError("invalid catalog text")
    return value


def compact_tag_graph(payload: dict[str, Any]) -> dict[str, Any]:
    """Compact file_check tag dictionary: concepts refer to relation targets by index.

    Shape: {"version", "synonymWeight", "concepts": [[label, [aliases], [[target, tier, weight]]]]}
    where tier 2 is a narrower concept and tier 3 a related one.
    """
    if payload.get("schema_version") != 1 or payload.get("expansion_rules_version") != 1:
        raise ValueError("unsupported tag relation dictionary")
    concepts = payload["concepts"]
    index = {concept["label"]: position for position, concept in enumerate(concepts)}
    compact = []
    for concept in concepts:
        relations = [
            [index[relation["to"]], TAG_RELATION_TIERS[relation["kind"]], relation["weight"]]
            for relation in concept["relations"]
        ]
        compact.append([
            _bounded_text(concept["label"], 100),
            [_bounded_text(alias, 100) for alias in concept["aliases"]],
            relations,
        ])
    return {
        "version": _bounded_text(payload["version"], 64),
        "synonymWeight": payload["synonym_weight"],
        "concepts": compact,
    }


def compact_tag_slots(payload: dict[str, Any]) -> dict[str, Any]:
    """Compact file_check AI slot vocabulary for public catalog & discovery payloads."""
    if payload.get("schema_version") != 1 or payload.get("search_rules_version") != 2:
        raise ValueError("unsupported tag slots dictionary")
    raw_slots = payload.get("slots")
    raw_values = payload.get("values")
    if not isinstance(raw_slots, list) or not raw_slots or not isinstance(raw_values, list):
        raise ValueError("invalid tag slots payload")
    slots = []
    for slot in raw_slots:
        name = _bounded_text(slot.get("name"), 100)
        max_picks = slot.get("max")
        searchable = slot.get("searchable")
        if type(max_picks) is not int or not 1 <= max_picks <= 3 or not isinstance(searchable, bool):
            raise ValueError("invalid tag slot definition")
        slots.append([name, max_picks, searchable])
    values = []
    seen_labels: set[str] = set()
    for value in raw_values:
        slot_idx = value.get("slot")
        label = _bounded_text(value.get("label"), 100)
        if type(slot_idx) is not int or not 0 <= slot_idx < len(slots) or label in seen_labels:
            raise ValueError("invalid tag slot value")
        seen_labels.add(label)
        search_keys = [_bounded_text(key, 100) for key in value.get("search_keys", [])]
        under = [_bounded_text(parent, 100) for parent in value.get("under", [])]
        values.append([slot_idx, label, search_keys, under])
    return {
        "version": _bounded_text(payload.get("version"), 64),
        "searchRulesVersion": 2,
        "slots": slots,
        "values": values,
    }


def _midranks(values: Sequence[int | float]) -> dict[int | float, int]:
    counts = Counter(values)
    total = sum(counts.values())
    less = 0
    ranks: dict[int | float, int] = {}
    for value in sorted(counts):
        equal = counts[value]
        ranks[value] = _round_half_up(10_000 * (less + 0.5 * equal) / total)
        less += equal
    return ranks


def _bounded_tag(value: object) -> str | None:
    tag = str(value or "").strip()
    utf16_length = len(tag.encode("utf-16-le")) // 2
    if not tag or utf16_length > 100:
        return None
    return tag


def _document(
    document_id: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    document = {"documentId": document_id, **payload}
    size = encoded_size(document)
    if size > SAFE_DOCUMENT_BYTES:
        raise RuntimeError(
            f"catalog document exceeds safe Firestore size: {document_id}={size}"
        )
    return document


def reconcile_work_tags(aliases, assignments):
    """Withhold conflicting tiers across a whole connected platform component."""
    owners = {}
    parent = {}

    def root(key):
        while key in parent:
            key = parent[key]
        return key

    for alias in aliases:
        key = alias["titleKey"]
        for row in alias["platforms"]:
            link = (row["platform"], row["url"])
            a, b = root(owners.setdefault(link, key)), root(key)
            if a != b:
                parent[b] = a
    groups = defaultdict(list)
    for key in assignments:
        groups[root(key)].append(key)
    conflicts = 0
    for keys in groups.values():
        if len(keys) > 1 and len({stable_json(assignments[k]) for k in keys}) > 1:
            conflicts += 1
            for k in keys:
                assignments[k] = None
    return conflicts


def build_catalog_documents(
    connection: sqlite3.Connection,
    aliases: Sequence[dict[str, Any]],
    *,
    published_at: str,
    normalizer_version: str,
    excluded_alias_collisions: int,
    resolve_genre: GenreResolver,
    tag_graph: dict[str, Any] | None = None,
    tag_slots: dict[str, Any] | None = None,
    ai_slots_by_title: Mapping[str, Sequence[int] | Mapping[str, Sequence[int]] | None] | None = None,
) -> tuple[list[dict[str, Any]], dict[str, Any], dict[str, Any]]:
    """Build 16 alias shards, 8 catalog shards, and a manifest.

    The dense numeric title IDs are generation-local. The generation itself is
    content-addressed so an unchanged SQLite projection reuses cached documents.
    """
    title_payloads: dict[str, dict[str, Any]] = {}
    alias_to_title: dict[str, str] = {}
    for alias in aliases:
        title_key = str(alias["titleKey"])
        title_payloads.setdefault(title_key, alias)
        alias_to_title[str(alias["documentId"])] = title_key

    title_keys = sorted(title_payloads)
    title_ids = {title_key: index for index, title_key in enumerate(title_keys)}
    valid_pairs = {
        (title_key, str(platform["platform"]))
        for title_key, payload in title_payloads.items()
        for platform in payload["platforms"]
    }

    genres_by_pair: dict[tuple[str, str], object] = {}
    if title_keys:
        placeholders = ",".join("?" for _ in title_keys)
        rows = connection.execute(
            f"""
            SELECT title_key, platform, genre
            FROM catalog_platform_stats
            WHERE title_key IN ({placeholders})
            ORDER BY title_key, platform
            """,
            title_keys,
        )
        for row in rows:
            pair = (str(row["title_key"]), str(row["platform"]))
            if pair in valid_pairs:
                genres_by_pair[pair] = row["genre"]

    tags_by_pair: dict[tuple[str, str], list[str]] = defaultdict(list)
    if title_keys:
        placeholders = ",".join("?" for _ in title_keys)
        rows = connection.execute(
            f"""
            SELECT title_key, platform, tag
            FROM catalog_platform_tags
            WHERE title_key IN ({placeholders})
            ORDER BY title_key, platform, position
            """,
            title_keys,
        )
        for row in rows:
            pair = (str(row["title_key"]), str(row["platform"]))
            tag = _bounded_tag(row["tag"])
            if pair in valid_pairs and tag is not None:
                tags_by_pair[pair].append(tag)

    canonical_genres: dict[str, str | None] = {}
    raw_tags_by_title: dict[str, list[str]] = {}
    tag_title_counts: Counter[str] = Counter()
    for title_key in title_keys:
        resolution = resolve_genre(
            (
                platform,
                genres_by_pair.get((title_key, platform)),
                tags_by_pair.get((title_key, platform), ()),
            )
            for platform in PLATFORMS
            if (title_key, platform) in valid_pairs
        )
        canonical = getattr(resolution, "canonical_genre", None)
        canonical_genres[title_key] = str(canonical) if canonical else None
        ordered_tags = list(dict.fromkeys(
            tag
            for platform in PLATFORMS
            for tag in tags_by_pair.get((title_key, platform), ())
        ))
        if len(ordered_tags) > 64:
            raise RuntimeError(
                f"catalog title exceeds the client tag limit: {title_key}={len(ordered_tags)}"
            )
        raw_tags_by_title[title_key] = ordered_tags
        tag_title_counts.update(set(ordered_tags))

    genre_labels = sorted({
        genre for genre in canonical_genres.values() if genre is not None
    })
    genre_ids = {label: index for index, label in enumerate(genre_labels)}
    tag_labels = sorted(tag_title_counts)
    tag_ids = {label: index for index, label in enumerate(tag_labels)}

    source_values: dict[str, list[int | float]] = {platform: [] for platform in SOURCE_METRICS}
    source_counts_by_title: dict[str, dict[str, int | float | None]] = {}
    for title_key, payload in title_payloads.items():
        by_platform = {
            str(platform["platform"]): platform
            for platform in payload["platforms"]
        }
        counts: dict[str, int | float | None] = {}
        for platform in SOURCE_METRICS:
            row = by_platform.get(platform)
            value = row.get(SOURCE_METRICS[platform]) if row else None
            count = (
                int(value)
                if (
                    isinstance(value, (int, float))
                    and not isinstance(value, bool)
                    and math.isfinite(value)
                    and value >= 0
                    and float(value).is_integer()
                )
                else None
            )
            counts[platform] = count
            if count is not None:
                source_values[platform].append(count)
        source_counts_by_title[title_key] = counts

    source_rank_maps = {
        platform: _midranks(values) if values else {}
        for platform, values in source_values.items()
    }

    if ai_slots_by_title is not None and tag_slots is None:
        raise ValueError("ai_slots_by_title requires tag_slots")
    compact_graph = compact_tag_graph(tag_graph) if tag_graph is not None else None
    compact_slots = compact_tag_slots(tag_slots) if tag_slots is not None else None
    slot_value_count = len(compact_slots["values"]) if compact_slots is not None else 0

    records: dict[str, dict[str, Any]] = {}
    ai_judged_titles = 0
    for title_key in title_keys:
        payload = title_payloads[title_key]
        platforms = {str(row["platform"]) for row in payload["platforms"]}
        if not platforms:
            if not ai_slots_by_title or not ai_slots_by_title.get(title_key):
                raise ValueError("linkless book requires approved AI tags")
            platforms = {"general"}
        counts = source_counts_by_title[title_key]
        source_counts = [counts[platform] for platform in SOURCE_METRICS]
        source_ranks = [
            source_rank_maps[platform].get(counts[platform])
            if counts[platform] is not None else None
            for platform in SOURCE_METRICS
        ]
        present_ranks = [rank for rank in source_ranks if rank is not None]
        popularity_score = (
            _round_half_up(sum(present_ranks) / len(present_ranks))
            if present_ranks else None
        )
        canonical = canonical_genres[title_key]
        record: dict[str, Any] = {
            "p": sum(PLATFORM_BITS[platform] for platform in platforms),
            "g": genre_ids[canonical] if canonical is not None else None,
            "t": [tag_ids[tag] for tag in raw_tags_by_title[title_key]],
            "s": popularity_score,
            "r": source_ranks,
            "c": source_counts,
        }
        if ai_slots_by_title is not None:
            raw_ai = ai_slots_by_title.get(title_key)
            if raw_ai is not None:
                if isinstance(raw_ai, Mapping):
                    primary = list(raw_ai["primary"])
                    secondary = list(raw_ai["secondary"])
                else:
                    primary, secondary = list(raw_ai), []
                ai_list = primary + secondary
                if len(ai_list) > 16 or len(set(ai_list)) != len(ai_list) or any(
                    type(idx) is not int or not 0 <= idx < slot_value_count for idx in ai_list
                ):
                    raise ValueError(f"invalid AI slot indices for title: {title_key}")
                for tier in (primary, secondary):
                    counts_by_slot = defaultdict(int)
                    for idx in tier:
                        slot = tag_slots["values"][idx]["slot"]
                        counts_by_slot[slot] += 1
                        if counts_by_slot[slot] > tag_slots["slots"][slot]["max"]:
                            raise ValueError("AI tier exceeds slot capacity")
                record["a"] = primary
                if secondary:
                    record["b"] = secondary
                ai_judged_titles += 1
        records[str(title_ids[title_key])] = record

    alias_entries = {
        alias_id: title_ids[title_key]
        for alias_id, title_key in sorted(alias_to_title.items())
    }
    tag_dictionary = {
        str(tag_ids[label]): {"l": label, "n": tag_title_counts[label]}
        for label in tag_labels
    }
    genre_dictionary = {
        str(genre_ids[label]): label for label in genre_labels
    }
    content: dict[str, Any] = {
        "normalizerVersion": normalizer_version,
        "aliasEntries": alias_entries,
        "records": records,
        "tags": tag_dictionary,
        "genres": genre_dictionary,
        "popularityFormulaVersion": 1,
    }
    if compact_graph is not None:
        content["tagGraph"] = stable_json(compact_graph)
    if compact_slots is not None:
        content["tagSlots"] = stable_json(compact_slots)
    generation = checksum(content)[:20]

    alias_shards: list[dict[str, int]] = [dict() for _ in range(ALIAS_SHARDS)]
    for alias_id, title_id in alias_entries.items():
        alias_shards[int(alias_id[0], 16)][alias_id] = title_id

    record_shards: list[dict[str, dict[str, Any]]] = [
        dict() for _ in range(CATALOG_SHARDS)
    ]
    for title_id, record in records.items():
        record_shards[int(title_id) % CATALOG_SHARDS][title_id] = record

    documents: list[dict[str, Any]] = []
    for index, entries in enumerate(alias_shards):
        document_id = f"{generation}_alias_{index:x}"
        documents.append(_document(document_id, {
            "schemaVersion": 1,
            "generation": generation,
            "kind": "alias",
            "shard": index,
            "entries": entries,
        }))
    for index, shard_records in enumerate(record_shards):
        document_id = f"{generation}_catalog_{index}"
        payload: dict[str, Any] = {
            "schemaVersion": 1,
            "generation": generation,
            "kind": "catalog",
            "shard": index,
            "records": shard_records,
        }
        if index == 0:
            payload.update({"tags": tag_dictionary, "genres": genre_dictionary})
            # Firestore cannot store the compact dictionaries' nested arrays.
            for key in ("tagGraph", "tagSlots"):
                if key in content:
                    payload[key] = content[key]
        documents.append(_document(document_id, payload))

    document_checksums = {
        document["documentId"]: checksum({
            key: value for key, value in document.items() if key != "documentId"
        })
        for document in documents
    }
    manifest = _document("manifest", {
        "schemaVersion": 1,
        "generation": generation,
        "publishedAt": published_at,
        "normalizerVersion": normalizer_version,
        "genrePolicyVersion": "file_check-v1",
        "popularityFormulaVersion": 1,
        "aliasDocuments": [
            document["documentId"]
            for document in documents
            if document["kind"] == "alias"
        ],
        "catalogDocuments": [
            document["documentId"]
            for document in documents
            if document["kind"] == "catalog"
        ],
        "aliasCount": len(alias_entries),
        "titleCount": len(title_keys),
        "tagCount": len(tag_labels),
        "genreCount": len(genre_labels),
        "excludedAliasCollisionCount": excluded_alias_collisions,
        "checksums": document_checksums,
    })
    summary = {
        "generation": generation,
        "documents": len(documents) + 1,
        "generationDocuments": len(documents),
        "aliases": len(alias_entries),
        "titles": len(title_keys),
        "tags": len(tag_labels),
        "genres": len(genre_labels),
        "rawBytes": sum(encoded_size(document) for document in documents)
        + encoded_size(manifest),
        "maxDocumentBytes": max(
            encoded_size(document) for document in [*documents, manifest]
        ),
    }
    if compact_slots is not None:
        summary["tagSlotsVersion"] = compact_slots["version"]
        summary["aiJudgedTitles"] = ai_judged_titles
    return documents, manifest, summary
