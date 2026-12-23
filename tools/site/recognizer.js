/* スクリーンショットから所持素材を読み取る試作モジュール。
 *
 * 照合はテンプレートのエッジ画像どうしの NCC（正規化相互相関）。
 * 背景色やカウント帯の影響を避けるため、下端 25% と外枠はマスクする。
 * テンプレートは docs/recognizer/templates.json を実行時に取得する。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.TrickcalRecognizer = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var FEATURE_SIZE = 48;
  var ICON_SIZE = 96;
  // 1920x1080 のスクショで、マスのピッチ 180px に対して中身が 170px。
  // 格子検出がカードの実寸を返さない場合のフォールバック。
  var SLOT_RATIO = 170 / 180;
  var MASK_LEFT = 2;
  var MASK_RIGHT = FEATURE_SIZE - 2;
  var MASK_TOP = 2;
  var MASK_BOTTOM = Math.floor(FEATURE_SIZE * 0.75);
  var MASK_COUNT = (MASK_RIGHT - MASK_LEFT) * (MASK_BOTTOM - MASK_TOP);
  var EMPTY_ENERGY = 0.7;
  var EMPTY_SCORE = 0.42;
  var HIGH_SCORE = 0.78;
  var HIGH_MARGIN = 0.06;
  var MID_SCORE = 0.58;
  var UNKNOWN_SCORE = 0.42;
  var UNKNOWN_MARGIN = 0.03;
  var TEMPLATE_URL = "recognizer/templates.json";

  // アイコン正規化（背景除去）のパラメータ。
  var ICON_BG_THRESHOLD = 48;
  var ICON_GRADIENT_GUARD = 20;
  var ICON_MARGIN = 0.12;

  // 照合スコアの重み。base はアイコン NCC と色、final は ORB を足す。
  var ICON_NCC_WEIGHT = 0.62;
  var ICON_COLOR_WEIGHT = 0.38;
  var FINAL_NCC_WEIGHT = 0.45;
  var FINAL_COLOR_WEIGHT = 0.2;
  var FINAL_ORB_WEIGHT = 0.35;

  // 所持数の数字はカード下端。帯はピッチ基準で決める。
  var COUNT_BAND_TOP_RATIO = 0.58;
  var COUNT_BAND_BOTTOM_RATIO = 0.995;
  var COUNT_MIN_HEIGHT_RATIO = 0.045;
  var COUNT_MAX_HEIGHT_RATIO = 0.24;
  var COUNT_MAX_WIDTH_RATIO = 0.22;
  var COUNT_MIN_SCORE = 0.55;
  // OpenCV.js（公式サイトはホットリンクを弾くことがあるので CDN を優先）。
  var OPENCV_URLS = [
    "https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js",
    "https://unpkg.com/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js"
  ];

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function grayAt(rgba, width, x, y) {
    var i = (y * width + x) * 4;
    return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  }

  function bilinear(rgba, width, height, fx, fy) {
    var x0 = Math.floor(fx);
    var y0 = Math.floor(fy);
    var wx = fx - x0;
    var wy = fy - y0;
    var x1 = x0 + 1;
    var y1 = y0 + 1;
    x0 = clamp(x0, 0, width - 1);
    x1 = clamp(x1, 0, width - 1);
    y0 = clamp(y0, 0, height - 1);
    y1 = clamp(y1, 0, height - 1);
    var g00 = grayAt(rgba, width, x0, y0);
    var g10 = grayAt(rgba, width, x1, y0);
    var g01 = grayAt(rgba, width, x0, y1);
    var g11 = grayAt(rgba, width, x1, y1);
    var top = g00 + (g10 - g00) * wx;
    var bottom = g01 + (g11 - g01) * wx;
    return top + (bottom - top) * wy;
  }

  function resizeGray(rgba, width, height, sx, sy, sw, sh) {
    var size = FEATURE_SIZE;
    var out = new Float32Array(size * size);
    if (!(sw > 0) || !(sh > 0)) return out;
    var stepX = sw / size;
    var stepY = sh / size;
    for (var oy = 0; oy < size; oy++) {
      var fy = sy + (oy + 0.5) * stepY - 0.5;
      for (var ox = 0; ox < size; ox++) {
        var fx = sx + (ox + 0.5) * stepX - 0.5;
        out[oy * size + ox] = bilinear(rgba, width, height, fx, fy);
      }
    }
    return out;
  }

  function featureFromGray(gray) {
    var size = FEATURE_SIZE;
    var grad = new Float32Array(size * size);
    var energySum = 0;
    for (var y = 1; y < size - 1; y++) {
      for (var x = 1; x < size - 1; x++) {
        var i = y * size + x;
        var gx = gray[i + 1] - gray[i - 1];
        var gy = gray[i + size] - gray[i - size];
        var value = Math.sqrt(gx * gx + gy * gy);
        grad[i] = value;
        if (
          x >= MASK_LEFT &&
          x < MASK_RIGHT &&
          y >= MASK_TOP &&
          y < MASK_BOTTOM
        ) {
          energySum += value;
        }
      }
    }

    var mean = 0;
    for (var my = MASK_TOP; my < MASK_BOTTOM; my++) {
      for (var mx = MASK_LEFT; mx < MASK_RIGHT; mx++) {
        mean += grad[my * size + mx];
      }
    }
    mean /= MASK_COUNT;

    var variance = 0;
    for (var vy = MASK_TOP; vy < MASK_BOTTOM; vy++) {
      for (var vx = MASK_LEFT; vx < MASK_RIGHT; vx++) {
        var d = grad[vy * size + vx] - mean;
        variance += d * d;
      }
    }
    variance /= MASK_COUNT;
    var std = Math.sqrt(variance);
    if (!(std > 1e-5)) return null;

    var values = new Float32Array(size * size);
    for (var ny = MASK_TOP; ny < MASK_BOTTOM; ny++) {
      for (var nx = MASK_LEFT; nx < MASK_RIGHT; nx++) {
        var index = ny * size + nx;
        values[index] = (grad[index] - mean) / std;
      }
    }

    return {
      values: values,
      energy: energySum / MASK_COUNT
    };
  }

  function createFeature(rgba, width, height, sx, sy, sw, sh) {
    if (!(sw >= 2) || !(sh >= 2)) return null;
    var gray = resizeGray(rgba, width, height, sx, sy, sw, sh);
    return featureFromGray(gray);
  }

  // ---------- アイコンの正規化と色特徴 ----------

  function resizeRgbBuffer(src, sw, sh, outW, outH) {
    var out = new Uint8ClampedArray(outW * outH * 3);
    if (!(sw > 0) || !(sh > 0)) return out;
    var stepX = sw / outW;
    var stepY = sh / outH;
    for (var oy = 0; oy < outH; oy++) {
      var fy = (oy + 0.5) * stepY - 0.5;
      var y0 = Math.floor(fy);
      var wy = fy - y0;
      var y1 = y0 + 1;
      y0 = clamp(y0, 0, sh - 1);
      y1 = clamp(y1, 0, sh - 1);
      for (var ox = 0; ox < outW; ox++) {
        var fx = (ox + 0.5) * stepX - 0.5;
        var x0 = Math.floor(fx);
        var wx = fx - x0;
        var x1 = x0 + 1;
        x0 = clamp(x0, 0, sw - 1);
        x1 = clamp(x1, 0, sw - 1);
        var i00 = (y0 * sw + x0) * 3;
        var i10 = (y0 * sw + x1) * 3;
        var i01 = (y1 * sw + x0) * 3;
        var i11 = (y1 * sw + x1) * 3;
        var o = (oy * outW + ox) * 3;
        for (var c = 0; c < 3; c++) {
          var top = src[i00 + c] + (src[i10 + c] - src[i00 + c]) * wx;
          var bottom = src[i01 + c] + (src[i11 + c] - src[i01 + c]) * wx;
          out[o + c] = top + (bottom - top) * wy;
        }
      }
    }
    return out;
  }

  // 白背景の RGB 画像から、勾配特徴・色ヒストグラム・3x3 平均色を作る。
  function descriptorFromRgb(rgb, size) {
    var length = size * size;
    var gray = new Float32Array(length);
    var histAll = new Float32Array(64);
    var histForeground = new Float32Array(64);
    var gridSum = new Float32Array(27);
    var gridCount = new Float32Array(9);
    var nonWhite = 0;

    for (var i = 0; i < length; i++) {
      var p = i * 3;
      var r = rgb[p];
      var g = rgb[p + 1];
      var b = rgb[p + 2];
      gray[i] = 0.299 * r + 0.587 * g + 0.114 * b;
      var bin = ((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6);
      histAll[bin] += 1;
      var white = r > 245 && g > 245 && b > 245;
      if (!white) {
        histForeground[bin] += 1;
        nonWhite++;
      }
      var x = i % size;
      var y = (i - x) / size;
      var cell =
        Math.min(2, Math.floor((y * 3) / size)) * 3 +
        Math.min(2, Math.floor((x * 3) / size));
      if (!white) {
        gridSum[cell * 3] += r;
        gridSum[cell * 3 + 1] += g;
        gridSum[cell * 3 + 2] += b;
        gridCount[cell] += 1;
      }
    }

    var gray48 = resizeGrayArray(
      gray,
      size,
      size,
      0,
      0,
      size,
      size,
      FEATURE_SIZE,
      FEATURE_SIZE
    );
    var feature = featureFromGray(gray48);
    if (!feature) return null;

    // 白背景は比較に寄与しないので、前景が十分あれば前景だけで正規化する。
    var useForeground = nonWhite > length * 0.05;
    var hist = useForeground ? histForeground : histAll;
    var total = useForeground ? nonWhite : length;
    for (var h = 0; h < 64; h++) hist[h] /= total;

    var colorGrid = new Float32Array(27);
    for (var c = 0; c < 9; c++) {
      var n = gridCount[c];
      if (n > 0) {
        colorGrid[c * 3] = gridSum[c * 3] / n;
        colorGrid[c * 3 + 1] = gridSum[c * 3 + 1] / n;
        colorGrid[c * 3 + 2] = gridSum[c * 3 + 2] / n;
      } else {
        colorGrid[c * 3] = 255;
        colorGrid[c * 3 + 1] = 255;
        colorGrid[c * 3 + 2] = 255;
      }
    }

    return { feature: feature, hist: hist, colorGrid: colorGrid };
  }

  // templates.json の icons（すでに白背景 96x96）から特徴を作る。
  function iconDescriptor(rgba, width, height) {
    if (!(width > 0) || !(height > 0)) return null;
    var rgb = new Uint8ClampedArray(width * height * 3);
    for (var i = 0; i < width * height; i++) {
      var p = i * 4;
      rgb[i * 3] = rgba[p];
      rgb[i * 3 + 1] = rgba[p + 1];
      rgb[i * 3 + 2] = rgba[p + 2];
    }
    var resized = resizeRgbBuffer(rgb, width, height, ICON_SIZE, ICON_SIZE);
    var stats = descriptorFromRgb(resized, ICON_SIZE);
    if (!stats) return null;
    return {
      size: ICON_SIZE,
      rgb: resized,
      feature: stats.feature,
      hist: stats.hist,
      colorGrid: stats.colorGrid
    };
  }

  // カードのセルからアイコン部分を切り出し、白背景 96x96 に正規化する。
  function normalizeIcon(rgba, width, height, rect, digitTop) {
    var rx = clamp(Math.round(rect.x), 0, width - 1);
    var ry = clamp(Math.round(rect.y), 0, height - 1);
    var rw = clamp(Math.round(rect.w), 1, width - rx);
    var rh = clamp(Math.round(rect.h), 1, height - ry);
    if (rw < 12 || rh < 12) return null;

    // カード内の最頻色を背景色にする。アイコンは多色なので背景が勝つ。
    var counts = Object.create(null);
    var sums = Object.create(null);
    var sx0 = rx + Math.floor(rw * 0.05);
    var sx1 = rx + Math.floor(rw * 0.95);
    var sy0 = ry + Math.floor(rh * 0.05);
    var sy1 = ry + Math.floor(rh * 0.72);
    for (var sy = sy0; sy < sy1; sy += 2) {
      for (var sx = sx0; sx < sx1; sx += 2) {
        var si = (sy * width + sx) * 4;
        var sr = rgba[si];
        var sg = rgba[si + 1];
        var sb = rgba[si + 2];
        var key = ((sr >> 4) << 8) | ((sg >> 4) << 4) | (sb >> 4);
        counts[key] = (counts[key] || 0) + 1;
        var sum = sums[key];
        if (!sum) sums[key] = [sr, sg, sb];
        else {
          sum[0] += sr;
          sum[1] += sg;
          sum[2] += sb;
        }
      }
    }
    var bestKey = -1;
    var bestCount = -1;
    for (var k in counts) {
      if (counts[k] > bestCount) {
        bestCount = counts[k];
        bestKey = k;
      }
    }
    var bg = sums[bestKey] || [255, 255, 255];
    var br = bg[0] / bestCount;
    var bgc = bg[1] / bestCount;
    var bb = bg[2] / bestCount;

    // 背景色に近い画素を白にする。輪郭は残す。
    var mask = new Uint8Array(rw * rh);
    var bgLimit = ICON_BG_THRESHOLD * ICON_BG_THRESHOLD;
    for (var y = 0; y < rh; y++) {
      var gy = ry + y;
      for (var x = 0; x < rw; x++) {
        var gx = rx + x;
        var pi = (gy * width + gx) * 4;
        var pr = rgba[pi];
        var pg = rgba[pi + 1];
        var pb = rgba[pi + 2];
        var dr = pr - br;
        var dg = pg - bgc;
        var db = pb - bb;
        if (dr * dr + dg * dg + db * db > bgLimit) continue;
        mask[y * rw + x] = 1;
      }
    }

    var bx0 = rx + Math.floor(rw * 0.08);
    var bx1 = rx + Math.floor(rw * 0.92);
    var by0 = ry + Math.floor(rh * 0.08);
    var by1 = ry + Math.floor(rh * 0.98);
    var searchW = Math.max(0, bx1 - bx0);
    var searchH = Math.max(0, by1 - by0);

    // カード下端の棚や側面の影など、検索範囲をほぼ横断する帯は背景扱いにする。
    // 帯がアイコンとつながると、連結成分が端まで届いて枠として捨てられなくなる。
    if (searchW > 0 && searchH > 0) {
      for (var bandY = by0; bandY < by1; bandY++) {
        var bandRow = (bandY - ry) * rw;
        var bandCount = 0;
        for (var bandX = bx0; bandX < bx1; bandX++) {
          if (!mask[bandRow + (bandX - rx)]) bandCount++;
        }
        if (bandCount >= searchW * 0.85) {
          for (var fillX = bx0; fillX < bx1; fillX++) {
            mask[bandRow + (fillX - rx)] = 1;
          }
        }
      }
      for (var bandX2 = bx0; bandX2 < bx1; bandX2++) {
        var columnCount = 0;
        for (var bandY2 = by0; bandY2 < by1; bandY2++) {
          if (!mask[(bandY2 - ry) * rw + (bandX2 - rx)]) columnCount++;
        }
        if (columnCount >= searchH * 0.85) {
          for (var fillY = by0; fillY < by1; fillY++) {
            mask[(fillY - ry) * rw + (bandX2 - rx)] = 1;
          }
        }
      }
    }

    var minX = width;
    var minY = height;
    var maxX = -1;
    var maxY = -1;
    var keepMask = new Uint8Array(rw * rh);

    // カードの枠線や影は検索範囲の端までつながる輪郭になる。端に触れる成分は捨てる。
    // 下端の小さな成分は所持数の数字なので、アイコンの bbox には入れない。
    if (searchW > 0 && searchH > 0) {
      var visited = new Uint8Array(searchW * searchH);
      var labels = new Int32Array(searchW * searchH);
      var stack = new Int32Array(searchW * searchH);
      var comps = [];
      var labelCount = 1;
      var minComponent = Math.max(4, Math.round(searchW * searchH * 0.0015));

      for (var cy0 = by0; cy0 < by1; cy0++) {
        var rowStart = (cy0 - by0) * searchW;
        for (var cx0 = bx0; cx0 < bx1; cx0++) {
          var startIndex = rowStart + (cx0 - bx0);
          if (visited[startIndex]) continue;
          visited[startIndex] = 1;
          if (mask[(cy0 - ry) * rw + (cx0 - rx)]) continue;

          var top = 0;
          stack[top++] = startIndex;
          var size = 0;
          var cminX = cx0;
          var cmaxX = cx0;
          var cminY = cy0;
          var cmaxY = cy0;
          var touchesEdge = false;
          while (top > 0) {
            var index = stack[--top];
            labels[index] = labelCount;
            var lx = index % searchW;
            var ly = (index - lx) / searchW;
            var px = bx0 + lx;
            var py = by0 + ly;
            size++;
            if (px < cminX) cminX = px;
            if (px > cmaxX) cmaxX = px;
            if (py < cminY) cminY = py;
            if (py > cmaxY) cmaxY = py;
            if (
              px === bx0 ||
              px === bx1 - 1 ||
              py === by0 ||
              py === by1 - 1
            ) {
              touchesEdge = true;
            }
            if (lx > 0) {
              var leftIndex = index - 1;
              if (!visited[leftIndex]) {
                visited[leftIndex] = 1;
                if (!mask[(py - ry) * rw + (px - 1 - rx)]) {
                  stack[top++] = leftIndex;
                }
              }
            }
            if (lx < searchW - 1) {
              var rightIndex = index + 1;
              if (!visited[rightIndex]) {
                visited[rightIndex] = 1;
                if (!mask[(py - ry) * rw + (px + 1 - rx)]) {
                  stack[top++] = rightIndex;
                }
              }
            }
            if (ly > 0) {
              var upIndex = index - searchW;
              if (!visited[upIndex]) {
                visited[upIndex] = 1;
                if (!mask[(py - 1 - ry) * rw + (px - rx)]) {
                  stack[top++] = upIndex;
                }
              }
            }
            if (ly < searchH - 1) {
              var downIndex = index + searchW;
              if (!visited[downIndex]) {
                visited[downIndex] = 1;
                if (!mask[(py + 1 - ry) * rw + (px - rx)]) {
                  stack[top++] = downIndex;
                }
              }
            }
          }

          comps.push({
            size: size,
            minX: cminX,
            maxX: cmaxX,
            minY: cminY,
            maxY: cmaxY,
            edge: touchesEdge
          });
          labelCount++;
        }
      }

      var kept = new Uint8Array(labelCount);
      var keptBottom = new Int32Array(labelCount);
      var keptAny = false;
      // 所持数の数字はカードの下側に描かれる。OCR で数字の上端が分かっていれば、
      // そこから下はアイコンではない。台座や白フチを介して数字がアイコンと
      // 連結していても、数字帯より下を切り落としてアイコンだけを取り出す。
      var clipBottom = ry + rh - 1;
      if (digitTop > 0) {
        var digitLimit = clamp(Math.round(digitTop) - 1, ry, ry + rh - 1);
        if (digitLimit >= ry + Math.floor(rh * 0.62)) {
          clipBottom = digitLimit;
        }
      }
      for (var ci = 1; ci < labelCount; ci++) {
        var comp = comps[ci - 1];
        if (comp.edge || comp.size < minComponent) continue;
        var compW = comp.maxX - comp.minX + 1;
        var compH = comp.maxY - comp.minY + 1;
        // 数字帯より下だけの成分はアイコンではない。
        if (comp.minY > clipBottom) continue;
        // 下端にある背の低い成分は所持数の数字（連結した文字列を含む）。
        var digitLike = comp.minY >= ry + rh * 0.6 && compH <= rh * 0.22;
        if (digitLike) continue;
        var bottom = comp.maxY > clipBottom ? clipBottom : comp.maxY;
        kept[ci] = 1;
        keptBottom[ci] = bottom;
        keptAny = true;
        if (comp.minX < minX) minX = comp.minX;
        if (comp.maxX > maxX) maxX = comp.maxX;
        if (comp.minY < minY) minY = comp.minY;
        if (bottom > maxY) maxY = bottom;
      }

      var vminX = width;
      var vminY = height;
      var vmaxX = -1;
      var vmaxY = -1;
      if (keptAny) {
        for (var ky = 0; ky < searchH; ky++) {
          var scanY = by0 + ky;
          var keepRow = (scanY - ry) * rw;
          var labelRow = ky * searchW;
          for (var kx = 0; kx < searchW; kx++) {
            var label = labels[labelRow + kx];
            if (label && kept[label] && scanY <= keptBottom[label]) {
              keepMask[keepRow + (bx0 + kx - rx)] = 1;
              var pixelIndex = (scanY * width + (bx0 + kx)) * 4;
              var nearWhite = Math.max(
                255 - rgba[pixelIndex],
                255 - rgba[pixelIndex + 1],
                255 - rgba[pixelIndex + 2]
              );
              if (nearWhite > 32) {
                if (bx0 + kx < vminX) vminX = bx0 + kx;
                if (bx0 + kx > vmaxX) vmaxX = bx0 + kx;
                if (scanY < vminY) vminY = scanY;
                if (scanY > vmaxY) vmaxY = scanY;
              }
            }
          }
        }
      } else {
        // 内側に何も残らなかったときは、端に触れる成分も含めた全体を使う。
        for (var fy = by0; fy < by1; fy++) {
          var maskRowF = (fy - ry) * rw;
          for (var fx = bx0; fx < bx1; fx++) {
            if (mask[maskRowF + (fx - rx)]) continue;
            keepMask[maskRowF + (fx - rx)] = 1;
            if (fx < minX) minX = fx;
            if (fx > maxX) maxX = fx;
            if (fy < minY) minY = fy;
            if (fy > maxY) maxY = fy;
          }
        }
      }
    }

    // カード側のアイコンには白いフチやグローが付く。白に近い画素まで bbox に
    // 入れると余白が広がり、docs アイコン由来の参照と拡大率がずれる。
    // 色の付いた画素だけで bbox を取り直し、十分な大きさがあれば採用する。
    if (vmaxX >= vminX && vmaxY >= vminY && maxX >= minX) {
      var vividW = vmaxX - vminX + 1;
      var vividH = vmaxY - vminY + 1;
      var fullW = maxX - minX + 1;
      var fullH = maxY - minY + 1;
      if (
        vividW * vividH >= fullW * fullH * 0.35 &&
        vividW >= fullW * 0.6 &&
        vividH >= fullH * 0.6
      ) {
        minX = vminX;
        maxX = vmaxX;
        minY = vminY;
        maxY = vmaxY;
      }
    }

    var found = maxX >= minX && maxY >= minY;
    var area = found ? (maxX - minX + 1) * (maxY - minY + 1) : 0;
    if (!found || area < rw * rh * 0.02 || area > rw * rh * 0.72) {
      var fallbackW = Math.max(8, Math.round(rw * 0.66));
      var fallbackH = Math.max(8, Math.round(rh * 0.66));
      minX = rx + Math.round((rw - fallbackW) / 2);
      maxX = Math.min(rx + rw - 1, minX + fallbackW - 1);
      minY = ry + Math.round(rh * 0.4 - fallbackH / 2);
      maxY = Math.min(ry + rh - 1, minY + fallbackH - 1);
      minX = clamp(minX, rx, rx + rw - 1);
      minY = clamp(minY, ry, ry + rh - 1);
    }

    var side = Math.round(
      Math.max(maxX - minX + 1, maxY - minY + 1) * (1 + 2 * ICON_MARGIN)
    );
    side = Math.max(8, Math.min(side, rw, rh));
    var centerX = Math.round((minX + maxX) / 2);
    var centerY = Math.round((minY + maxY) / 2);
    var left = clamp(centerX - Math.floor(side / 2), rx, rx + rw - side);
    var top = clamp(centerY - Math.floor(side / 2), ry, ry + rh - side);

    var crop = new Uint8ClampedArray(side * side * 3);
    crop.fill(255);
    for (var oy = 0; oy < side; oy++) {
      var sourceY = top + oy;
      var sourceRow = (sourceY - ry) * rw;
      for (var ox = 0; ox < side; ox++) {
        var sourceX = left + ox;
        if (!keepMask[sourceRow + (sourceX - rx)]) continue;
        var from = (sourceY * width + sourceX) * 4;
        var to = (oy * side + ox) * 3;
        crop[to] = rgba[from];
        crop[to + 1] = rgba[from + 1];
        crop[to + 2] = rgba[from + 2];
      }
    }

    var rgb = resizeRgbBuffer(crop, side, side, ICON_SIZE, ICON_SIZE);
    var stats = descriptorFromRgb(rgb, ICON_SIZE);
    if (!stats) return null;
    return {
      rect: { x: left, y: top, w: side, h: side },
      size: ICON_SIZE,
      rgb: rgb,
      feature: stats.feature,
      hist: stats.hist,
      colorGrid: stats.colorGrid
    };
  }

  function histogramIntersection(a, b) {
    var sum = 0;
    for (var i = 0; i < a.length; i++) sum += Math.min(a[i], b[i]);
    return sum;
  }

  function colorGridSimilarity(a, b) {
    var sum = 0;
    for (var i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return 1 - sum / (27 * 255);
  }

  function colorSimilarity(query, template) {
    return (
      0.65 * histogramIntersection(query.hist, template.iconHist) +
      0.35 * colorGridSimilarity(query.colorGrid, template.iconColorGrid)
    );
  }

  // アイコン特徴だけで全テンプレートを比較する。上位 limit 件を返す。
  function matchIcons(descriptor, templates, limit) {
    var scores = [];
    for (var t = 0; t < templates.length; t++) {
      var template = templates[t];
      if (!template.iconFeature) continue;
      var ncc = Math.max(
        0,
        scoreFeature(descriptor.feature, template.iconFeature)
      );
      var color = colorSimilarity(descriptor, template);
      scores.push({
        index: t,
        id: template.id,
        name: template.name,
        level: template.level,
        ignored: !!template.ignored,
        ncc: ncc,
        color: color,
        orb: 0,
        score: ICON_NCC_WEIGHT * ncc + ICON_COLOR_WEIGHT * color
      });
    }
    scores.sort(function (a, b) {
      return b.score - a.score;
    });
    return scores.slice(0, limit || 12);
  }

  function profileFromRgba(rgba, width, height, roi) {
    var x0 = clamp(Math.round(roi.x), 0, width - 1);
    var y0 = clamp(Math.round(roi.y), 0, height - 1);
    var x1 = clamp(Math.round(roi.x + roi.w), x0 + 1, width);
    var y1 = clamp(Math.round(roi.y + roi.h), y0 + 1, height);
    var w = x1 - x0;
    var h = y1 - y0;
    var cols = new Float64Array(w);
    var rows = new Float64Array(h);

    // 勾配を1パスで集計する。端は範囲内にクランプする。
    for (var y = 1; y < h - 1; y++) {
      var rowSum = 0;
      for (var x = 1; x < w - 1; x++) {
        var i = (y0 + y) * width + (x0 + x);
        var gxc = Math.abs(grayAt(rgba, width, x0 + x + 1, y0 + y) - grayAt(rgba, width, x0 + x - 1, y0 + y));
        var gyc = Math.abs(grayAt(rgba, width, x0 + x, y0 + y + 1) - grayAt(rgba, width, x0 + x, y0 + y - 1));
        cols[x] += gxc;
        rowSum += gyc;
      }
      rows[y] = rowSum;
    }

    return { cols: cols, rows: rows, w: w, h: h, x: x0, y: y0 };
  }

  function autocorrelation(profile, minLag, maxLag) {
    var mean = 0;
    for (var i = 0; i < profile.length; i++) mean += profile[i];
    mean /= profile.length;

    var variance = 0;
    for (var v = 0; v < profile.length; v++) {
      var d = profile[v] - mean;
      variance += d * d;
    }
    variance /= profile.length;
    if (!(variance > 1e-6)) return null;

    var bestLag = minLag;
    var bestValue = -Infinity;
    var upper = Math.min(maxLag, profile.length - 2);
    for (var lag = minLag; lag <= upper; lag++) {
      var sum = 0;
      var n = profile.length - lag;
      for (var j = 0; j < n; j++) {
        sum += (profile[j] - mean) * (profile[j + lag] - mean);
      }
      var value = sum / n / variance;
      if (value > bestValue) {
        bestValue = value;
        bestLag = lag;
      }
    }

    // 2倍・3倍の周期を拾った場合は基本周期に戻す。
    for (var div = 2; div <= 4; div++) {
      var subLag = Math.round(bestLag / div);
      if (subLag < minLag) break;
      var subSum = 0;
      var subN = profile.length - subLag;
      for (var k = 0; k < subN; k++) {
        subSum += (profile[k] - mean) * (profile[k + subLag] - mean);
      }
      var subValue = subSum / subN / variance;
      if (subValue > bestValue * 0.75) {
        bestLag = subLag;
        bestValue = subValue;
        break;
      }
    }

    return { lag: bestLag, value: bestValue };
  }

  function detectGrid(rgba, width, height, roi) {
    if (!roi || roi.w < 20 || roi.h < 20) return null;
    var profile = profileFromRgba(rgba, width, height, roi);
    var minLag = Math.max(12, Math.floor(Math.min(profile.w, profile.h) / 20));
    var x = autocorrelation(profile.cols, minLag, Math.floor(profile.w / 2));
    var y = autocorrelation(profile.rows, minLag, Math.floor(profile.h / 2));
    if (!x || !y) return null;
    if (x.value < 0.12 || y.value < 0.12) return null;

    var cols = Math.max(1, Math.min(20, Math.round(profile.w / x.lag)));
    var rows = Math.max(1, Math.min(20, Math.round(profile.h / y.lag)));
    return {
      x: profile.x,
      y: profile.y,
      w: profile.w,
      h: profile.h,
      pitchX: x.lag,
      pitchY: y.lag,
      cols: cols,
      rows: rows,
      confidence: Math.min(x.value, y.value)
    };
  }

  function cellRects(roi, cols, rows, pitchX, pitchY, slot) {
    if (!(cols > 0) || !(rows > 0)) return [];
    // ピッチが分かっている場合は ROI の幅で割らない。
    // 余白込みで囲まれても、マスの間隔がズレない。
    var cellW = pitchX > 0 ? pitchX : roi.w / cols;
    var cellH = pitchY > 0 ? pitchY : roi.h / rows;
    // このゲームのグリッドは「マス→隙間」の順。ROI の左上が
    // 最初のマスの外枠なので、セルの左端がそのままマスの左端になる。
    var slotW =
      slot && slot.slotW > 0 ? slot.slotW : cellW * SLOT_RATIO;
    var slotH =
      slot && slot.slotH > 0 ? slot.slotH : cellH * SLOT_RATIO;
    var offsetX = slot && slot.offsetX ? slot.offsetX : 0;
    var offsetY = slot && slot.offsetY ? slot.offsetY : 0;
    var rects = [];
    for (var r = 0; r < rows; r++) {
      for (var c = 0; c < cols; c++) {
        rects.push({
          row: r,
          col: c,
          x: roi.x + c * cellW + offsetX,
          y: roi.y + r * cellH + offsetY,
          w: slotW,
          h: slotH
        });
      }
    }
    return rects;
  }

  // ---------- 全画面からのグリッド自動検出 ----------

  function varianceProfiles(rgba, width, height, rect) {
    var x0 = clamp(Math.round(rect.x), 0, width - 1);
    var y0 = clamp(Math.round(rect.y), 0, height - 1);
    var x1 = clamp(Math.round(rect.x + rect.w), x0 + 1, width);
    var y1 = clamp(Math.round(rect.y + rect.h), y0 + 1, height);
    var w = x1 - x0;
    var h = y1 - y0;
    var colSum = new Float64Array(w);
    var colSq = new Float64Array(w);
    var rowSum = new Float64Array(h);
    var rowSq = new Float64Array(h);

    for (var y = 0; y < h; y++) {
      var rs = 0;
      var rq = 0;
      for (var x = 0; x < w; x++) {
        var i = ((y0 + y) * width + (x0 + x)) * 4;
        var g = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
        colSum[x] += g;
        colSq[x] += g * g;
        rs += g;
        rq += g * g;
      }
      rowSum[y] = rs;
      rowSq[y] = rq;
    }

    var colStd = new Float64Array(w);
    var rowStd = new Float64Array(h);
    for (var cx = 0; cx < w; cx++) {
      var cm = colSum[cx] / h;
      colStd[cx] = Math.sqrt(Math.max(0, colSq[cx] / h - cm * cm));
    }
    for (var ry = 0; ry < h; ry++) {
      var rm = rowSum[ry] / w;
      rowStd[ry] = Math.sqrt(Math.max(0, rowSq[ry] / w - rm * rm));
    }
    return {
      colStd: colStd,
      rowStd: rowStd,
      x: x0,
      y: y0,
      w: w,
      h: h
    };
  }

  function percentileValue(values, ratio) {
    var sorted = Array.prototype.slice.call(values);
    sorted.sort(function (a, b) {
      return a - b;
    });
    if (!sorted.length) return 0;
    var index = clamp(Math.floor(sorted.length * ratio), 0, sorted.length - 1);
    return sorted[index];
  }

  function lowStdRuns(values, ratio, offset) {
    var threshold = percentileValue(values, ratio);
    var runs = [];
    var start = -1;
    for (var i = 0; i <= values.length; i++) {
      var low = i < values.length && values[i] <= threshold;
      if (low && start < 0) {
        start = i;
      } else if (!low && start >= 0) {
        if (i - start >= 3) runs.push([start + offset, i - 1 + offset]);
        start = -1;
      }
    }
    return runs;
  }

  function estimatePitchFromRuns(runs, limit) {
    var diffs = [];
    for (var i = 0; i < runs.length; i++) {
      for (var j = i + 1; j < runs.length; j++) {
        var diff = runs[j][0] - runs[i][0];
        if (diff >= limit * 0.04 && diff <= limit * 0.4) diffs.push(diff);
      }
    }
    if (!diffs.length) return 0;
    diffs.sort(function (a, b) {
      return a - b;
    });
    return diffs[Math.floor(diffs.length / 2)];
  }

  // 低分散の帯（マス同士の隙間）の端から、等間隔に並ぶスロット原点を拾う。
  function bestRunChain(runs, pitch, isColumn) {
    var candidates = [];
    for (var i = 0; i < runs.length; i++) {
      // 列は「隙間の右端+1」がマスの左端。行は隙間の下端がマスの上端。
      var position = isColumn ? runs[i][1] + 1 : runs[i][1];
      if (
        candidates.length &&
        Math.abs(position - candidates[candidates.length - 1]) <= 2
      ) {
        continue;
      }
      candidates.push(position);
    }
    candidates.sort(function (a, b) {
      return a - b;
    });

    var best = [];
    var tolerance = Math.max(3, pitch * 0.08);
    for (var s = 0; s < candidates.length; s++) {
      var chain = [candidates[s]];
      var index = s;
      while (index + 1 < candidates.length) {
        var target = chain[chain.length - 1] + pitch;
        var bestIndex = -1;
        var bestDiff = Infinity;
        for (var k = index + 1; k < candidates.length; k++) {
          var diff = candidates[k] - target;
          if (diff > tolerance) break;
          if (diff < -tolerance) continue;
          if (Math.abs(diff) < bestDiff) {
            bestDiff = Math.abs(diff);
            bestIndex = k;
          }
        }
        if (bestIndex < 0) break;
        chain.push(candidates[bestIndex]);
        index = bestIndex;
      }
      if (chain.length > best.length) best = chain;
    }
    return best;
  }

  // 低分散の端は数pxずれることがある。各候補を一番強いエッジに
  // 寄せ、その中央値ぶんだけ全体を平行移動する。
  function snapChain(chain, profile, offset, pitch) {
    if (!chain.length || !profile.length) return chain;
    var window = Math.max(2, Math.round(pitch * 0.12));
    var deltas = [];
    for (var i = 0; i < chain.length; i++) {
      var center = chain[i] - offset;
      var from = Math.max(0, center - window);
      var to = Math.min(profile.length - 1, center + window);
      var bestIndex = center;
      var bestValue = -1;
      for (var j = from; j <= to; j++) {
        if (profile[j] > bestValue) {
          bestValue = profile[j];
          bestIndex = j;
        }
      }
      deltas.push(bestIndex - center);
    }
    deltas.sort(function (a, b) {
      return a - b;
    });
    var delta = deltas[Math.floor(deltas.length / 2)];
    if (!delta) return chain;
    return chain.map(function (position) {
      return position + delta;
    });
  }

  // 先頭がノイズで数pxずれても、並び全体から原点を推定する。
  function chainOrigin(chain, pitch) {
    if (!chain.length) return 0;
    var offsets = [];
    for (var i = 0; i < chain.length; i++) {
      offsets.push(chain[i] - i * pitch);
    }
    offsets.sort(function (a, b) {
      return a - b;
    });
    return offsets[Math.floor(offsets.length / 2)];
  }

  // チェーンの各位置に対応する「隙間ラン」の幅を中央値で返す。
  function chainGapWidth(runs, chain, isColumn) {
    var widths = [];
    for (var i = 0; i < chain.length; i++) {
      var position = chain[i];
      for (var r = 0; r < runs.length; r++) {
        var end = isColumn ? runs[r][1] + 1 : runs[r][1];
        if (Math.abs(end - position) <= 2) {
          widths.push(runs[r][1] - runs[r][0] + 1);
          break;
        }
      }
    }
    if (!widths.length) return 0;
    widths.sort(function (a, b) {
      return a - b;
    });
    return widths[Math.floor(widths.length / 2)];
  }

  function validPitchAspect(pitchX, pitchY) {
    if (!(pitchX > 0) || !(pitchY > 0)) return false;
    var ratio = pitchX / pitchY;
    return ratio >= 0.7 && ratio <= 1.4;
  }

  function detectGridInRect(rgba, width, height, search) {
    if (search.w < 40 || search.h < 40) return null;

    var profiles = varianceProfiles(rgba, width, height, search);
    var gradient = profileFromRgba(rgba, width, height, search);
    var minLag = Math.max(12, Math.round(Math.min(search.w, search.h) * 0.055));
    var maxLag = Math.max(
      minLag + 4,
      Math.round(Math.min(search.w, search.h) * 0.32)
    );
    var xAuto = autocorrelation(
      gradient.cols,
      minLag,
      Math.min(Math.floor(search.w / 2), maxLag)
    );
    var yAuto = autocorrelation(
      gradient.rows,
      minLag,
      Math.min(Math.floor(search.h / 2), maxLag)
    );

    var runsX = lowStdRuns(profiles.colStd, 0.12, profiles.x);
    var runsY = lowStdRuns(profiles.rowStd, 0.12, profiles.y);
    var pitchX = xAuto ? xAuto.lag : 0;
    var pitchY = yAuto ? yAuto.lag : 0;
    if (!(pitchX > 0)) pitchX = estimatePitchFromRuns(runsX, search.w);
    if (!(pitchY > 0)) pitchY = estimatePitchFromRuns(runsY, search.h);
    if (!(pitchX > 0) || !(pitchY > 0)) return null;

    var maxPitch = Math.min(width, height) * 0.35;
    if (
      pitchX < 24 ||
      pitchY < 24 ||
      pitchX > maxPitch ||
      pitchY > maxPitch
    ) {
      return null;
    }

    // マスは正方形に近い。片方の軸が信用できるなら、もう片方をそれに合わせる。
    if (!validPitchAspect(pitchX, pitchY)) {
      var useX = xAuto && (!yAuto || xAuto.value >= yAuto.value);
      if (useX) pitchY = pitchX;
      else pitchX = pitchY;
      if (!validPitchAspect(pitchX, pitchY)) return null;
    }

    var chainX = bestRunChain(runsX, pitchX, true);
    var chainY = bestRunChain(runsY, pitchY, false);
    if (chainX.length < 2 || chainY.length < 2) return null;
    chainX = snapChain(chainX, gradient.cols, gradient.x, pitchX);
    chainY = snapChain(chainY, gradient.rows, gradient.y, pitchY);

    var gapX = chainGapWidth(runsX, chainX, true);
    var gapY = chainGapWidth(runsY, chainY, false);
    var slotW = gapX > 0 ? pitchX - gapX : pitchX * SLOT_RATIO;
    var slotH = gapY > 0 ? pitchY - gapY : pitchY * SLOT_RATIO;
    slotW = clamp(slotW, pitchX * 0.72, pitchX * 0.995);
    slotH = clamp(slotH, pitchY * 0.72, pitchY * 0.995);

    var cols = 0;
    var x = chainOrigin(chainX, pitchX);
    for (var c = 0; c < chainX.length; c++) {
      var px = x + c * pitchX;
      if (px >= 0 && px + slotW <= width) cols++;
      else break;
    }
    var rows = 0;
    var y = chainOrigin(chainY, pitchY);
    for (var r = 0; r < chainY.length; r++) {
      var py = y + r * pitchY;
      if (py >= 0 && py + slotH <= height) rows++;
      else break;
    }
    if (cols < 1 || rows < 1) return null;
    // 画面のインベントリは 5 列。極端に細かい周期はノイズとみなす。
    if (cols > 12 || rows > 12) return null;

    var confidence = 1;
    if (xAuto) confidence = Math.min(confidence, xAuto.value);
    if (yAuto) confidence = Math.min(confidence, yAuto.value);
    return {
      x: x,
      y: y,
      w: (cols - 1) * pitchX + slotW,
      h: (rows - 1) * pitchY + slotH,
      cols: cols,
      rows: rows,
      pitchX: pitchX,
      pitchY: pitchY,
      slotW: slotW,
      slotH: slotH,
      offsetX: 0,
      offsetY: 0,
      confidence: confidence
    };
  }

  // 格子の探索範囲をいくつか試す。ゲームの素材パネルは画面中央左寄りに
  // あるので、まずそこを探し、見つからなければ画面全体・中央へ広げる。
  function detectGridAuto(rgba, width, height, searchRect) {
    if (searchRect && searchRect.w >= 40 && searchRect.h >= 40) {
      return detectGridInRect(rgba, width, height, searchRect);
    }

    var searches = [
      {
        x: width * 0.18,
        y: height * 0.22,
        w: width * 0.52,
        h: height * 0.75
      },
      { x: 0, y: 0, w: width, h: height },
      {
        x: width * 0.05,
        y: height * 0.08,
        w: width * 0.9,
        h: height * 0.87
      }
    ];

    var best = null;
    var bestScore = -Infinity;
    for (var i = 0; i < searches.length; i++) {
      var result = detectGridInRect(rgba, width, height, searches[i]);
      if (!result) continue;
      if (result.cols < 2 || result.rows < 2) continue;
      if (result.cols * result.rows > 60) continue;
      var score =
        result.cols * result.rows +
        Math.min(1, Math.max(0, result.confidence)) * 5;
      // 既存の素材パネルを優先する（同点なら先の探索範囲を採用）。
      if (score > bestScore) {
        bestScore = score;
        best = result;
      }
    }
    return best;
  }

  // ---------- 所持数（マス下端の数字）の読み取り ----------

  function grayArrayFromRgba(rgba, width, height, x0, y0, w, h) {
    var out = new Float32Array(w * h);
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        out[y * w + x] = grayAt(rgba, width, x0 + x, y0 + y);
      }
    }
    return out;
  }

  function resizeGrayArray(src, sw, sh, sx, sy, cw, ch, outW, outH) {
    var out = new Float32Array(outW * outH);
    if (!(cw > 0) || !(ch > 0)) return out;
    var stepX = cw / outW;
    var stepY = ch / outH;
    for (var oy = 0; oy < outH; oy++) {
      var fy = sy + (oy + 0.5) * stepY - 0.5;
      for (var ox = 0; ox < outW; ox++) {
        var fx = sx + (ox + 0.5) * stepX - 0.5;
        var x0 = Math.floor(fx);
        var y0 = Math.floor(fy);
        var wx = fx - x0;
        var wy = fy - y0;
        var x1 = x0 + 1;
        var y1 = y0 + 1;
        x0 = clamp(x0, 0, sw - 1);
        x1 = clamp(x1, 0, sw - 1);
        y0 = clamp(y0, 0, sh - 1);
        y1 = clamp(y1, 0, sh - 1);
        var top = src[y0 * sw + x0] + (src[y0 * sw + x1] - src[y0 * sw + x0]) * wx;
        var bottom = src[y1 * sw + x0] + (src[y1 * sw + x1] - src[y1 * sw + x0]) * wx;
        out[oy * outW + ox] = top + (bottom - top) * wy;
      }
    }
    return out;
  }

  function normalizeVector(values) {
    var n = values.length;
    var mean = 0;
    for (var i = 0; i < n; i++) mean += values[i];
    mean /= n;
    var variance = 0;
    for (var j = 0; j < n; j++) {
      var d = values[j] - mean;
      variance += d * d;
    }
    variance /= n;
    var std = Math.sqrt(variance);
    if (!(std > 1e-4)) return null;
    var out = new Float32Array(n);
    for (var k = 0; k < n; k++) out[k] = (values[k] - mean) / std;
    return { values: out, std: std };
  }

  function scoreVector(a, b) {
    var sum = 0;
    for (var i = 0; i < a.length; i++) sum += a[i] * b[i];
    return sum / a.length;
  }

  function countComponents(mask, width, height) {
    var seen = new Uint8Array(width * height);
    var stack = new Int32Array(width * height);
    var out = [];
    for (var sy = 0; sy < height; sy++) {
      for (var sx = 0; sx < width; sx++) {
        var start = sy * width + sx;
        if (!mask[start] || seen[start]) continue;
        var top = 0;
        stack[top++] = start;
        seen[start] = 1;
        var x0 = sx;
        var x1 = sx;
        var y0 = sy;
        var y1 = sy;
        var area = 0;
        while (top > 0) {
          var index = stack[--top];
          var x = index % width;
          var y = (index - x) / width;
          area++;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          if (x > 0) {
            var left = index - 1;
            if (mask[left] && !seen[left]) {
              seen[left] = 1;
              stack[top++] = left;
            }
          }
          if (x + 1 < width) {
            var right = index + 1;
            if (mask[right] && !seen[right]) {
              seen[right] = 1;
              stack[top++] = right;
            }
          }
          if (y > 0) {
            var up = index - width;
            if (mask[up] && !seen[up]) {
              seen[up] = 1;
              stack[top++] = up;
            }
          }
          if (y + 1 < height) {
            var down = index + width;
            if (mask[down] && !seen[down]) {
              seen[down] = 1;
              stack[top++] = down;
            }
          }
        }
        out.push({
          x0: x0,
          y0: y0,
          x1: x1,
          y1: y1,
          area: area
        });
      }
    }
    return out;
  }

  function decodeCountPack(raw) {
    if (!raw || !raw.classes) return null;
    var size = raw.size || [16, 20];
    var classes = Object.create(null);
    var chars = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    for (var ci = 0; ci < chars.length; ci++) {
      var char = chars[ci];
      var variants = raw.classes[char] || [];
      var decoded = [];
      for (var vi = 0; vi < variants.length; vi++) {
        var bytes = decodeBase64Bytes(variants[vi].data);
        if (!bytes || bytes.length !== size[0] * size[1]) continue;
        var values = new Float32Array(bytes.length);
        for (var bi = 0; bi < bytes.length; bi++) values[bi] = bytes[bi];
        var normalized = normalizeVector(values);
        if (normalized) decoded.push(normalized);
      }
      if (decoded.length) classes[char] = decoded;
    }
    if (!classes["0"]) return null;
    return {
      width: size[0],
      height: size[1],
      threshold: raw.threshold || 110,
      classes: classes
    };
  }

  function decodeBase64Bytes(text) {
    try {
      if (typeof atob === "function") {
        var binary = atob(text);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
      }
      if (typeof Buffer !== "undefined") {
        return new Uint8Array(Buffer.from(text, "base64"));
      }
    } catch (error) {
      return null;
    }
    return null;
  }

  function classifyGlyph(values, pack) {
    var bestChar = null;
    var bestScore = -2;
    var chars = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    for (var ci = 0; ci < chars.length; ci++) {
      var variants = pack.classes[chars[ci]];
      if (!variants) continue;
      for (var vi = 0; vi < variants.length; vi++) {
        var score = scoreVector(values, variants[vi].values);
        if (score > bestScore) {
          bestScore = score;
          bestChar = chars[ci];
        }
      }
    }
    return bestChar === null ? null : { char: bestChar, score: bestScore };
  }

  function readQuantityFromMask(
    gray,
    bw,
    bh,
    cell,
    bx0,
    by0,
    pitch,
    pack,
    isForeground
  ) {
    var mask = new Uint8Array(bw * bh);
    for (var i = 0; i < gray.length; i++) {
      mask[i] = isForeground(gray[i]) ? 1 : 0;
    }
    var components = countComponents(mask, bw, bh);

    var minH = pitch * COUNT_MIN_HEIGHT_RATIO;
    var maxH = pitch * COUNT_MAX_HEIGHT_RATIO;
    var maxW = pitch * COUNT_MAX_WIDTH_RATIO;
    var minArea = Math.max(6, Math.round(pitch * pitch * 0.0008));
    var lowerStart = by0 + bh * 0.45;

    var candidates = [];
    for (var ci = 0; ci < components.length; ci++) {
      var comp = components[ci];
      var ch = comp.y1 - comp.y0 + 1;
      var cw = comp.x1 - comp.x0 + 1;
      var bottom = by0 + comp.y1;
      if (ch < minH || ch > maxH || cw > maxW) continue;
      if (comp.area < minArea) continue;
      if (bottom < lowerStart) continue;
      // カンマなどの小さな点は数字ではない。
      if (ch < pitch * 0.06 && cw < pitch * 0.05) continue;
      candidates.push(comp);
    }
    if (!candidates.length) return null;

    // 下端が揃った成分を1行の数字としてまとめる。
    var tolerance = Math.max(1, Math.round(pitch * 0.02));
    var groups = [];
    for (var gi = 0; gi < candidates.length; gi++) {
      var candidate = candidates[gi];
      var candidateBottom = by0 + candidate.y1;
      var found = null;
      for (var gg = 0; gg < groups.length; gg++) {
        if (Math.abs(groups[gg].bottom - candidateBottom) <= tolerance) {
          found = groups[gg];
          break;
        }
      }
      if (!found) {
        found = { bottom: candidateBottom, items: [] };
        groups.push(found);
      }
      found.items.push(candidate);
    }

    var centerX = bx0 + bw / 2;
    var bestGroup = null;
    var bestScore = -Infinity;
    for (var bi = 0; bi < groups.length; bi++) {
      var group = groups[bi];
      group.items.sort(function (a, b) {
        return a.x0 - b.x0;
      });
      if (group.items.length > 8) continue;
      var left = bx0 + group.items[0].x0;
      var right = bx0 + group.items[group.items.length - 1].x1;
      var groupCenter = (left + right) / 2;
      var centerPenalty = Math.abs(groupCenter - centerX) / (bw * 0.5);
      var minTop = Infinity;
      var maxTop = -Infinity;
      for (var ti = 0; ti < group.items.length; ti++) {
        minTop = Math.min(minTop, group.items[ti].y0);
        maxTop = Math.max(maxTop, group.items[ti].y0);
      }
      var topPenalty = (maxTop - minTop) / (pitch * 0.03);
      var score = group.items.length * 2 - centerPenalty * 1.5 - topPenalty * 2;
      if (score > bestScore) {
        bestScore = score;
        bestGroup = group;
      }
    }
    if (!bestGroup) return null;

    var digits = "";
    var minScore = 1;
    var margin = 1;
    var groupTop = Infinity;
    var groupLeft = Infinity;
    var groupRight = -Infinity;
    for (var di = 0; di < bestGroup.items.length; di++) {
      var digitComp = bestGroup.items[di];
      if (digitComp.y0 < groupTop) groupTop = digitComp.y0;
      if (digitComp.x0 < groupLeft) groupLeft = digitComp.x0;
      if (digitComp.x1 > groupRight) groupRight = digitComp.x1;
      var cropW = digitComp.x1 - digitComp.x0 + 1 + margin * 2;
      var cropH = digitComp.y1 - digitComp.y0 + 1 + margin * 2;
      var glyph = resizeGrayArray(
        gray,
        bw,
        bh,
        digitComp.x0 - margin,
        digitComp.y0 - margin,
        cropW,
        cropH,
        pack.width,
        pack.height
      );
      var normalized = normalizeVector(glyph);
      if (!normalized) return null;
      var classified = classifyGlyph(normalized.values, pack);
      if (!classified) return null;
      digits += classified.char;
      if (classified.score < minScore) minScore = classified.score;
    }
    if (!digits || digits.length > 8) return null;
    if (minScore < COUNT_MIN_SCORE) return null;

    var value = parseInt(digits, 10);
    if (!isFinite(value)) return null;
    return {
      value: value,
      raw: digits,
      confidence: minScore,
      top: by0 + groupTop,
      left: bx0 + groupLeft,
      right: bx0 + groupRight
    };
  }

  function readQuantity(rgba, width, height, cell, pitchX, pitchY, pack) {
    var empty = {
      value: null,
      raw: "",
      confidence: 0,
      top: 0,
      left: 0,
      right: 0
    };
    if (!pack || !cell) return empty;

    var pitch = pitchY || cell.h;
    var bandW = cell.w || pitchX || pitch;
    var bx0 = clamp(
      Math.round(cell.x + bandW * 0.02),
      0,
      width - 1
    );
    var bx1 = clamp(
      Math.round(cell.x + bandW * 0.98),
      bx0 + 1,
      width
    );
    var by0 = clamp(
      Math.round(cell.y + pitch * COUNT_BAND_TOP_RATIO),
      0,
      height - 1
    );
    var by1 = clamp(
      Math.min(
        Math.round(cell.y + cell.h),
        Math.round(cell.y + pitch * COUNT_BAND_BOTTOM_RATIO)
      ),
      by0 + 1,
      height
    );
    var bw = bx1 - bx0;
    var bh = by1 - by0;
    if (bw < 4 || bh < 4) return empty;

    var gray = grayArrayFromRgba(rgba, width, height, bx0, by0, bw, bh);
    var threshold = pack.threshold || 110;
    var dark = readQuantityFromMask(
      gray,
      bw,
      bh,
      cell,
      bx0,
      by0,
      pitch,
      pack,
      function (value) {
        return value < threshold;
      }
    );
    if (dark) return dark;

    // 明るい数字（暗い背景のカード）にも対応する。
    return (
      readQuantityFromMask(
        gray,
        bw,
        bh,
        cell,
        bx0,
        by0,
        pitch,
        pack,
        function (value) {
          return value > 205;
        }
      ) || empty
    );
  }

  function scoreFeature(feature, templateFeature) {
    var size = FEATURE_SIZE;
    var values = feature.values;
    var tv = templateFeature.values;
    var sum = 0;
    for (var y = MASK_TOP; y < MASK_BOTTOM; y++) {
      var row = y * size;
      for (var x = MASK_LEFT; x < MASK_RIGHT; x++) {
        var i = row + x;
        sum += values[i] * tv[i];
      }
    }
    return sum / MASK_COUNT;
  }

  function matchFeature(feature, templates, limit) {
    var scores = [];
    for (var t = 0; t < templates.length; t++) {
      var template = templates[t];
      scores.push({
        index: t,
        id: template.id,
        name: template.name,
        level: template.level,
        ignored: !!template.ignored,
        score: scoreFeature(feature, template.feature)
      });
    }
    scores.sort(function (a, b) {
      return b.score - a.score;
    });
    return scores.slice(0, limit || 5);
  }

  var COARSE_OFFSETS = [-16, -8, 0, 8, 16];
  var COARSE_SCALES = [0.94, 1.0, 1.06];

  function coarseMatch(rgba, width, height, rect, templates) {
    var best = [];
    for (var i = 0; i < templates.length; i++) {
      best.push({
        index: i,
        score: -2,
        dx: 0,
        dy: 0,
        scale: 1
      });
    }

    for (var si = 0; si < COARSE_SCALES.length; si++) {
      var scale = COARSE_SCALES[si];
      var w = rect.w * scale;
      var h = rect.h * scale;
      for (var oi = 0; oi < COARSE_OFFSETS.length; oi++) {
        var dx = COARSE_OFFSETS[oi];
        for (var oj = 0; oj < COARSE_OFFSETS.length; oj++) {
          var dy = COARSE_OFFSETS[oj];
          var feature = createFeature(
            rgba,
            width,
            height,
            rect.x + dx,
            rect.y + dy,
            w,
            h
          );
          if (!feature) continue;
          for (var t = 0; t < templates.length; t++) {
            var score = scoreFeature(feature, templates[t].feature);
            if (score > best[t].score) {
              best[t].score = score;
              best[t].dx = dx;
              best[t].dy = dy;
              best[t].scale = scale;
            }
          }
        }
      }
    }

    best.sort(function (a, b) {
      return b.score - a.score;
    });
    return best.slice(0, 12);
  }

  function refineMatches(rgba, width, height, rect, templates, coarse) {
    var limit = Math.min(12, coarse.length);
    var best = coarse.slice(0, limit).map(function (candidate) {
      return {
        index: candidate.index,
        score: candidate.score,
        dx: candidate.dx,
        dy: candidate.dy,
        scale: candidate.scale
      };
    });
    var combos = Object.create(null);

    function addCombo(dx, dy, scale) {
      if (dx < -20 || dx > 20 || dy < -20 || dy > 20) return;
      if (scale < 0.88 || scale > 1.12) return;
      var key = dx + "," + dy + "," + scale.toFixed(2);
      if (combos[key]) return;
      combos[key] = { dx: dx, dy: dy, scale: scale };
    }

    for (var i = 0; i < limit; i++) {
      var candidate = best[i];
      for (var oy = -2; oy <= 2; oy++) {
        for (var ox = -2; ox <= 2; ox++) {
          addCombo(
            candidate.dx + ox,
            candidate.dy + oy,
            candidate.scale
          );
        }
      }
      for (var s = -2; s <= 2; s++) {
        addCombo(
          candidate.dx,
          candidate.dy,
          candidate.scale + s * 0.01
        );
      }
    }

    var keys = Object.keys(combos);
    for (var ki = 0; ki < keys.length; ki++) {
      var combo = combos[keys[ki]];
      var feature = createFeature(
        rgba,
        width,
        height,
        rect.x + combo.dx,
        rect.y + combo.dy,
        rect.w * combo.scale,
        rect.h * combo.scale
      );
      if (!feature) continue;
      for (var b = 0; b < limit; b++) {
        var score = scoreFeature(feature, templates[best[b].index].feature);
        if (score > best[b].score + 0.001) {
          best[b].score = score;
          best[b].dx = combo.dx;
          best[b].dy = combo.dy;
          best[b].scale = combo.scale;
        }
      }
    }

    best.sort(function (a, b) {
      return b.score - a.score;
    });
    return best;
  }

  function confidenceOf(top, second) {
    if (!top) return "low";
    var margin = top.score - (second ? second.score : 0);
    if (top.score >= HIGH_SCORE && margin >= HIGH_MARGIN) return "high";
    if (top.score >= MID_SCORE) return "medium";
    return "low";
  }

  function recognize(
    rgba,
    width,
    height,
    roi,
    cols,
    rows,
    templates,
    pitchX,
    pitchY,
    countPack,
    slot
  ) {
    var rects = cellRects(roi, cols, rows, pitchX, pitchY, slot);
    var hasIcons = false;
    for (var t = 0; t < templates.length; t++) {
      if (templates[t].iconFeature) {
        hasIcons = true;
        break;
      }
    }
    var results = [];
    for (var i = 0; i < rects.length; i++) {
      var cellRect = rects[i];
      if (
        cellRect.x + cellRect.w <= 0 ||
        cellRect.y + cellRect.h <= 0 ||
        cellRect.x >= width ||
        cellRect.y >= height
      ) {
        continue;
      }

      var cardFeature = createFeature(
        rgba,
        width,
        height,
        cellRect.x,
        cellRect.y,
        cellRect.w,
        cellRect.h
      );
      var quantity = countPack
        ? readQuantity(
            rgba,
            width,
            height,
            cellRect,
            pitchX,
            pitchY,
            countPack
          )
        : null;
      var descriptor = normalizeIcon(
        rgba,
        width,
        height,
        cellRect,
        quantity ? quantity.top : 0
      );
      var candidates = [];
      var rect = cellRect;

      if (descriptor && hasIcons) {
        candidates = matchIcons(descriptor, templates, 12);
      } else if (cardFeature) {
        // icons が無い旧テンプレートとの互換パス。
        candidates = matchFeature(cardFeature, templates, 20);
        if (cardFeature.energy >= EMPTY_ENERGY && candidates.length) {
          var first = candidates[0];
          var second = candidates[1];
          var easy =
            first &&
            first.score >= 0.92 &&
            (!second || first.score - second.score >= 0.04);
          if (!easy) {
            var coarse = coarseMatch(rgba, width, height, cellRect, templates);
            var refined = refineMatches(
              rgba,
              width,
              height,
              cellRect,
              templates,
              coarse
            );
            var topRefined = refined[0];
            if (topRefined) {
              candidates = refined.slice(0, 12).map(function (candidate) {
                var template = templates[candidate.index];
                return {
                  index: candidate.index,
                  id: template.id,
                  name: template.name,
                  level: template.level,
                  ignored: !!template.ignored,
                  ncc: candidate.score,
                  color: 0,
                  orb: 0,
                  score: candidate.score
                };
              });
              rect = {
                row: cellRect.row,
                col: cellRect.col,
                x: cellRect.x + topRefined.dx,
                y: cellRect.y + topRefined.dy,
                w: cellRect.w * topRefined.scale,
                h: cellRect.h * topRefined.scale
              };
            }
          }
        }
      }

      candidates = candidates.slice(0, 12);
      var top = candidates[0] || null;
      var second = candidates[1] || null;
      var empty =
        !cardFeature ||
        cardFeature.energy < EMPTY_ENERGY ||
        !top ||
        top.score < EMPTY_SCORE;
      var margin = top && second ? top.score - second.score : 0;
      var unknown =
        !empty &&
        (!top ||
          top.score < UNKNOWN_SCORE ||
          (second && margin < UNKNOWN_MARGIN));

      // アイコン正規化のために先に読んだ所持数を、空セル以外で使う。
      if (empty) quantity = null;

      results.push({
        row: cellRect.row,
        col: cellRect.col,
        rect: rect,
        iconRect: descriptor ? descriptor.rect : null,
        descriptor: descriptor,
        candidates: candidates,
        top: top,
        score: top ? top.score : 0,
        margin: margin,
        energy: cardFeature ? cardFeature.energy : 0,
        empty: empty,
        unknown: unknown,
        quantity:
          quantity && quantity.value !== null ? quantity : null,
        confidence: empty ? "low" : confidenceOf(top, second),
        source: "js"
      });
    }
    return results;
  }

  // UI からも同じ関数を参照できるよう、ここで1つのオブジェクトにまとめる。
  var core = {
    FEATURE_SIZE: FEATURE_SIZE,
    ICON_SIZE: ICON_SIZE,
    SLOT_RATIO: SLOT_RATIO,
    createFeature: createFeature,
    featureFromGray: featureFromGray,
    normalizeIcon: normalizeIcon,
    iconDescriptor: iconDescriptor,
    matchIcons: matchIcons,
    colorSimilarity: colorSimilarity,
    profileFromRgba: profileFromRgba,
    autocorrelation: autocorrelation,
    detectGrid: detectGrid,
    detectGridAuto: detectGridAuto,
    varianceProfiles: varianceProfiles,
    lowStdRuns: lowStdRuns,
    bestRunChain: bestRunChain,
    snapChain: snapChain,
    chainGapWidth: chainGapWidth,
    validPitchAspect: validPitchAspect,
    cellRects: cellRects,
    readQuantity: readQuantity,
    decodeCountPack: decodeCountPack,
    matchFeature: matchFeature,
    scoreFeature: scoreFeature,
    coarseMatch: coarseMatch,
    refineMatches: refineMatches,
    recognize: recognize
  };

  // ---------- browser side ----------

  function loadImage(dataUrl, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var timer = null;
      function cleanup() {
        if (timer) clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
      }
      if (timeoutMs) {
        timer = setTimeout(function () {
          cleanup();
          reject(new Error("テンプレート画像の読み込みがタイムアウトしました"));
        }, timeoutMs);
      }
      img.onload = function () {
        cleanup();
        resolve(img);
      };
      img.onerror = function () {
        cleanup();
        reject(new Error("テンプレート画像を読み込めません"));
      };
      img.src = dataUrl;
    });
  }

  function mapLimit(items, limit, iterator) {
    return new Promise(function (resolve, reject) {
      var results = new Array(items.length);
      var nextIndex = 0;
      var active = 0;
      var finished = 0;
      var failed = false;

      function launch() {
        if (failed) return;
        if (finished === items.length) {
          resolve(results);
          return;
        }
        while (active < limit && nextIndex < items.length) {
          (function (index) {
            active++;
            Promise.resolve(iterator(items[index], index)).then(
              function (value) {
                results[index] = value;
                active--;
                finished++;
                launch();
              },
              function (error) {
                failed = true;
                reject(error);
              }
            );
          })(nextIndex);
          nextIndex++;
        }
      }

      launch();
    });
  }

  function imageToRgba(img) {
    var canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  }

  function loadTemplatePack(url, onProgress) {
    var controller =
      typeof AbortController !== "undefined" ? new AbortController() : null;
    var fetchTimer = controller
      ? setTimeout(function () {
          controller.abort();
        }, 15000)
      : null;

    var options = { cache: "no-cache" };
    if (controller) options.signal = controller.signal;

    return fetch(url, options)
      .then(function (response) {
        if (fetchTimer) clearTimeout(fetchTimer);
        if (!response.ok) {
          throw new Error(
            "テンプレートを取得できません（HTTP " +
              response.status +
              " / " +
              url +
              "）"
          );
        }
        return response.json();
      })
      .catch(function (error) {
        if (fetchTimer) clearTimeout(fetchTimer);
        if (
          error &&
          error.message &&
          error.message.indexOf("テンプレートを取得") === 0
        ) {
          throw error;
        }
        throw new Error(
          "テンプレートを取得できません（" +
            url +
            "）: " +
            (error && error.message ? error.message : error)
        );
      })
      .then(function (pack) {
        if (!pack || !Array.isArray(pack.templates) || !pack.templates.length) {
          throw new Error("テンプレートJSONが空です");
        }
        if (onProgress) onProgress(0, pack.templates.length);

        return mapLimit(pack.templates, 6, function (entry, index) {
          return loadImage(entry.data, 3000)
            .then(function (img) {
              var imageData = imageToRgba(img);
              var feature = createFeature(
                imageData.data,
                imageData.width,
                imageData.height,
                0,
                0,
                imageData.width,
                imageData.height
              );
              if (!feature) throw new Error("テンプレートが空です: " + entry.name);
              if (onProgress) onProgress(index + 1, pack.templates.length);
              return {
                id: entry.id,
                name: entry.name,
                level: entry.level,
                ignored: !!entry.ignored,
                fallback: !!entry.fallback,
                feature: feature
              };
            })
            .catch(function (error) {
              // 1枚壊れても全体を止めず、そのテンプレートだけ除外する。
              if (typeof console !== "undefined" && console.warn) {
                console.warn(
                  "テンプレートをスキップ: " + entry.name,
                  error
                );
              }
              if (onProgress) onProgress(index + 1, pack.templates.length);
              return null;
            });
        }).then(function (templates) {
          var valid = templates.filter(function (template) {
            return !!template;
          });
          if (!valid.length) {
            throw new Error("テンプレートを1件も読み込めませんでした");
          }
          if (valid.length < templates.length) {
            if (typeof console !== "undefined" && console.warn) {
              console.warn(
                (templates.length - valid.length) +
                  "件のテンプレートを読み込めませんでした"
              );
            }
          }

          var iconEntries = Array.isArray(pack.icons) ? pack.icons : [];
          if (!iconEntries.length) {
            return {
              version: pack.version,
              size: pack.size,
              templates: valid,
              icons: [],
              counts: decodeCountPack(pack.counts)
            };
          }

          return mapLimit(iconEntries, 6, function (entry) {
            return loadImage(entry.data, 3000)
              .then(function (img) {
                var imageData = imageToRgba(img);
                var descriptor = iconDescriptor(
                  imageData.data,
                  imageData.width,
                  imageData.height
                );
                if (!descriptor) return null;
                return {
                  id: entry.id,
                  name: entry.name,
                  level: entry.level,
                  ignored: !!entry.ignored,
                  data: entry.data,
                  descriptor: descriptor
                };
              })
              .catch(function (error) {
                if (typeof console !== "undefined" && console.warn) {
                  console.warn("アイコンをスキップ: " + entry.name, error);
                }
                return null;
              });
          }).then(function (icons) {
            var validIcons = icons.filter(function (icon) {
              return !!icon;
            });
            var byName = Object.create(null);
            for (var i = 0; i < validIcons.length; i++) {
              byName[validIcons[i].name] = validIcons[i];
            }
            for (var t = 0; t < valid.length; t++) {
              var icon = byName[valid[t].name];
              if (!icon) continue;
              valid[t].iconFeature = icon.descriptor.feature;
              valid[t].iconHist = icon.descriptor.hist;
              valid[t].iconColorGrid = icon.descriptor.colorGrid;
            }
            if (validIcons.length < iconEntries.length) {
              if (typeof console !== "undefined" && console.warn) {
                console.warn(
                  (iconEntries.length - validIcons.length) +
                    "件のアイコンを読み込めませんでした"
                );
              }
            }
            return {
              version: pack.version,
              size: pack.size,
              iconSize: pack.iconSize || ICON_SIZE,
              templates: valid,
              icons: validIcons,
              counts: decodeCountPack(pack.counts)
            };
          });
        });
      });
  }

  var UI = null;
  var TEMPLATE_PROMISE = null;

  function clampQuantity(value) {
    if (value === null || value === undefined || value === "") return null;
    var number = Math.floor(Number(value));
    if (!isFinite(number) || number < 0) return null;
    return Math.min(number, 9999999);
  }

  function setStatus(message) {
    if (UI && UI.status) UI.status.textContent = message || "";
  }

  function showDropError(message) {
    if (!UI || !UI.dropError) return;
    UI.dropError.textContent = message || "";
    UI.dropError.hidden = !message;
  }

  function normalizeRect(x0, y0, x1, y1) {
    var width = UI.image.width;
    var height = UI.image.height;
    var left = clamp(Math.round(Math.min(x0, x1)), 0, width);
    var top = clamp(Math.round(Math.min(y0, y1)), 0, height);
    var right = clamp(Math.round(Math.max(x0, x1)), 0, width);
    var bottom = clamp(Math.round(Math.max(y0, y1)), 0, height);
    return { x: left, y: top, w: right - left, h: bottom - top };
  }

  function bitmapToImage(source) {
    var sourceWidth = source.width || source.naturalWidth;
    var sourceHeight = source.height || source.naturalHeight;
    if (!sourceWidth || !sourceHeight) throw new Error("画像のサイズを取得できません");
    var scale = Math.min(1, 1920 / Math.max(sourceWidth, sourceHeight));
    var width = Math.max(1, Math.round(sourceWidth * scale));
    var height = Math.max(1, Math.round(sourceHeight * scale));
    var canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(source, 0, 0, width, height);
    var imageData = ctx.getImageData(0, 0, width, height);
    if (source.close) source.close();
    return {
      rgba: imageData.data,
      width: width,
      height: height,
      canvas: canvas
    };
  }

  function loadImageViaElement(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        try {
          resolve(bitmapToImage(img));
        } catch (error) {
          reject(error);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("画像を読み込めません"));
      };
      img.src = url;
    });
  }

  function loadImageFile(file) {
    if (typeof createImageBitmap === "function") {
      return createImageBitmap(file).then(bitmapToImage).catch(function () {
        // createImageBitmap が苦手な形式は img 要素で読み直す。
        return loadImageViaElement(file);
      });
    }
    return loadImageViaElement(file);
  }

  function ensureTemplates() {
    if (!UI) return Promise.reject(new Error("UIが初期化されていません"));
    if (UI.templates) return Promise.resolve(UI.templates);
    if (TEMPLATE_PROMISE) return TEMPLATE_PROMISE;
    setStatus("テンプレートを取得中…");
    var url = new URL(TEMPLATE_URL, document.baseURI).href;
    TEMPLATE_PROMISE = loadTemplatePack(url, function (done, total) {
      if (done === 0) {
        setStatus("テンプレートを読み込み中… (0/" + total + ")");
      } else {
        setStatus(
          "テンプレートを読み込み中… (" + done + "/" + total + ")"
        );
      }
    })
      .then(function (pack) {
        UI.templates = pack.templates;
        UI.counts = pack.counts || null;
        UI.icons = pack.icons || [];
        UI.materialIcons = UI.icons;
        UI.orbItems = null;
        UI.orbByName = null;
        setStatus(
          "準備完了（テンプレート " +
            pack.templates.length +
            "件・アイコン " +
            UI.icons.length +
            "件" +
            (pack.counts ? "・数字 " + Object.keys(pack.counts.classes).length + "種" : "") +
            "）"
        );
        return pack.templates;
      })
      .catch(function (error) {
        TEMPLATE_PROMISE = null;
        throw error;
      });
    return TEMPLATE_PROMISE;
  }

  // ---------- OpenCV.js フォールバック（必要なときだけ読み込む） ----------

  var OPENCV_PROMISE = null;
  var OPENCV_READY = false;
  var ORB_PROMISE = null;
  var FORCE_OPENCV = false;

  function ensureOpenCV() {
    if (OPENCV_PROMISE) return OPENCV_PROMISE;
    OPENCV_PROMISE = new Promise(function (resolve, reject) {
      if (typeof window === "undefined" || typeof document === "undefined") {
        reject(new Error("OpenCVはブラウザでのみ利用できます"));
        return;
      }
      if (window.cv && window.cv.Mat) {
        resolve(window.cv);
        return;
      }

      var done = false;
      var urlIndex = 0;

      function attempt() {
        if (done) return;
        if (urlIndex >= OPENCV_URLS.length) {
          done = true;
          reject(new Error("OpenCV.js を読み込めませんでした"));
          return;
        }
        var script = document.createElement("script");
        script.src = OPENCV_URLS[urlIndex++];
        script.async = true;
        var settled = false;
        var poll = null;
        var timer = setTimeout(function () {
          if (settled) return;
          settled = true;
          if (poll) clearInterval(poll);
          attempt();
        }, 20000);

        function finish(mod) {
          if (settled) return;
          settled = true;
          done = true;
          clearTimeout(timer);
          if (poll) clearInterval(poll);
          resolve(mod);
        }

        function check() {
          if (settled) return;
          var cv = window.cv;
          if (!cv) return;
          if (cv.Mat) {
            finish(cv);
            return;
          }
          if (typeof cv.then === "function") {
            cv.then(function (mod) {
              window.cv = mod;
              finish(mod);
            });
            return;
          }
          if (typeof cv.onRuntimeInitialized !== "undefined") {
            var previous = cv.onRuntimeInitialized;
            cv.onRuntimeInitialized = function () {
              if (previous) previous();
              finish(cv);
            };
          }
        }

        script.onload = function () {
          check();
          if (settled) return;
          poll = setInterval(check, 200);
        };
        script.onerror = function () {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (poll) clearInterval(poll);
          attempt();
        };
        document.head.appendChild(script);
        check();
      }

      attempt();
    });
    OPENCV_PROMISE.catch(function () {
      OPENCV_PROMISE = null;
    });
    return OPENCV_PROMISE;
  }

  function clusterValues(values, tolerance) {
    var sorted = values.slice().sort(function (a, b) {
      return a - b;
    });
    var clusters = [];
    for (var i = 0; i < sorted.length; i++) {
      var value = sorted[i];
      var last = clusters[clusters.length - 1];
      if (last && Math.abs(value - last.center) <= tolerance) {
        last.sum += value;
        last.count += 1;
        last.center = last.sum / last.count;
      } else {
        clusters.push({ center: value, sum: value, count: 1 });
      }
    }
    return clusters;
  }

  function medianSpacing(clusters) {
    var diffs = [];
    for (var i = 1; i < clusters.length; i++) {
      var diff = clusters[i].center - clusters[i - 1].center;
      if (diff > 1) diffs.push(diff);
    }
    if (!diffs.length) return 0;
    diffs.sort(function (a, b) {
      return a - b;
    });
    return diffs[Math.floor(diffs.length / 2)];
  }

  // エッジの連結成分からアイコンの中心を集め、行・列の座標を求める。
  function openCvDetectGrid(cv) {
    if (!UI || !UI.image) return null;
    var source = cv.imread(UI.image.canvas);
    var gray = new cv.Mat();
    var edges = new cv.Mat();
    var dilated = new cv.Mat();
    var contours = new cv.MatVector();
    var hierarchy = new cv.Mat();
    var kernel = null;
    try {
      cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
      cv.GaussianBlur(gray, gray, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
      cv.Canny(gray, edges, 40, 120, 3, false);
      kernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3));
      cv.dilate(edges, dilated, kernel, new cv.Point(-1, -1), 2);
      cv.findContours(
        dilated,
        contours,
        hierarchy,
        cv.RETR_EXTERNAL,
        cv.CHAIN_APPROX_SIMPLE
      );

      var width = UI.image.width;
      var height = UI.image.height;
      var minSide = Math.min(width, height) * 0.035;
      var maxSide = Math.min(width, height) * 0.3;
      var xs = [];
      var ys = [];
      var sizes = [];
      for (var i = 0; i < contours.size(); i++) {
        var contour = contours.get(i);
        var rect = cv.boundingRect(contour);
        contour.delete();
        if (rect.width < minSide || rect.height < minSide) continue;
        if (rect.width > maxSide || rect.height > maxSide) continue;
        var aspect = rect.width / rect.height;
        if (aspect < 0.6 || aspect > 1.6) continue;
        xs.push(rect.x + rect.width / 2);
        ys.push(rect.y + rect.height / 2);
        sizes.push({ w: rect.width, h: rect.height });
      }
      if (xs.length < 4) return null;

      var tolerance = Math.min(width, height) * 0.02;
      var xClusters = clusterValues(xs, tolerance).filter(function (cluster) {
        return cluster.count >= 2;
      });
      var yClusters = clusterValues(ys, tolerance).filter(function (cluster) {
        return cluster.count >= 2;
      });
      if (xClusters.length < 2 || yClusters.length < 2) return null;
      if (xClusters.length > 12 || yClusters.length > 12) return null;

      var pitchX = medianSpacing(xClusters);
      var pitchY = medianSpacing(yClusters);
      if (!(pitchX > 0) || !(pitchY > 0)) return null;
      if (pitchX < 24 || pitchY < 24) return null;
      if (pitchX > width * 0.4 || pitchY > height * 0.4) return null;
      if (!validPitchAspect(pitchX, pitchY)) return null;

      // クラスタに属する輪郭の中央値をカード実寸にする。
      var widths = [];
      var heights = [];
      for (var s = 0; s < sizes.length; s++) {
        var size = sizes[s];
        if (size.w < pitchX * 0.6 || size.w > pitchX * 1.05) continue;
        if (size.h < pitchY * 0.6 || size.h > pitchY * 1.05) continue;
        widths.push(size.w);
        heights.push(size.h);
      }
      function medianOf(values) {
        if (!values.length) return 0;
        values.sort(function (a, b) {
          return a - b;
        });
        return values[Math.floor(values.length / 2)];
      }
      var slotW = medianOf(widths) || pitchX * SLOT_RATIO;
      var slotH = medianOf(heights) || pitchY * SLOT_RATIO;
      slotW = clamp(slotW, pitchX * 0.72, pitchX * 0.995);
      slotH = clamp(slotH, pitchY * 0.72, pitchY * 0.995);

      var x = Math.max(0, Math.round(xClusters[0].center - slotW / 2));
      var y = Math.max(0, Math.round(yClusters[0].center - slotH / 2));
      var cols = xClusters.length;
      var rows = yClusters.length;
      if (x + (cols - 1) * pitchX + slotW > width) {
        cols = Math.floor((width - x - slotW) / pitchX) + 1;
      }
      if (y + (rows - 1) * pitchY + slotH > height) {
        rows = Math.floor((height - y - slotH) / pitchY) + 1;
      }
      if (cols < 1 || rows < 1) return null;
      return {
        x: x,
        y: y,
        w: (cols - 1) * pitchX + slotW,
        h: (rows - 1) * pitchY + slotH,
        cols: cols,
        rows: rows,
        pitchX: pitchX,
        pitchY: pitchY,
        slotW: slotW,
        slotH: slotH,
        offsetX: 0,
        offsetY: 0,
        confidence: Math.min(1, xs.length / (cols * rows))
      };
    } finally {
      source.delete();
      gray.delete();
      edges.delete();
      dilated.delete();
      contours.delete();
      hierarchy.delete();
      if (kernel) kernel.delete();
    }
  }

  // templates.json の正規化済みアイコンから ORB 特徴量を作る。
  // 参照側は初回だけ計算し、セッション中キャッシュする。
  function ensureOrbItems(cv) {
    if (UI.orbItems) return Promise.resolve(UI.orbItems);
    if (ORB_PROMISE) return ORB_PROMISE;
    var entries = UI.icons || [];
    if (!entries.length) {
      return Promise.reject(new Error("照合に使えるアイコンがありません"));
    }
    var orb = new cv.ORB(300);
    ORB_PROMISE = Promise.all(
      entries.map(function (entry) {
        return loadImage(entry.data, 5000)
          .then(function (img) {
            var mat = cv.imread(img, cv.IMREAD_GRAYSCALE);
            var resized = new cv.Mat();
            var keypoints = new cv.KeyPointVector();
            var descriptors = new cv.Mat();
            var mask = new cv.Mat();
            try {
              cv.resize(mat, resized, new cv.Size(128, 128), 0, 0, cv.INTER_LINEAR);
              orb.detectAndCompute(resized, mask, keypoints, descriptors);
              if (!descriptors.rows || keypoints.size() < 8) return null;
              var points = [];
              for (var k = 0; k < keypoints.size(); k++) {
                var kp = keypoints.get(k);
                points.push([kp.pt.x, kp.pt.y]);
              }
              return {
                id: entry.id,
                name: entry.name,
                level: entry.level,
                ignored: !!entry.ignored,
                descriptors: descriptors,
                points: points,
                keypoints: points.length
              };
            } finally {
              mat.delete();
              resized.delete();
              keypoints.delete();
              mask.delete();
              if (!descriptors.rows) descriptors.delete();
            }
          })
          .catch(function () {
            return null;
          });
      })
    )
      .then(function (list) {
        orb.delete();
        var items = list.filter(function (item) {
          return !!item;
        });
        if (!items.length) {
          throw new Error("OpenCV用アイコンを読み込めませんでした");
        }
        var byName = Object.create(null);
        for (var i = 0; i < items.length; i++) byName[items[i].name] = items[i];
        UI.orbItems = items;
        UI.orbByName = byName;
        return items;
      })
      .catch(function (error) {
        orb.delete();
        ORB_PROMISE = null;
        throw error;
      });
    return ORB_PROMISE;
  }

  // 正規化済みアイコン同士を ORB で照合する。平行移動の整合性でインライアを数える。
  function orbMatchCell(cv, orb, matcher, items, descriptor) {
    if (!descriptor || !descriptor.rgb) return null;
    var canvas = document.createElement("canvas");
    canvas.width = ICON_SIZE;
    canvas.height = ICON_SIZE;
    var ctx = canvas.getContext("2d");
    var imageData = ctx.createImageData(ICON_SIZE, ICON_SIZE);
    var rgb = descriptor.rgb;
    for (var i = 0; i < ICON_SIZE * ICON_SIZE; i++) {
      var p = i * 4;
      var q = i * 3;
      imageData.data[p] = rgb[q];
      imageData.data[p + 1] = rgb[q + 1];
      imageData.data[p + 2] = rgb[q + 2];
      imageData.data[p + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);

    var mat = cv.imread(canvas);
    var gray = new cv.Mat();
    var resized = new cv.Mat();
    var keypoints = new cv.KeyPointVector();
    var descriptors = new cv.Mat();
    var mask = new cv.Mat();
    var queryPoints = [];
    var matches = Object.create(null);
    try {
      cv.cvtColor(mat, gray, cv.COLOR_RGBA2GRAY);
      cv.resize(gray, resized, new cv.Size(128, 128), 0, 0, cv.INTER_LINEAR);
      orb.detectAndCompute(resized, mask, keypoints, descriptors);
      if (!descriptors.rows) return null;
      for (var k = 0; k < keypoints.size(); k++) {
        var kp = keypoints.get(k);
        queryPoints.push([kp.pt.x, kp.pt.y]);
      }

      for (var t = 0; t < items.length; t++) {
        var item = items[t];
        var pairs = new cv.DMatchVectorVector();
        var offsets = Object.create(null);
        try {
          matcher.knnMatch(descriptors, item.descriptors, pairs, 2);
          for (var m = 0; m < pairs.size(); m++) {
            var pair = pairs.get(m);
            try {
              if (pair.size() < 2) continue;
              var first = pair.get(0);
              var second = pair.get(1);
              if (!(first.distance < 0.75 * second.distance)) continue;
              var qp = queryPoints[first.queryIdx];
              var tp = item.points[first.trainIdx];
              if (!qp || !tp) continue;
              var dx = Math.round((qp[0] - tp[0]) / 4);
              var dy = Math.round((qp[1] - tp[1]) / 4);
              var offsetKey = dx + "," + dy;
              offsets[offsetKey] = (offsets[offsetKey] || 0) + 1;
            } finally {
              pair.delete();
            }
          }
        } catch (error) {
          offsets = Object.create(null);
        } finally {
          pairs.delete();
        }

        var inliers = 0;
        for (var key in offsets) {
          var parts = key.split(",");
          var bx = parseInt(parts[0], 10);
          var by = parseInt(parts[1], 10);
          var count = 0;
          for (var ax = -1; ax <= 1; ax++) {
            for (var ay = -1; ay <= 1; ay++) {
              count += offsets[bx + ax + "," + (by + ay)] || 0;
            }
          }
          if (count > inliers) inliers = count;
        }
        if (inliers < 3) continue;
        var score =
          item.keypoints >= 8
            ? Math.min(1, inliers / Math.min(item.keypoints, 30))
            : 0;
        matches[item.name] = {
          score: score,
          inliers: inliers,
          keypoints: item.keypoints
        };
      }
      return matches;
    } finally {
      mat.delete();
      gray.delete();
      resized.delete();
      keypoints.delete();
      if (descriptors.rows) descriptors.delete();
      mask.delete();
    }
  }

  function refineWithOpenCV(cv, results) {
    if (!UI.icons || !UI.icons.length) {
      return Promise.reject(new Error("照合に使えるアイコンがありません"));
    }
    return ensureOrbItems(cv).then(function () {
      var byName = UI.orbByName || Object.create(null);
      var orb = new cv.ORB(300);
      var matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
      try {
        for (var i = 0; i < results.length; i++) {
          var result = results[i];
          if (!result.descriptor || result.empty) continue;
          if (!result.candidates.length) continue;

          var selected = [];
          var seen = Object.create(null);
          var limit = Math.min(12, result.candidates.length);
          for (var c = 0; c < limit; c++) {
            var candidate = result.candidates[c];
            var item = byName[candidate.name];
            if (item && !seen[candidate.name]) {
              seen[candidate.name] = true;
              selected.push(item);
            }
          }
          if (!selected.length) continue;

          var matches = orbMatchCell(
            cv,
            orb,
            matcher,
            selected,
            result.descriptor
          );
          if (!matches) continue;

          var anyOrb = false;
          for (var c2 = 0; c2 < result.candidates.length; c2++) {
            var cand = result.candidates[c2];
            var hit = matches[cand.name];
            var orbScore = hit ? hit.score : 0;
            if (orbScore > 0) anyOrb = true;
            cand.orb = orbScore;
            cand.score =
              FINAL_NCC_WEIGHT * (cand.ncc || 0) +
              FINAL_COLOR_WEIGHT * (cand.color || 0) +
              FINAL_ORB_WEIGHT * orbScore;
          }
          if (!anyOrb) {
            // 平坦なアイコンで ORB が効かない場合は、色＋NCC のスコアを残す。
            for (var c3 = 0; c3 < result.candidates.length; c3++) {
              var cand3 = result.candidates[c3];
              cand3.score =
                ICON_NCC_WEIGHT * (cand3.ncc || 0) +
                ICON_COLOR_WEIGHT * (cand3.color || 0);
            }
          }

          result.candidates.sort(function (a, b) {
            return b.score - a.score;
          });
          result.top = result.candidates[0] || null;
          result.score = result.top ? result.top.score : 0;
          result.margin =
            result.top && result.candidates[1]
              ? result.top.score - result.candidates[1].score
              : 0;
          result.confidence = confidenceOf(
            result.top,
            result.candidates[1]
          );
          result.unknown = result.top
            ? result.top.score < UNKNOWN_SCORE ||
              (result.candidates[1] && result.margin < UNKNOWN_MARGIN)
            : true;
          result.source = anyOrb ? "opencv" : "js";
        }
      } finally {
        orb.delete();
        matcher.delete();
      }
      return results;
    });
  }

  function clearResults() {
    if (!UI) return;
    UI.resultsData = null;
    UI.selected = Object.create(null);
    UI.quantities = Object.create(null);
    UI.quantityConfidence = Object.create(null);
    if (UI.results) UI.results.hidden = true;
    if (UI.resultList) UI.resultList.innerHTML = "";
    if (UI.apply) {
      UI.apply.disabled = true;
      UI.apply.textContent = "検出した素材を所持素材に反映";
    }
  }

  function applyDetectedGrid(detected) {
    UI.roi = {
      x: Math.round(detected.x),
      y: Math.round(detected.y),
      w: Math.round(detected.w),
      h: Math.round(detected.h)
    };
    UI.grid = {
      cols: detected.cols,
      rows: detected.rows,
      pitchX: detected.pitchX,
      pitchY: detected.pitchY,
      slotW: detected.slotW || 0,
      slotH: detected.slotH || 0,
      offsetX: detected.offsetX || 0,
      offsetY: detected.offsetY || 0,
      confidence:
        detected.confidence === undefined ? 1 : detected.confidence
    };
    clearResults();
    scheduleRender();
  }

  function onFile(file) {
    if (!file) return;
    // ドラッグ元によっては file.type が空になるので、空なら読み込みを試す。
    if (file.type && !/^image\//.test(file.type)) {
      showDropError(
        "画像ファイルを選んでください。（" + (file.type || "種類不明") + "）"
      );
      return;
    }
    showDropError("");
    clearResults();
    setStatus("画像を読み込み中…");
    loadImageFile(file)
      .then(function (image) {
        UI.image = image;
        UI.roi = null;
        UI.searchRect = null;
        UI.grid = null;
        UI.drop.hidden = true;
        UI.workspace.hidden = false;
        UI.note.textContent =
          "スクショを入れるだけで格子と所持数を自動で読み取ります。うまくいかない場合はグリッドをドラッグで囲み直してください。";
        window.requestAnimationFrame(function () {
          autoDetect(false, false);
          scheduleRender();
        });
      })
      .catch(function (error) {
        console.error(error);
        setStatus("");
        showDropError("画像を読み込めませんでした。");
      });
  }

  function autoDetect(showMessage, allowOpenCV) {
    if (!UI || !UI.image) {
      if (showMessage) setStatus("先に画像を選んでください。");
      return Promise.resolve(false);
    }
    var search = UI.searchRect || null;
    UI.searchRect = null;
    var detected = core.detectGridAuto(
      UI.image.rgba,
      UI.image.width,
      UI.image.height,
      search
    );
    var jsUsable =
      detected &&
      detected.confidence >= 0.55 &&
      core.validPitchAspect(detected.pitchX, detected.pitchY);

    if (jsUsable || (detected && !allowOpenCV)) {
      applyDetectedGrid(detected);
      if (showMessage) {
        setStatus(
          "行 " +
            detected.rows +
            " / 列 " +
            detected.cols +
            " を自動検出しました。" +
            (jsUsable ? "" : "（信頼度が低いため、読み取り時に再検出します）")
        );
      }
      return Promise.resolve(true);
    }

    if (!allowOpenCV) {
      if (UI) {
        UI.grid = null;
        if (search) UI.roi = search;
        clearResults();
        scheduleRender();
      }
      setStatus(
        "格子を自動検出できませんでした。「読み取る」を押すとOpenCVで再検出します。"
      );
      return Promise.resolve(false);
    }

    setStatus("OpenCVで格子を検出しています…");
    return ensureOpenCV()
      .then(function (cv) {
        var viaCv = openCvDetectGrid(cv);
        var chosen = null;
        if (viaCv && detected) {
          // JS の信頼度が低いときはセル数が多い方を優先する。
          chosen =
            viaCv.cols * viaCv.rows >= detected.cols * detected.rows
              ? viaCv
              : detected;
          if (jsUsable) chosen = detected;
        } else {
          chosen = viaCv || detected;
        }
        if (!chosen) throw new Error("検出できませんでした");
        applyDetectedGrid(chosen);
        if (showMessage) {
          setStatus(
            "行 " +
              chosen.rows +
              " / 列 " +
              chosen.cols +
              " を" +
              (chosen === viaCv ? "OpenCVで" : "自動") +
              "検出しました。"
          );
        }
        return true;
      })
      .catch(function (error) {
        if (detected) {
          applyDetectedGrid(detected);
          setStatus(
            "行 " +
              detected.rows +
              " / 列 " +
              detected.cols +
              " を自動検出しました（信頼度低）。"
          );
          return true;
        }
        if (UI) {
          UI.grid = null;
          if (search) UI.roi = search;
          clearResults();
          scheduleRender();
        }
        setStatus(
          "格子を自動検出できませんでした。グリッド全体をドラッグで囲み直してください。" +
            (error && error.message ? "（" + error.message + "）" : "")
        );
        return false;
      });
  }

  function scheduleRender() {
    if (!UI || UI.renderQueued) return;
    UI.renderQueued = true;
    window.requestAnimationFrame(function () {
      UI.renderQueued = false;
      renderPreview();
    });
  }

  function toCanvasRect(rect, canvas, image) {
    var sx = canvas.width / image.width;
    var sy = canvas.height / image.height;
    return {
      x: rect.x * sx,
      y: rect.y * sy,
      w: rect.w * sx,
      h: rect.h * sy
    };
  }

  function resultKey(result) {
    return result.row + ":" + result.col;
  }

  function selectedCandidate(result, index) {
    var selected = UI.selected[index];
    if (selected === undefined) selected = result.top ? 0 : -1;
    if (selected < 0) return null;
    return result.candidates[selected] || null;
  }

  function isUsable(candidate) {
    return (
      !!candidate &&
      !candidate.ignored &&
      !!candidate.id &&
      (!UI.siteIds || UI.siteIds.has(candidate.id))
    );
  }

  function candidateLabel(candidate) {
    if (!candidate) return "対象外";
    if (candidate.ignored) return "対象外: " + candidate.name;
    if (UI.siteIds && !UI.siteIds.has(candidate.id)) {
      return "計算対象外: " + candidate.name;
    }
    return candidate.name;
  }

  function confidenceClass(candidate, result) {
    if (!candidate) return "low";
    if (!isUsable(candidate)) return "ignored";
    if (candidate.score >= HIGH_SCORE) return "high";
    if (candidate.score >= MID_SCORE) return "medium";
    return "low";
  }

  function resultMap() {
    var map = Object.create(null);
    if (!UI.resultsData) return map;
    for (var i = 0; i < UI.resultsData.length; i++) {
      map[resultKey(UI.resultsData[i])] = { result: UI.resultsData[i], index: i };
    }
    return map;
  }

  function drawLabel(ctx, text, x, y, color) {
    if (!text) return;
    ctx.save();
    ctx.font = "600 10px 'Yu Gothic UI', 'Hiragino Kaku Gothic ProN', sans-serif";
    var width = Math.ceil(ctx.measureText(text).width) + 8;
    var height = 15;
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.92;
    ctx.fillRect(x, y, width, height);
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "top";
    ctx.fillText(text, x + 4, y + 2);
    ctx.restore();
  }

  function renderPreview() {
    if (!UI || !UI.image || !UI.canvas) return;
    var image = UI.image;
    var canvas = UI.canvas;
    var wrap = canvas.parentNode;
    var maxWidth = Math.max(320, (wrap.clientWidth || 900) - 16);
    var maxHeight = Math.min(580, Math.max(260, window.innerHeight * 0.55));
    var scale = Math.min(maxWidth / image.width, maxHeight / image.height);
    var width = Math.max(1, Math.round(image.width * scale));
    var height = Math.max(1, Math.round(image.height * scale));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    var ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(image.canvas, 0, 0, width, height);

    if (!UI.roi) return;
    var roi = toCanvasRect(UI.roi, canvas, image);
    ctx.fillStyle = "rgba(18, 22, 28, 0.52)";
    ctx.fillRect(0, 0, width, roi.y);
    ctx.fillRect(0, roi.y + roi.h, width, height - (roi.y + roi.h));
    ctx.fillRect(0, roi.y, roi.x, roi.h);
    ctx.fillRect(
      roi.x + roi.w,
      roi.y,
      width - (roi.x + roi.w),
      roi.h
    );
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(roi.x + 0.5, roi.y + 0.5, roi.w, roi.h);
    ctx.setLineDash([]);

    if (!UI.grid) return;
    var rects = core.cellRects(
      UI.roi,
      UI.grid.cols,
      UI.grid.rows,
      UI.grid.pitchX,
      UI.grid.pitchY,
      UI.grid
    );
    var map = resultMap();
    for (var i = 0; i < rects.length; i++) {
      var rect = rects[i];
      var key = rect.row + ":" + rect.col;
      var entry = map[key];
      var candidate = null;
      var color = "rgba(127, 211, 255, 0.95)";
      var label = "";
      if (entry) {
        candidate = selectedCandidate(entry.result, entry.index);
        if (isUsable(candidate)) {
          var cls = confidenceClass(candidate, entry.result);
          color =
            cls === "high"
              ? "rgba(64, 196, 132, 0.95)"
              : cls === "medium"
                ? "rgba(232, 170, 70, 0.95)"
                : "rgba(170, 178, 190, 0.95)";
          label = candidate.name;
        } else if (candidate) {
          color = "rgba(170, 178, 190, 0.8)";
          label = "対象外";
        } else if (entry.result.empty) {
          color = "rgba(120, 128, 142, 0.55)";
        }
      }
      var drawRect = entry && entry.result.rect ? entry.result.rect : rect;
      var draw = toCanvasRect(drawRect, canvas, image);
      ctx.strokeStyle = color;
      ctx.lineWidth = entry ? 2 : 1;
      ctx.strokeRect(draw.x, draw.y, draw.w, draw.h);
      if (label) {
        drawLabel(
          ctx,
          label.length > 7 ? label.slice(0, 7) + "…" : label,
          draw.x + 2,
          draw.y + 2,
          color.replace("0.95", "0.88").replace("0.55", "0.8")
        );
      }
    }
  }

  function thumbnailFor(result) {
    var image = UI.image;
    var rect = result.rect;
    var size = 128;
    var canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    var ctx = canvas.getContext("2d");
    var sx = clamp(rect.x, 0, image.width);
    var sy = clamp(rect.y, 0, image.height);
    var sw = Math.min(rect.w, image.width - sx);
    var sh = Math.min(rect.h, image.height - sy);
    if (sw <= 0 || sh <= 0) return "";
    ctx.drawImage(image.canvas, sx, sy, sw, sh, 0, 0, size, size);
    return canvas.toDataURL("image/png");
  }

  function quantityFor(result) {
    var key = resultKey(result);
    if (UI.quantities && UI.quantities[key] !== undefined) {
      return UI.quantities[key];
    }
    return result.quantity && result.quantity.value !== null
      ? result.quantity.value
      : null;
  }

  function quantityConfidenceFor(result) {
    var key = resultKey(result);
    if (UI.quantityConfidence && UI.quantityConfidence[key] !== undefined) {
      return UI.quantityConfidence[key];
    }
    return result.quantity ? result.quantity.confidence || 0 : undefined;
  }

  function updateQuantityBadge(box, result) {
    if (!box) return;
    var stateEl = box.querySelector(".recognize-quantity-state");
    if (!stateEl) return;
    var value = quantityFor(result);
    var confidence = quantityConfidenceFor(result);
    if (confidence === -1) {
      stateEl.textContent = "手入力";
      stateEl.className = "recognize-quantity-state is-manual";
    } else if (value === null || value === undefined) {
      stateEl.textContent = "未読取";
      stateEl.className = "recognize-quantity-state is-missing";
    } else if (confidence >= 0.72) {
      stateEl.textContent = "自動";
      stateEl.className = "recognize-quantity-state is-high";
    } else if (confidence >= 0.55) {
      stateEl.textContent = "自動?";
      stateEl.className = "recognize-quantity-state is-medium";
    } else {
      stateEl.textContent = "要確認";
      stateEl.className = "recognize-quantity-state is-low";
    }
  }

  function buildResultRow(result, index) {
    var row = document.createElement("div");
    row.className = "recognize-result";
    row.dataset.index = String(index);

    var thumb = document.createElement("img");
    thumb.className = "recognize-thumb";
    thumb.alt = "";
    thumb.src = thumbnailFor(result);
    row.appendChild(thumb);

    var main = document.createElement("div");
    main.className = "recognize-result-main";
    var name = document.createElement("div");
    name.className = "recognize-result-name";
    main.appendChild(name);
    var meta = document.createElement("div");
    meta.className = "recognize-result-meta";
    meta.textContent =
      "行 " + (result.row + 1) + " / 列 " + (result.col + 1);
    main.appendChild(meta);
    row.appendChild(main);

    var select = document.createElement("select");
    select.setAttribute("aria-label", "検出結果を修正");
    if (result.unknown) {
      var unknownOption = document.createElement("option");
      unknownOption.value = "-2";
      unknownOption.textContent = "判別不可（候補を選択）";
      select.appendChild(unknownOption);
    }
    for (var i = 0; i < result.candidates.length; i++) {
      var candidate = result.candidates[i];
      var option = document.createElement("option");
      option.value = String(i);
      option.textContent =
        candidateLabel(candidate) +
        " (" +
        Math.round(candidate.score * 100) +
        "%)";
      select.appendChild(option);
    }
    var none = document.createElement("option");
    none.value = "-1";
    none.textContent = "対象外";
    select.appendChild(none);

    var selected = UI.selected[index];
    if (selected === undefined) {
      selected = result.unknown ? -2 : result.top ? 0 : -1;
    }
    select.value = String(selected);
    select.addEventListener("change", function () {
      UI.selected[index] = parseInt(select.value, 10);
      updateSelectionUI();
      scheduleRender();
    });
    row.appendChild(select);

    var quantity = document.createElement("label");
    quantity.className = "recognize-quantity";
    var quantityInput = document.createElement("input");
    quantityInput.type = "number";
    quantityInput.min = "0";
    quantityInput.step = "1";
    quantityInput.inputMode = "numeric";
    quantityInput.placeholder = "個数";
    quantityInput.setAttribute("aria-label", "所持数");
    var initial = quantityFor(result);
    if (initial !== null) quantityInput.value = String(initial);
    quantityInput.addEventListener("input", function () {
      if (!UI) return;
      var value = clampQuantity(quantityInput.value);
      UI.quantities[resultKey(result)] = value;
      UI.quantityConfidence[resultKey(result)] = -1;
      updateQuantityBadge(quantity, result);
    });
    quantity.appendChild(quantityInput);
    var quantityState = document.createElement("span");
    quantityState.className = "recognize-quantity-state";
    quantity.appendChild(quantityState);
    row.appendChild(quantity);
    updateQuantityBadge(quantity, result);

    var badge = document.createElement("span");
    badge.className = "recognize-badge";
    row.appendChild(badge);
    return row;
  }

  function updateSelectionUI() {
    if (!UI || !UI.resultsData) return;
    var rows = UI.resultList.querySelectorAll(".recognize-result");
    var known = 0;
    var ignored = 0;
    var unknownCount = 0;
    var missingQuantity = 0;
    for (var i = 0; i < rows.length; i++) {
      var index = parseInt(rows[i].dataset.index, 10);
      var result = UI.resultsData[index];
      var selected = UI.selected[index];
      var unknown =
        selected === -2 ||
        (selected === undefined && !!result && result.unknown);
      var candidate = selectedCandidate(result, index);
      var usable = isUsable(candidate);
      var cls = confidenceClass(candidate, result);
      rows[i].className =
        "recognize-result is-" +
        (unknown ? "low is-unknown" : cls === "ignored" ? "low is-ignored" : cls) +
        (usable && !unknown ? " is-selected" : "");
      var nameNode = rows[i].querySelector(".recognize-result-name");
      var badge = rows[i].querySelector(".recognize-badge");
      var quantityBox = rows[i].querySelector(".recognize-quantity");
      nameNode.textContent = unknown
        ? "判別不可"
        : candidateLabel(candidate);
      if (quantityBox) {
        quantityBox.hidden = !usable || unknown;
        updateQuantityBadge(quantityBox, result);
      }
      if (unknown) {
        badge.textContent = "?";
        badge.className = "recognize-badge is-low";
        unknownCount++;
      } else if (usable) {
        badge.textContent = Math.round(candidate.score * 100) + "%";
        badge.className = "recognize-badge is-" + cls;
        known++;
        var quantity = quantityFor(result);
        if (quantity === null || quantity === undefined) missingQuantity++;
      } else {
        badge.textContent = "—";
        badge.className = "recognize-badge is-ignored";
        ignored++;
      }
    }
    UI.apply.disabled = known === 0;
    UI.apply.textContent =
      known > 0
        ? "検出した素材を所持素材に反映（" + known + "）"
        : "検出した素材を所持素材に反映";
    if (UI.resultSummary) {
      UI.resultSummary.textContent =
        "計算対象 " +
        known +
        "件 ・ 対象外 " +
        ignored +
        "件" +
        (unknownCount ? " ・ 判別不可 " + unknownCount + "件" : "") +
        (missingQuantity ? " ・ 個数未読取 " + missingQuantity + "件" : "");
    }
  }
  function renderResults(results) {
    UI.resultList.innerHTML = "";
    var known = 0;
    var ignored = 0;
    var empty = 0;
    var unknown = 0;
    for (var i = 0; i < results.length; i++) {
      var result = results[i];
      if (!result.top) {
        empty++;
        continue;
      }
      if (result.unknown) unknown++;
      else if (result.top.ignored) ignored++;
      else known++;
      UI.resultList.appendChild(buildResultRow(result, i));
    }
    UI.results.hidden = false;
    updateSelectionUI();
    return { known: known, ignored: ignored, empty: empty, unknown: unknown };
  }

  function prepareQuantities(results) {
    UI.quantities = Object.create(null);
    UI.quantityConfidence = Object.create(null);
    for (var i = 0; i < results.length; i++) {
      var result = results[i];
      var key = resultKey(result);
      if (result.quantity && result.quantity.value !== null) {
        UI.quantities[key] = result.quantity.value;
        UI.quantityConfidence[key] = result.quantity.confidence || 0;
      } else {
        UI.quantities[key] = null;
      }
    }
  }

  function shouldUseOpenCV(results) {
    if (FORCE_OPENCV) return true;
    for (var i = 0; i < results.length; i++) {
      var result = results[i];
      if (result.top && !result.top.ignored && result.confidence === "low") {
        return true;
      }
    }
    return false;
  }

  function finalizeRecognition(results) {
    UI.resultsData = results;
    UI.selected = Object.create(null);
    for (var i = 0; i < results.length; i++) {
      UI.selected[i] = results[i].unknown
        ? -2
        : results[i].top
          ? 0
          : -1;
    }
    var counts = renderResults(results);
    var low = 0;
    var missing = 0;
    for (var j = 0; j < results.length; j++) {
      var result = results[j];
      if (!result.top || result.top.ignored) continue;
      if (result.confidence !== "high") low++;
      var quantity = quantityFor(result);
      if (quantity === null || quantity === undefined) missing++;
    }
    setStatus(
      counts.known +
        "品目を検出しました" +
        (low ? "（要確認 " + low + "件）" : "") +
        (counts.unknown ? "・判別不可 " + counts.unknown + "件" : "") +
        (missing ? "・個数未読取 " + missing + "件" : "") +
        "。違う場合は一覧で直してください。"
    );
    UI.run.disabled = false;
    scheduleRender();
  }

  function runRecognition() {
    if (!UI || !UI.image) return;
    UI.run.disabled = true;
    setStatus("読み取り中…");
    var loadedCv = null;
    ensureTemplates()
      .then(function () {
        setStatus(
          OPENCV_READY
            ? "読み取り中…"
            : "初回のみ照合エンジン（OpenCV）を読み込んでいます…"
        );
        return ensureOpenCV().catch(function (error) {
          if (typeof console !== "undefined" && console.warn) {
            console.warn("OpenCVを読み込めませんでした。純JSで続行します", error);
          }
          return null;
        });
      })
      .then(function (cv) {
        loadedCv = cv;
        if (cv) OPENCV_READY = true;
        setStatus("読み取り中…");
        var needDetect =
          !UI.grid ||
          !UI.grid.cols ||
          !UI.grid.rows ||
          (UI.grid.confidence !== undefined && UI.grid.confidence < 0.55);
        return needDetect ? autoDetect(false, !!cv) : true;
      })
      .then(function (ok) {
        if (!ok) {
          throw new Error(
            "格子を検出できませんでした。範囲をドラッグで囲み直してください。"
          );
        }
        return new Promise(function (resolve) {
          setTimeout(function () {
            try {
              var grid = UI.grid;
              var results = core.recognize(
                UI.image.rgba,
                UI.image.width,
                UI.image.height,
                UI.roi,
                grid.cols,
                grid.rows,
                UI.templates,
                grid.pitchX,
                grid.pitchY,
                UI.counts,
                grid
              );
              prepareQuantities(results);
              UI.resultsData = results;
              resolve(results);
            } catch (error) {
              console.error(error);
              UI.run.disabled = false;
              setStatus("読み取りに失敗しました。");
              resolve(null);
            }
          }, 20);
        });
      })
      .then(function (results) {
        if (!results) return null;
        if (!loadedCv || !UI.icons || !UI.icons.length) return results;
        setStatus("特徴点で照合し直しています…");
        return refineWithOpenCV(loadedCv, results).catch(function (error) {
          if (typeof console !== "undefined" && console.warn) {
            console.warn("OpenCV照合をスキップしました", error);
          }
          return results;
        });
      })
      .then(function (results) {
        if (!results) return;
        finalizeRecognition(results);
      })
      .catch(function (error) {
        console.error(error);
        if (UI) UI.run.disabled = false;
        setStatus(
          error && error.message
            ? error.message
            : "読み取りに失敗しました。"
        );
      });
  }

  function applyResults() {
    if (!UI || !UI.resultsData) return;
    var ids = [];
    var names = [];
    var quantities = Object.create(null);
    var quality = Object.create(null);
    var seen = Object.create(null);
    for (var i = 0; i < UI.resultsData.length; i++) {
      var result = UI.resultsData[i];
      var candidate = selectedCandidate(result, i);
      if (!isUsable(candidate)) continue;
      if (!seen[candidate.id]) {
        seen[candidate.id] = true;
        ids.push(candidate.id);
        names.push(candidate.name);
      }
      var value = quantityFor(result);
      if (value === null || value === undefined) continue;
      // 同じIDが複数セルに出たら、読み取りの確からしい方（同点なら大きい方）
      var confidence = quantityConfidenceFor(result);
      if (confidence === undefined || confidence === null || confidence < 0) {
        confidence = 0.5;
      }
      var previous = quantities[candidate.id];
      if (
        previous === undefined ||
        confidence > (quality[candidate.id] || 0) ||
        (confidence === quality[candidate.id] && value > previous)
      ) {
        quantities[candidate.id] = value;
        quality[candidate.id] = confidence;
      }
    }
    if (!ids.length) return;
    document.dispatchEvent(
      new CustomEvent("trickcal:apply-recognized", {
        detail: { ids: ids, names: names, quantities: quantities }
      })
    );
    UI.dialog.close();
  }

  function resetImage() {
    if (!UI) return;
    UI.image = null;
    UI.roi = null;
    UI.searchRect = null;
    UI.grid = null;
    UI.counts = null;
    clearResults();
    UI.workspace.hidden = true;
    UI.drop.hidden = false;
    showDropError("");
    setStatus("");
    UI.note.textContent = "スクショを入れるだけで格子と所持数を自動で読み取ります。";
    var ctx = UI.canvas.getContext("2d");
    ctx.clearRect(0, 0, UI.canvas.width, UI.canvas.height);
  }

  function pointerToImage(event) {
    var rect = UI.canvas.getBoundingClientRect();
    var px = (event.clientX - rect.left) / rect.width;
    var py = (event.clientY - rect.top) / rect.height;
    return {
      x: px * UI.image.width,
      y: py * UI.image.height
    };
  }

  function bindCanvas() {
    var canvas = UI.canvas;
    canvas.addEventListener("pointerdown", function (event) {
      if (!UI.image) return;
      event.preventDefault();
      var point = pointerToImage(event);
      UI.drag = { x0: point.x, y0: point.y };
      UI.roi = normalizeRect(point.x, point.y, point.x, point.y);
      clearResults();
      if (canvas.setPointerCapture) {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch (error) {
          /* ignore */
        }
      }
      scheduleRender();
    });
    canvas.addEventListener("pointermove", function (event) {
      if (!UI || !UI.drag || !UI.image) return;
      event.preventDefault();
      var point = pointerToImage(event);
      UI.roi = normalizeRect(
        UI.drag.x0,
        UI.drag.y0,
        point.x,
        point.y
      );
      scheduleRender();
    });
    canvas.addEventListener("pointerup", function (event) {
      if (!UI || !UI.drag) return;
      event.preventDefault();
      UI.drag = null;
      if (!UI.roi || UI.roi.w < 20 || UI.roi.h < 20) {
        UI.roi = null;
        setStatus("範囲が小さすぎます。グリッド全体を囲んでください。");
        scheduleRender();
        return;
      }
      UI.searchRect = UI.roi;
      autoDetect(true, true);
      if (canvas.releasePointerCapture) {
        try {
          canvas.releasePointerCapture(event.pointerId);
        } catch (error) {
          /* ignore */
        }
      }
    });
    canvas.addEventListener("pointercancel", function () {
      UI.drag = null;
    });
  }

  function open() {
    if (!UI) return;
    var owned = document.getElementById("owned-dialog");
    if (owned && owned.open) owned.close();
    UI.dialog.showModal();
    document.documentElement.classList.add("modal-open");
    ensureTemplates().catch(function (error) {
      setStatus(
        "テンプレートを読み込めませんでした: " +
          (error && error.message ? error.message : error)
      );
    });
    window.requestAnimationFrame(scheduleRender);
  }

  function mount() {
    if (typeof document === "undefined" || UI) return;
    var dialog = document.getElementById("recognize-dialog");
    var openButton = document.getElementById("open-recognize");
    if (!dialog || !openButton) return;

    UI = {
      dialog: dialog,
      openButton: openButton,
      drop: document.getElementById("recognize-drop"),
      file: document.getElementById("recognize-file"),
      pick: document.getElementById("recognize-pick"),
      dropError: document.getElementById("recognize-drop-error"),
      workspace: document.getElementById("recognize-workspace"),
      canvas: document.getElementById("recognize-canvas"),
      detect: document.getElementById("recognize-detect"),
      run: document.getElementById("recognize-run"),
      reset: document.getElementById("recognize-reset"),
      status: document.getElementById("recognize-status"),
      results: document.getElementById("recognize-results"),
      resultList: document.getElementById("recognize-result-list"),
      resultSummary: document.getElementById("recognize-result-summary"),
      apply: document.getElementById("recognize-apply"),
      note: document.getElementById("recognize-note"),
      image: null,
      templates: null,
      counts: null,
      roi: null,
      searchRect: null,
      grid: null,
      resultsData: null,
      selected: Object.create(null),
      quantities: Object.create(null),
      quantityConfidence: Object.create(null),
      drag: null,
      renderQueued: false,
      siteIds: null,
      materialIcons: [],
      icons: [],
      orbItems: null,
      orbByName: null
    };

    try {
      var appData = document.getElementById("app-data");
      if (appData) {
        var payload = JSON.parse(appData.textContent);
        if (payload && Array.isArray(payload.materials)) {
          UI.siteIds = new Set(
            payload.materials.map(function (material) {
              return material.id;
            })
          );
        }
      }
    } catch (error) {
      console.warn("app-data を読めませんでした", error);
    }

    openButton.addEventListener("click", open);
    UI.pick.addEventListener("click", function () {
      UI.file.click();
    });
    UI.file.addEventListener("change", function () {
      if (UI.file.files && UI.file.files[0]) onFile(UI.file.files[0]);
      UI.file.value = "";
    });
    UI.detect.addEventListener("click", function () {
      UI.searchRect = null;
      autoDetect(true, true);
    });
    UI.run.addEventListener("click", runRecognition);
    UI.reset.addEventListener("click", resetImage);
    UI.apply.addEventListener("click", applyResults);
    bindCanvas();

    ["dragenter", "dragover"].forEach(function (name) {
      UI.dialog.addEventListener(name, function (event) {
        event.preventDefault();
        if (!UI.drop.hidden) UI.drop.classList.add("is-dragover");
      });
    });
    UI.dialog.addEventListener("dragleave", function (event) {
      if (event.target === UI.dialog) {
        UI.drop.classList.remove("is-dragover");
      }
    });
    UI.dialog.addEventListener("drop", function (event) {
      event.preventDefault();
      UI.drop.classList.remove("is-dragover");
      if (event.dataTransfer && event.dataTransfer.files[0]) {
        onFile(event.dataTransfer.files[0]);
      }
    });
    document.addEventListener("paste", function (event) {
      if (!UI.dialog.open || !event.clipboardData) return;
      var items = event.clipboardData.items;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type.indexOf("image/") === 0) {
          event.preventDefault();
          onFile(items[i].getAsFile());
          break;
        }
      }
    });
    dialog.addEventListener("close", function () {
      UI.drag = null;
    });
    window.addEventListener("resize", function () {
      if (UI.dialog.open) scheduleRender();
    });
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", mount);
    } else {
      mount();
    }
  }

  return {
    core: core,
    loadTemplatePack: loadTemplatePack,
    setForceOpenCV: function (value) {
      FORCE_OPENCV = !!value;
    },
    mount: mount
  };
});
