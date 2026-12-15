"""Stage changed platform covers privately and register only verified CDN images."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from urllib.parse import urlsplit

from file_covers import ROOT, compare_image, convert, digest, fetch

INDEX = ROOT / "src/lib/serialCoverKeys.json"
CDN = "https://ik.imagekit.io/ssxejok8r/web-reader-serial/"
HOSTS = {"comicthumb-phinf.pstatic.net", "dn-img-page.kakao.com", "novelpia.com", "images.novelpia.com"}


def pending(books, registered):
    urls = {}
    for row in books:
        source = row[2]
        if not source or not any(p[0] in ("series", "kakao", "novelpia") for p in row[3]):
            continue
        parsed = urlsplit(source)
        if parsed.scheme != "https" or parsed.netloc not in HOSTS:
            raise ValueError("unsupported platform cover host")
        key = digest(source.encode())
        if key[:12] not in registered:
            urls[key] = source
    if len({k[:12] for k in urls}) != len(urls):
        raise ValueError("ambiguous mirror prefix")
    return urls


def process(action, discovery, directory):
    initial = INDEX.read_bytes()
    existing = set(json.loads(initial))
    urls = pending(discovery["books"], existing)
    print("pending platform images", len(urls))
    if action == "check":
        return
    if not urls:
        raise ValueError("empty batch")
    upload = directory / "upload"
    plan = directory / "plan.json"

    def stage(key):
        data = convert(fetch(urls[key]))
        (upload / (key + ".webp")).write_bytes(data)
        return key, digest(data)

    def verify(key):
        data = (upload / (key + ".webp")).read_bytes()
        if digest(data) != batch["images"][key]:
            raise ValueError("staged image changed")
        compare_image(data, fetch(CDN + key + ".webp"))

    if action == "prepare":
        upload.mkdir(parents=True)
        with ThreadPoolExecutor(5) as pool:
            images = dict(pool.map(stage, urls))
        plan.write_text(json.dumps(dict(generation=discovery["generation"], images=images)))
        return
    batch = json.loads(plan.read_bytes())
    if batch["generation"] != discovery["generation"] or batch["images"].keys() != urls.keys():
        raise ValueError("stale mirror plan")
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(verify, urls))
    if INDEX.read_bytes() != initial:
        raise ValueError("concurrent mirror update")
    target = directory / INDEX.name
    staging = target.with_suffix(".tmp")
    staging.write_text(json.dumps(sorted(existing | {k[:12] for k in urls}), indent=2) + "\n")
    staging.replace(target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["check", "prepare", "verify"])
    parser.add_argument("discovery", type=Path)
    parser.add_argument("batch", nargs="?", default="pending")
    args = parser.parse_args()
    if not args.batch.replace("-", "").isalnum():
        parser.error("invalid batch name")
    process(args.action, json.loads(args.discovery.read_bytes()), ROOT / ".superloopy/serial-covers" / args.batch)
