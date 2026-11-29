"""Build TOEIC vocabulary dataset (data/vocab.js & data/vocab.json) and PNG PWA icons."""

from __future__ import annotations

import csv
import json
import re
import struct
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_RAW_DIR = Path(
    r"C:\Users\user\.gemini\antigravity\brain\2d941f39-f48a-468e-adff-048ffa27f014\scratch"
)

PRON_HINTS: dict[tuple[int, str], str] = {
    (9, "impede"): "임피드",
    (9, "adversity"): "애드벌써티",
    (11, "envision"): "인비젼",
    (11, "complicate"): "컴플러케이트",
    (11, "superior"): "서피어리어",
    (12, "prevent"): "프리벤트",
    (13, "commentary"): "카먼테리",
    (14, "diverse"): "디벌스",
    (16, "encompass"): "인컴퍼스",
    (20, "adequate"): "에디쿼트",
    (22, "convene"): "컨빈",
    (23, "arise"): "어라이즈",
    (24, "competent"): "캄퍼턴트",
    (27, "solely"): "소울리",
    (29, "vary"): "베어리",
    (30, "physician"): "피지션",
}

WORD_FIXES: dict[str, str] = {
    "lagislation": "legislation",
    "epuipment": "equipment",
    "curteous": "courteous",
    "symtom": "symptom",
    "distributuion": "distribution",
    "corporatiion": "corporation",
    "conviniently": "conveniently",
    "giva a call": "give a call",
    "delivry option": "delivery option",
    "accomodation": "accommodation",
    "low-imcome resident": "low-income resident",
    "bue supposed to do": "be supposed to do",
    "city offical": "city official",
    "hazrdous": "hazardous",
    "take precuations": "take precautions",
    "recycleable": "recyclable",
    "injectoin": "injection",
    "row the boad": "row the boat",
    "lastest work": "latest work",
    "fuel comsumption": "fuel consumption",
    "indentically": "identically",
    "coccupy": "occupy",
    "correalation": "correlation",
    "acall out": "call out",
    "abondonment": "abandonment",
    "a gread deal of": "a great deal of",
    "job along the street": "jog along the street",
    "sommuter": "commuter",
    "anklke sprain": "ankle sprain",
    "tighly": "tightly",
}

MEANING_FIXES: dict[str, str] = {
    "이글다, 지휘하다 / (어떤 결과에)이르다": "이끌다, 지휘하다 / (어떤 결과에)이르다",
    "금료명부": "급료명부",
    "(문딜러) 닦다, 훔쳐내다": "(문질러) 닦다, 훔쳐내다",
    "흝어보다, 둘러보다": "훑어보다, 둘러보다",
    "복돋아주다": "북돋아주다",
    "(깎아)다듬다, 없애다; 삭감하다": "(깎아)다듬다, 없애다; 삭감하다",
    "(깍아)다듬다, 없애다; 삭감하다": "(깎아)다듬다, 없애다; 삭감하다",
    "우천 교환권, 후일 구매구너": "우천 교환권, 후일 구매권",
    "B를 A의 공으로 믿가": "B를 A의 공으로 믿다",
    "애쓰다, 분두하다": "애쓰다, 분투하다",
    "에정보다 일찍": "예정보다 일찍",
    "다른 장소에서는, 다른 겨 ㅇ우에": "다른 장소에서는, 다른 경우에",
    "나표현하다": "표현하다",
    "정육정": "정육점",
    "쇼핑 카드": "쇼핑 카트",
    "소형 키포드": "소형 키보드",
    "벽지": "벽",  # handled carefully below only for wall
}


def parse_day(raw: str) -> int | None:
    m = re.search(r"day\s*(\d+)", raw.strip(), re.IGNORECASE)
    return int(m.group(1)) if m else None


def clean_word(word: str) -> str:
    w = re.sub(r"\s+", " ", word.strip())
    return WORD_FIXES.get(w, w)


def clean_meaning(meaning: str, word: str = "") -> str:
    m = meaning.strip()
    if m.startswith("'("):
        m = m[1:]
    m = m.replace("\r\n", "\n")
    m = re.sub(r"[ \t]+\n", "\n", m)
    for bad, good in MEANING_FIXES.items():
        if bad == "벽지" and word != "wall":
            continue
        m = m.replace(bad, good)
    m = m.replace("abondonment", "abandonment")
    m = m.replace("고통을 덜어주다", "고통을 덜어주다")
    return m.strip()


def clean_note(note: str) -> str:
    n = note.strip()
    if n.startswith("'("):
        n = n[1:]
    return re.sub(r"\s+", " ", n)


def normalize_part(part: str) -> str:
    p = re.sub(r"\s+", " ", part.strip())
    if p.lower().startswith("part 5"):
        return "Part 5,6"
    if p.lower().startswith("part 7"):
        return "Part 7"
    if p.upper() in ("LC", "RC"):
        return p.upper()
    return p


def build_core(raw_dir: Path) -> list[dict]:
    items: list[dict] = []
    with (raw_dir / "raw_core.csv").open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.reader(f)
        header = next(reader)
        assert header[0] == "Day"
        day_counter: dict[int, int] = {}
        for row in reader:
            if not any(cell.strip() for cell in row):
                continue
            day = parse_day(row[0])
            word = clean_word(row[1])
            if not day or not word:
                continue
            meaning_count = int(row[2].strip()) if row[2].strip().isdigit() else 1
            meaning = clean_meaning(row[5], word)
            notes = [clean_note(c) for c in row[7:] if c.strip()]
            confusable = " / ".join(notes)
            pron = PRON_HINTS.get((day, word.lower()), "")
            day_counter[day] = day_counter.get(day, 0) + 1
            items.append(
                {
                    "id": f"core-d{day:02d}-{day_counter[day]:03d}",
                    "course": "core",
                    "day": day,
                    "part": "Core",
                    "word": word,
                    "meaning": meaning,
                    "meaningCount": meaning_count,
                    "confusable": confusable,
                    "pronHint": pron,
                }
            )
    return items


def build_inter(raw_dir: Path) -> list[dict]:
    notes_map: dict[tuple[int, str], tuple[str, int]] = {}
    with (raw_dir / "raw_inter_notes.csv").open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.reader(f)
        next(reader)
        cur_day = 0
        for row in reader:
            if not any(cell.strip() for cell in row):
                continue
            d = parse_day(row[0])
            if d:
                cur_day = d
            word = clean_word(row[2])
            if not cur_day or not word:
                continue
            mc = int(row[4].strip()) if len(row) > 4 and row[4].strip().isdigit() else 1
            conf = clean_note(row[7]) if len(row) > 7 and row[7].strip() else ""
            notes_map[(cur_day, word.lower())] = (conf, mc)

    items: list[dict] = []
    with (raw_dir / "raw_inter.csv").open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.reader(f)
        next(reader)
        cur_day = 0
        cur_part = "LC"
        seen_parts_for_day: list[str] = []
        day_counter: dict[int, int] = {}
        for row in reader:
            if not any(cell.strip() for cell in row):
                continue
            d = parse_day(row[0])
            if d and d != cur_day:
                cur_day = d
                seen_parts_for_day = []
            if len(row) > 1 and row[1].strip():
                part = normalize_part(row[1])
                # Day 17 had 'LC' written twice instead of 'LC' then 'RC'
                if part == "LC" and "LC" in seen_parts_for_day and "RC" not in seen_parts_for_day:
                    part = "RC"
                cur_part = part
                if part not in seen_parts_for_day:
                    seen_parts_for_day.append(part)
            word = clean_word(row[2])
            if not cur_day or not word:
                continue
            meaning = clean_meaning(row[7], word)
            conf, mc = notes_map.get((cur_day, word.lower()), ("", 1))
            day_counter[cur_day] = day_counter.get(cur_day, 0) + 1
            items.append(
                {
                    "id": f"inter-d{cur_day:02d}-{day_counter[cur_day]:03d}",
                    "course": "intermediate",
                    "day": cur_day,
                    "part": cur_part,
                    "word": word,
                    "meaning": meaning,
                    "meaningCount": mc,
                    "confusable": conf,
                    "pronHint": "",
                }
            )
    return items


def build_adv(raw_dir: Path) -> list[dict]:
    notes_map: dict[tuple[int, str], str] = {}
    with (raw_dir / "raw_adv_notes.csv").open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.reader(f)
        next(reader)
        cur_day = 0
        for row in reader:
            if not any(cell.strip() for cell in row):
                continue
            d = parse_day(row[0])
            if d:
                cur_day = d
            word = clean_word(row[2])
            if not cur_day or not word:
                continue
            conf = clean_note(row[7]) if len(row) > 7 and row[7].strip() else ""
            if conf:
                notes_map[(cur_day, word.lower())] = conf

    items: list[dict] = []
    with (raw_dir / "raw_adv.csv").open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.reader(f)
        next(reader)
        cur_day = 0
        cur_part = "LC"
        day_counter: dict[int, int] = {}
        for row in reader:
            if not any(cell.strip() for cell in row):
                continue
            d = parse_day(row[0])
            if d:
                cur_day = d
            if len(row) > 1 and row[1].strip():
                cur_part = normalize_part(row[1])
            word = clean_word(row[2])
            if not cur_day or not word:
                continue
            meaning = clean_meaning(row[8], word)
            conf = notes_map.get((cur_day, word.lower()), "")
            day_counter[cur_day] = day_counter.get(cur_day, 0) + 1
            items.append(
                {
                    "id": f"adv-d{cur_day:02d}-{day_counter[cur_day]:03d}",
                    "course": "advanced",
                    "day": cur_day,
                    "part": cur_part,
                    "word": word,
                    "meaning": meaning,
                    "meaningCount": 1,
                    "confusable": conf,
                    "pronHint": "",
                }
            )
    return items


def make_png(size: int, out_path: Path) -> None:
    """Create a crisp gradient rounded-square PNG icon with pure Python stdlib."""
    width = height = size
    radius = size * 0.22
    rows = bytearray()

    for y in range(height):
        rows.append(0)  # PNG filter type 0
        for x in range(width):
            # Rounded corner alpha
            dx = max(radius - x, 0, x - (width - 1 - radius))
            dy = max(radius - y, 0, y - (height - 1 - radius))
            dist = (dx * dx + dy * dy) ** 0.5
            if dist > radius:
                rows.extend((0, 0, 0, 0))
                continue

            t = (x + y) / (2 * size)
            r = int(37 + (79 - 37) * t)
            g = int(99 + (70 - 99) * t)
            b = int(235 + (229 - 235) * t)

            # Inner white card shape
            pad_x = size * 0.22
            pad_y = size * 0.24
            if pad_x <= x <= size - pad_x and pad_y <= y <= size - pad_y:
                # Draw stylized "T" & "V" bars inside card
                nx = (x - pad_x) / (size - 2 * pad_x)
                ny = (y - pad_y) / (size - 2 * pad_y)
                is_letter = (
                    (0.18 <= ny <= 0.30 and 0.18 <= nx <= 0.82)
                    or (0.30 <= ny <= 0.62 and 0.43 <= nx <= 0.57)
                    or (0.72 <= ny <= 0.84 and 0.24 <= nx <= 0.76)
                )
                if is_letter:
                    rows.extend((30, 58, 138, 255))
                else:
                    rows.extend((255, 255, 255, 255))
            else:
                rows.extend((r, g, b, 255))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(rows), level=9)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")
    out_path.write_bytes(png)


def main() -> None:
    raw_dir = DEFAULT_RAW_DIR
    core = build_core(raw_dir)
    inter = build_inter(raw_dir)
    adv = build_adv(raw_dir)

    all_words = core + inter + adv
    payload = {
        "courses": [
            {"id": "core", "name": "기본 핵심", "subtitle": "토익 필수 어휘 · Day 1~30"},
            {"id": "intermediate", "name": "실전 LC · RC", "subtitle": "파트별 빈출 표현 · Day 1~30"},
            {"id": "advanced", "name": "고득점 800+ · 900+", "subtitle": "Part 5,6 · Part 7 · LC 고난도"},
        ],
        "words": all_words,
    }

    data_dir = ROOT / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    (data_dir / "vocab.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    (data_dir / "vocab.js").write_text(
        "window.TOEIC_VOCAB_DATA = "
        + json.dumps(payload, ensure_ascii=False)
        + ";\n",
        encoding="utf-8",
    )

    icons_dir = ROOT / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)
    make_png(192, icons_dir / "icon-192.png")
    make_png(512, icons_dir / "icon-512.png")

    # Sanity checks
    for cid in ("core", "intermediate", "advanced"):
        subset = [w for w in all_words if w["course"] == cid]
        days = sorted({w["day"] for w in subset})
        assert days == list(range(1, 31)), f"{cid} missing days: {days}"
        for w in subset:
            assert w["word"] and w["meaning"], f"Empty field in {w}"
    print(
        f"Built dataset: core={len(core)}, intermediate={len(inter)}, advanced={len(adv)}, total={len(all_words)}"
    )


if __name__ == "__main__":
    main()
