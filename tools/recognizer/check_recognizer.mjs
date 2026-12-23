import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const recognizer = require("../site/recognizer.js");
const core = recognizer.core;

const dir = process.argv[2];
if (!dir) {
  console.error("使い方: node check_recognizer.mjs <作業ディレクトリ>");
  process.exit(1);
}

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
}

function readRgba(name) {
  const buffer = fs.readFileSync(path.join(dir, name));
  return new Uint8ClampedArray(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength
  );
}

const cases = readJson("cases.json");
const templateMeta = readJson("templates-meta.json");
const templateBuffer = fs.readFileSync(path.join(dir, "templates.rgba"));
const iconsMeta = readJson("icons-meta.json");
const iconsBuffer = fs.readFileSync(path.join(dir, "icons.rgba"));
const counts = core.decodeCountPack(readJson("counts.json"));

const templates = templateMeta.map((entry) => {
  const size = entry.size;
  const bytes = new Uint8ClampedArray(
    templateBuffer.buffer,
    templateBuffer.byteOffset + entry.offset,
    size * size * 4
  );
  return {
    id: entry.id,
    name: entry.name,
    level: entry.level,
    ignored: entry.ignored,
    fallback: entry.fallback,
    feature: core.createFeature(bytes, size, size, 0, 0, size, size)
  };
});

// ブラウザ版 loadTemplatePack と同じ手順でアイコン特徴を作り、名前で紐づける。
const icons = [];
for (const entry of iconsMeta) {
  const bytes = new Uint8ClampedArray(
    iconsBuffer.buffer,
    iconsBuffer.byteOffset + entry.offset,
    entry.width * entry.height * 4
  );
  const descriptor = core.iconDescriptor(bytes, entry.width, entry.height);
  if (!descriptor) {
    console.error(`NG: アイコンを作れませんでした ${entry.name}`);
    continue;
  }
  icons.push({ id: entry.id, name: entry.name, level: entry.level, descriptor });
}
const iconByName = new Map(icons.map((icon) => [icon.name, icon]));
let iconTemplates = 0;
for (const template of templates) {
  const icon = iconByName.get(template.name);
  if (!icon) continue;
  template.iconFeature = icon.descriptor.feature;
  template.iconHist = icon.descriptor.hist;
  template.iconColorGrid = icon.descriptor.colorGrid;
  iconTemplates++;
}

let failures = 0;
let checkedCells = 0;

if (!counts) {
  console.error("NG: 数字テンプレートを読み込めませんでした");
  process.exit(1);
}

for (const testCase of cases) {
  const rgba = readRgba(`${testCase.file}.rgba`);
  const detected = core.detectGridAuto(
    rgba,
    testCase.width,
    testCase.height,
    null
  );
  const label = testCase.file;

  if (!detected) {
    console.error(`${label}: NG 格子を検出できませんでした`);
    failures++;
    continue;
  }

  const gridErrors = [];
  if (detected.cols !== testCase.cols) {
    gridErrors.push(`列 ${detected.cols} (期待 ${testCase.cols})`);
  }
  if (detected.rows !== testCase.rows) {
    gridErrors.push(`行 ${detected.rows} (期待 ${testCase.rows})`);
  }
  if (Math.abs(detected.x - testCase.x) > 2) {
    gridErrors.push(`x ${detected.x} (期待 ${testCase.x})`);
  }
  if (Math.abs(detected.y - testCase.y) > 2) {
    gridErrors.push(`y ${detected.y} (期待 ${testCase.y})`);
  }
  if (Math.abs(detected.pitchX - testCase.pitchX) > 2) {
    gridErrors.push(`ピッチX ${detected.pitchX}`);
  }
  if (Math.abs(detected.pitchY - testCase.pitchY) > 2) {
    gridErrors.push(`ピッチY ${detected.pitchY}`);
  }
  if (gridErrors.length) {
    console.error(`${label}: NG 格子 — ${gridErrors.join(", ")}`);
    failures++;
    continue;
  }

  const results = core.recognize(
    rgba,
    testCase.width,
    testCase.height,
    detected,
    detected.cols,
    detected.rows,
    templates,
    detected.pitchX,
    detected.pitchY,
    counts
  );
  const byKey = new Map();
  for (const result of results) {
    byKey.set(`${result.row}:${result.col}`, result);
  }

  const itemErrors = [];
  for (const [key, expected] of Object.entries(testCase.items)) {
    const result = byKey.get(key);
    if (!result) {
      itemErrors.push(`${key} がありません (期待 ${expected})`);
      continue;
    }
    const actual = result.top ? result.top.name : "(なし)";
    if (actual !== expected) {
      itemErrors.push(`${key} ${actual} (期待 ${expected})`);
    }
    checkedCells++;
  }

  const quantityErrors = [];
  for (const [key, expected] of Object.entries(testCase.counts)) {
    const result = byKey.get(key);
    const actual =
      result && result.quantity ? result.quantity.value : null;
    if (actual !== expected) {
      quantityErrors.push(`${key} ${actual} (期待 ${expected})`);
    }
    checkedCells++;
  }

  if (itemErrors.length || quantityErrors.length) {
    failures++;
    console.error(`${label}: NG`);
    if (itemErrors.length) {
      console.error("  素材: " + itemErrors.join(" / "));
    }
    if (quantityErrors.length) {
      console.error("  個数: " + quantityErrors.join(" / "));
    }
  } else {
    console.log(
      `${label}: OK ${detected.cols}x${detected.rows} ` +
        `(x=${detected.x}, y=${detected.y}, pitch=${detected.pitchX}x${detected.pitchY})`
    );
  }
}

console.log(
  failures
    ? `${failures}件のスクショで失敗しました`
    : `すべて成功（${checkedCells}セルを検証）`
);
process.exit(failures ? 1 : 0);
