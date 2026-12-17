#!/usr/bin/env python3
"""Publish a compact, public Firestore projection from file_check metadata.

The command is dry-run by default. Pass --apply to upload through the Firestore
REST API using Application Default Credentials or a service-account credential.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import quote

from file_covers import inventory
from general_books import PRODUCTS, current_editions, refresh_products, select_products
from public_book_catalog import (
    build_catalog_documents,
    load_genre_resolver,
    load_tag_graph_payload,
    load_tag_slots_export,
    reconcile_work_tags,
)
from public_book_discovery import SYNOPSIS_FILENAME, build_discovery, build_discovery_details, discovery_bytes


PLATFORM_LABELS = {
    "series": "네이버 시리즈",
    "kakao": "카카오페이지",
    "novelpia": "노벨피아",
}
METRIC_FIELDS = (
    "download_count",
    "interest_count",
    "view_count",
    "recommend_count",
    "rating",
    "rating_count",
)
DEFAULT_DATABASE = Path(
    "/Users/twkim/Documents/GitHub/python/test/file_check/.dedup_state/"
    "dedup_decisions.sqlite3"
)
DEFAULT_NORMALIZER_VERSION = "1.3.4"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="file_check 플랫폼 메타데이터를 Web Reader 공개 컬렉션에 게시합니다.",
    )
    parser.add_argument("--refresh-general", action="store_true", help="서점 상품 정보를 갱신하고 게시 없이 종료")
    parser.add_argument("--database", type=Path, default=DEFAULT_DATABASE)
    parser.add_argument("--project", help="Firebase project id. --apply에서 필수")
    parser.add_argument("--collection", default="publicBookMetadataV1")
    parser.add_argument(
        "--catalog-collection",
        default="publicBookCatalogIndexV1",
        help="책장 필터·정렬용 compact catalog collection",
    )
    parser.add_argument("--normalizer-version", default=DEFAULT_NORMALIZER_VERSION)
    parser.add_argument("--output", type=Path, help="dry-run JSONL 출력 경로")
    parser.add_argument(
        "--catalog-output",
        type=Path,
        help="compact catalog dry-run JSONL 출력 경로",
    )
    parser.add_argument(
        "--skip-catalog",
        action="store_true",
        help="기존 상세 projection만 생성·게시",
    )
    parser.add_argument(
        "--slots-database",
        type=Path,
        default=None,
        help="AI 슬롯 태그 SQLite 경로 (미지정 시 --database 옆 ai_tag_slots.sqlite3)",
    )
    parser.add_argument("--discovery-output", type=Path, help="공개 탐색 인덱스 출력 경로. 소개글은 옆의 synopses 폴더에 출력")
    parser.add_argument(
        "--shelf-manifest-output", type=Path,
        help="정적 서재 카탈로그 빌드용 manifest 출력 경로. --discovery-output과 함께 사용",
    )
    parser.add_argument("--limit", type=int, default=0, help="검증용 문서 수 제한")
    parser.add_argument("--apply", action="store_true", help="Firestore에 실제 게시")
    parser.add_argument(
        "--allow-create",
        action="store_true",
        help="Firestore 문서가 없을 때 생성. 기본은 기존 문서 갱신만 허용",
    )
    parser.add_argument("--handoff", type=Path, help="Validate file_check handoff against the current web snapshot")
    parser.add_argument("--expected-generation", help="Stop before publishing if discovery changed since review")
    return parser.parse_args()


def open_readonly(path: Path) -> sqlite3.Connection:
    if not path.is_file():
        raise FileNotFoundError(path)
    connection = sqlite3.connect(f"file:{path.resolve()}?mode=ro", uri=True)
    connection.execute("PRAGMA query_only=ON")
    connection.row_factory = sqlite3.Row
    return connection


def require_schema(
    connection: sqlite3.Connection,
    *,
    include_catalog: bool = False,
) -> None:
    names = {
        row[0]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type IN ('table', 'view')"
        )
    }
    required = {"catalog_titles", "catalog_platform_stats", "file_analysis"}
    if include_catalog:
        required.add("catalog_platform_tags")
    missing = sorted(required - names)
    if missing:
        raise RuntimeError(f"required file_check schema is missing: {', '.join(missing)}")
    platform_columns = {
        row[1] for row in connection.execute("PRAGMA table_info(catalog_platform_stats)")
    }
    if "cover_url" not in platform_columns:
        raise RuntimeError("file_check catalog_platform_stats.cover_url is required")


def alias_text(value: str) -> str:
    import unicodedata

    normalized = unicodedata.normalize("NFC", value).lower()
    normalized = re.sub(r"\.(?:epub|txt|pdf|zip|cbz|7z)$", "", normalized, flags=re.I)
    return "".join(
        char
        for char in normalized
        if char.isascii() and char.isalnum()
        or "가" <= char <= "힣"
        or "\u3400" <= char <= "\u9fff"
        or "\uf900" <= char <= "\ufaff"
    )


def alias_id(value: str) -> str | None:
    alias = alias_text(value)
    return hashlib.sha256(alias.encode("utf-8")).hexdigest() if alias else None


def public_platform(row: sqlite3.Row) -> dict[str, Any]:
    payload = {
        "platform": row["platform"],
        "label": PLATFORM_LABELS[row["platform"]],
        "title": row["remote_title"],
        "url": row["remote_url"],
        "lastSuccessAt": row["last_success_at"],
    }
    cover_url = row["cover_url"]
    if cover_url is not None:
        if not str(cover_url).startswith("https://"):
            raise ValueError(f"invalid cover_url for {row['platform']}: {cover_url!r}")
        payload["coverUrl"] = cover_url
    for field in METRIC_FIELDS:
        camel = field.split("_")[0] + "".join(part.title() for part in field.split("_")[1:])
        payload[camel] = row[field]
    return payload


def filename_alias_evidence(connection, normalizer_version):
    """Private current names to demote, plus content-bound supplemental hashes."""
    current = set()
    historical_primary: dict[str, set[str]] = {}
    supplemental: dict[str, set[str]] = {}
    if not connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='filename_standardization_history'"
    ).fetchone():
        return current, historical_primary, supplemental
    from unicodedata import normalize

    for row in connection.execute(
        """SELECT h.file_id,h.title_key,h.previous_analyzed_name,h.new_analyzed_name,
                  h.old_projection_marker,h.undo_of,a.analyzed_name,f.canonical_path,
                  o.source_path,o.dest_path,o.state
        FROM filename_standardization_history h
        JOIN operations o ON o.operation_id=h.operation_id AND o.file_id=h.file_id
        JOIN files f ON f.file_id=h.file_id
        JOIN fingerprints p ON p.fingerprint_id=f.current_fingerprint_id AND p.file_id=f.file_id
        JOIN fingerprints prior ON prior.fingerprint_id=o.expected_fingerprint_id
                                AND prior.file_id=f.file_id AND prior.raw_sha256=p.raw_sha256
        JOIN file_analysis a ON a.file_id=f.file_id AND a.core_title=h.title_key
        WHERE o.state IN ('committed','db_done') AND o.action='library_file_relocate'
          AND p.raw_sha256=o.source_sha256 AND p.raw_sha256=o.destination_sha256
          AND f.active=1 AND f.source='house' AND a.normalizer_version=?""",
        (normalizer_version,),
    ):
        previous, changed = row["previous_analyzed_name"], row["new_analyzed_name"]
        if (not previous or previous in {".", ".."} or "/" in previous
                or normalize("NFC", previous) != normalize("NFC", Path(row["source_path"]).name)
                or not changed or changed in {".", ".."} or "/" in changed
                or normalize("NFC", changed) != normalize("NFC", Path(row["dest_path"]).name)):
            continue
        key = row["title_key"]
        if previous_id := alias_id(previous):
            if not row["old_projection_marker"] and row["undo_of"] is None:
                # This input already competed as a primary alias before the
                # very first standardization of the original name.
                historical_primary.setdefault(key, set()).add(previous_id)
            else:
                supplemental.setdefault(previous_id, set()).add(key)
        if row["analyzed_name"] == changed and row["canonical_path"] == row["dest_path"]:
            current.add(row["file_id"])
            # An interrupted db_done rename must not expose the new alias.
            if row["state"] == "committed" and (changed_id := alias_id(changed)):
                supplemental.setdefault(changed_id, set()).add(key)
    return current, historical_primary, supplemental


def add_filename_aliases(aliases, supplemental, primary_ids):
    """Preserve ordinary provider and AI lookup precedence, even for collisions."""
    by_id = {a["documentId"]: a for a in aliases}
    by_title = {a["titleKey"]: a for a in aliases}
    collisions = 0
    for digest, keys in sorted(supplemental.items()):
        eligible = keys & by_title.keys()
        if not eligible:
            continue
        if digest in by_id:
            collisions += int(eligible != {by_id[digest]["titleKey"]})
        elif digest in primary_ids or len(eligible) != 1:
            collisions += 1
        else:
            aliases.append(dict(by_title[next(iter(eligible))], documentId=digest))
    return collisions


def build_documents(
    connection: sqlite3.Connection,
    published_at: str,
    normalizer_version: str,
    editions=(), products=None, ai_candidates=None, *,
    primary_ids=None, supplemental=None,
) -> tuple[list[dict[str, Any]], int]:
    if not normalizer_version:
        raise ValueError("normalizer version must not be empty")
    titles = {
        row["title_key"]: row
        for row in connection.execute(
            "SELECT title_key, display_title FROM catalog_titles "
            "WHERE normalizer_version = ? ORDER BY title_key",
            (normalizer_version,),
        )
    }
    platforms: dict[str, list[dict[str, Any]]] = {}
    for row in connection.execute(
        """
        SELECT * FROM catalog_platform_stats
        WHERE status = 'ok'
          AND platform IN ('series', 'kakao', 'novelpia')
          AND remote_title IS NOT NULL
          AND remote_url LIKE 'https://%'
          AND last_success_at IS NOT NULL
        ORDER BY title_key, platform
        """
    ):
        platforms.setdefault(row["title_key"], []).append(public_platform(row))

    for key, product in select_products(editions, platforms, products or {}).items():
        if key in titles:
            platforms[key] = [product]
            titles[key] = {"display_title": product["title"]}

    if ai_candidates is not None:
        for key, title in titles.items():
            if key not in platforms:
                ai_candidates[key] = title["display_title"]

    aliases: dict[str, set[str]] = {title_key: set() for title_key in platforms}
    for title_key, title in titles.items():
        if title_key in aliases:
            aliases[title_key].update((title_key, str(title["display_title"] or "")))
    standardized, historical_primary, renamed = filename_alias_evidence(connection, normalizer_version)
    if supplemental is not None:
        supplemental.update(renamed)
    if primary_ids is not None:
        # Reserve the canonical keys/titles, including AI-only works, before
        # auxiliary paths are considered. Never publish a raw alias string.
        primary_ids.update(d for key, title in titles.items()
                           for name in (key, str(title["display_title"] or ""))
                           if (d := alias_id(name)))
    for row in connection.execute(
        "SELECT file_id, core_title, analyzed_name, readable_title, catalog_query_title "
        "FROM file_analysis WHERE normalizer_version = ?",
        (normalizer_version,),
    ):
        title_key = str(row["core_title"] or "")
        if title_key not in aliases:
            continue
        fields = ("readable_title", "catalog_query_title")
        if row["file_id"] not in standardized:
            fields += ("analyzed_name",)
        aliases[title_key].update(str(row[field] or "") for field in fields)

    candidates: dict[str, dict[str, dict[str, Any]]] = {}

    for title_key, platform_rows in platforms.items():
        title = titles.get(title_key)
        if title is None:
            continue
        payload = {
            "schemaVersion": 1,
            "titleKey": title_key,
            "displayTitle": title["display_title"],
            "normalizerVersion": normalizer_version,
            "publishedAt": published_at,
            "platforms": platform_rows,
        }
        digests = {d for raw_alias in aliases[title_key] if (d := alias_id(raw_alias))}
        digests.update(historical_primary.get(title_key, ()))
        for document_id in digests:
            candidates.setdefault(document_id, {})[title_key] = payload
    if primary_ids is not None:
        primary_ids.update(candidates)
    collisions = sum(1 for matches in candidates.values() if len(matches) > 1)
    documents = [
        {"documentId": document_id, **next(iter(matches.values()))}
        for document_id, matches in sorted(candidates.items())
        if len(matches) == 1
    ]
    return documents, collisions


def ai_work_id(key):
    return "ai-" + hashlib.sha256(key.encode()).hexdigest()


def stable_work_ids(aliases, products, previous_ids):
    """Keep old review and wishlist IDs when an AI-only entry gains a provider."""
    remapped = {}
    original_keys = {alias["titleKey"] for alias in aliases}
    for alias in aliases:
        key = alias["titleKey"]
        links = alias["platforms"]
        opaque = ai_work_id(key)
        if opaque in previous_ids:
            remapped[key] = opaque
        elif key not in previous_ids and key != alias_text(alias["displayTitle"]):
            if not links:
                remapped[key] = opaque
            elif links[0]["platform"] == "general":
                remapped[key] = "isbn" + products[links[0]["url"]]["isbn"]
        alias["titleKey"] = remapped.get(key, key)
    keys = {alias["titleKey"] for alias in aliases}
    if len(keys) != len(original_keys):
        raise ValueError("ambiguous public book identifier")
    return remapped


def add_ai_titles(aliases, candidates, assignments, held, published_at, version, *, primary_ids=None):
    """Add approved title-only works without disrupting existing alias bindings."""
    occupied = {alias["documentId"] for alias in aliases}
    pending = {}
    for key, raw_title in candidates.items():
        slots = assignments.get(key)
        if key in held or not slots or not (slots["primary"] or slots["secondary"]):
            continue
        title = re.sub(r"\s*@.*$|\.(?:txt|epub|pdf|cbz|zip|7z)$", "", raw_title or "", flags=re.I).strip()
        if not title or re.search(r"[\x00-\x1f/\\]|https?:|www\.", title, re.I):
            continue
        if title.endswith(":") and re.fullmatch(r"외전[0-9]+[가-힣]+", key):
            title += " 외전 " + re.search(r"[0-9]+", key).group()
        for name in sorted({title, key}):
            digest = alias_id(name)
            if not digest or digest in occupied:
                continue
            pending.setdefault(digest, {})[key] = {
                "schemaVersion": 1, "titleKey": key, "displayTitle": title, "documentId": digest,
                "normalizerVersion": version, "publishedAt": published_at, "platforms": [],
            }
    if primary_ids is not None:
        primary_ids.update(pending)
    for matches in pending.values():
        if len(matches) == 1:
            aliases.append(next(iter(matches.values())))


def bucket_documents(
    aliases: Iterable[dict[str, Any]],
    *,
    published_at: str,
    normalizer_version: str,
) -> list[dict[str, Any]]:
    buckets: dict[str, dict[str, dict[str, Any]]] = {}
    for document in aliases:
        document_id = document["documentId"]
        buckets.setdefault(document_id[:2], {})[document_id] = {
            key: value for key, value in document.items() if key != "documentId"
        }
    documents = []
    for bucket_id, entries in sorted(buckets.items()):
        payload = {
            "documentId": bucket_id,
            "schemaVersion": 1,
            "publishedAt": published_at,
            "normalizerVersion": normalizer_version,
            "entries": entries,
        }
        encoded_size = len(json.dumps(payload, ensure_ascii=False).encode("utf-8"))
        if encoded_size > 900_000:
            raise RuntimeError(
                f"metadata bucket exceeds safe Firestore size: {bucket_id}={encoded_size}"
            )
        documents.append(payload)
    return documents


def firestore_value(value: Any) -> dict[str, Any]:
    if value is None:
        return {"nullValue": None}
    if isinstance(value, bool):
        return {"booleanValue": value}
    if isinstance(value, int):
        return {"integerValue": str(value)}
    if isinstance(value, float):
        return {"doubleValue": value}
    if isinstance(value, str):
        return {"stringValue": value}
    if isinstance(value, list):
        return {"arrayValue": {"values": [firestore_value(item) for item in value]}}
    if isinstance(value, dict):
        return {"mapValue": {"fields": {
            key: firestore_value(item) for key, item in value.items()
        }}}
    raise TypeError(type(value))


def firestore_native_value(value: Any) -> Any:
    """Decode the REST Value shape for exact readback comparison.

    Firestore may omit empty ``values``/``fields`` containers in responses, so
    comparing the wire dictionaries directly can reject a valid immutable
    generation that contains an empty tag array or shard map.
    """
    if not isinstance(value, dict):
        raise ValueError("Firestore value must be an object")
    if "nullValue" in value:
        return None
    if "booleanValue" in value:
        return bool(value["booleanValue"])
    if "integerValue" in value:
        return int(value["integerValue"])
    if "doubleValue" in value:
        return float(value["doubleValue"])
    if "stringValue" in value:
        return str(value["stringValue"])
    if "arrayValue" in value:
        container = value["arrayValue"]
        if not isinstance(container, dict):
            raise ValueError("Firestore arrayValue must be an object")
        return [firestore_native_value(item) for item in container.get("values", [])]
    if "mapValue" in value:
        container = value["mapValue"]
        if not isinstance(container, dict):
            raise ValueError("Firestore mapValue must be an object")
        fields = container.get("fields", {})
        if not isinstance(fields, dict):
            raise ValueError("Firestore map fields must be an object")
        return {key: firestore_native_value(item) for key, item in fields.items()}
    raise ValueError(f"unsupported Firestore value: {sorted(value)}")


def firestore_document_payload(document: Any) -> dict[str, Any]:
    if not isinstance(document, dict) or not isinstance(document.get("fields"), dict):
        raise ValueError("Firestore document fields are missing")
    return {
        key: firestore_native_value(value)
        for key, value in document["fields"].items()
    }


def authorized_firestore_session(project: str):
    """Create a Firestore session from an action secret or normal ADC.

    Control Server actions can pass the same service-account JSON shape used by
    the Vercel server without writing a temporary credential file. Local CLI
    users can keep using Application Default Credentials.
    """
    try:
        import google.auth
        from google.auth.transport.requests import AuthorizedSession
        from google.oauth2 import service_account
    except ImportError as error:
        raise RuntimeError("google-auth[requests] is required for --apply") from error

    raw_service_account = os.environ.get("FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON", "").strip()
    if raw_service_account:
        try:
            service_account_info = json.loads(raw_service_account)
        except json.JSONDecodeError as error:
            raise RuntimeError(
                "FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON must be valid JSON"
            ) from error
        if not isinstance(service_account_info, dict):
            raise RuntimeError("FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON must contain a JSON object")
        try:
            credentials = service_account.Credentials.from_service_account_info(
                service_account_info,
                scopes=("https://www.googleapis.com/auth/datastore",),
            )
        except (TypeError, ValueError) as error:
            raise RuntimeError("FIREBASE_ADMIN_SERVICE_ACCOUNT_JSON is invalid") from error
        detected_project = str(service_account_info.get("project_id") or "") or None
    else:
        credentials, detected_project = google.auth.default(
            scopes=("https://www.googleapis.com/auth/datastore",),
        )

    project_id = project or detected_project
    if not project_id:
        raise RuntimeError("--project is required when credentials have no project id")
    return AuthorizedSession(credentials), project_id


def publish_documents(
    documents: Iterable[dict[str, Any]],
    *,
    project: str,
    collection: str,
    allow_create: bool,
) -> tuple[int, int]:
    session, project_id = authorized_firestore_session(project)
    base = (
        f"https://firestore.googleapis.com/v1/projects/{quote(project_id, safe='')}"
        f"/databases/(default)/documents/{quote(collection, safe='')}"
    )
    created = updated = 0
    for document in documents:
        document_id = document["documentId"]
        body = {"fields": {
            key: firestore_value(value)
            for key, value in document.items()
            if key != "documentId"
        }}
        url = f"{base}/{document_id}?currentDocument.exists=true"
        response = session.patch(url, json=body, timeout=30)
        if response.status_code == 404 and allow_create:
            response = session.post(
                f"{base}?documentId={document_id}",
                json=body,
                timeout=30,
            )
            created += 1
        else:
            updated += 1
        if not response.ok:
            raise RuntimeError(
                f"Firestore publish failed for {document_id}: "
                f"{response.status_code} {response.text[:500]}"
            )
    return created, updated


def publish_catalog_documents(
    documents: Iterable[dict[str, Any]],
    manifest: dict[str, Any],
    *,
    project: str,
    collection: str,
) -> tuple[int, int]:
    """Create immutable generation documents, verify them, then CAS the manifest."""
    session, project_id = authorized_firestore_session(project)
    base = (
        f"https://firestore.googleapis.com/v1/projects/{quote(project_id, safe='')}"
        f"/databases/(default)/documents/{quote(collection, safe='')}"
    )
    immutable = list(documents)
    created = reused = 0
    for document in immutable:
        document_id = str(document["documentId"])
        expected_payload = {
            key: value for key, value in document.items() if key != "documentId"
        }
        fields = {
            key: firestore_value(value) for key, value in expected_payload.items()
        }
        response = session.post(
            f"{base}?documentId={quote(document_id, safe='')}",
            json={"fields": fields},
            timeout=30,
        )
        if response.status_code == 409:
            existing = session.get(
                f"{base}/{quote(document_id, safe='')}",
                timeout=30,
            )
            if (
                not existing.ok
                or firestore_document_payload(existing.json()) != expected_payload
            ):
                raise RuntimeError(
                    f"catalog generation collision for {document_id}: "
                    f"{existing.status_code} {existing.text[:500]}"
                )
            reused += 1
        elif response.ok:
            created += 1
        else:
            raise RuntimeError(
                f"catalog publish failed for {document_id}: "
                f"{response.status_code} {response.text[:500]}"
            )

    for document in immutable:
        document_id = str(document["documentId"])
        expected_payload = {
            key: value for key, value in document.items() if key != "documentId"
        }
        response = session.get(
            f"{base}/{quote(document_id, safe='')}",
            timeout=30,
        )
        if (
            not response.ok
            or firestore_document_payload(response.json()) != expected_payload
        ):
            raise RuntimeError(
                f"catalog readback failed for {document_id}: "
                f"{response.status_code} {response.text[:500]}"
            )

    manifest_fields = {
        key: firestore_value(value)
        for key, value in manifest.items()
        if key != "documentId"
    }
    manifest_url = f"{base}/manifest"
    current = session.get(manifest_url, timeout=30)
    if current.status_code == 404:
        response = session.post(
            f"{base}?documentId=manifest",
            json={"fields": manifest_fields},
            timeout=30,
        )
    elif current.ok:
        update_time = str(current.json().get("updateTime") or "")
        if not update_time:
            raise RuntimeError("catalog manifest updateTime is missing")
        response = session.patch(
            f"{manifest_url}?currentDocument.updateTime={quote(update_time, safe='')}",
            json={"fields": manifest_fields},
            timeout=30,
        )
    else:
        raise RuntimeError(
            f"catalog manifest read failed: {current.status_code} {current.text[:500]}"
        )
    if not response.ok:
        raise RuntimeError(
            f"catalog manifest publish failed: {response.status_code} {response.text[:500]}"
        )
    if firestore_document_payload(response.json()) != {
        key: value for key, value in manifest.items() if key != "documentId"
    }:
        raise RuntimeError("catalog manifest response does not match the requested payload")
    return created, reused


def write_atomic(path: Path, data: bytes) -> None:
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
            temporary = Path(handle.name)
            handle.write(data)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def collection_link_holds(database, connection, slots_database):
    """Require frozen-tag identity verification for committed platform links."""
    if not connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='settings'").fetchone():
        return set()
    if not connection.execute("SELECT 1 FROM settings WHERE key GLOB 'metadata_collection_receipt_v1:*' LIMIT 1").fetchone():
        return set()
    sys.path.insert(0, str(database.parent.parent / "backend"))
    try:
        import metadata_report as report
        links = set()
        report.action_counts(database, connection, new_links=links)
        if not links:
            return set()
        cross = report.tags.tags.crosscheck(database, slots_database)
        return links & report.needs_verification(cross, links)
    finally:
        sys.path.pop(0)


def verify_handoff(handoff, snapshot, previous, books):
    if any(handoff[field] != snapshot[field] for field in ("generation", "snapshot_sha256")):
        raise ValueError("stale file_check handoff")
    old = {row[0]: row for row in previous}
    new = {row[0]: row for row in books}
    protected = {r["id"] for key in ("local_only", "held_updates") for r in handoff[key]}
    repairs = {r["id"] for r in handoff["nonblank_repairs"]
               if r["receipt_verified"] and r["same_product"] and r["url_changed"] and not r["held"]}
    links = {r["id"] for r in handoff["platform_links"]}
    fills = {r["id"] for r in handoff["first_fill"]}
    if not (protected | repairs | links | fills) <= old.keys() or protected & (repairs | links | fills):
        raise ValueError("invalid handoff IDs")
    if any(new[i][2:4] != old[i][2:4] for i in protected & new.keys()):
        raise ValueError("held or local-only cover/link changed")
    if any(i not in new or not new[i][2] or new[i][2] == old[i][2] for i in repairs | fills):
        raise ValueError("missing cover change")
    if any(i not in new or not new[i][3] or new[i][3] == old[i][3] for i in links):
        raise ValueError("missing platform link")
    if any(new[i][2] != old[i][2] for i in (old.keys() & new.keys()) - repairs - links - fills):
        raise ValueError("cover change outside handoff")
    return dict(platformLinks=len(links), firstFill=len(fills), repairs=len(repairs),
                protected=len(protected), removed=len(old.keys() - new.keys()))


def main() -> int:
    args = parse_args()
    if (args.handoff or args.expected_generation) and not args.discovery_output:
        raise ValueError("handoff verification requires --discovery-output")
    if args.limit < 0:
        raise ValueError("--limit must be zero or positive")
    if args.discovery_output and (args.skip_catalog or args.limit):
        raise ValueError("--discovery-output requires a complete catalog without --limit")
    if args.shelf_manifest_output and not args.discovery_output:
        raise ValueError("--shelf-manifest-output requires --discovery-output")
    resolved_database = args.database.resolve()
    resolved_slots_database = (
        args.slots_database.resolve()
        if args.slots_database is not None
        else resolved_database.parent / "ai_tag_slots.sqlite3"
    )
    protected_inputs = {resolved_database, resolved_slots_database, PRODUCTS.resolve()}
    configured_outputs: list[tuple[str, Path]] = []
    for flag, raw_path in (
        ("--output", args.output),
        ("--catalog-output", args.catalog_output),
        ("--discovery-output", args.discovery_output),
        ("--shelf-manifest-output", args.shelf_manifest_output),
    ):
        if raw_path is None:
            continue
        resolved_out = raw_path.resolve()
        if resolved_out in protected_inputs:
            raise ValueError(f"{flag} must differ from database and AI slots database")
        if any(resolved_out == existing for _, existing in configured_outputs):
            raise ValueError(f"{flag} must differ from other outputs")
        configured_outputs.append((flag, resolved_out))
    published_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    catalog_documents: list[dict[str, Any]] = []
    catalog_manifest: dict[str, Any] | None = None
    catalog_summary: dict[str, Any] | None = None
    discovery: dict[str, Any] | None = None
    synopsis_files: dict[str, bytes] = {}
    with open_readonly(args.database) as connection:
        connection.execute("BEGIN")
        require_schema(connection, include_catalog=not args.skip_catalog)
        editions = list(current_editions(connection, args.database, args.normalizer_version))
        existing = {r[0] for r in connection.execute(
            "SELECT title_key FROM catalog_platform_stats WHERE status='ok' AND platform IN ('series','kakao','novelpia')"
        )} if editions else set()
        if args.refresh_general:
            if args.apply or not editions:
                raise ValueError("refresh requires confirmed editions and cannot publish")
            refreshed = refresh_products(editions, existing)
            write_atomic(PRODUCTS, (json.dumps(refreshed, ensure_ascii=False, sort_keys=True, indent=2) + "\n").encode())
            return 0
        products = json.loads(PRODUCTS.read_text(encoding="utf-8"))
        ai_candidates = {}
        # Only fetch newly confirmed ISBNs. Existing snapshots stay reproducible.
        missing = [entry for entry in editions if products.get(entry[1], {}).get("isbn") != entry[2]]
        if missing:
            products.update(refresh_products(missing, existing))
        primary_ids: set[str] = set()
        supplemental: dict[str, set[str]] = {}
        aliases, collision_count = build_documents(
            connection,
            published_at,
            args.normalizer_version, editions, products, ai_candidates,
            primary_ids=primary_ids, supplemental=supplemental,
        )
        link_holds = set()
        provider_holds = set()
        exclusion_counts = {}
        title_keys = sorted({str(alias["titleKey"]) for alias in aliases}.union(ai_candidates))
        slots_export = load_tag_slots_export(
            args.database, title_keys, slots_database=args.slots_database,
            source_conn=connection, link_holds=link_holds, provider_holds=provider_holds,
            exclusion_counts=exclusion_counts,
        )
        publishing = args.apply or args.shelf_manifest_output is not None
        if publishing and slots_export is None:
            raise RuntimeError("AI slot database required for publication")
        collection_holds = collection_link_holds(resolved_database, connection, resolved_slots_database)
        link_holds.update(collection_holds)
        if provider_holds:
            for alias in aliases:
                key = alias["titleKey"]
                alias["platforms"] = [row for row in alias["platforms"]
                                      if (key, row["platform"]) not in provider_holds]
                if not alias["platforms"]:
                    link_holds.add(key)
        aliases = [a for a in aliases if a["titleKey"] not in link_holds]
        assignments = {}
        if slots_export is not None:
            if len(title_keys) != len(slots_export[1]):
                raise ValueError("AI slot count does not match title count")
            assignments = dict(zip(title_keys, slots_export[1]))
            add_ai_titles(aliases, ai_candidates, assignments, link_holds, published_at, args.normalizer_version,
                          primary_ids=primary_ids)
        collision_count += add_filename_aliases(aliases, supplemental, primary_ids)
        previous_path = Path(__file__).resolve().parents[1] / "public/catalog/discovery.v1.json"
        previous_ids = {row[0] for row in json.loads(previous_path.read_bytes())["books"]}
        public_keys = stable_work_ids(aliases, products, previous_ids)
        documents = bucket_documents(
            aliases, published_at=published_at, normalizer_version=args.normalizer_version,
        )
        if not args.skip_catalog:
            tag_graph_payload = (
                load_tag_graph_payload(args.database)
                if (args.discovery_output or slots_export is not None)
                else None
            )
            tag_slots_payload = slots_export[0] if slots_export is not None else None
            conflicts = 0
            exported_ai_slots = ai_slots_by_title = None
            if slots_export is not None:
                published_keys = {alias["titleKey"] for alias in aliases}
                ai_slots_by_title = dict(sorted(
                    (public_keys.get(key, key), value) for key, value in assignments.items()
                    if public_keys.get(key, key) in published_keys
                ))
                conflicts = reconcile_work_tags(aliases, ai_slots_by_title)
                exported_ai_slots = list(ai_slots_by_title.values())
            if publishing and not any(exported_ai_slots or ()):
                raise RuntimeError("No eligible AI assignments for publication")
            catalog_documents, catalog_manifest, catalog_summary = build_catalog_documents(
                connection,
                aliases,
                published_at=published_at,
                normalizer_version=args.normalizer_version,
                excluded_alias_collisions=collision_count,
                resolve_genre=load_genre_resolver(args.database),
                tag_graph=tag_graph_payload,
                tag_slots=tag_slots_payload,
                ai_slots_by_title=ai_slots_by_title,
            )
            if args.discovery_output:
                discovery = build_discovery(
                    aliases,
                    catalog_documents,
                    catalog_manifest,
                    tag_graph=tag_graph_payload,
                    tag_slots=tag_slots_payload,
                    ai_slots=[
                        entry["primary"] if isinstance(entry, dict) else entry
                        for entry in exported_ai_slots
                    ] if exported_ai_slots is not None else None,
                )
                cover_summary = None
                if connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='general_book_metadata'").fetchone():
                    from general_books import folderling_metadata
                    pending, counts, _ = inventory(connection, folderling_metadata(args.database), discovery["books"])
                    cover_summary = {"pendingWorks": len(pending), **counts}
                synopsis_files = build_discovery_details(connection, discovery, products)
    if args.expected_generation and discovery["generation"] != args.expected_generation:
        raise ValueError("discovery generation changed since review")
    if args.handoff:
        sys.path.insert(0, str(resolved_database.parent.parent / "backend"))
        try:
            from metadata_web_bridge import load_snapshot
            root = Path(__file__).resolve().parents[1]
            previous = json.loads((root / "public/catalog/discovery.v1.json").read_bytes())
            checks = verify_handoff(json.loads(args.handoff.read_bytes()), load_snapshot(root),
                                    previous["books"], discovery["books"])
        finally:
            sys.path.pop(0)
    if args.limit:
        documents = documents[: args.limit]
    summary = {
        "mode": "apply" if args.apply else "dry-run",
        "database": str(args.database),
        "collection": args.collection,
        "documents": len(documents),
        "publishedAt": published_at,
        "normalizerVersion": args.normalizer_version,
        "excludedAliasCollisions": collision_count,
        "aliases": len(aliases),
        "aiOnlyTitles": len({a["titleKey"] for a in aliases if not a["platforms"]}),
        "withheldTitles": len(link_holds),
        "collectionLinkHolds": len(collection_holds),
        "aiExclusions": exclusion_counts,
        "withheldProviderLinks": len(provider_holds),
    }
    if catalog_summary is not None:
        summary["catalog"] = {
            "collection": args.catalog_collection,
            **catalog_summary,
            "conflictingAiGroups": conflicts,
        }
    if args.handoff:
        summary["handoff"] = checks
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        with args.output.open("w", encoding="utf-8") as handle:
            for document in documents:
                handle.write(json.dumps(document, ensure_ascii=False, separators=(",", ":")))
                handle.write("\n")
        summary["output"] = str(args.output)
    if args.catalog_output and catalog_manifest is not None:
        args.catalog_output.parent.mkdir(parents=True, exist_ok=True)
        with args.catalog_output.open("w", encoding="utf-8") as handle:
            for document in [*catalog_documents, catalog_manifest]:
                handle.write(json.dumps(document, ensure_ascii=False, separators=(",", ":")))
                handle.write("\n")
        summary["catalogOutput"] = str(args.catalog_output)
    if args.discovery_output and discovery is not None:
        data = discovery_bytes(discovery)
        args.discovery_output.parent.mkdir(parents=True, exist_ok=True)
        synopsis_dir = args.discovery_output.parent / "synopses"
        if synopsis_files:
            synopsis_dir.mkdir(exist_ok=True)
            for name, content in synopsis_files.items():
                write_atomic(synopsis_dir / name, content)
        write_atomic(args.discovery_output, data)
        if synopsis_dir.is_dir():
            for path in synopsis_dir.iterdir():
                if SYNOPSIS_FILENAME.fullmatch(path.name) and path.name not in synopsis_files:
                    path.unlink()
        summary["discoveryOutput"] = {
            "path": str(args.discovery_output), "generation": discovery["generation"],
            "fileCovers": cover_summary,
            "books": len(discovery["books"]), "genres": len(discovery["genres"]),
            "tags": len(discovery["tags"]), "bytes": len(data),
            "tagGraphVersion": discovery.get("tagGraph", {}).get("version"),
            "tagSlotsVersion": discovery.get("tagSlots", {}).get("version"),
            "aiJudgedBooks": (
                sum(entry is not None for entry in discovery["aiSlots"])
                if "aiSlots" in discovery
                else 0
            ),
            "authors": sum(author is not None for author, _ in discovery.get("details", [])),
            "synopses": sum(shard is not None for _, shard in discovery.get("details", [])),
            "synopsisFiles": len(synopsis_files),
            "synopsisBytes": sum(map(len, synopsis_files.values())),
            "maxSynopsisFileBytes": max(map(len, synopsis_files.values()), default=0),
        }
    if args.apply:
        if not args.project:
            raise RuntimeError("--project is required for --apply")
        created, updated = publish_documents(
            documents,
            project=args.project,
            collection=args.collection,
            allow_create=args.allow_create,
        )
        summary.update({"created": created, "updated": updated})
        if catalog_manifest is not None:
            catalog_created, catalog_reused = publish_catalog_documents(
                catalog_documents,
                catalog_manifest,
                project=args.project,
                collection=args.catalog_collection,
            )
            summary["catalog"].update({
                "created": catalog_created,
                "reused": catalog_reused,
                "manifestUpdated": True,
            })
    if args.shelf_manifest_output and discovery is not None and catalog_manifest is not None:
        shelf_manifest = {
            key: value for key, value in catalog_manifest.items() if key != "documentId"
        }
        shelf_manifest["publishedAt"] = max(
            (platform["lastSuccessAt"] for alias in aliases for platform in alias["platforms"]
             if platform.get("lastSuccessAt")),
            default="1970-01-01T00:00:00+00:00",
        )
        args.shelf_manifest_output.parent.mkdir(parents=True, exist_ok=True)
        write_atomic(args.shelf_manifest_output, discovery_bytes({
            "discoveryGeneration": discovery["generation"],
            "manifest": shelf_manifest,
        }))
        summary["shelfManifestOutput"] = str(args.shelf_manifest_output)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(f"error: {error}", file=sys.stderr)
        raise SystemExit(1)
