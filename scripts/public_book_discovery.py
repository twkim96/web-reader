"""Project public metadata and catalog shards into a compact discovery index."""

from __future__ import annotations

import re
import sqlite3
from typing import Any, Sequence
from urllib.parse import urlsplit

from public_book_catalog import PLATFORMS, checksum, compact_tag_graph, compact_tag_slots, stable_json

SYNOPSIS_TARGET_BYTES = 48_000
SYNOPSIS_FILENAME = re.compile(r"[0-9a-f]{64}\.json")


def _text(value: Any, limit: int) -> str:
    if not isinstance(value, str) or not value or len(value.encode("utf-16-le")) // 2 > limit:
        raise ValueError("invalid discovery text")
    return value


def _url(value: Any, limit: int) -> str:
    value = _text(value, limit)
    parsed = urlsplit(value)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or any(ord(c) <= 32 or ord(c) == 127 for c in value)):
        raise ValueError("invalid discovery HTTPS URL")
    return value


def discovery_tag_graph(payload: dict[str, Any]) -> dict[str, Any]:
    """Compact file_check tag dictionary: concepts refer to relation targets by index."""
    return compact_tag_graph(payload)


def discovery_tag_slots(payload: dict[str, Any]) -> dict[str, Any]:
    """Compact file_check AI slot vocabulary for discovery indexing."""
    return compact_tag_slots(payload)


def build_discovery(
    aliases: list[dict[str, Any]],
    documents: list[dict[str, Any]],
    manifest: dict[str, Any],
    tag_graph: dict[str, Any] | None = None,
    tag_slots: dict[str, Any] | None = None,
    ai_slots: Sequence[Sequence[int] | None] | None = None,
) -> dict[str, Any]:
    payloads = {alias["titleKey"]: alias for alias in aliases}
    title_keys = sorted(payloads)
    shards = [doc for doc in documents if doc.get("kind") == "catalog"]
    zero = next(doc for doc in shards if doc["shard"] == 0)
    genres = [zero["genres"][str(i)] for i in range(len(zero["genres"]))]
    tags = [zero["tags"][str(i)]["l"] for i in range(len(zero["tags"]))]
    records = {key: record for doc in shards for key, record in doc["records"].items()}
    if len(title_keys) != manifest["titleCount"] or len(records) != len(title_keys):
        raise ValueError("discovery catalog title mismatch")
    books = []
    for index, key in enumerate(title_keys):
        payload = payloads[key]
        by_platform = {item["platform"]: item for item in payload["platforms"]}
        if len(by_platform) != len(payload["platforms"]) or not set(by_platform) <= set(PLATFORMS):
            raise ValueError("invalid discovery platforms")
        platforms = [[item["platform"], _url(item["url"], 1000)]
                     for item in payload["platforms"]]
        covers = [_url(by_platform[p]["coverUrl"], 2000) for p in PLATFORMS
                  if p in by_platform and by_platform[p].get("coverUrl") is not None]
        record = records[str(index)]
        counts = [count for count in record["c"] if count is not None]
        books.append([_text(key, 500), _text(payload["displayTitle"], 500),
                      covers[0] if covers else None, platforms, record["g"], record["t"],
                      record["s"], max(counts) if counts else None])
    content: dict[str, Any] = {"schemaVersion": 1, "genres": genres, "tags": tags, "books": books}
    if tag_graph is not None:
        content["tagGraph"] = discovery_tag_graph(tag_graph)
    if tag_slots is None:
        if ai_slots is not None:
            raise ValueError("ai_slots requires tag_slots")
    else:
        if ai_slots is None or len(ai_slots) != len(books):
            raise ValueError("ai_slots must align 1:1 with discovery books")
        compact_slots = discovery_tag_slots(tag_slots)
        value_count = len(compact_slots["values"])
        validated_ai: list[list[int] | None] = []
        for entry in ai_slots:
            if entry is None:
                validated_ai.append(None)
                continue
            indices = list(entry)
            if len(indices) > 16 or len(set(indices)) != len(indices) or any(
                type(idx) is not int or not 0 <= idx < value_count for idx in indices
            ):
                raise ValueError("invalid AI slot value index")
            validated_ai.append(indices)
        content["tagSlots"] = compact_slots
        content["aiSlots"] = validated_ai
        secondary = [records[str(i)].get("b") for i in range(len(books))]
        for i, extra in enumerate(secondary):
            if validated_ai[i] != records[str(i)].get("a"):
                raise ValueError("inconsistent primary AI slots")
            if extra and validated_ai[i] is None:
                raise ValueError("missing primary AI slots")
        if any(secondary):
            content["aiSecondary"] = secondary
    return {"generation": checksum(content), **content}


def discovery_bytes(discovery: dict[str, Any]) -> bytes:
    return (stable_json(discovery) + "\n").encode("utf-8")


def build_discovery_details(connection: sqlite3.Connection, discovery: dict[str, Any], products=None) -> dict[str, bytes]:
    """Add optional author and shard references without changing the V1 book rows."""
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    books = {row[0]: row for row in discovery["books"]}

    def preferred(table: str, field: str, limit: int) -> dict[str, str]:
        if table not in tables:
            return {}
        candidates = {}
        for key, platform, raw in connection.execute(
            f"SELECT title_key, platform, {field} FROM {table} WHERE {field} IS NOT NULL"
        ):
            book = books.get(key)
            if not book or not any(source[0] == platform for source in book[3]) or not isinstance(raw, str):
                continue
            value = raw.strip()
            if value and len(value.encode("utf-16-le")) // 2 <= limit:
                candidates[key, platform] = value
        return {key: next(candidates[key, p] for p in PLATFORMS if (key, p) in candidates)
                for key in {key for key, _ in candidates}}

    authors = preferred("catalog_platform_authors", "author", 200)
    synopses = preferred("catalog_platform_synopses", "synopsis", 20_000)
    for key, book in books.items():
        for platform, url in book[3]:
            if platform != "general":
                continue
            product = products[url]
            for field, target, limit in (("author", authors, 200), ("description", synopses, 20_000)):
                value = product.get(field)
                if value and len(value.encode("utf-16-le")) // 2 <= limit:
                    target[key] = value
    shards: dict[str, bytes] = {}
    references: dict[str, int] = {}
    pending: dict[str, str] = {}
    size = 3  # Braces and final newline.

    def flush() -> None:
        index = len(shards)
        name = checksum(pending)
        shards[name] = discovery_bytes(pending)
        references.update(dict.fromkeys(pending, index))
        pending.clear()

    popular = sorted(synopses, key=lambda key: (-(books[key][6] or 0), -(books[key][7] or 0), key))
    for key in popular:
        entry_size = len(stable_json({key: synopses[key]}).encode("utf-8")) - 1
        if pending and size + entry_size > SYNOPSIS_TARGET_BYTES:
            flush()
            size = 3
        pending[key] = synopses[key]
        size += entry_size
    if pending:
        flush()
    if authors or shards:
        discovery["synopsisShards"] = list(shards)
        discovery["details"] = [
            [authors.get(key), references.get(key)] for key in books
        ]
        discovery["generation"] = checksum({k: v for k, v in discovery.items() if k != "generation"})
    return {f"{name}.json": data for name, data in shards.items()}
