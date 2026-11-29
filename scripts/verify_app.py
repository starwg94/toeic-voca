"""End-to-end verification for Toeic_Voca_App assets, dataset, DOM IDs, and HTTP serving."""

from __future__ import annotations

import functools
import http.server
import json
import re
import threading
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def verify_dataset() -> None:
    vocab_json = json.loads((ROOT / "data" / "vocab.json").read_text(encoding="utf-8"))
    vocab_js = (ROOT / "data" / "vocab.js").read_text(encoding="utf-8")
    assert vocab_js.startswith("window.TOEIC_VOCAB_DATA = "), "Invalid vocab.js prefix"

    words = vocab_json["words"]
    ids = [w["id"] for w in words]
    assert len(ids) == len(set(ids)), "Duplicate IDs found"

    by_course = {"core": [], "intermediate": [], "advanced": []}
    for w in words:
        assert w["word"].strip(), f"Empty word in {w}"
        assert w["meaning"].strip(), f"Empty meaning in {w}"
        assert w["word"] not in ("730", "813", "819", "824", "827", "828", "830", "901", "902", "903", "907")
        by_course[w["course"]].append(w)

    for cname, items in by_course.items():
        days = sorted({w["day"] for w in items})
        assert days == list(range(1, 31)), f"{cname} missing days: {days}"

    # Verify specific typo/alignment fixes
    core_words = {w["word"]: w for w in by_course["core"]}
    for expected in ("legislation", "equipment", "courteous", "symptom", "distribution", "refreshments", "make", "progress", "congratulate"):
        assert expected in core_words, f"Missing expected core word: {expected}"
    assert "다과" in core_words["refreshments"]["meaning"]
    assert "축하하다" in core_words["congratulate"]["meaning"]
    assert "진행" in core_words["progress"]["meaning"]
    assert core_words["encompass"]["pronHint"] == "인컴퍼스"

    inter_words = {(w["day"], w["word"]): w for w in by_course["intermediate"]}
    assert inter_words[(17, "barrier")]["part"] == "RC"
    assert (4, "keypad") in inter_words
    assert (7, "pattern") in inter_words

    adv_words = {w["word"]: w for w in by_course["advanced"]}
    assert "loyalty" in adv_words
    assert "commuter" in adv_words
    assert "ankle sprain" in adv_words

    print(
        f"[PASS] Dataset verified: total={len(words)} "
        f"(core={len(by_course['core'])}, intermediate={len(by_course['intermediate'])}, advanced={len(by_course['advanced'])})"
    )


def verify_dom_ids_and_manifest() -> None:
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    app_js = (ROOT / "app.js").read_text(encoding="utf-8")

    html_ids = set(re.findall(r'id="([^"]+)"', html + "\n" + app_js))
    referenced_ids = set(re.findall(r'getElementById\("([^"]+)"\)', app_js))
    missing = referenced_ids - html_ids
    assert not missing, f"app.js references missing DOM IDs: {missing}"

    manifest = json.loads((ROOT / "manifest.webmanifest").read_text(encoding="utf-8"))
    for icon in manifest["icons"]:
        p = ROOT / icon["src"].lstrip("./")
        assert p.exists(), f"Missing icon: {p}"
        if p.suffix == ".png":
            assert p.read_bytes()[:8] == b"\x89PNG\r\n\x1a\n", f"Invalid PNG header: {p}"

    print(f"[PASS] DOM IDs ({len(referenced_ids)} checked) & manifest icons verified")


def verify_http_serving() -> None:
    sw_text = (ROOT / "sw.js").read_text(encoding="utf-8")
    assets = re.findall(r'"(\./[^"]*)"', sw_text)
    assert assets, "No assets found in sw.js"

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        for asset in assets:
            rel = asset[1:]  # "/index.html" or "/"
            url = f"http://127.0.0.1:{port}{rel}"
            with urllib.request.urlopen(url, timeout=5) as resp:
                assert resp.status == 200, f"HTTP {resp.status} for {url}"
                body = resp.read()
                assert len(body) > 0, f"Empty body for {url}"
        print(f"[PASS] HTTP server verified all {len(assets)} PWA assets (status 200)")
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    verify_dataset()
    verify_dom_ids_and_manifest()
    verify_http_serving()
