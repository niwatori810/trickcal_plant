# trickcal_plant
トリッカルの工場の素材要求数を計算するwebサイトです
https://niwatori810.github.io/trickcal_plant/
これがサイト
https://github.com/niwatori810/trickcal_plant
ここがリポジトリ

## 構成

- `docs/index.html` — 公開ページ（生成物。直接編集しない）
- `docs/素材テーブル.json` — 素材とレシピ
- `docs/トリッカル生産ラボ - 必要素材.json` — 生産ラボの必要素材
- `docs/トリッカル研究素材まとめ - 必要素材.json` — 研究12段階の必要素材
- `tools/site/template.html` / `style.css` / `app.js` / `recognizer.js` — 画面とスクショ読み取りの元ファイル
- `docs/recognizer/templates.json` — スクショ読み取り用テンプレート（生成物）
- `tools/recognizer/build_templates.py` — スクショからテンプレートを生成
- `tools/build_site.py` — データと画面の元ファイルから `docs/index.html` を生成

## バージョン・公開日

バージョンと公開日は `tools/site/template.html` の情報モーダル（`#info-dialog`）で管理しています。更新したら `docs/index.html` を再生成してください。

## 再生成

データや画面を変更したら、リポジトリ直下で:

```bash
uv run --no-project python tools/build_site.py
```

`docs/index.html` が再生成されます。生成物が最新か確認するだけなら:

```bash
uv run --no-project python tools/build_site.py --check
```

`--check` は書き込まず、差分があれば非0で終了します。データの不整合もここで検出します。`docs/index.html` を手で編集した場合、上書きは拒否されます（`--force` で強制）。

生成物はデータとアイコンを埋め込んだ単一HTMLなので、`docs/index.html` を直接開いても動作します。

## スクショ読み取り

インベントリ画面のスクリーンショットをドロップすると、素材グリッドの行・列、アイコン、所持数を自動で読み取ります。行・列の入力は不要です。うまく検出できない場合は、グリッド全体をドラッグで囲んでから「格子を再検出」を押してください。

照合はカードから素材アイコンだけを切り出して行います。まず純 JavaScript（Canvas + 正規化 NCC + 色ヒストグラム + 数字テンプレート）で候補を絞り、初回の「読み取る」で OpenCV.js を CDN から遅延読み込みして、上位候補を特徴点（ORB）で再ランキングします。OpenCV.js を読み込めない場合は純 JS の結果で続行します。オフラインで使う場合は `tools/site/recognizer.js` の `OPENCV_URLS` をローカル配置に変更してください。

1位と2位のスコア差が小さいセルは「判別不可」として素材名を確定しません。結果一覧の候補から選び直せます。

テンプレートは `docs/images/` の `Screenshot_2026.11.02_21.51.*.png` から生成します。ゲームのUIやフォントが変わったら:

```bash
uv run --no-project --with pillow python tools/recognizer/build_templates.py
uv run --no-project --with pillow python tools/recognizer/build_templates.py --check
```

読み取り精度の確認（5枚のスクショで格子・素材・所持数を検証）:

```bash
uv run --no-project --with pillow python tools/recognizer/check_recognizer.py
```