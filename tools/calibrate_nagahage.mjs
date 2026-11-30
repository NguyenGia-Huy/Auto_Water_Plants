#!/usr/bin/env node
/**
 * Soil-specific polynomial calibration tool following:
 * E. A. A. D. Nagahage, I. S. P. Nagahage, T. Fujino (2019),
 * "Calibration and Validation of a Low-Cost Capacitive Moisture Sensor
 * to Integrate the Automated Soil Moisture Monitoring System",
 * MDPI Agriculture, 9(7), 141. https://doi.org/10.3390/agriculture9070141
 *
 * Usage:
 *   node tools/calibrate_nagahage.mjs <calibration.csv>
 *   node tools/calibrate_nagahage.mjs --example
 *
 * Supported CSV formats (header row required):
 *   Format A (known VWC %):
 *     voltage_v,vwc_pct
 *     2.55,0
 *     2.25,15
 *     1.95,35
 *     1.60,60
 *     1.30,85
 *     1.15,100
 *
 *   Format B (from added water volume in a known soil container volume):
 *     soil_mv,water_ml,soil_vol_ml
 *     2550,0,500
 *     2280,50,500
 *     ...
 */

import { readFileSync } from "node:fs";

function solve3x3(A, b) {
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let row = col + 1; row < 3; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) pivot = row;
    }
    if (Math.abs(M[pivot][col]) < 1e-12) {
      throw new Error("Dữ liệu suy biến: cần ít nhất 3 mức điện áp khác nhau.");
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = M[col][col];
    for (let j = col; j < 4; j++) M[col][j] /= diag;
    for (let row = 0; row < 3; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j < 4; j++) M[row][j] -= factor * M[col][j];
    }
  }
  return [M[0][3], M[1][3], M[2][3]];
}

function fitLinear(points) {
  const n = points.length;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const { v, y } of points) {
    sx += v;
    sy += y;
    sxx += v * v;
    sxy += v * y;
  }
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-12) throw new Error("Các điểm đo có cùng 1 giá trị điện áp.");
  const b = (n * sxy - sx * sy) / denom;
  const c = (sy - b * sx) / n;
  return { b, c, predict: (v) => b * v + c };
}

function fitQuadratic(points) {
  let s0 = points.length, s1 = 0, s2 = 0, s3 = 0, s4 = 0;
  let sy = 0, sxy = 0, sx2y = 0;
  for (const { v, y } of points) {
    const v2 = v * v;
    s1 += v;
    s2 += v2;
    s3 += v2 * v;
    s4 += v2 * v2;
    sy += y;
    sxy += v * y;
    sx2y += v2 * y;
  }
  const [a, b, c] = solve3x3(
    [
      [s4, s3, s2],
      [s3, s2, s1],
      [s2, s1, s0],
    ],
    [sx2y, sxy, sy]
  );
  return { a, b, c, predict: (v) => a * v * v + b * v + c };
}

function metrics(points, predict) {
  const meanY = points.reduce((acc, p) => acc + p.y, 0) / points.length;
  let ssRes = 0, ssTot = 0, absErr = 0;
  for (const { v, y } of points) {
    const err = y - predict(v);
    ssRes += err * err;
    ssTot += (y - meanY) ** 2;
    absErr += Math.abs(err);
  }
  const rmse = Math.sqrt(ssRes / points.length);
  const mae = absErr / points.length;
  const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 1;
  return { r2, rmse, mae };
}

function parseCsv(text) {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
  if (lines.length < 4) {
    throw new Error("Cần ít nhất 1 dòng tiêu đề và 3 điểm đo để hồi quy bậc 2.");
  }
  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const idxV = headers.indexOf("voltage_v");
  const idxMv = headers.indexOf("soil_mv");
  const idxVwc = headers.indexOf("vwc_pct");
  const idxWater = headers.indexOf("water_ml");
  const idxSoilVol = headers.indexOf("soil_vol_ml");

  if (idxV === -1 && idxMv === -1) {
    throw new Error("CSV cần cột 'voltage_v' (Volt) hoặc 'soil_mv' (mV).");
  }
  if (idxVwc === -1 && (idxWater === -1 || idxSoilVol === -1)) {
    throw new Error("CSV cần cột 'vwc_pct' (%) hoặc cặp cột 'water_ml' và 'soil_vol_ml'.");
  }

  return lines.slice(1).map((line, i) => {
    const cols = line.split(",").map((c) => Number(c.trim()));
    const v = idxV !== -1 ? cols[idxV] : cols[idxMv] / 1000;
    const y = idxVwc !== -1 ? cols[idxVwc] : (cols[idxWater] / cols[idxSoilVol]) * 100;
    if (!Number.isFinite(v) || !Number.isFinite(y)) {
      throw new Error(`Dòng ${i + 2} có giá trị không hợp lệ: "${line}"`);
    }
    return { v, y };
  });
}

const exampleCsv = `voltage_v,vwc_pct
2.55,0
2.30,13
2.05,29
1.80,46
1.55,65
1.35,82
1.15,100
`;

const arg = process.argv[2];
if (!arg) {
  console.log("Cách dùng:");
  console.log("  node tools/calibrate_nagahage.mjs <file.csv>");
  console.log("  node tools/calibrate_nagahage.mjs --example");
  process.exit(0);
}

const rawText = arg === "--example" ? exampleCsv : readFileSync(arg, "utf8");
const points = parseCsv(rawText);
const linear = fitLinear(points);
const quad = fitQuadratic(points);
const linMetrics = metrics(points, linear.predict);
const quadMetrics = metrics(points, quad.predict);

console.log("=== Hieu chuan theo Nagahage et al. (2019), MDPI Agriculture 9(7), 141 ===");
console.log(`So diem do: ${points.length}`);
console.log("");
console.log("[1] Mo hinh tuyen tinh (doi chieu): y = b*V + c");
console.log(`    y = (${linear.b.toFixed(4)})*V + (${linear.c.toFixed(4)})`);
console.log(`    R^2 = ${linMetrics.r2.toFixed(4)} | RMSE = ${linMetrics.rmse.toFixed(2)}% | MAE = ${linMetrics.mae.toFixed(2)}%`);
console.log("");
console.log("[2] Mo hinh da thuc bac 2 (Nagahage 2019): y = a*V^2 + b*V + c");
console.log(`    y = (${quad.a.toFixed(4)})*V^2 + (${quad.b.toFixed(4)})*V + (${quad.c.toFixed(4)})`);
console.log(`    R^2 = ${quadMetrics.r2.toFixed(4)} | RMSE = ${quadMetrics.rmse.toFixed(2)}% | MAE = ${quadMetrics.mae.toFixed(2)}%`);

const minV = Math.min(...points.map((p) => p.v));
const maxV = Math.max(...points.map((p) => p.v));
if (Math.abs(quad.a) > 1e-9) {
  const vertexV = -quad.b / (2 * quad.a);
  if (vertexV > minV && vertexV < maxV) {
    console.warn(`\n[CANH BAO] Dinh parabol nam tai V=${vertexV.toFixed(3)}V (trong dai do ${minV.toFixed(2)}..${maxV.toFixed(2)}V). Kiem tra lai cac diem do!`);
  }
}

console.log("\nBang so sanh tung diem do:");
console.log("  V (V)   | Thuc te (%) | Du doan (%) | Sai so (%)");
for (const { v, y } of points) {
  const pred = Math.max(0, Math.min(100, quad.predict(v)));
  console.log(`  ${v.toFixed(3).padEnd(7)} | ${y.toFixed(1).padStart(11)} | ${pred.toFixed(1).padStart(11)} | ${(pred - y).toFixed(2).padStart(10)}`);
}

console.log("\nDan 3 dong sau vao scr/config.h:");
console.log(`#define SOIL_CALIB_POLY 1`);
console.log(`#define SOIL_POLY_A ${quad.a.toFixed(3)}f`);
console.log(`#define SOIL_POLY_B ${quad.b.toFixed(3)}f`);
console.log(`#define SOIL_POLY_C ${quad.c.toFixed(3)}f`);
