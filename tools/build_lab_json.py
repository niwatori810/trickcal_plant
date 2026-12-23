"""トリッカルの生産ラボ レベルアップ必要素材をJSONにまとめる。

docs/素材テーブル.json の id → name から素材名を解決する。

使い方:
    uv run --no-project python tools/build_lab_json.py
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MATERIAL_JSON = ROOT / "docs" / "素材テーブル.json"
OUT_JSON = ROOT / "docs" / "トリッカル生産ラボ - 必要素材.json"

# (レベル, 報酬, [(素材ID, 素材名, 個数), ...], ゴールド)
LAB_LEVELS = [
    (2, "建物拡張(研究室開放)、研究2段階開放、レシピ47個開放", [("C9", None, 10), ("N0", None, 10)], 7_000),
    (3, "研究3段階開放、レシピ38個開放", [("C9", None, 15), ("N6", None, 15)], 15_000),
    (4, "建物拡張(未実装)、研究4段階開放、レシピ20個開放", [("C9", None, 20), ("N1", None, 20)], 30_000),
    (5, "研究5段階開放、レシピ11個開放", [("N10", None, 10), ("R0", None, 10)], 70_000),
    (6, "研究6段階開放", [("N10", None, 15), ("R3", None, 15)], 150_000),
    (7, "研究7段階開放", [("N10", None, 20), ("R1", None, 20)], 300_000),
    (8, "研究8段階開放", [("N10", None, 25), ("R6", None, 25)], 700_000),
    (9, "研究9段階開放", [("R7", None, 20), ("SR1", None, 10)], 1_000_000),
    (10, "研究10段階開放", [("R7", None, 25), ("SR3", None, 15)], 1_500_000),
    (11, "研究11段階開放", [("R7", None, 30), ("SR1", None, 20)], 2_000_000),
    (12, "研究12段階開放", [("R7", None, 35), ("SR3", None, 25)], 2_500_000),
]


def load_material_map():
    """素材テーブルJSONから 素材ID → 素材名 の辞書を作る。"""
    with MATERIAL_JSON.open(encoding="utf-8") as f:
        data = json.load(f)
    return {item["id"]: item["name"] for item in data["materials"]}


def make_material(material_id, material_name, count, id_to_name):
    """必要素材1件分の辞書を作る。素材名は素材テーブルから解決する。"""
    if not material_id:
        raise ValueError(f"素材名 {material_name} に素材IDがありません")
    material_name = id_to_name[material_id]
    return {
        "materialId": material_id,
        "materialName": material_name,
        "count": count,
    }


def build_levels(id_to_name):
    """生産ラボのレベルアップ要件を組み立てる。"""
    levels = []
    for level, reward, materials, gold in LAB_LEVELS:
        levels.append({
            "level": level,
            "reward": reward,
            "materials": [make_material(material_id, name, count, id_to_name) for material_id, name, count in materials],
            "gold": gold,
        })
    return levels


def main():
    try:
        id_to_name = load_material_map()
        levels = build_levels(id_to_name)
    except KeyError as exc:
        print(f"エラー: 素材ID {exc.args[0]} が素材テーブルにありません", file=sys.stderr)
        return 1
    except ValueError as exc:
        print(f"エラー: {exc}", file=sys.stderr)
        return 1

    data = {"levels": levels}
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    with OUT_JSON.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

    print(f"{OUT_JSON.name} を書き出しました")
    print(f"生産ラボ {len(levels)}レベル")
    return 0


if __name__ == "__main__":
    sys.exit(main())
