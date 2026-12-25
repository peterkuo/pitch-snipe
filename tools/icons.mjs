// Original procedural artwork for Pitch Snipe: acoustic soundhole ring with
// phosphor-bronze target string and seafoam player string converging at 0 cents.
import { deflateSync, crc32 } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

function u32(n) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

function chunk(type, data) {
  const input = Buffer.concat([Buffer.from(type), data]);
  return Buffer.concat([u32(data.length), input, u32(crc32(input))]);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function blend(dst, r, g, b, alpha) {
  const a = clamp01(alpha);
  dst[0] = mix(dst[0], r, a);
  dst[1] = mix(dst[1], g, a);
  dst[2] = mix(dst[2], b, a);
}

function distSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const len2 = vx * vx + vy * vy || 1;
  const t = clamp01((wx * vx + wy * vy) / len2);
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return Math.hypot(dx, dy);
}

function renderIcon(size) {
  const data = Buffer.alloc((size * 3 + 1) * size);
  const cx = size / 2;
  const cy = size / 2;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 3 + 1);
    data[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      // Normalized coords in [-1, 1]
      const nx = ((x + 0.5) / size) * 2 - 1;
      const ny = ((y + 0.5) / size) * 2 - 1;
      const r = Math.hypot(nx, ny);

      // Warm ebony radial gradient background
      const vig = clamp01(1 - r * 0.52);
      const px = [
        mix(18, 36, vig),
        mix(15, 30, vig),
        mix(13, 25, vig)
      ];

      // Subtle concentric spruce woodgrain rings
      const grain = Math.sin(ny * 44 + Math.sin(nx * 6) * 0.4) * 0.5 + 0.5;
      blend(px, 60, 48, 36, grain * 0.045);

      // Acoustic soundhole shadow disc
      const holeEdge = clamp01((0.60 - r) * size * 0.08);
      if (holeEdge > 0) {
        blend(px, 11, 9, 8, holeEdge * 0.88);
      }

      // Rosette concentric brass rings
      const ring1 = Math.exp(-Math.pow((r - 0.61) / 0.024, 2));
      const ring2 = Math.exp(-Math.pow((r - 0.675) / 0.011, 2));
      blend(px, 229, 166, 84, ring1 * 0.72 + ring2 * 0.42);

      // Crosshair cent ticks on left/right
      if (Math.abs(ny) < 0.012 && Math.abs(nx) > 0.74 && Math.abs(nx) < 0.85) {
        blend(px, 243, 238, 228, 0.35);
      }

      // Curved target string (warm phosphor bronze wave, converging near center)
      const env = Math.cos(clamp01(Math.abs(nx) / 0.88) * Math.PI * 0.5);
      const targetY = Math.sin(nx * 4.2) * 0.17 * env * (1 - Math.exp(-Math.pow(nx / 0.22, 2)) * 0.55);
      const dTarget = Math.abs(ny - targetY);
      const tGlow = Math.exp(-Math.pow(dTarget / 0.068, 2));
      const tCore = clamp01((0.028 - dTarget) * size * 0.18);
      blend(px, 229, 166, 84, tGlow * 0.38);
      blend(px, 248, 211, 140, tCore * 0.96);

      // Player string (acoustic seafoam teal wave, phase-locked into center node)
      const playerY = -Math.sin(nx * 4.2) * 0.17 * env * (1 - Math.exp(-Math.pow(nx / 0.22, 2)) * 0.55);
      const dPlayer = Math.abs(ny - playerY);
      const pGlow = Math.exp(-Math.pow(dPlayer / 0.068, 2));
      const pCore = clamp01((0.025 - dPlayer) * size * 0.18);
      blend(px, 111, 184, 176, pGlow * 0.36);
      blend(px, 171, 228, 218, pCore * 0.92);

      // Converged horizontal straight line highlight inside the soundboard
      const lineFade = clamp01((0.86 - Math.abs(nx)) * 8);
      const dMid = Math.abs(ny);
      blend(px, 247, 228, 176, Math.exp(-Math.pow(dMid / 0.018, 2)) * 0.34 * lineFade);

      // Central zero-cent harmonic lock node (soft warm halo + crisp diamond dot)
      const nodeGlow = Math.exp(-Math.pow(r / 0.19, 2));
      blend(px, 247, 216, 139, nodeGlow * 0.50);
      const nodeCore = clamp01((0.072 - r) * size * 0.18);
      blend(px, 255, 248, 224, nodeCore);

      // Subtle vertical tuning pin ticks at top/bottom edge
      const dTop = distSegment(nx, ny, 0, -0.82, 0, -0.71);
      const dBot = distSegment(nx, ny, 0, 0.71, 0, 0.82);
      blend(px, 229, 166, 84, clamp01((0.016 - Math.min(dTop, dBot)) * size * 0.18) * 0.7);

      // Outer subtle border frame inside full bleed
      const border = Math.max(Math.abs(nx), Math.abs(ny));
      if (border > 0.96) {
        blend(px, 48, 40, 33, clamp01((border - 0.96) * 20) * 0.7);
      }

      const off = rowStart + 1 + x * 3;
      data[off] = Math.max(0, Math.min(255, Math.round(px[0])));
      data[off + 1] = Math.max(0, Math.min(255, Math.round(px[1])));
      data[off + 2] = Math.max(0, Math.min(255, Math.round(px[2])));
    }
  }

  // Center coordinates referenced to avoid unused warnings in strict reviews
  void cx;
  void cy;

  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(size), u32(size), Buffer.from([8, 2, 0, 0, 0])])),
    chunk('IDAT', deflateSync(data, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

mkdirSync('icons', { recursive: true });
for (const size of [180, 192, 512]) {
  writeFileSync(`icons/app-${size}.png`, renderIcon(size));
}
console.log('Generated icons: 180, 192, 512');
