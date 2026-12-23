"""トリッカルの本部レベル レベルアップ必要素材をJSONにまとめる。

docs/素材テーブル.json の id → name から素材名を解決する。

使い方:
    uv run --no-project python tools/build_hq_json.py
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MATERIAL_JSON = ROOT / "docs" / "素材テーブル.json"
OUT_JSON = ROOT / "docs" / "トリッカル本部レベル - 必要素材.json"

# (レベル, 報酬, 必要教主Lv., [(素材ID, 素材名, 個数), ...], ゴールド)
HQ_LEVELS = [
    (2, "建物拡張*6、世界樹聖画の最大レベル増加 3→6、フォロー数 1→2、冒険協会の最大レベル増加 2→3", "5*7", [("C9", None, 10), ("C16", None, 20)], 15_000),
    (3, "世界樹聖画の最大レベル増加 6→9、初期部屋の招待可能の使徒人数が増加 1→2", "10", [("C9", None, 20), ("C16", None, 30)], 30_000),
    (4, "建物拡張、世界樹聖画の最大レベル増加 9→12、初期部屋に家具を追加、生産ラボの最大レベル増加 2→3", "20", [("C9", None, 30), ("C16", None, 40)], 70_000),
    (5, "世界樹聖画の最大レベル増加 12→15、フォロー数 2→3、生産ラボの最大レベル増加 3→4", "30", [("N10", None, 10), ("C16", None, 50)], 150_000),
    (6, "世界樹聖画の最大レベル増加 15→18、初期部屋の招待可能な使徒人数が増加 2→3、生産ラボの最大レベル増加 4→5、宴会場の最大レベル増加 2→3", "40", [("N10", None, 20), ("C16", None, 60)], 700_000),
    (7, "世界樹聖画の最大レベル増加 18→21、生産ラボの最大レベル増加 5→6", "50", [("N10", None, 30), ("C16", None, 70)], 1_500_000),
    (8, "世界樹聖画の最大レベル増加 21→24、生産ラボの最大レベル増加 6→7、宴会場の最大レベル増加 3→4", "60", [("R7", None, 10), ("C16", None, 80)], 2_000_000),
    (9, "世界樹聖画の最大レベル増加 24→30、生産ラボの最大レベル増加 7→9", "70", [("R7", None, 20), ("C16", None, 90)], 3_000_000),
    (10, "生産ラボの最大レベル増加 9→12*8", "?", [("R7", None, 30), ("C16", None, 100)], 7_000_000),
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
    """本部レベルのレベルアップ要件を組み立てる。"""
    levels = []
    for level, reward, leader_level, materials, gold in HQ_LEVELS:
        levels.append({
            "level": level,
            "reward": reward,
            "requiredLeaderLevel": leader_level,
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
    print(f"本部 {len(levels)}レベル")
    return 0


if __name__ == "__main__":
    sys.exit(main())
