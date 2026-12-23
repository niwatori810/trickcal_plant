"""トリッカルの研究段階ごとの要求素材を1つのJSONにまとめる。

第1〜10段階は「最初の4研究 → 8種族×5ステータス → 進軍開始時コイン」、
第11〜12段階は「最初の6研究 → 8種族×5ステータス → 進軍開始時コイン」の順で並べる。
種族別の研究名は「エルフ魔法防御」のようにステータスを付けて区別する。
素材名は docs/素材テーブル.json の id → name から解決する。

使い方:
    uv run --no-project python tools/build_research_json.py
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MATERIAL_JSON = ROOT / "docs" / "素材テーブル.json"
OUT_JSON = ROOT / "docs" / "トリッカル研究素材まとめ - 必要素材.json"

RACES = ["エルフ", "妖精", "竜族", "魔女", "幽霊", "獣人", "ミスティック"]

# ステータス研究のグループ順と素材。先頭の「精霊」行もこの素材を使う。
STAT_GROUPS = {
    "early": [  # 第1〜4段階
        ("精霊物理攻撃", "R1"),
        ("精霊魔法攻撃", "R3"),
        ("精霊物理防御", "R1"),
        ("精霊魔法防御", "R3"),
        ("精霊HP", "R0"),
    ],
    "mid": [  # 第5〜10段階
        ("精霊物理攻撃", "SR0"),
        ("精霊魔法攻撃", "SR2"),
        ("精霊物理防御", "SR0"),
        ("精霊魔法防御", "SR2"),
        ("精霊HP", "SR1"),
    ],
    "late": [  # 第11〜12段階
        ("精霊物理攻撃", "SR3"),
        ("精霊魔法攻撃", "SR0"),
        ("精霊物理防御", "SR3"),
        ("精霊魔法防御", "SR2"),
        ("精霊HP", "SR1"),
    ],
}

# 第1〜10段階の4つ目の研究（研究名, 素材ID, 素材名, 個数, ゴールド）
FOURTH = {
    1: ("生産スロット増加", "N10", None, 3, 20_000),
    2: ("フォロー指定数増加", "R6", None, 3, 100_000),
    3: ("宴会場キッチンコンロ増加", "R6", None, 4, 60_000),
    4: ("フォロー指定数増加", "R6", None, 4, 200_000),
    5: ("生産スロット増加", "N10", None, 5, 100_000),
    6: ("フォロー指定数増加", "R6", None, 5, 300_000),
    7: ("宴会場キッチンコンロ増加", "R6", None, 6, 140_000),
    8: ("フォロー指定数増加", "R6", None, 6, 400_000),
    9: ("生産スロット増加", "N10", None, 7, 180_000),
    10: ("フォロー指定数増加", "R6", None, 7, 500_000),
}

# 第11〜12段階の最初の6研究（研究名, 素材ID）
SPECIALS = [
    ("次元の衝突遺物", "SR0"),
    ("エーリアス", "SR2"),
    ("管理スロット", "SR1"),
    ("バトルジェム", "SR0"),
    ("ログインゴールド", "SR2"),
    ("ログインニンジン", "SR1"),
]


def load_material_map():
    """素材テーブルJSONから 素材ID → 素材名 の辞書を作る。"""
    with MATERIAL_JSON.open(encoding="utf-8") as f:
        data = json.load(f)
    return {item["id"]: item["name"] for item in data["materials"]}


def make_research(name, material_id, material_name, count, gold, id_to_name):
    """1研究分の辞書を作る。素材名は素材テーブルから解決する。"""
    if not material_id:
        raise ValueError(f"研究「{name}」の素材に素材IDがありません")
    material_name = id_to_name[material_id]
    return {
        "name": name,
        "materialId": material_id,
        "materialName": material_name,
        "count": count,
        "gold": gold,
    }


def build_stage(stage, id_to_name):
    researches = []

    if stage <= 10:
        # 最初の4研究
        researches.append(make_research("供物量増加", "N0", None, stage + 2, 50_000 * stage, id_to_name))
        researches.append(make_research("供物最大累積時間", "N6", None, stage + 2, 20_000 * stage, id_to_name))
        researches.append(make_research("生産時間減少", "N1", None, stage + 2, 10_000 * stage, id_to_name))
        fourth_name, fourth_id, fourth_material, fourth_count, fourth_gold = FOURTH[stage]
        researches.append(make_research(fourth_name, fourth_id, fourth_material, fourth_count, fourth_gold, id_to_name))

        if stage <= 4:
            tier = "early"
            stat_count = stage + 2
            stat_gold = 3_000 * stage
        else:
            tier = "mid"
            stat_count = stage - 2
            stat_gold = 3_000 * (stage - 4)

        # 8種族 × 5ステータス
        for group_name, material_id in STAT_GROUPS[tier]:
            researches.append(make_research(group_name, material_id, None, stat_count, stat_gold, id_to_name))
            stat_suffix = group_name.replace("精霊", "", 1)
            for race in RACES:
                researches.append(make_research(race + stat_suffix, material_id, None, stat_count, stat_gold, id_to_name))

        # 進軍開始時コイン（個数はステータス研究と同じ系列）
        researches.append(make_research("進軍開始時コイン", "N3", None, stat_count, 10_000 * stage, id_to_name))

    else:
        count = 12 if stage == 11 else 15
        special_gold = 250_000 if stage == 11 else 300_000
        stat_gold = 30_000 if stage == 11 else 35_000
        march_gold = 110_000 if stage == 11 else 120_000

        # 最初の6研究
        for name, material_id in SPECIALS:
            researches.append(make_research(name, material_id, None, count, special_gold, id_to_name))

        # 8種族 × 5ステータス
        for group_name, material_id in STAT_GROUPS["late"]:
            researches.append(make_research(group_name, material_id, None, count, stat_gold, id_to_name))
            stat_suffix = group_name.replace("精霊", "", 1)
            for race in RACES:
                researches.append(make_research(race + stat_suffix, material_id, None, count, stat_gold, id_to_name))

        researches.append(make_research("進軍開始時コイン", "SR0", None, count, march_gold, id_to_name))

    return {"stage": stage, "researches": researches}


def main():
    try:
        id_to_name = load_material_map()
        stages = [build_stage(stage, id_to_name) for stage in range(1, 13)]
    except KeyError as exc:
        print(f"エラー: 素材ID {exc.args[0]} が素材テーブルにありません", file=sys.stderr)
        return 1
    except ValueError as exc:
        print(f"エラー: {exc}", file=sys.stderr)
        return 1

    data = {"stages": stages}
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    with OUT_JSON.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

    total = sum(len(stage["researches"]) for stage in stages)
    print(f"{OUT_JSON.name} を書き出しました")
    print(f"{len(stages)}段階 / {total}研究")
    return 0


if __name__ == "__main__":
    sys.exit(main())
