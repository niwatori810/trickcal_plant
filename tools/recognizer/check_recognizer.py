"""スクショ読み取り（格子・素材・所持数）の自動テスト。

使い方:
    uv run --no-project --with pillow python tools/recognizer/check_recognizer.py

Pillow でスクショを raw RGBA に変換し、Node（tools/site/recognizer.js）で
格子検出・アイコン照合・所持数読み取りを実行して期待値と比べる。
"""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent.parent
IMAGES = ROOT / "docs" / "images"
TEMPLATES = ROOT / "docs" / "recognizer" / "templates.json"


def load_pack() -> dict:
    if not TEMPLATES.exists():
        raise SystemExit(
            "templates.json がありません。"
            "先に build_templates.py を実行してください。"
        )
    return json.loads(TEMPLATES.read_text(encoding="utf-8"))


def template_bytes(pack: dict, out: Path) -> list[dict]:
    size = int(pack["size"])
    meta = []
    chunks = []
    offset = 0
    for entry in pack["templates"]:
        encoded = entry["data"].split(",", 1)[1]
        image = Image.open(io.BytesIO(base64.b64decode(encoded))).convert("RGBA")
        if image.size != (size, size):
            image = image.resize((size, size), Image.LANCZOS)
        raw = image.tobytes()
        meta.append(
            {
                "id": entry.get("id"),
                "name": entry.get("name"),
                "level": entry.get("level"),
                "ignored": bool(entry.get("ignored")),
                "fallback": bool(entry.get("fallback")),
                "offset": offset,
                "size": size,
            }
        )
        chunks.append(raw)
        offset += len(raw)
    (out / "templates.rgba").write_bytes(b"".join(chunks))
    (out / "templates-meta.json").write_text(
        json.dumps(meta, ensure_ascii=False), encoding="utf-8"
    )
    return meta


def icon_bytes(pack: dict, out: Path) -> list[dict]:
    """icons（白背景 96x96）を raw RGBA にして Node 側で特徴を作れるようにする。"""
    entries = pack.get("icons") or []
    if not entries:
        (out / "icons-meta.json").write_text("[]", encoding="utf-8")
        (out / "icons.rgba").write_bytes(b"")
        return []

    meta = []
    chunks = []
    offset = 0
    for entry in entries:
        encoded = entry["data"].split(",", 1)[1]
        image = Image.open(io.BytesIO(base64.b64decode(encoded))).convert("RGBA")
        raw = image.tobytes()
        meta.append(
            {
                "id": entry.get("id"),
                "name": entry.get("name"),
                "level": entry.get("level"),
                "ignored": bool(entry.get("ignored")),
                "size": image.size[0],
                "width": image.size[0],
                "height": image.size[1],
                "offset": offset,
            }
        )
        chunks.append(raw)
        offset += len(raw)
    (out / "icons.rgba").write_bytes(b"".join(chunks))
    (out / "icons-meta.json").write_text(
        json.dumps(meta, ensure_ascii=False), encoding="utf-8"
    )
    return meta


def build_cases(module, out: Path) -> list[dict]:
    cases = []
    for filename, tops in module.ROW_TOPS.items():
        image = Image.open(IMAGES / filename)
        width, height = image.size
        rgba = image.convert("RGBA")
        (out / f"{filename}.rgba").write_bytes(rgba.tobytes())

        rows = [top for top in tops if top + module.SOURCE_SIZE <= height]
        if not rows:
            continue

        expected_items = {}
        for name, source in {**module.SOURCES, **module.EXTRA_SOURCES}.items():
            if source[0] == "icon":
                continue
            file, row, col = source
            if file != filename or row >= len(rows):
                continue
            expected_items[f"{row}:{col}"] = name

        expected_counts = {}
        for row, labels in enumerate(module.COUNT_SAMPLES.get(filename, [])):
            if row >= len(rows):
                continue
            for col, label in enumerate(labels):
                expected_counts[f"{row}:{col}"] = int(label.replace(",", ""))

        cases.append(
            {
                "file": filename,
                "width": width,
                "height": height,
                "cols": 5,
                "rows": len(rows),
                "x": module.SLOT_X0,
                "y": rows[0],
                "pitchX": module.SLOT_PITCH_X,
                "pitchY": module.SLOT_PITCH_Y,
                "items": expected_items,
                "counts": expected_counts,
            }
        )
    (out / "cases.json").write_text(
        json.dumps(cases, ensure_ascii=False), encoding="utf-8"
    )
    return cases


def main() -> int:
    sys.path.insert(0, str(HERE))
    import build_templates  # noqa: PLC0415  (Pillow が必要なため遅延 import)

    pack = load_pack()
    node = shutil.which("node")
    if not node:
        print("エラー: node が見つかりません", file=sys.stderr)
        return 1

    keep = os.environ.get("TRICKCAL_CHECK_DIR")

    tmp_ctx = (
        contextlib.nullcontext(keep)
        if keep
        else tempfile.TemporaryDirectory(prefix="trickcal-check-")
    )
    with tmp_ctx as tmp:
        out = Path(tmp)
        out.mkdir(parents=True, exist_ok=True)
        template_bytes(pack, out)
        icons = icon_bytes(pack, out)
        cases = build_cases(build_templates, out)
        (out / "counts.json").write_text(
            json.dumps(pack.get("counts"), ensure_ascii=False), encoding="utf-8"
        )
        print(f"{len(cases)}枚のスクショで検証します（アイコン{len(icons)}件）")
        result = subprocess.run(
            [node, str(HERE / "check_recognizer.mjs"), str(out)],
            check=False,
        )
        return result.returncode


if __name__ == "__main__":
    sys.exit(main())
