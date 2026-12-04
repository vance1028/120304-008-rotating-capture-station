import zlib from 'node:zlib';
import { sha256Hex } from './util.mjs';

/**
 * 合成帧（synthetic frames）
 * ------------------------
 * 只生成静态帧：
 *  - SVG：带底板、装夹、定向角、相对量取与取证元数据的可读示意图；
 *  - PNG：用内置 zlib 手写 PNG 编码的确定性光栅帧（几何画面，无外部依赖）。
 * 不生成、不读取、不编辑任何视频；帧身份与当时的授权/实物事实绑定。
 */

const PNG_WIDTH = 520;
const PNG_HEIGHT = 300;

const MERCHANT_COLORS = {
  A: { stroke: '#b45309', fill: '#f59e0b', raster: [217, 119, 6] },
  B: { stroke: '#1d4ed8', fill: '#3b82f6', raster: [37, 99, 235] },
};

/* ------------------------------- SVG ------------------------------- */

function svgEscape(value) {
  return String(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function angleArc(cx, cy, radius, deg, color) {
  // 从正右方向起，按屏幕顺时针绘制 deg 角弧。
  const endRad = (deg * Math.PI) / 180;
  const x2 = cx + radius * Math.cos(endRad);
  const y2 = cy + radius * Math.sin(endRad);
  const large = deg > 180 ? 1 : 0;
  return `<path d="M ${cx + radius} ${cy} A ${radius} ${radius} 0 ${large} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}"
      fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="5 4"/>
    <text x="${cx + radius + 8}" y="${cy - 6}" font-size="15" fill="${color}" font-weight="700">${deg}° 装夹定向</text>`;
}

function productStation({ x, y, merchant, angleDeg, label, role }) {
  const colors = MERCHANT_COLORS[merchant] ?? MERCHANT_COLORS.A;
  const rad = (angleDeg * Math.PI) / 180;
  const markerX = x + 46 * Math.cos(rad);
  const markerY = y + 46 * Math.sin(rad);
  return `
    <g>
      <!-- 夹具压爪 -->
      <rect x="${x - 58}" y="${y - 78}" width="116" height="14" rx="3" fill="#475569"/>
      <rect x="${x - 52}" y="${y - 64}" width="14" height="34" rx="3" fill="#64748b"/>
      <rect x="${x + 38}" y="${y - 64}" width="14" height="34" rx="3" fill="#64748b"/>
      <!-- 样品（环形件）与定向标记 -->
      <circle cx="${x}" cy="${y}" r="42" fill="#ffffff" stroke="${colors.stroke}" stroke-width="9"/>
      <circle cx="${x}" cy="${y}" r="16" fill="${colors.fill}" opacity="0.35" stroke="${colors.stroke}" stroke-width="2"/>
      <line x1="${x}" y1="${y}" x2="${markerX.toFixed(1)}" y2="${markerY.toFixed(1)}" stroke="#0f172a" stroke-width="3"/>
      <circle cx="${markerX.toFixed(1)}" cy="${markerY.toFixed(1)}" r="6" fill="#0f172a"/>
      ${angleArc(x, y, 58, angleDeg, colors.stroke)}
      <text x="${x}" y="${y + 72}" text-anchor="middle" font-size="17" font-weight="700" fill="#0f172a">${svgEscape(label)} · ${svgEscape(role)}</text>
    </g>`;
}

export function renderFrameSvg(scene) {
  const isRelative = scene.plateKind === 'relative-double';
  const stations = [];
  if (isRelative && scene.companion) {
    stations.push(productStation({
      x: 218, y: 226, merchant: scene.merchant, angleDeg: scene.clampedDeg,
      label: scene.angleLabel, role: `${scene.merchant} 位`,
    }));
    stations.push(productStation({
      x: 502, y: 226, merchant: scene.companion.merchant, angleDeg: scene.companion.clampedDeg ?? 45,
      label: scene.companion.angleLabel, role: `${scene.companion.merchant} 位`,
    }));
    const rel = scene.relative ?? { gapMm: 64, spanMm: 120 };
    return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="720" height="440" viewBox="0 0 720 440" font-family="Noto Sans CJK SC, Microsoft YaHei, PingFang SC, sans-serif">
  <rect width="720" height="440" fill="#f8fafc"/>
  <rect x="0" y="0" width="720" height="58" fill="#0f172a"/>
  <text x="24" y="37" font-size="21" font-weight="700" fill="#f8fafc">合成帧 ${svgEscape(scene.frameId)} ｜ 同一次取景 ${svgEscape(scene.takeId)}（静态帧，非视频）</text>
  <text x="696" y="37" text-anchor="end" font-size="14" fill="#94a3b8">合成时钟 t=${scene.captureAt}</text>

  <!-- 双件相对底板 -->
  <rect x="70" y="140" width="580" height="200" rx="18" fill="#e2e8f0" stroke="#94a3b8" stroke-width="2"/>
  <text x="92" y="168" font-size="15" font-weight="700" fill="#334155">底板 ${svgEscape(scene.plateId)}（两件同时装入 · 另一块底板）</text>
  ${stations.join('\n')}
  <!-- 同一次相对位置量取 -->
  <line x1="218" y1="330" x2="502" y2="330" stroke="#0f766e" stroke-width="2.5"/>
  <line x1="218" y1="320" x2="218" y2="340" stroke="#0f766e" stroke-width="2.5"/>
  <line x1="502" y1="320" x2="502" y2="340" stroke="#0f766e" stroke-width="2.5"/>
  <rect x="286" y="312" width="148" height="26" rx="6" fill="#ccfbf1"/>
  <text x="360" y="330" text-anchor="middle" font-size="14" font-weight="700" fill="#115e59">相对量取 ${rel.spanMm} mm（同一取景）</text>

  <!-- 相机/触发见证 -->
  <g transform="translate(586,78)">
    <rect x="0" y="10" width="58" height="38" rx="7" fill="#1e293b"/>
    <rect x="12" y="0" width="22" height="12" rx="3" fill="#1e293b"/>
    <circle cx="29" cy="29" r="12" fill="#38bdf8" stroke="#e2e8f0" stroke-width="3"/>
    <text x="29" y="66" text-anchor="middle" font-size="12" fill="#334155">${svgEscape(scene.camera.id)} · 回触发 ${svgEscape(scene.camera.trigger)}</text>
  </g>

  <text x="24" y="414" font-size="13" fill="#475569">夹具 ${svgEscape(scene.fixtureId)} 占用段 [${scene.interval[0]}, ${scene.interval[1]}] ｜ 定向由实物装夹决定 ${scene.clampedDeg}°/${svgEscape(scene.unit)} ｜ 授权凭据 ${svgEscape((scene.credentialRefs ?? []).join(', '))}</text>
</svg>`;
  }

  // 单件标准底板
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="720" height="440" viewBox="0 0 720 440" font-family="Noto Sans CJK SC, Microsoft YaHei, PingFang SC, sans-serif">
  <rect width="720" height="440" fill="#f8fafc"/>
  <rect x="0" y="0" width="720" height="58" fill="#0f172a"/>
  <text x="24" y="37" font-size="21" font-weight="700" fill="#f8fafc">合成帧 ${svgEscape(scene.frameId)} ｜ 独立预览 ${svgEscape(scene.takeId)}（静态帧，非视频）</text>
  <text x="696" y="37" text-anchor="end" font-size="14" fill="#94a3b8">合成时钟 t=${scene.captureAt}</text>

  <rect x="150" y="140" width="420" height="200" rx="18" fill="#e2e8f0" stroke="#94a3b8" stroke-width="2"/>
  <text x="172" y="168" font-size="15" font-weight="700" fill="#334155">底板 ${svgEscape(scene.plateId)}（单件标准底板 · 原约）</text>
  ${productStation({
    x: 360, y: 232, merchant: scene.merchant, angleDeg: scene.clampedDeg,
    label: scene.angleLabel, role: `${scene.merchant} 单品`,
  })}

  <g transform="translate(586,78)">
    <rect x="0" y="10" width="58" height="38" rx="7" fill="#1e293b"/>
    <rect x="12" y="0" width="22" height="12" rx="3" fill="#1e293b"/>
    <circle cx="29" cy="29" r="12" fill="#38bdf8" stroke="#e2e8f0" stroke-width="3"/>
    <text x="29" y="66" text-anchor="middle" font-size="12" fill="#334155">${svgEscape(scene.camera.id)} · 回触发 ${svgEscape(scene.camera.trigger)}</text>
  </g>

  <text x="24" y="414" font-size="13" fill="#475569">夹具 ${svgEscape(scene.fixtureId)} 占用段 [${scene.interval[0]}, ${scene.interval[1]}] ｜ 档位/样品定向由实物装夹决定 ${scene.clampedDeg}°/${svgEscape(scene.unit)} ｜ 授权凭据 ${svgEscape((scene.credentialRefs ?? []).join(', '))} ｜ 收件人 ${svgEscape(scene.recipient ?? '-')}</text>
</svg>`;
}

/* ------------------------------- PNG ------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii');
  const lengthBuffer = Buffer.alloc(4);
  lengthBuffer.writeUInt32BE(data.length, 0);
  const crcBuffer = Buffer.alloc(4);
  crcBuffer.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
  return Buffer.concat([lengthBuffer, typeBuffer, data, crcBuffer]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function createCanvas(width, height) {
  return { width, height, data: Buffer.alloc(width * height * 4, 255) };
}

function setPixel(canvas, x, y, [r, g, b, a = 255]) {
  x = Math.round(x);
  y = Math.round(y);
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return;
  const i = (y * canvas.width + x) * 4;
  const sa = a / 255;
  const da = canvas.data[i + 3] / 255;
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return;
  canvas.data[i] = Math.round((r * sa + canvas.data[i] * da * (1 - sa)) / outA);
  canvas.data[i + 1] = Math.round((g * sa + canvas.data[i + 1] * da * (1 - sa)) / outA);
  canvas.data[i + 2] = Math.round((b * sa + canvas.data[i + 2] * da * (1 - sa)) / outA);
  canvas.data[i + 3] = Math.round(outA * 255);
}

function fillRect(canvas, x, y, w, h, color) {
  for (let yy = y; yy < y + h; yy += 1) {
    for (let xx = x; xx < x + w; xx += 1) setPixel(canvas, xx, yy, color);
  }
}

function fillCircle(canvas, cx, cy, radius, color) {
  for (let y = -radius; y <= radius; y += 1) {
    for (let x = -radius; x <= radius; x += 1) {
      if (x * x + y * y <= radius * radius) setPixel(canvas, cx + x, cy + y, color);
    }
  }
}

function ring(canvas, cx, cy, radius, thickness, color) {
  const outer = radius;
  const inner = radius - thickness;
  for (let y = -outer; y <= outer; y += 1) {
    for (let x = -outer; x <= outer; x += 1) {
      const d2 = x * x + y * y;
      if (d2 <= outer * outer && d2 >= inner * inner) setPixel(canvas, cx + x, cy + y, color);
    }
  }
}

function thickLine(canvas, x0, y0, x1, y1, thickness, color) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
  const stamp = Math.ceil(thickness / 2);
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    fillCircle(canvas, x, y, stamp, color);
  }
}

function drawStation(canvas, x, y, merchant, angleDeg) {
  const color = MERCHANT_COLORS[merchant]?.raster ?? MERCHANT_COLORS.A.raster;
  // 夹具横梁与压爪
  fillRect(canvas, x - 52, y - 74, 104, 12, [71, 85, 105]);
  fillRect(canvas, x - 46, y - 62, 12, 30, [100, 116, 139]);
  fillRect(canvas, x + 34, y - 62, 12, 30, [100, 116, 139]);
  // 样品环
  ring(canvas, x, y, 38, 8, color);
  fillCircle(canvas, x, y, 12, [...color, 90]);
  // 定向标记
  const rad = (angleDeg * Math.PI) / 180;
  const mx = x + 44 * Math.cos(rad);
  const my = y + 44 * Math.sin(rad);
  thickLine(canvas, x, y, mx, my, 3, [15, 23, 42]);
  fillCircle(canvas, mx, my, 5, [15, 23, 42]);
}

export function renderFramePng(scene) {
  const canvas = createCanvas(PNG_WIDTH, PNG_HEIGHT);
  fillRect(canvas, 0, 0, PNG_WIDTH, PNG_HEIGHT, [248, 250, 252]);
  // 顶部信息条
  fillRect(canvas, 0, 0, PNG_WIDTH, 40, [15, 23, 42]);
  fillRect(canvas, 18, 14, 150, 12, [148, 163, 184]);
  fillRect(canvas, PNG_WIDTH - 96, 14, 78, 12, [56, 189, 248]);

  const isRelative = scene.plateKind === 'relative-double';
  if (isRelative) {
    fillRect(canvas, 60, 96, 400, 150, [226, 232, 240]);
    drawStation(canvas, 170, 178, scene.merchant, scene.clampedDeg);
    drawStation(canvas, 392, 178, scene.companion?.merchant ?? 'B', scene.companion?.clampedDeg ?? 45);
    // 相对量取尺寸线
    thickLine(canvas, 170, 238, 392, 238, 2, [13, 148, 136]);
    thickLine(canvas, 170, 230, 170, 246, 2, [13, 148, 136]);
    thickLine(canvas, 392, 230, 392, 246, 2, [13, 148, 136]);
    fillRect(canvas, 250, 228, 62, 18, [204, 251, 241]);
  } else {
    fillRect(canvas, 120, 96, 280, 150, [226, 232, 240]);
    drawStation(canvas, 260, 178, scene.merchant, scene.clampedDeg);
  }
  // 相机见证小图标
  fillRect(canvas, PNG_WIDTH - 78, 58, 52, 34, [30, 41, 59]);
  fillRect(canvas, PNG_WIDTH - 62, 50, 20, 10, [30, 41, 59]);
  fillCircle(canvas, PNG_WIDTH - 52, 75, 11, [56, 189, 248]);
  // 底部帧身份条
  fillRect(canvas, 0, PNG_HEIGHT - 26, PNG_WIDTH, 26, [226, 232, 240]);
  fillRect(canvas, 16, PNG_HEIGHT - 19, 220, 12, [100, 116, 139]);
  fillRect(canvas, 250, PNG_HEIGHT - 19, 120, 12, [148, 163, 184]);

  return encodePng(PNG_WIDTH, PNG_HEIGHT, canvas.data);
}

/** 生成一帧的全部静态产物与哈希。 */
export function buildFrameBundle(scene) {
  const svg = renderFrameSvg(scene);
  const png = renderFramePng(scene);
  return {
    scene,
    svg,
    png,
    width: PNG_WIDTH,
    height: PNG_HEIGHT,
    svgSha256: sha256Hex(Buffer.from(svg, 'utf-8')),
    pngSha256: sha256Hex(png),
  };
}

/** 帧文件基名（跨平台安全）。 */
export function frameFileBase(scene) {
  const label = scene.angleLabel.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${scene.takeId}-${label}`;
}
