"""トリッカルの素材テーブルをJSONにまとめる。

docs/素材テーブル.json を唯一の素材データ源とする。
全素材をこのスクリプト内の MATERIALS に持ち、CSVには依存しない。

使い方:
    uv run --no-project python tools/build_material_json.py
"""

import json
import re
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT_JSON = ROOT / "docs" / "素材テーブル.json"

BASE = "基本素材"
RESEARCH = "研究材料"
FURNITURE = "家具・コレクション用材料"

# (ID, 名前, カテゴリ, [(要求素材ID, 個数), ...])
MATERIALS = [
    # レベル3（SR）
    ("SR0", "感性コア", RESEARCH, [("R1", 1), ("N1", 3)]),
    ("SR1", "徹夜アイマスク", RESEARCH, [("R0", 1), ("N0", 3)]),
    ("SR2", "金の匙", RESEARCH, [("R3", 1), ("N3", 3)]),
    ("SR3", "キャラのハンコ", FURNITURE, [("R2", 1), ("N2", 3)]),
    ("SR4", "宝石のボタン", FURNITURE, [("R4", 1), ("N4", 3)]),
    ("SR5", "メジャー", FURNITURE, [("R5", 1), ("N5", 3)]),
    # レベル2（R）
    ("R0", "S電子半導体", RESEARCH, [("N0", 2), ("C0", 1)]),
    ("R1", "MUSIMチップ", RESEARCH, [("N6", 2), ("C1", 1)]),
    ("R2", "こねこね粘土", FURNITURE, [("N7", 2), ("C3", 1)]),
    ("R3", "バッテリーパック", RESEARCH, [("N1", 2), ("C1", 1)]),
    ("R4", "名人の設計図", FURNITURE, [("N5", 2), ("C7", 1)]),
    ("R5", "やわらか布", FURNITURE, [("N8", 2), ("C4", 1)]),
    ("R6", "LED電球", RESEARCH, [("N3", 2), ("C2", 1)]),
    ("R7", "尖った釘", RESEARCH, [("N10", 2), ("C7", 1)]),
    ("R8", "弾性バネ", FURNITURE, [("N11", 2), ("C11", 1)]),
    ("R9", "光沢紙", FURNITURE, [("N9", 2), ("C6", 1)]),
    ("R10", "ネオンサイン", FURNITURE, [("N13", 2), ("C14", 1)]),
    ("R11", "高品質イラスト", FURNITURE, [("N12", 2), ("C14", 1)]),
    ("R12", "モカ綿", FURNITURE, [("N2", 2), ("C5", 1)]),
    ("R13", "致命的なレース", FURNITURE, [("N8", 2), ("C13", 3)]),
    ("R14", "安全な針", FURNITURE, [("N4", 2), ("C7", 1)]),
    # レベル1（N）
    ("N0", "地球から来た鉛", RESEARCH, [("C1", 3)]),
    ("N1", "柔らか金属", RESEARCH, [("C8", 3)]),
    ("N2", "手形", FURNITURE, [("C3", 3)]),
    ("N3", "曲がった針金", RESEARCH, [("C10", 3)]),
    ("N4", "まるまるボタン", FURNITURE, [("C5", 3)]),
    ("N5", "15cmの定規", FURNITURE, [("C15", 3)]),
    ("N6", "バラバラの基板", RESEARCH, [("C2", 3)]),
    ("N7", "EGOブロック", FURNITURE, [("C11", 3)]),
    ("N8", "ひらひらレース", FURNITURE, [("C4", 3)]),
    ("N9", "3W光沢剤", FURNITURE, [("C12", 3)]),
    ("N10", "つんつんゼンマイ", RESEARCH, [("C9", 3)]),
    ("N11", "ポイント装飾", FURNITURE, [("C13", 3)]),
    ("N12", "本物の証", FURNITURE, [("C14", 3)]),
    ("N13", "コミッション使用権", FURNITURE, [("C6", 3)]),
    # レベル0（基本素材）
    ("C0", "睡眠アイマスク", BASE, []),
    ("C1", "サラサラの鉄粉", BASE, []),
    ("C2", "パリパリの金箔", BASE, []),
    ("C3", "やわらか粘土", BASE, []),
    ("C4", "ごわごわの布切れ", BASE, []),
    ("C5", "ふわふわ綿", BASE, []),
    ("C6", "湿っぽい紙の原料", BASE, []),
    ("C7", "尖った針", BASE, []),
    ("C8", "再生プラスチック", BASE, []),
    ("C9", "固い石", BASE, []),
    ("C10", "銅の匙", BASE, []),
    ("C11", "曲がったもの", BASE, []),
    ("C12", "キラキラのガラス", BASE, []),
    ("C13", "虹の花の汁", BASE, []),
    ("C14", "ウィンクウィンク", BASE, []),
    ("C15", "レザーウッドの葉", BASE, []),
    ("C16", "加工しやすい木", BASE, []),
]

ID_RE = re.compile(r"^(SR|R|N|C)(\d+)$")
LEVEL_BY_PREFIX = {"C": 0, "N": 1, "R": 2, "SR": 3}
EXPECTED_COUNTS = {3: 6, 2: 15, 1: 14, 0: 17}


def parse_id(material_id):
    """素材IDを (接頭辞, 番号) に分ける。"""
    match = ID_RE.match(material_id)
    if not match:
        raise ValueError(f"不正な素材IDです: {material_id}")
    return match.group(1), int(match.group(2))


def level_for(material_id):
    """素材IDの接頭辞からレベルを返す。"""
    prefix, _ = parse_id(material_id)
    return LEVEL_BY_PREFIX[prefix]


def order_key(item):
    """SR → R → N → C、各ID番号の昇順に並べるためのキー。"""
    prefix, number = parse_id(item[0])
    return -LEVEL_BY_PREFIX[prefix], number


def validate(materials):
    """素材データの整合性を確認し、素材ID → 素材名 の辞書を返す。"""
    ids = [item[0] for item in materials]
    if len(ids) != len(set(ids)):
        duplicates = [material_id for material_id, count in Counter(ids).items() if count > 1]
        raise ValueError(f"素材IDが重複しています: {', '.join(duplicates)}")

    id_to_name = {item[0]: item[1] for item in materials}

    for material_id, name, category, recipe in materials:
        level = level_for(material_id)
        if not name:
            raise ValueError(f"{material_id} の素材名が空です")

        if level == 0:
            if category != BASE:
                raise ValueError(f"{material_id} は基本素材なのでカテゴリは {BASE} のはずです: {category}")
            if recipe:
                raise ValueError(f"{material_id} は基本素材なのでレシピは空のはずです")
        else:
            if category not in (RESEARCH, FURNITURE):
                raise ValueError(f"{material_id} のカテゴリが不正です: {category}")
            if not recipe:
                raise ValueError(f"{material_id} のレシピが空です")

        for req_id, count in recipe:
            if req_id not in id_to_name:
                raise ValueError(f"{material_id} の要求素材ID {req_id} が存在しません")
            if req_id == material_id:
                raise ValueError(f"{material_id} が自己参照しています")
            if level_for(req_id) >= level:
                raise ValueError(
                    f"{material_id} の要求素材 {req_id} のレベルが同位以上です"
                )
            if count < 1:
                raise ValueError(
                    f"{material_id} の要求素材 {req_id} の個数が不正です: {count}"
                )

    counts = dict(Counter(level_for(material_id) for material_id in ids))
    if counts != EXPECTED_COUNTS:
        raise ValueError(
            f"レベルの内訳が想定と違います: {counts} / 想定 {EXPECTED_COUNTS}"
        )

    return id_to_name


def build_materials(id_to_name):
    """JSONに書き出す素材のリストを組み立てる。"""
    materials = []
    for material_id, name, category, recipe in MATERIALS:
        materials.append({
            "id": material_id,
            "name": name,
            "level": level_for(material_id),
            "category": category,
            "recipe": [
                {
                    "materialId": req_id,
                    "materialName": id_to_name[req_id],
                    "count": count,
                }
                for req_id, count in recipe
            ],
        })
    return materials


def main():
    ordered = sorted(MATERIALS, key=order_key)
    try:
        id_to_name = validate(ordered)
        materials = build_materials(id_to_name)
    except ValueError as exc:
        print(f"エラー: {exc}", file=sys.stderr)
        return 1

    data = {"materials": materials}
    OUT_JSON.parent.mkdir(parents=True, exist_ok=True)
    with OUT_JSON.open("w", encoding="utf-8", newline="\n") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")

    counts = Counter(material["level"] for material in materials)
    print(f"{OUT_JSON.name} を書き出しました")
    print(
        f"素材 {len(materials)}件 / "
        f"SR {counts[3]} / R {counts[2]} / N {counts[1]} / C {counts[0]}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
