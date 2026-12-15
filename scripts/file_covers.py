"""Publish only reviewed covers for existing public discovery IDs."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sqlite3
import sys
import tempfile
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "src/lib/fileBookCovers.json"
CDN = "https://ik.imagekit.io/ssxejok8r/web-reader-general/"
HOSTS = {"kakao": {"dn-img-page.kakao.com"}, "series": {"comicthumb-phinf.pstatic.net"},
         "novelpia": {"image.novelpia.com", "images.novelpia.com"}, "ridi": {"img.ridicdn.net"}}
LIMIT = 12 * 1024 * 1024


def digest(data):
    return sha256(data).hexdigest()


def reviewed_pin(approvals, identity, title, source, reference_title, product, image):
    # External review can waive title equality only for this precise edition.
    record = approvals.get(identity)
    if not record:
        return None
    pin = record.get("sha256", "")
    expected = dict(title=title, source=source, referenceTitle=reference_title,
                    product=product, image=image, sha256=pin)
    return pin if record == expected and re.fullmatch("[a-f0-9]{64}", pin) else None


def candidates(conn, gm, books, covered, approvals=None):
    approvals = approvals or {}
    public = {row[0]: row for row in books}
    owners = defaultdict(set)
    for row in books:
        for _, url in row[3]:
            owners[url].add(row[0])
    groups = defaultdict(list)
    stats = Counter()
    for row in conn.execute("""SELECT g.*, a.core_title FROM general_book_metadata g
            JOIN file_analysis a USING(file_id) JOIN files f USING(file_id)
            WHERE g.status='complete' AND f.active=1 AND a.normalizer_version=?""",
            (gm.NORMALIZER_VERSION,)):
        meta = json.loads(row["metadata_json"])
        review = meta.get("ai_review") or {}
        url = meta.get("cover_url")
        key = row["core_title"]
        ai_reviewed = review.get("version") == "general-book-ai-v1"
        if not key or not url or not (ai_reviewed or approvals):
            continue
        book = public.get(key) or public.get("ai-" + digest(key.encode()))
        if not book:
            if ai_reviewed:
                stats["unmatchedFiles"] += 1
            continue
        identity, title, existing, links = book[:4]
        if existing or identity in covered or (not ai_reviewed and identity not in approvals):
            continue
        file = gm._file(conn, row["file_id"])
        scoped = review.get("scope") == "local_file_cover"
        if not file or not gm._current_attempt(file, row) or not (scoped or gm._eligible(file)):
            stats["staleOrIneligible"] += 1
            continue
        hint = pin = None
        if not ai_reviewed:
            if review or not url.startswith("/api/general-books/"):
                continue
            pin = reviewed_pin(approvals, identity, title, "epub", meta.get("title"), None, None)
            if not pin:
                continue
        elif review.get("cover") == "representative":
            ref = review.get("cover_reference") or review.get("reference") or {}
            source = ref.get("source")
            parsed = urlsplit(url)
            pin = ref.get("cover_sha256")
            approved = reviewed_pin(approvals, identity, title, source, ref.get("title"), ref.get("url"), url)
            if (parsed.scheme != "https" or parsed.netloc not in HOSTS.get(source, ())
                    or ref.get("cover_url") != url or not ref.get("url")
                    or owners[ref["url"]] - {identity}
                    or (identity in approvals and not approved)
                    or (approved and pin and pin != approved)
                    or (not approved and not gm.titles_match(title, ref.get("title", "")))
                    or (scoped and not pin)):
                stats["reviewNeeded"] += 1
                continue
            pin = pin or approved
            if (scoped or approved) and not links and source in ("kakao", "series", "novelpia"):
                hint = source
        elif review.get("cover") != "internal" or not url.startswith("/api/general-books/"):
            continue
        order = (file["part_num"], file["volume_num"])
        groups[identity].append((order, row["file_id"], url, pin, hint))
    return groups, stats


def fetch(url):
    import requests
    with requests.get(url, stream=True, timeout=20, allow_redirects=False) as response:
        if (response.status_code == 302 and url.startswith("https://novelpia.com/")
                and response.headers.get("Location", "").startswith("https://image.novelpia.com/")):
            return fetch(response.headers["Location"])
        if response.status_code != 200:
            raise ValueError(response.status_code)
        data = response.raw.read(LIMIT + 1, decode_content=True)
        if len(data) > LIMIT:
            raise ValueError("oversized cover")
        return data


def convert(data):
    from PIL import Image, ImageOps
    with Image.open(BytesIO(data)) as source:
        if source.width * source.height > 30000000 or min(source.size) < 60:
            raise ValueError("invalid dimensions")
        image = ImageOps.exif_transpose(source).convert("RGB")
        image.thumbnail((480, 800), Image.Resampling.LANCZOS)
        image.info.clear()
        buf = BytesIO()
        image.save(buf, "WEBP", quality=81)
        return buf.getvalue()


def prepare(groups, local, directory, stats, choices, selection=None):
    def render(entry):
        part, file_id, url, pin, hint = entry
        raw = local(file_id) if url.startswith("/") else fetch(url)
        if pin and digest(raw) != pin:
            raise ValueError("changed reference")
        encoded = convert(raw)
        return digest(encoded), hint, encoded, raw

    def choose(item):
        identity, entries = item
        orders = sorted({row[0] for row in entries},
                        key=lambda pair: tuple(n if n is not None else float("inf") for n in pair))
        for rank, order in enumerate(orders):
            selected = [row for row in entries if row[0] == order]
            pinned = [row for row in selected if row[3]]
            options = []
            for row in pinned or selected:
                try:
                    options.append(render(row))
                except Exception as error:
                    if not pinned and row[2].startswith("/") and isinstance(error, (KeyError, OSError, ValueError)):
                        continue
                    return identity, type(error).__name__, [], None
            if options:
                break
        else:
            return identity, "unreadable", [], None
        preferred = choices.get(identity)
        if preferred:
            options = [r for r in options if r[0] == preferred]
            if not options:
                return identity, "invalidChoice", [], None
        return identity, "conflict" if len({r[:2] for r in options}) > 1 else "", options, (rank, order)

    plan = {}
    with ThreadPoolExecutor(6) as pool:
        for identity, error, options, chosen in pool.map(choose, groups.items()):
            if error:
                stats[error] += 1
            else:
                rank, (part, volume) = chosen
                if rank:
                    stats["fallback"] += 1
                if selection is not None:
                    selection[identity] = dict(part=part, volume=volume, fallback=bool(rank))
            for name, hint, encoded, raw in options:
                (directory / "original" / digest(raw)).write_bytes(raw)
                if error:
                    target = directory / "conflicts" / digest(identity.encode())
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target = directory / "upload"
                    plan[identity] = [name, hint]
                (target / (name + ".webp")).write_bytes(encoded)
    return plan


def inventory(conn, gm, books, approvals=None):
    existing = json.loads(INDEX.read_bytes())
    covered = set(existing) | set(json.loads((ROOT / "src/lib/generalBookCovers.json").read_bytes()))
    groups, stats = candidates(conn, gm, books, covered, approvals)
    return groups, stats, existing


def snapshot(folderling, approvals=None):
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(folderling.resolve() / "backend"))
    import general_book_metadata as gm
    from project_paths import HOUSE_DIR, STATE_DB
    books = json.loads((ROOT / "public/catalog/discovery.v1.json").read_bytes())["books"]
    with closing(sqlite3.connect(STATE_DB.as_uri() + "?mode=ro", uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA query_only=ON")
        conn.execute("BEGIN")
        groups, stats, existing = inventory(conn, gm, books, approvals)
    return groups, stats, lambda fid: gm.cover(STATE_DB, HOUSE_DIR, fid)[0], existing


def verify(name, path):
    data = path.read_bytes()
    if digest(data) != name:
        raise ValueError("local hash mismatch")
    compare_image(data, fetch(CDN + name + ".webp"))


def compare_image(data, remote):
    from PIL import Image, ImageChops, ImageStat
    with Image.open(BytesIO(data)) as a, Image.open(BytesIO(remote)) as b:
        if a.size != b.size or max(ImageStat.Stat(
                ImageChops.difference(a.convert("RGB"), b.convert("RGB"))).mean) > 10:
            raise ValueError("CDN content mismatch")


def publish(directory, groups, local, existing, choices):
    plan = json.loads((directory / "plan.json").read_bytes())
    if not plan or not plan.keys() <= groups.keys():
        raise ValueError("empty or stale batch")
    with tempfile.TemporaryDirectory(dir=directory) as temp:
        root = Path(temp)
        for name in ("original", "upload"):
            (root / name).mkdir()
        if prepare({k: groups[k] for k in plan}, local, root, Counter(), choices) != plan:
            raise ValueError("review or source changed, regenerate batch")
    names = {entry[0] for entry in plan.values()}
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda name: verify(name, directory / "upload" / (name + ".webp")), names))
    if json.loads(INDEX.read_bytes()) != existing:
        raise ValueError("concurrent manifest update")
    staging = INDEX.with_suffix(".tmp")
    staging.write_text(json.dumps({**existing, **plan}, sort_keys=True, ensure_ascii=False, indent=2) + "\n")
    staging.replace(INDEX)
    print("verified images", len(names), "added works", len(plan))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["check", "prepare", "publish"])
    parser.add_argument("batch", nargs="?", default="pending")
    parser.add_argument("--folderling", type=Path, default=ROOT.parent / "GitHub/python/test/file_check")
    parser.add_argument("--choices", type=Path)
    parser.add_argument("--reviewed", type=Path, help="Local, individually approved cover evidence JSON")
    args = parser.parse_args()
    choices = json.loads(args.choices.read_bytes()) if args.choices else {}
    if not args.batch.replace("-", "").isalnum():
        parser.error("invalid batch name")
    directory = ROOT / ".superloopy/file-covers" / args.batch
    approvals = json.loads(args.reviewed.read_bytes()) if args.reviewed else {}
    groups, stats, local, existing = snapshot(args.folderling, approvals)
    print("pending works", len(groups), "files", sum(map(len, groups.values())), dict(stats), flush=True)
    if args.action == "check":
        return
    if args.action == "prepare":
        directory.mkdir(parents=True)
        for name in ("original", "upload"):
            (directory / name).mkdir()
        selection = {}
        plan = prepare(groups, local, directory, stats, choices, selection)
        (directory / "selection.json").write_text(json.dumps(selection, ensure_ascii=False, indent=2))
        (directory / "plan.json").write_text(json.dumps(plan, ensure_ascii=False, indent=2))
        print("ready", len(plan), "images", len(set(v[0] for v in plan.values())), dict(stats))
        return
    publish(directory, groups, local, existing, choices)


if __name__ == "__main__":
    main()
