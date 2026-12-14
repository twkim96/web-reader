"""Publisher input for confirmed bookstore editions. Never export EPUB fields."""
from __future__ import annotations

import json
import re
import sqlite3
import sys
from collections import defaultdict
from pathlib import Path

PRODUCTS = Path(__file__).with_name("general_book_products.json")
PRODUCT_URL = re.compile(r"https://www\.(?:aladin\.co\.kr/shop/wproduct\.aspx\?ItemId=|yes24\.com/product/goods/)\d+")
COVER_URL = re.compile(r"https://image\.(?:aladin\.co\.kr|yes24\.com)/[^\s?#]+")


def folderling_metadata(database: Path):
    sys.path.insert(0, str(database.resolve().parent.parent / "backend"))
    try:
        import general_book_metadata as general
    finally:
        sys.path.pop(0)
    return general


def current_editions(conn: sqlite3.Connection, database: Path, version: str):
    if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='general_book_metadata'").fetchone():
        return
    general = folderling_metadata(database)
    if general.NORMALIZER_VERSION != version:
        raise ValueError("general book normalizer version mismatch")
    for row in conn.execute("""
        SELECT g.*, a.core_title FROM general_book_metadata g JOIN file_analysis a USING(file_id)
        WHERE g.status='complete' AND a.normalizer_version=? ORDER BY a.core_title
    """, (version,)):
        file = general._file(conn, row["file_id"])
        if not file or not general._eligible(file) or not general._current_attempt(file, row):
            continue
        metadata = json.loads(row["metadata_json"])
        url = metadata.get("url") or ""
        if PRODUCT_URL.fullmatch(url) and re.fullmatch(r"97[89][0-9]{10}", metadata.get("isbn") or ""):
            yield row["core_title"], url, metadata["isbn"], row["attempted_at"]


def select_products(editions, existing, products):
    by_key = defaultdict(dict)
    for key, url, isbn, timestamp in editions:
        if key in existing:
            continue
        by_key[key][url, isbn] = timestamp
    result = {}
    for key, choices in by_key.items():
        if len(choices) != 1:
            continue
        (url, isbn), timestamp = next(iter(choices.items()))
        product = products.get(url)
        if not product or product["isbn"] != isbn:
            continue
        cover = product.get("cover_url")
        if cover and not COVER_URL.fullmatch(cover):
            raise ValueError("invalid bookstore cover URL")
        result[key] = {
            "platform": "general", "label": "일반도서", "title": product["title"],
            "url": url, "coverUrl": cover, "lastSuccessAt": timestamp,
            "downloadCount": None, "interestCount": None, "viewCount": None,
            "recommendCount": None, "rating": None, "ratingCount": None,
        }
    return result


def refresh_products(editions, existing):
    """Fetch public product data only from already confirmed bookstore links."""
    from general_book_sources import _detail, _fetch_text
    products = {}
    for key, url, isbn, _ in editions:
        if key in existing or url in products:
            continue
        source = "aladin" if url.startswith("https://www.aladin.co.kr/") else "yes24"
        item = _detail(source, url, _fetch_text(url))
        if item["isbn"] != isbn:
            raise ValueError("bookstore ISBN mismatch")
        products[url] = {field: item[field] for field in ("isbn", "title", "author", "cover_url", "description")}
    return products
