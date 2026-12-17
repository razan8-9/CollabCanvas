'use strict';
/**
 * Generates preview/app-preview.svg from sample stroke data, rendered with
 * the same geometry the client uses (normalized [0,1] coordinates, same
 * tools/colors). It is an illustration of the UI, not a screenshot.
 * Run: node preview/generate-preview.js
 */
const fs = require('fs');
const path = require('path');

const W = 1200, H = 750;
const BOARD = { x: 220, y: 70, w: 960, h: 660 };

// Sample board, in the exact stroke format of shared/protocol.js.
const strokes = [
  { tool: 'rect', color: '#2563eb', width: 4, points: [{ x: 0.08, y: 0.12 }, { x: 0.42, y: 0.38 }] },
  { tool: 'circle', color: '#16a34a', width: 4, points: [{ x: 0.55, y: 0.1 }, { x: 0.85, y: 0.42 }] },
  { tool: 'line', color: '#d97706', width: 4, points: [{ x: 0.1, y: 0.85 }, { x: 0.45, y: 0.55 }] },
  { tool: 'pen', color: '#dc2626', width: 5, points: Array.from({ length: 41 }, (_, i) => ({
      x: 0.1 + 0.8 * (i / 40), y: 0.68 + 0.07 * Math.sin(i / 5) })) },
  { tool: 'pen', color: '#9333ea', width: 4, points: Array.from({ length: 41 }, (_, i) => ({
      x: 0.55 + 0.35 * (i / 40), y: 0.55 + 0.05 * Math.cos(i / 4) })) },
];
const members = [
  { name: 'Razan (you)', color: '#2563eb' },
  { name: 'Ada', color: '#dc2626' },
  { name: 'Ben', color: '#16a34a' },
];
const cursors = [
  { name: 'Ada', color: '#dc2626', x: 0.62, y: 0.6 },
  { name: 'Ben', color: '#16a34a', x: 0.3, y: 0.3 },
];

const px = (p) => BOARD.x + p.x * BOARD.w;
const py = (p) => BOARD.y + p.y * BOARD.h;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function strokeSvg(s) {
  const common = `fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"`;
  if (s.tool === 'rect') {
    const [a, b] = s.points;
    return `<rect x="${px(a)}" y="${py(a)}" width="${px(b) - px(a)}" height="${py(b) - py(a)}" ${common}/>`;
  }
  if (s.tool === 'circle') {
    const [a, b] = s.points;
    return `<ellipse cx="${(px(a) + px(b)) / 2}" cy="${(py(a) + py(b)) / 2}" rx="${Math.abs(px(b) - px(a)) / 2}" ry="${Math.abs(py(b) - py(a)) / 2}" ${common}/>`;
  }
  const d = s.points.map((p, i) => (i ? 'L' : 'M') + px(p).toFixed(1) + ' ' + py(p).toFixed(1)).join(' ');
  return `<path d="${d}" ${common}/>`;
}

const tools = ['✏️ Pen', '╱ Line', '▭ Rect', '○ Circle', '🧽 Eraser'];
const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif">
  <rect width="${W}" height="${H}" fill="#f1f5f9"/>
  <rect width="${W}" height="56" fill="#ffffff"/>
  <text x="20" y="36" font-size="20" font-weight="700" fill="#1e293b">🎨 CollabCanvas</text>
  <text x="250" y="36" font-size="15" fill="#475569">Room: team-board</text>
  <rect x="1010" y="14" width="170" height="28" rx="14" fill="#dcfce7"/>
  <text x="1095" y="33" font-size="13" font-weight="600" fill="#166534" text-anchor="middle">● Live — room team-board</text>
  <rect x="0" y="56" width="200" height="${H - 56}" fill="#ffffff"/>
  ${tools.map((t, i) => `
  <rect x="14" y="${76 + i * 46}" width="172" height="38" rx="6" fill="${i === 0 ? '#2563eb' : '#ffffff'}" stroke="#e2e8f0"/>
  <text x="26" y="${100 + i * 46}" font-size="15" fill="${i === 0 ? '#ffffff' : '#1e293b'}">${t}</text>`).join('')}
  <text x="14" y="345" font-size="12" font-weight="700" fill="#64748b">PEOPLE HERE</text>
  ${members.map((m, i) => `
  <circle cx="24" cy="${368 + i * 30}" r="6" fill="${m.color}"/>
  <text x="40" y="${373 + i * 30}" font-size="15" fill="#1e293b">${esc(m.name)}</text>`).join('')}
  <rect x="${BOARD.x}" y="${BOARD.y}" width="${BOARD.w}" height="${BOARD.h}" fill="#ffffff" stroke="#e2e8f0"/>
  ${strokes.map(strokeSvg).join('\n  ')}
  ${cursors.map((c) => `
  <g transform="translate(${px(c)},${py(c)})">
    <text font-size="16" fill="${c.color}">➤</text>
    <rect x="16" y="2" width="${c.name.length * 8 + 16}" height="20" rx="10" fill="${c.color}"/>
    <text x="24" y="16" font-size="12" font-weight="600" fill="#ffffff">${esc(c.name)}</text>
  </g>`).join('')}
  <text x="${W - 16}" y="${H - 14}" font-size="12" fill="#94a3b8" text-anchor="end">App preview — rendered from sample stroke data</text>
</svg>
`;

const out = path.join(__dirname, 'app-preview.svg');
fs.writeFileSync(out, svg);
console.log('wrote', out, svg.length, 'bytes');
