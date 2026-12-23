"""docs/images/ のスクリーンショットから素材アイコンを切り抜き、素材名をファイル名にして docs/items/ に保存する。

使い方:
    uv run --with winsdk --with pillow python tools/extract_items.py
    uv run --with winsdk --with pillow python tools/extract_items.py --limit 3
    uv run --with winsdk --with pillow python tools/extract_items.py --contact

各スクショは「左のグリッドで素材を1つ選択した状態」で、右の詳細パネルに
素材名の緑バーと大きいアイコンが出ている。その2箇所を固定座標で切り抜く。
座標が固定で済むのは、73枚すべてが 1920x1080 で、アイコン枠の bbox が
(1523, 275, 1710, 462) の 187x187 で完全に一致したため。

OCR には Windows 内蔵の日本語 OCR を使う（uv で winsdk を一時取得するだけ）。
ただしこのゲームのフォントは OCR が苦手で、木→ホ、バ→ハ、語頭の欠落といった
誤読が systematic に出る。そこで OCR 結果は参考値として manifest に残しつつ、
最終的なファイル名は VERIFIED の確定値を使う。
"""

import argparse
import asyncio
import json
import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from winsdk.windows.globalization import Language
from winsdk.windows.graphics.imaging import BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap
from winsdk.windows.media.ocr import OcrEngine
from winsdk.windows.security.cryptography import CryptographicBuffer

ROOT = Path(__file__).resolve().parent.parent
SRC_DIR = ROOT / "docs" / "images"
OUT_DIR = ROOT / "docs" / "items"

# スクショ座標 (1920x1080)
NAME_BOX = (1360, 178, 1868, 250)  # 素材名の緑バー（余白込み）
ICON_BOX = (1523, 275, 1710, 462)  # アイコン枠（187x187）
ICON_RADIUS = 33  # アイコン枠の角丸半径
ICON_INSET = 2  # 枠の縁はパネルの薄緑と混ざって縁取られるので、その分だけ内側で切る
OCR_SCALE = 2  # OCR 前に拡大すると少し精度が上がる

ILLEGAL = re.compile(r'[\\/:*?"<>|]')

# 73枚のラベルを目視で読み取った確定値。
# OCR の誤読（木→ホ、バ→ハ、"金の匙"→"の匙" など）をここで正す。
VERIFIED = {
    "Screenshot_2026.10.11_13.36.18.png": "加工しやすい木",
    "Screenshot_2026.10.11_13.36.20.png": "固い石",
    "Screenshot_2026.10.11_13.36.22.png": "サラサラの鉄粉",
    "Screenshot_2026.10.11_13.36.23.png": "バリバリの金箔",
    "Screenshot_2026.10.11_13.36.28.png": "キラキラのガラス",
    "Screenshot_2026.10.11_13.36.29.png": "やわらか粘土",
    "Screenshot_2026.10.11_13.36.32.png": "湿っぽい紙の原料",
    "Screenshot_2026.10.11_13.36.37.png": "再生プラスチック",
    "Screenshot_2026.10.11_13.36.39.png": "宝石の欠片",
    "Screenshot_2026.10.11_13.36.40.png": "虹の花の汁",
    "Screenshot_2026.10.11_13.36.42.png": "ごわごわの布切れ",
    "Screenshot_2026.10.11_13.36.43.png": "レザーウッドの葉",
    "Screenshot_2026.10.11_13.36.45.png": "ふわふわ綿",
    "Screenshot_2026.10.11_13.36.46.png": "ウインクウインク",
    "Screenshot_2026.10.11_13.36.48.png": "睡眠アイマスク",
    "Screenshot_2026.10.11_13.36.49.png": "銅の匙",
    "Screenshot_2026.10.11_13.36.52.png": "曲がったもの",
    "Screenshot_2026.10.11_13.36.54.png": "尖った針",
    "Screenshot_2026.10.11_13.36.56.png": "小麦粉",
    "Screenshot_2026.10.11_13.36.59.png": "卵",
    "Screenshot_2026.10.11_13.37.01.png": "鶏肉",
    "Screenshot_2026.10.11_13.37.03.png": "果物",
    "Screenshot_2026.10.11_13.37.04.png": "チョコ",
    "Screenshot_2026.10.11_13.37.06.png": "砂糖",
    "Screenshot_2026.10.11_13.37.08.png": "牛肉",
    "Screenshot_2026.10.11_13.37.10.png": "魚",
    "Screenshot_2026.10.11_13.37.12.png": "黒くて硬い実",
    "Screenshot_2026.10.11_13.37.13.png": "雑穀",
    "Screenshot_2026.10.11_13.37.15.png": "野菜",
    "Screenshot_2026.10.11_13.37.16.png": "蜜",
    "Screenshot_2026.10.11_13.37.19.png": "万能スパイス",
    "Screenshot_2026.10.11_13.37.21.png": "牛乳",
    "Screenshot_2026.10.11_13.37.22.png": "米",
    "Screenshot_2026.10.11_13.37.24.png": "チーズ",
    "Screenshot_2026.10.11_13.37.25.png": "木の葉",
    "Screenshot_2026.10.11_13.37.27.png": "スプリンクル",
    "Screenshot_2026.10.11_13.37.28.png": "地球から来た鉛",
    "Screenshot_2026.10.11_13.37.30.png": "バラバラの基版",
    "Screenshot_2026.10.11_13.37.32.png": "柔らか金属",
    "Screenshot_2026.10.11_13.37.33.png": "手形",
    "Screenshot_2026.10.11_13.37.35.png": "つんつんゼンマイ",
    "Screenshot_2026.10.11_13.37.36.png": "曲がった針金",
    "Screenshot_2026.10.11_13.37.38.png": "3W光沢剤",
    "Screenshot_2026.10.11_13.37.41.png": "ポイント装飾",
    "Screenshot_2026.10.11_13.37.43.png": "EGOブロック",
    "Screenshot_2026.10.11_13.37.44.png": "本物の証",
    "Screenshot_2026.10.11_13.37.46.png": "コミッション使用権",
    "Screenshot_2026.10.11_13.37.48.png": "まるまるボタン",
    "Screenshot_2026.10.11_13.37.49.png": "ひらひらレース",
    "Screenshot_2026.10.11_13.37.51.png": "15cmの定規",
    "Screenshot_2026.10.11_13.37.52.png": "メープルシロップ",
    "Screenshot_2026.10.11_13.37.54.png": "ヤクレト",
    "Screenshot_2026.10.11_13.37.56.png": "ナッツ盛り合わせ",
    "Screenshot_2026.10.11_13.37.57.png": "バッテリーパック",
    "Screenshot_2026.10.11_13.37.59.png": "LED電球",
    "Screenshot_2026.10.11_13.38.01.png": "尖った釘",
    "Screenshot_2026.10.11_13.38.02.png": "弾性バネ",
    "Screenshot_2026.10.11_13.38.03.png": "MUSIMチップ",
    "Screenshot_2026.10.11_13.38.05.png": "こねこね粘土",
    "Screenshot_2026.10.11_13.38.06.png": "やわらか布",
    "Screenshot_2026.10.11_13.38.08.png": "モカ綿",
    "Screenshot_2026.10.11_13.38.10.png": "光沢紙",
    "Screenshot_2026.10.11_13.38.11.png": "ネオンサイン",
    "Screenshot_2026.10.11_13.38.13.png": "名人の設計図",
    "Screenshot_2026.10.11_13.38.14.png": "高品質イラスト",
    "Screenshot_2026.10.11_13.38.16.png": "致命的なレース",
    "Screenshot_2026.10.11_13.38.17.png": "安全な針",
    "Screenshot_2026.10.11_13.38.19.png": "感性コア",
    "Screenshot_2026.10.11_13.38.20.png": "徹夜アイマスク",
    "Screenshot_2026.10.11_13.38.22.png": "金の匙",
    "Screenshot_2026.10.11_13.49.16.png": "メジャー",
    "Screenshot_2026.10.11_13.49.19.png": "キャラのハンコ",
    "Screenshot_2026.10.11_13.49.23.png": "S電子半導体",
}


def normalize(text):
    """OCR結果からファイル名に使える素材名を作る。"""
    text = re.sub(r"\s+", "", text)  # Windows OCR は CJK の区切りに空白を入れる
    return ILLEGAL.sub("_", text).strip(".")


# --- Windows 内蔵 OCR -------------------------------------------------------

_engine = None


def ocr_engine():
    global _engine
    if _engine is None:
        _engine = OcrEngine.try_create_from_language(Language("ja"))
        if _engine is None:
            sys.exit("日本語の OCR エンジンが使えません（言語パック未インストール）")
    return _engine


def to_bitmap(im):
    im = im.convert("RGBA")
    w, h = im.size
    data = im.tobytes()
    bgra = bytearray(len(data))
    bgra[0::4] = data[2::4]  # R -> B
    bgra[1::4] = data[1::4]  # G
    bgra[2::4] = data[0::4]  # B -> R
    bgra[3::4] = data[3::4]  # A
    buf = CryptographicBuffer.create_from_byte_array(bytes(bgra))
    return SoftwareBitmap.create_copy_from_buffer(
        buf, BitmapPixelFormat.BGRA8, w, h, BitmapAlphaMode.STRAIGHT
    )


def ocr_text(im):
    async def run():
        return await ocr_engine().recognize_async(to_bitmap(im))

    return asyncio.run(run()).text


# --- 画像処理 ---------------------------------------------------------------


def rounded_mask(w, h, radius, inset=ICON_INSET):
    """角丸のアルファマスクを作る。アンチエイリアスのため4倍で描いて縮小する。"""
    s = 4
    m = Image.new("L", (w * s, h * s), 0)
    ImageDraw.Draw(m).rounded_rectangle(
        (inset * s, inset * s, (w - inset) * s - 1, (h - inset) * s - 1),
        radius=radius * s,
        fill=255,
    )
    return m.resize((w, h), Image.LANCZOS)


def crop_icon(im):
    """アイコン枠を切り抜き、角丸の外側を透明にする。"""
    icon = im.crop(ICON_BOX).convert("RGBA")
    icon.putalpha(rounded_mask(*icon.size, ICON_RADIUS))
    return icon


def load_font(size):
    """日本語が描けるフォントを探す（確認用シートのラベル用）。"""
    for name in ("meiryo.ttc", "msgothic.ttc", "YuGothM.ttc", "msmincho.ttc"):
        p = Path(r"C:\Windows\Fonts") / name
        if p.exists():
            return ImageFont.truetype(str(p), size)
    return ImageFont.load_default()


# --- 本体 -------------------------------------------------------------------


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, help="先頭から N 枚だけ処理する")
    ap.add_argument("--contact", action="store_true", help="確認用シートだけ作る")
    ap.add_argument("--out", type=Path, default=OUT_DIR)
    args = ap.parse_args()

    files = sorted(SRC_DIR.glob("Screenshot_*.png"))
    if args.limit:
        files = files[: args.limit]
    if not files:
        sys.exit(f"スクリーンショットが見つかりません: {SRC_DIR}")

    args.out.mkdir(parents=True, exist_ok=True)

    if args.contact:
        make_contact(args.out)
        return

    rows = []
    seen = {}  # 素材名 -> 元スクショ
    for i, path in enumerate(files, 1):
        im = Image.open(path).convert("RGB")

        bar = im.crop(NAME_BOX)
        bar = bar.resize((bar.width * OCR_SCALE, bar.height * OCR_SCALE), Image.LANCZOS)
        ocr = normalize(ocr_text(bar))

        name = VERIFIED.get(path.name)
        if name is None:
            print(f"[{i}/{len(files)}] 未確定  {path.name}  OCR={ocr or '(空)'}")
            rows.append({"src": path.name, "ocr": ocr, "name": "", "file": "", "status": "unverified"})
            continue

        if name in seen:
            print(f"[{i}/{len(files)}] 重複    {name}  ({seen[name]} と同じ)")
            rows.append({"src": path.name, "ocr": ocr, "name": name, "file": "", "status": "duplicate"})
            continue

        seen[name] = path.name
        crop_icon(im).save(args.out / f"{name}.png")
        flag = "" if ocr == name else f"  (OCR: {ocr or '空'})"
        print(f"[{i}/{len(files)}] ok      {name}{flag}")
        rows.append({"src": path.name, "ocr": ocr, "name": name, "file": f"{name}.png", "status": "ok"})

    with (args.out / "manifest.json").open("w", encoding="utf-8") as f:
        json.dump(rows, f, ensure_ascii=False, indent=2)

    def count(status):
        return sum(1 for r in rows if r["status"] == status)

    print(f"\n完了: 保存={count('ok')} 重複={count('duplicate')} 未確定={count('unverified')} / 全{len(rows)}枚")
    bad = sum(1 for r in rows if r["status"] == "ok" and r["ocr"] != r["name"])
    print(f"OCRが読み違えた数: {bad} (ファイル名は目視確認済みの確定値)")
    print(f"出力: {args.out}")


def make_contact(out_dir):
    """切り抜きとファイル名を1枚に並べて目視確認する。"""
    rows = [r for r in json.loads((out_dir / "manifest.json").read_text(encoding="utf-8")) if r["file"]]
    font = load_font(15)
    cols, cell_w, cell_h = 6, 210, 235
    sheet = Image.new("RGB", (cols * cell_w, ((len(rows) + cols - 1) // cols) * cell_h), (255, 255, 255))
    d = ImageDraw.Draw(sheet)
    for i, r in enumerate(rows):
        ic = Image.open(out_dir / r["file"]).convert("RGBA")
        x, y = (i % cols) * cell_w, (i // cols) * cell_h
        sheet.paste(ic, (x + 10, y), ic)
        d.text((x + 8, y + 195), f"{i + 1:02d} {r['name']}", fill=(0, 0, 0), font=font)
    p = out_dir / "_contact.png"
    sheet.save(p)
    print(f"確認用シート: {p}")


if __name__ == "__main__":
    main()
