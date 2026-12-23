"""インベントリのスクリーンショットから素材アイコンと所持数テンプレートを作る。

使い方:
    uv run --no-project --with pillow python tools/recognizer/build_templates.py

出力:
    docs/recognizer/templates.json

素材テンプレートは 2 種類ある。

- templates: 1920x1080 のスクショから切り抜いた 170x170 のマスを 48x48 に
  縮小した PNG data URL（カード全体の NCC 用フォールバック）。
- icons: カードの背景を除いてアイコンだけを切り出し、白背景の 96x96 に
  正規化した WebP data URL（色ヒストグラムと ORB 特徴点照合用）。

所持数テンプレートは同じマスの下端にある数字を切り出し、16x20 の
グレースケールに正規化したもの。実行時の照合は tools/site/recognizer.js が行う。
"""

from __future__ import annotations

import argparse
import base64
import json
import re
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent.parent
DOCS = ROOT / "docs"
IMAGES = DOCS / "images"
ITEMS = DOCS / "items"
OUT = DOCS / "recognizer" / "templates.json"
TEMPLATE_SIZE = 48
SOURCE_SIZE = 170
ICON_SIZE = 96
ICON_BG_THRESHOLD = 48
ICON_MARGIN = 0.12
SLOT_X0 = 376
SLOT_PITCH_X = 180
SLOT_PITCH_Y = 180

# 各スクショの「マスの上端」。スクロール位置が違うので個別に持つ。
ROW_TOPS = {
    "Screenshot_2026.11.02_21.51.29.png": [248, 428, 608, 788, 968],
    "Screenshot_2026.11.02_21.51.37.png": [301, 481, 661, 841],
    "Screenshot_2026.11.02_21.51.46.png": [263, 443, 623, 803, 983],
    "Screenshot_2026.11.02_21.51.51.png": [243, 423, 603, 783, 963],
    "Screenshot_2026.11.02_21.51.56.png": [286, 466, 646, 826],
}

# 素材名 -> (スクショファイル, 行, 列) または ("icon",)
# スクショに写っていない素材だけ docs/items のアイコンから作る（要確認扱い）。
SOURCES = {
    # 基本素材
    "睡眠アイマスク": ("Screenshot_2026.11.02_21.51.29.png", 2, 4),
    "サラサラの鉄粉": ("Screenshot_2026.11.02_21.51.29.png", 0, 2),
    "パリパリの金箔": ("Screenshot_2026.11.02_21.51.29.png", 0, 3),
    "やわらか粘土": ("Screenshot_2026.11.02_21.51.29.png", 1, 1),
    "ごわごわの布切れ": ("Screenshot_2026.11.02_21.51.29.png", 2, 0),
    "ふわふわ綿": ("Screenshot_2026.11.02_21.51.29.png", 2, 2),
    "湿っぽい紙の原料": ("Screenshot_2026.11.02_21.51.29.png", 1, 2),
    "尖った針": ("Screenshot_2026.11.02_21.51.46.png", 0, 2),
    "再生プラスチック": ("Screenshot_2026.11.02_21.51.29.png", 1, 3),
    "固い石": ("Screenshot_2026.11.02_21.51.29.png", 0, 1),
    "銅の匙": ("Screenshot_2026.11.02_21.51.29.png", 3, 0),
    "曲がったもの": ("Screenshot_2026.11.02_21.51.46.png", 0, 1),
    "キラキラのガラス": ("Screenshot_2026.11.02_21.51.29.png", 1, 0),
    "虹の花の汁": ("Screenshot_2026.11.02_21.51.29.png", 1, 4),
    "ウィンクウィンク": ("Screenshot_2026.11.02_21.51.29.png", 2, 3),
    "レザーウッドの葉": ("Screenshot_2026.11.02_21.51.29.png", 2, 1),
    "加工しやすい木": ("Screenshot_2026.11.02_21.51.29.png", 0, 0),
    # N
    "地球から来た鉛": ("Screenshot_2026.11.02_21.51.37.png", 0, 1),
    "柔らか金属": ("Screenshot_2026.11.02_21.51.37.png", 0, 3),
    "手形": ("Screenshot_2026.11.02_21.51.37.png", 0, 4),
    "曲がった針金": ("Screenshot_2026.11.02_21.51.37.png", 1, 1),
    "まるまるボタン": ("Screenshot_2026.11.02_21.51.37.png", 3, 1),
    "15cmの定規": ("Screenshot_2026.11.02_21.51.37.png", 3, 3),
    "バラバラの基板": ("Screenshot_2026.11.02_21.51.37.png", 0, 2),
    "EGOブロック": ("Screenshot_2026.11.02_21.51.37.png", 2, 3),
    "ひらひらレース": ("Screenshot_2026.11.02_21.51.37.png", 3, 2),
    "3W光沢剤": ("Screenshot_2026.11.02_21.51.37.png", 1, 2),
    "つんつんゼンマイ": ("Screenshot_2026.11.02_21.51.37.png", 1, 0),
    "ポイント装飾": ("Screenshot_2026.11.02_21.51.37.png", 2, 2),
    "本物の証": ("Screenshot_2026.11.02_21.51.37.png", 2, 4),
    "コミッション使用権": ("Screenshot_2026.11.02_21.51.37.png", 3, 0),
    # R
    "S電子半導体": ("Screenshot_2026.11.02_21.51.51.png", 2, 2),
    "MUSIMチップ": ("icon",),
    "こねこね粘土": ("Screenshot_2026.11.02_21.51.51.png", 3, 2),
    "バッテリーパック": ("Screenshot_2026.11.02_21.51.51.png", 2, 3),
    "名人の設計図": ("Screenshot_2026.11.02_21.51.56.png", 0, 2),
    "やわらか布": ("Screenshot_2026.11.02_21.51.51.png", 3, 3),
    "LED電球": ("Screenshot_2026.11.02_21.51.51.png", 2, 4),
    "尖った釘": ("Screenshot_2026.11.02_21.51.51.png", 3, 0),
    "弾性バネ": ("Screenshot_2026.11.02_21.51.51.png", 3, 1),
    "光沢紙": ("Screenshot_2026.11.02_21.51.56.png", 0, 0),
    "ネオンサイン": ("Screenshot_2026.11.02_21.51.56.png", 0, 1),
    "高品質イラスト": ("Screenshot_2026.11.02_21.51.56.png", 0, 3),
    "モカ綿": ("Screenshot_2026.11.02_21.51.51.png", 3, 4),
    "致命的なレース": ("Screenshot_2026.11.02_21.51.56.png", 0, 4),
    "安全な針": ("Screenshot_2026.11.02_21.51.56.png", 1, 0),
    # SR
    "感性コア": ("Screenshot_2026.11.02_21.51.56.png", 1, 2),
    "徹夜アイマスク": ("Screenshot_2026.11.02_21.51.56.png", 1, 4),
    "金の匙": ("Screenshot_2026.11.02_21.51.56.png", 2, 0),
    "キャラのハンコ": ("Screenshot_2026.11.02_21.51.56.png", 1, 3),
    "宝石のボタン": ("Screenshot_2026.11.02_21.51.56.png", 2, 1),
    "メジャー": ("Screenshot_2026.11.02_21.51.56.png", 2, 2),
}

# 計算に使わないがインベントリに写っている素材。
# これらをテンプレートに入れておかないと、既知素材に誤爆する。
EXTRA_SOURCES = {
    "研究カード（赤）": ("Screenshot_2026.11.02_21.51.29.png", 3, 1),
    "研究カード（青）": ("Screenshot_2026.11.02_21.51.29.png", 3, 2),
    "研究カード（緑）": ("Screenshot_2026.11.02_21.51.29.png", 3, 3),
    "研究カード（黄）": ("Screenshot_2026.11.02_21.51.29.png", 3, 4),
    "研究カード（紫）": ("Screenshot_2026.11.02_21.51.37.png", 2, 1),
    "研究カード（白）": ("Screenshot_2026.11.02_21.51.46.png", 0, 0),
    "宝石の欠片": ("Screenshot_2026.11.02_21.51.29.png", 0, 4),
    "スプリンクル": ("Screenshot_2026.11.02_21.51.37.png", 0, 0),
    "メープルシロップ": ("Screenshot_2026.11.02_21.51.37.png", 3, 4),
    "ヤクレト": ("Screenshot_2026.11.02_21.51.51.png", 2, 0),
    "ナッツ盛り合わせ": ("Screenshot_2026.11.02_21.51.51.png", 2, 1),
    "青いカプセル": ("Screenshot_2026.11.02_21.51.56.png", 1, 1),
    "紫の瓶": ("Screenshot_2026.11.02_21.51.56.png", 2, 3),
    "ケーキ": ("Screenshot_2026.11.02_21.51.56.png", 2, 4),
    "カセット": ("Screenshot_2026.11.02_21.51.56.png", 3, 0),
    "指輪": ("Screenshot_2026.11.02_21.51.56.png", 3, 1),
    "ギフト": ("Screenshot_2026.11.02_21.51.56.png", 3, 2),
    "オレンジの瓶": ("Screenshot_2026.11.02_21.51.56.png", 3, 3),
    "金メダル": ("Screenshot_2026.11.02_21.51.56.png", 3, 4),
    # 食料品（計算対象外）
    "小麦粉": ("Screenshot_2026.11.02_21.51.46.png", 0, 3),
    "卵": ("Screenshot_2026.11.02_21.51.46.png", 0, 4),
    "鶏肉": ("Screenshot_2026.11.02_21.51.46.png", 1, 0),
    "果物": ("Screenshot_2026.11.02_21.51.46.png", 1, 1),
    "チョコ": ("Screenshot_2026.11.02_21.51.46.png", 1, 2),
    "砂糖": ("Screenshot_2026.11.02_21.51.46.png", 1, 3),
    "牛肉": ("Screenshot_2026.11.02_21.51.46.png", 1, 4),
    "魚": ("Screenshot_2026.11.02_21.51.46.png", 2, 0),
    "黒くて硬い実": ("Screenshot_2026.11.02_21.51.46.png", 2, 1),
    "雑穀": ("Screenshot_2026.11.02_21.51.46.png", 2, 2),
    "野菜": ("Screenshot_2026.11.02_21.51.46.png", 2, 3),
    "蜜": ("Screenshot_2026.11.02_21.51.46.png", 2, 4),
    "万能スパイス": ("Screenshot_2026.11.02_21.51.46.png", 3, 0),
    "牛乳": ("Screenshot_2026.11.02_21.51.46.png", 3, 1),
    "米": ("Screenshot_2026.11.02_21.51.46.png", 3, 2),
    "チーズ": ("Screenshot_2026.11.02_21.51.46.png", 3, 3),
    "木の葉": ("Screenshot_2026.11.02_21.51.46.png", 3, 4),
}

# 各スクショの完全に写っている行の所持数。行番号は ROW_TOPS の並び順。
# 数字テンプレートの正解データ兼、生成時の検証に使う。
COUNT_SAMPLES = {
    "Screenshot_2026.11.02_21.51.29.png": [
        ["1,892", "658", "24", "1,895", "430"],
        ["2,585", "431", "486", "1,875", "2,927"],
        ["568", "359", "1,339", "275", "254"],
        ["1,682", "8", "13", "23", "3"],
    ],
    "Screenshot_2026.11.02_21.51.37.png": [
        ["449", "85", "136", "236", "714"],
        ["93", "731", "196", "15", "10"],
        ["15", "25", "164", "134", "40"],
        ["329", "237", "38", "84", "24"],
    ],
    "Screenshot_2026.11.02_21.51.46.png": [
        ["7", "246", "215", "780", "615"],
        ["811", "573", "663", "1,612", "698"],
        ["515", "2,154", "504", "499", "448"],
        ["402", "1,109", "497", "1,562", "544"],
    ],
    "Screenshot_2026.11.02_21.51.51.png": [
        ["15", "25", "164", "134", "40"],
        ["329", "237", "38", "84", "24"],
        ["40", "13", "15", "4", "14"],
        ["2", "8", "100", "15", "18"],
    ],
    "Screenshot_2026.11.02_21.51.56.png": [
        ["14", "1", "4", "13", "11"],
        ["3", "1", "135", "2", "120"],
        ["120", "6", "1", "1", "1"],
    ],
}

COUNT_BAND_TOP_RATIO = 0.69
COUNT_BAND_BOTTOM_RATIO = 0.97
COUNT_DARK_THRESHOLD = 110
GLYPH_W = 16
GLYPH_H = 20
GLYPH_MAX_VARIANTS = 8
COUNT_RE = re.compile(r"^\d{1,3}(,\d{3})*$")


class _Component:
    __slots__ = ("x0", "y0", "x1", "y1", "area")

    def __init__(self, x0: int, y0: int, x1: int, y1: int, area: int):
        self.x0 = x0
        self.y0 = y0
        self.x1 = x1
        self.y1 = y1
        self.area = area

    @property
    def width(self) -> int:
        return self.x1 - self.x0 + 1

    @property
    def height(self) -> int:
        return self.y1 - self.y0 + 1

    @property
    def bottom(self) -> int:
        return self.y1


def _components(gray: Image.Image) -> list[_Component]:
    """暗い画素の4近傍連結成分を返す。"""
    width, height = gray.size
    pixels = gray.load()
    dark = [[pixels[x, y] < COUNT_DARK_THRESHOLD for x in range(width)] for y in range(height)]
    seen = [[False] * width for _ in range(height)]
    result: list[_Component] = []
    for sy in range(height):
        for sx in range(width):
            if not dark[sy][sx] or seen[sy][sx]:
                continue
            stack = [(sx, sy)]
            seen[sy][sx] = True
            x0 = x1 = sx
            y0 = y1 = sy
            area = 0
            while stack:
                x, y = stack.pop()
                area += 1
                x0 = min(x0, x)
                x1 = max(x1, x)
                y0 = min(y0, y)
                y1 = max(y1, y)
                for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                    if 0 <= nx < width and 0 <= ny < height and dark[ny][nx] and not seen[ny][nx]:
                        seen[ny][nx] = True
                        stack.append((nx, ny))
            result.append(_Component(x0, y0, x1, y1, area))
    return result


def _pick_line(components: list[_Component], size: int) -> list[_Component] | None:
    """所持数の数字が並ぶ1行分の成分を選ぶ。"""
    min_h = int(size * 0.085)
    max_h = int(size * 0.155)
    candidates = [
        c
        for c in components
        if min_h <= c.height <= max_h
        and c.width <= int(size * 0.15)
        and 40 <= c.area <= 500
    ]
    if not candidates:
        return None
    best: list[_Component] = []
    for anchor in candidates:
        group = [c for c in candidates if abs(c.bottom - anchor.bottom) <= 2]
        if len(group) < len(best):
            continue
        tops = [c.y0 for c in group]
        if max(tops) - min(tops) > 4:
            continue
        if len(group) > len(best):
            best = group
    return best or None


def _glyph_image(band: Image.Image, component: _Component) -> Image.Image:
    x0 = max(0, component.x0 - 1)
    y0 = max(0, component.y0 - 1)
    x1 = min(band.width, component.x1 + 2)
    y1 = min(band.height, component.y1 + 2)
    glyph = band.crop((x0, y0, x1, y1)).resize(
        (GLYPH_W, GLYPH_H), Image.LANCZOS
    )
    return glyph


def extract_count_glyphs(
    slot: Image.Image, label: str
) -> list[tuple[str, Image.Image]] | None:
    """1マス分の所持数から (文字, グリフ画像) の並びを取り出す。"""
    size = slot.width
    band = slot.crop(
        (
            0,
            int(size * COUNT_BAND_TOP_RATIO),
            size,
            int(size * COUNT_BAND_BOTTOM_RATIO),
        )
    ).convert("L")
    components = _components(band)
    line = _pick_line(components, size)
    if not line:
        return None

    expected_digits = len(label.replace(",", ""))
    digits: list[_Component] = []
    for anchor in line:
        group = [c for c in line if abs(c.bottom - anchor.bottom) <= 2]
        if len(group) == expected_digits:
            digits = group
            break
    if len(digits) != expected_digits and len(line) == expected_digits:
        digits = line
    if len(digits) != expected_digits:
        return None
    digits.sort(key=lambda c: c.x0)

    expected_commas = label.count(",")
    commas: list[_Component] = []
    if expected_commas:
        left = digits[0].x0 - 2
        right = digits[-1].x1 + 2
        baseline = max(c.bottom for c in digits)
        commas = [
            c
            for c in components
            if c.height <= 12
            and c.width <= 9
            and c.area >= 5
            and left <= c.x0 <= right
            and baseline - 2 <= c.bottom <= baseline + 8
            and not (c.bottom == baseline and c.height > 12)
        ]
        if len(commas) != expected_commas:
            return None

    ordered: list[tuple[int, str, _Component]] = []
    for c in digits:
        ordered.append((c.x0, "digit", c))
    for c in commas:
        ordered.append((c.x0, "comma", c))
    ordered.sort(key=lambda item: item[0])

    chars = list(label)
    if len(chars) != len(ordered):
        return None
    result: list[tuple[str, Image.Image]] = []
    for char, (_, kind, component) in zip(chars, ordered):
        if (char == ",") != (kind == "comma"):
            return None
        result.append((char, _glyph_image(band, component)))
    return result


def count_templates(screenshots: dict[str, Image.Image]) -> dict:
    variants: dict[str, list[bytes]] = {str(d): [] for d in range(10)}
    variants[","] = []
    used = 0
    skipped: list[str] = []

    def load(filename: str) -> Image.Image:
        if filename not in screenshots:
            path = IMAGES / filename
            image = Image.open(path).convert("RGB")
            image.filename = filename
            screenshots[filename] = image
        return screenshots[filename]

    for filename, rows in COUNT_SAMPLES.items():
        tops = ROW_TOPS[filename]
        if len(rows) > len(tops):
            raise ValueError(f"{filename}: 行数が ROW_TOPS より多いです")
        for row, labels in enumerate(rows):
            if len(labels) != 5:
                raise ValueError(f"{filename}: 行 {row} の個数が5列ではありません")
            for col, label in enumerate(labels):
                if not COUNT_RE.match(label):
                    raise ValueError(f"{filename}: 不正な個数表記 {label!r}")
                slot = crop_slot(load(filename), row, col)
                glyphs = extract_count_glyphs(slot, label)
                if glyphs is None:
                    skipped.append(f"{filename} 行{row} 列{col} ({label})")
                    continue
                used += 1
                for char, image in glyphs:
                    raw = image.tobytes()
                    bucket = variants[char]
                    if raw not in bucket and len(bucket) < GLYPH_MAX_VARIANTS:
                        bucket.append(raw)

    missing = [char for char, items in variants.items() if not items]
    if missing:
        raise ValueError("数字テンプレートが不足しています: " + ", ".join(missing))

    classes = {}
    for char in [str(d) for d in range(10)] + [","]:
        classes[char] = [
            {"data": base64.b64encode(raw).decode("ascii")} for raw in variants[char]
        ]

    if skipped and len(skipped) > 5:
        print(
            f"注意: 個数サンプル {len(skipped)} 件をスキップしました",
            file=sys.stderr,
        )
    print(f"個数サンプル: {used} 件使用 / {len(skipped)} 件スキップ")

    return {
        "size": [GLYPH_W, GLYPH_H],
        "threshold": COUNT_DARK_THRESHOLD,
        "classes": classes,
    }


def load_materials() -> list[dict]:
    with (DOCS / "素材テーブル.json").open(encoding="utf-8") as f:
        return json.load(f)["materials"]


def crop_slot(screenshot: Image.Image, row: int, col: int) -> Image.Image:
    tops = ROW_TOPS[screenshot.filename]
    if row >= len(tops):
        raise ValueError(f"{screenshot.filename}: 行 {row} は存在しません")
    x = SLOT_X0 + SLOT_PITCH_X * col
    y = tops[row]
    return screenshot.crop((x, y, x + SOURCE_SIZE, y + SOURCE_SIZE))


ICON_ALIASES = {
    "バラバラの基板": "バラバラの基版",
    "パリパリの金箔": "バリバリの金箔",
    "ウィンクウィンク": "ウインクウインク",
}


def item_icon_path(name: str) -> Path:
    path = ITEMS / f"{name}.png"
    if not path.exists():
        path = ITEMS / f"{ICON_ALIASES.get(name, name)}.png"
    if not path.exists():
        raise FileNotFoundError(f"アイコンが見つかりません: {name}")
    return path


def item_icon(name: str) -> Image.Image:
    """docs/items のクリーンな 187x187 アイコン（等倍）。"""
    return Image.open(item_icon_path(name)).convert("RGB")


def icon_image(name: str) -> Image.Image:
    """カード全体テンプレート用に 170x170 へ揃えたアイコン。"""
    return item_icon(name).resize((SOURCE_SIZE, SOURCE_SIZE), Image.LANCZOS)


def _estimate_background(image: Image.Image) -> tuple[int, int, int]:
    """カードの最頻色を背景色とみなす。

    アイコンは多色なので、全面の最頻色（量子化）はほぼカード背景になる。
    下端の所持数と外周の枠は避ける。
    """
    width, height = image.size
    pixels = image.load()
    counts: dict[int, int] = {}
    totals: dict[int, list[int]] = {}
    for y in range(int(height * 0.04), int(height * 0.76), 2):
        for x in range(int(width * 0.04), int(width * 0.96), 2):
            r, g, b = pixels[x, y]
            key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
            counts[key] = counts.get(key, 0) + 1
            total = totals.get(key)
            if total is None:
                totals[key] = [r, g, b]
            else:
                total[0] += r
                total[1] += g
                total[2] += b
    if not counts:
        return (255, 255, 255)
    key = max(counts, key=counts.get)
    n = counts[key]
    r, g, b = totals[key]
    return (r // n, g // n, b // n)


def _background_mask(
    image: Image.Image, background: tuple[int, int, int], threshold: int
) -> bytearray:
    """背景色に近い画素を 1 にしたマスク。

    画像の枠に囲まれたカード内の背景も消すため、外周からの連結では絞らない。
    """
    width, height = image.size
    pixels = image.load()
    mask = bytearray(width * height)
    br, bg, bb = background
    limit = threshold * threshold
    for y in range(height):
        row = y * width
        for x in range(width):
            r, g, b = pixels[x, y]
            dr = r - br
            dg = g - bg
            db = b - bb
            if dr * dr + dg * dg + db * db <= limit:
                mask[row + x] = 1
    return mask


def _drop_structural_bands(
    mask: bytearray, width: int, x0: int, x1: int, y0: int, y1: int
) -> None:
    """カード下端の棚や側面の影など、検索範囲をほぼ横断する帯を背景扱いにする。

    この帯がアイコンや数字とつながると、連結成分が検索範囲の端まで届いてしまい
    「枠」として捨てられなくなる。先に帯を切っておくと成分が分離する。
    """
    search_w = x1 - x0
    search_h = y1 - y0
    if search_w <= 0 or search_h <= 0:
        return
    for y in range(y0, y1):
        row = y * width
        count = 0
        for x in range(x0, x1):
            if not mask[row + x]:
                count += 1
        if count >= search_w * 0.85:
            for x in range(x0, x1):
                mask[row + x] = 1
    for x in range(x0, x1):
        count = 0
        for y in range(y0, y1):
            if not mask[y * width + x]:
                count += 1
        if count >= search_h * 0.85:
            for y in range(y0, y1):
                mask[y * width + x] = 1


def _digit_top(image: Image.Image) -> int:
    """所持数の数字の上端（画像座標）を返す。見つからなければ 0。

    実行時の readQuantity（tools/site/recognizer.js）の暗い数字パスと同じ
    条件で数字の成分を拾い、ベースラインが揃った組のうち最も良いものを選ぶ。
    数字の無いカードでは 0 を返す。
    """
    rgb = image.convert("RGB")
    width, height = rgb.size
    gray = rgb.convert("L")
    x0, x1 = int(width * 0.02), int(width * 0.98)
    y0 = int(height * 0.58)
    y1 = min(height, int(height * 0.995))
    bw = x1 - x0
    bh = y1 - y0
    if bw < 4 or bh < 4:
        return 0

    pixels = gray.load()
    mask = bytearray(bw * bh)
    for y in range(y0, y1):
        row = (y - y0) * bw
        for x in range(x0, x1):
            if pixels[x, y] < 110:
                mask[row + (x - x0)] = 1

    visited = bytearray(bw * bh)
    components: list[tuple[int, int, int, int, int]] = []
    for sy in range(bh):
        for sx in range(bw):
            start = sy * bw + sx
            if visited[start] or not mask[start]:
                continue
            visited[start] = 1
            stack = [start]
            area = 0
            min_x = max_x = sx
            min_y = max_y = sy
            while stack:
                index = stack.pop()
                lx = index % bw
                ly = index // bw
                area += 1
                min_x = min(min_x, lx)
                max_x = max(max_x, lx)
                min_y = min(min_y, ly)
                max_y = max(max_y, ly)
                for nx, ny in ((lx - 1, ly), (lx + 1, ly), (lx, ly - 1), (lx, ly + 1)):
                    if not (0 <= nx < bw and 0 <= ny < bh):
                        continue
                    neighbour = ny * bw + nx
                    if visited[neighbour]:
                        continue
                    visited[neighbour] = 1
                    if mask[neighbour]:
                        stack.append(neighbour)
            components.append(
                (x0 + min_x, y0 + min_y, x0 + max_x, y0 + max_y, area)
            )

    min_h = height * 0.045
    max_h = height * 0.24
    max_w = height * 0.22
    min_area = max(6, int(height * height * 0.0008))
    lower_start = y0 + bh * 0.45
    candidates = []
    for comp_x0, comp_y0, comp_x1, comp_y1, area in components:
        ch = comp_y1 - comp_y0 + 1
        cw = comp_x1 - comp_x0 + 1
        if ch < min_h or ch > max_h or cw > max_w:
            continue
        if area < min_area or comp_y1 < lower_start:
            continue
        if ch < height * 0.06 and cw < height * 0.05:
            continue
        candidates.append((comp_x0, comp_y0, comp_x1, comp_y1))
    if not candidates:
        return 0

    tolerance = max(1, round(height * 0.02))
    groups: list[dict] = []
    for comp in candidates:
        bottom = comp[3]
        group = next(
            (g for g in groups if abs(g["bottom"] - bottom) <= tolerance), None
        )
        if group is None:
            group = {"bottom": bottom, "items": []}
            groups.append(group)
        group["items"].append(comp)

    center_x = x0 + bw / 2
    best: dict | None = None
    best_score = float("-inf")
    for group in groups:
        items = sorted(group["items"], key=lambda c: c[0])
        if len(items) > 8:
            continue
        left = items[0][0]
        right = items[-1][2]
        center_penalty = abs((left + right) / 2 - center_x) / (bw * 0.5)
        tops = [item[1] for item in items]
        top_penalty = (max(tops) - min(tops)) / (height * 0.03)
        score = len(items) * 2 - center_penalty * 1.5 - top_penalty * 2
        if score > best_score:
            best_score = score
            best = group
    if best is None:
        return 0
    return min(item[1] for item in best["items"])


def normalize_icon(image: Image.Image, clip_digit_band: bool = False) -> Image.Image:
    """カードからアイコン部分だけを切り出し、白背景の 96x96 に揃える。

    枠や角丸の縁（検索範囲の端までつながる成分）は捨てる。
    実行時（tools/site/recognizer.js の normalizeIcon）と同じ考え方。
    clip_digit_band はスクショのマスから切り出すとき用。所持数の数字が
    台座を介してアイコンと連結するため、数字帯より下を切り落とす。
    """
    rgba = image.convert("RGBA")
    width, height = rgba.size
    # 透明な角丸は背景色で埋めてから判定する（黒い縁にならないように）。
    base = Image.new("RGB", rgba.size, (255, 255, 255))
    base.paste(rgba, (0, 0), rgba)
    background = _estimate_background(base)
    flat = Image.new("RGB", rgba.size, background)
    flat.paste(rgba, (0, 0), rgba)
    mask = _background_mask(flat, background, ICON_BG_THRESHOLD)

    x0, x1 = int(width * 0.08), int(width * 0.92)
    y0, y1 = int(height * 0.08), int(height * 0.98)
    search_w = x1 - x0
    search_h = y1 - y0
    _drop_structural_bands(mask, width, x0, x1, y0, y1)

    labels = [0] * (search_w * search_h)
    components: list[dict] = []
    visited = bytearray(search_w * search_h)
    min_component = max(4, int(search_w * search_h * 0.0015))
    for sy in range(search_h):
        for sx in range(search_w):
            start = sy * search_w + sx
            if visited[start]:
                continue
            visited[start] = 1
            if mask[(y0 + sy) * width + (x0 + sx)]:
                continue
            label = len(components) + 1
            stack = [start]
            size = 0
            cmin_x = cmax_x = x0 + sx
            cmin_y = cmax_y = y0 + sy
            touches_edge = False
            while stack:
                index = stack.pop()
                labels[index] = label
                lx = index % search_w
                ly = index // search_w
                px, py = x0 + lx, y0 + ly
                size += 1
                cmin_x = min(cmin_x, px)
                cmax_x = max(cmax_x, px)
                cmin_y = min(cmin_y, py)
                cmax_y = max(cmax_y, py)
                if px in (x0, x1 - 1) or py in (y0, y1 - 1):
                    touches_edge = True
                for nx, ny in (
                    (lx - 1, ly),
                    (lx + 1, ly),
                    (lx, ly - 1),
                    (lx, ly + 1),
                ):
                    if not (0 <= nx < search_w and 0 <= ny < search_h):
                        continue
                    neighbour = ny * search_w + nx
                    if visited[neighbour]:
                        continue
                    visited[neighbour] = 1
                    if not mask[(y0 + ny) * width + (x0 + nx)]:
                        stack.append(neighbour)
            components.append(
                {
                    "size": size,
                    "min_x": cmin_x,
                    "max_x": cmax_x,
                    "min_y": cmin_y,
                    "max_y": cmax_y,
                    "edge": touches_edge,
                }
            )

    keep_mask = bytearray(width * height)
    min_x, min_y = width, height
    max_x = max_y = -1
    vmin_x, vmin_y = width, height
    vmax_x = vmax_y = -1
    flat_pixels = flat.load()
    kept = False
    # 所持数の数字はカードの下側に描かれる。数字の上端が分かれば、そこから下は
    # アイコンではない。台座や白フチを介して数字が連結していても切り分けられる。
    clip_bottom = height - 1
    if clip_digit_band:
        digit_top = _digit_top(image)
        if digit_top > 0:
            limit = max(0, digit_top - 1)
            if limit >= int(height * 0.62):
                clip_bottom = limit
    for index, component in enumerate(components, 1):
        if component["edge"] or component["size"] < min_component:
            continue
        comp_h = component["max_y"] - component["min_y"] + 1
        if component["min_y"] > clip_bottom:
            continue
        digit_like = (
            component["min_y"] >= int(height * 0.6)
            and comp_h <= int(height * 0.22)
        )
        if digit_like:
            continue
        bottom = min(component["max_y"], clip_bottom)
        kept = True
        min_x = min(min_x, component["min_x"])
        max_x = max(max_x, component["max_x"])
        min_y = min(min_y, component["min_y"])
        max_y = max(max_y, bottom)
        for sy in range(component["min_y"], bottom + 1):
            row = sy * width
            for sx in range(component["min_x"], component["max_x"] + 1):
                if labels[(sy - y0) * search_w + (sx - x0)] == index:
                    keep_mask[row + sx] = 1
                    r, g, b = flat_pixels[sx, sy]
                    if max(255 - r, 255 - g, 255 - b) > 32:
                        vmin_x = min(vmin_x, sx)
                        vmax_x = max(vmax_x, sx)
                        vmin_y = min(vmin_y, sy)
                        vmax_y = max(vmax_y, sy)

    # カード側のアイコンには白いフチやグローが付く。白に近い画素まで bbox に
    # 入れると余白が広がり、docs アイコン由来の参照と拡大率がずれる。
    # 色の付いた画素だけで bbox を取り直し、十分な大きさがあれば採用する。
    if kept and vmax_x >= vmin_x and vmax_y >= vmin_y:
        vivid_w = vmax_x - vmin_x + 1
        vivid_h = vmax_y - vmin_y + 1
        full_w = max_x - min_x + 1
        full_h = max_y - min_y + 1
        if (
            vivid_w * vivid_h >= full_w * full_h * 0.35
            and vivid_w >= full_w * 0.6
            and vivid_h >= full_h * 0.6
        ):
            min_x, max_x = vmin_x, vmax_x
            min_y, max_y = vmin_y, vmax_y

    if not kept:
        # 前景が取れない／カード全面を覆う場合は中央の正方形にフォールバック。
        side = int(min(width, height) * 0.68)
        left = (width - side) // 2
        top = int(height * 0.42) - side // 2
        top = max(0, min(top, height - side))
        return base.crop((left, top, left + side, top + side)).resize(
            (ICON_SIZE, ICON_SIZE), Image.LANCZOS
        )

    side = int(max(max_x - min_x + 1, max_y - min_y + 1) * (1 + 2 * ICON_MARGIN))
    side = min(side, width, height)
    center_x = (min_x + max_x) // 2
    center_y = (min_y + max_y) // 2
    left = max(0, min(center_x - side // 2, width - side))
    top = max(0, min(center_y - side // 2, height - side))

    out = Image.new("RGB", (side, side), (255, 255, 255))
    out_pixels = out.load()
    source_pixels = flat.load()
    for y in range(side):
        source_y = top + y
        row = source_y * width
        for x in range(side):
            if keep_mask[row + left + x]:
                out_pixels[x, y] = source_pixels[left + x, source_y]
    return out.resize((ICON_SIZE, ICON_SIZE), Image.LANCZOS)


def icon_data_url(image: Image.Image) -> str:
    """正規化済みアイコンを WebP で埋め込む（PNG より小さく、ブラウザ対応も広い）。"""
    from io import BytesIO

    out = BytesIO()
    image.convert("RGB").save(out, format="WEBP", quality=88, method=6)
    encoded = base64.b64encode(out.getvalue()).decode("ascii")
    return "data:image/webp;base64," + encoded



def to_data_url(image: Image.Image) -> str:
    from io import BytesIO

    out = BytesIO()
    image.convert("RGB").resize((TEMPLATE_SIZE, TEMPLATE_SIZE), Image.LANCZOS).save(
        out, format="PNG", optimize=True
    )
    encoded = base64.b64encode(out.getvalue()).decode("ascii")
    return "data:image/png;base64," + encoded


def build() -> tuple[list[dict], list[dict], dict]:
    materials = load_materials()
    names = {material["name"] for material in materials}
    missing = names - set(SOURCES)
    extra = set(SOURCES) - names
    if missing:
        raise ValueError("テンプレートの割り当てがありません: " + ", ".join(sorted(missing)))
    if extra:
        raise ValueError("素材テーブルにない名前があります: " + ", ".join(sorted(extra)))
    overlap = set(SOURCES) & set(EXTRA_SOURCES)
    if overlap:
        raise ValueError("計算対象と対象外の両方にあります: " + ", ".join(sorted(overlap)))

    screenshots: dict[str, Image.Image] = {}

    def load(filename: str) -> Image.Image:
        if filename not in screenshots:
            path = IMAGES / filename
            if not path.exists():
                raise FileNotFoundError(f"スクショが見つかりません: {path}")
            image = Image.open(path).convert("RGB")
            image.filename = filename
            screenshots[filename] = image
        return screenshots[filename]

    def image_for(source) -> tuple[Image.Image, bool]:
        if source[0] == "icon":
            return icon_image(source[1]), True
        filename, row, col = source
        return crop_slot(load(filename), row, col), False

    def icon_source(name: str, source) -> tuple[Image.Image, bool] | None:
        """クリーンなアイコンを優先し、無ければスクショのマスから作る。

        戻り値の bool はスクショ由来かどうか（所持数の数字を避けるため）。
        """
        try:
            return item_icon(name), False
        except FileNotFoundError:
            if source[0] == "icon":
                return None
        filename, row, col = source
        return crop_slot(load(filename), row, col), True

    templates = []
    icons = []
    for material in materials:
        name = material["name"]
        source = SOURCES[name]
        image, fallback = image_for(("icon", name) if source[0] == "icon" else source)
        templates.append(
            {
                "id": material["id"],
                "name": name,
                "level": material["level"],
                "fallback": fallback,
                "ignored": False,
                "data": to_data_url(image),
            }
        )
        icon = icon_source(name, source)
        if icon is not None:
            icon_image_data, from_screenshot = icon
            icons.append(
                {
                    "id": material["id"],
                    "name": name,
                    "level": material["level"],
                    "ignored": False,
                    "data": icon_data_url(
                        normalize_icon(
                            icon_image_data, from_screenshot
                        )
                    ),
                }
            )

    for name, source in EXTRA_SOURCES.items():
        image, _ = image_for(source)
        templates.append(
            {
                "id": None,
                "name": name,
                "level": -1,
                "fallback": False,
                "ignored": True,
                "data": to_data_url(image),
            }
        )
        icon = icon_source(name, source)
        if icon is not None:
            icon_image_data, from_screenshot = icon
            icons.append(
                {
                    "id": None,
                    "name": name,
                    "level": -1,
                    "ignored": True,
                    "data": icon_data_url(
                        normalize_icon(
                            icon_image_data, from_screenshot
                        )
                    ),
                }
            )

    counts = count_templates(screenshots)
    return templates, icons, counts


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="素材テンプレートを生成する")
    parser.add_argument(
        "--check",
        action="store_true",
        help="書き込まず、既存の templates.json と一致するか確認する",
    )
    args = parser.parse_args(argv)

    try:
        templates, icons, counts = build()
    except (OSError, ValueError, KeyError) as exc:
        print(f"エラー: {exc}", file=sys.stderr)
        return 1

    payload = {
        "version": 3,
        "size": TEMPLATE_SIZE,
        "sourceSize": SOURCE_SIZE,
        "iconSize": ICON_SIZE,
        "templates": templates,
        "icons": icons,
        "counts": counts,
    }
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    data = text.encode("utf-8")

    if args.check:
        if not OUT.exists():
            print(f"エラー: {OUT} がありません", file=sys.stderr)
            return 1
        if OUT.read_bytes() != data:
            print(
                "エラー: templates.json が生成結果と一致しません。"
                "build_templates.py を実行し直してください。",
                file=sys.stderr,
            )
            return 1
        print("OK: templates.json は最新です")
        return 0

    OUT.write_bytes(data)
    fallback = [t["name"] for t in templates if t["fallback"]]
    print(
        f"{OUT.relative_to(ROOT)} を書き出しました"
        f"（カード{len(templates)}件 / アイコン{len(icons)}件）"
    )
    if fallback:
        print("スクショに無いためアイコンから生成: " + ", ".join(fallback))
    print(f"サイズ: {len(data):,} bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
