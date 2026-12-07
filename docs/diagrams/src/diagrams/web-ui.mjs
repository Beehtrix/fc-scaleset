import { colors, muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 800,
  title: 'The web UI\'s overview page',
  description: 'A wireframe of the overview page: navigation on the left (overview, servers, scale sets, runners, jobs, events); a health banner listing problems; tiles for servers ready, runners by phase, jobs running and waiting, and scale sets; bars for the fleet\'s vCPUs and memory; a chart of busy, idle and pending runners over 24 hours; the latest events; and a table of scale sets.',
};

function dot(d, x, y, c) {
  d.draw(d.gen.circle(x, y, 10, d.opts('dot', `${x},${y}`, { fill: colors[c].accent, fillStyle: 'solid', stroke: colors[c].accent, strokeWidth: 1, roughness: 0.4 })));
}

export default function (d) {
  d.text(40, 36, 'The web UI', { size: 30, anchor: 'start' });
  d.text(40, 68, 'The overview page, as a sketch. Every page refreshes itself every 5 seconds while it\'s open.', { size: 17, anchor: 'start', fill: muted });

  // Browser window.
  d.box({ x: 30, y: 92, w: 1220, h: 690, color: 'white', radius: 10, key: 'win' });
  d.line([[30, 124], [1250, 124]], { width: 1.3, key: 'winbar' });
  for (let i = 0; i < 3; i++) d.draw(d.gen.circle(50 + i * 16, 108, 9, d.opts('wdot', String(i), { strokeWidth: 1 })));
  d.box({ x: 120, y: 98, w: 400, h: 20, color: 'gray', radius: 8, key: 'url' });
  d.text(132, 108, 'https://ctl.internal:8080/', { size: 14, anchor: 'start', fill: muted });

  // Navigation.
  d.line([[220, 124], [220, 782]], { width: 1.2, key: 'navline' });
  d.text(50, 156, 'fc-scaleset', { size: 21, anchor: 'start' });
  const nav = ['Overview', 'Servers', 'Scale sets', 'Runners', 'Jobs', 'Events'];
  nav.forEach((n, i) => {
    if (i === 0) d.box({ x: 42, y: 186 + i * 40 - 15, w: 164, h: 32, color: 'blue', radius: 8, key: 'navsel' });
    d.text(56, 186 + i * 40 + 1, n, { size: 17, anchor: 'start' });
  });
  d.text(56, 752, 'sign out', { size: 16, anchor: 'start', fill: muted });

  // Health banner.
  d.box({ x: 240, y: 140, w: 990, h: 62, color: 'yellow', radius: 8, key: 'banner' });
  d.text(258, 158, 'Degraded: 2 problems', { size: 18, anchor: 'start' });
  d.text(258, 184, 'server fsn1-07 not ready for 3 min  \u2022  big-builds: a runner pending for 6 min, no ready server with 96 GiB free', { size: 15, anchor: 'start', fill: muted });

  // Tiles.
  const tiles = [
    ['servers', '11 / 12 ready'],
    ['runners', '38 busy, 6 idle, 3 pending'],
    ['jobs', '41 running, 3 waiting'],
    ['scale sets', '5 listening'],
  ];
  tiles.forEach(([t, v], i) => {
    const x = 240 + i * 251;
    d.box({ x, y: 218, w: 235, h: 80, color: 'white', radius: 10, key: `tile${i}` });
    d.text(x + 16, 240, t, { size: 15, anchor: 'start', fill: muted });
    d.text(x + 16, 272, v, { size: 19, anchor: 'start', maxWidth: 205 });
  });

  // Capacity.
  d.text(240, 326, 'fleet vCPUs', { size: 16, anchor: 'start' });
  d.bar({ x: 350, y: 318, w: 500, h: 16, parts: [{ frac: 0.68, color: 'blue' }], key: 'cpu' });
  d.text(862, 326, '174 of 256', { size: 15, anchor: 'start', fill: muted });
  d.text(240, 358, 'fleet memory', { size: 16, anchor: 'start' });
  d.bar({ x: 350, y: 350, w: 500, h: 16, parts: [{ frac: 0.74, color: 'green' }], key: 'mem' });
  d.text(862, 358, '1.4 of 1.9 TiB', { size: 15, anchor: 'start', fill: muted });

  // Chart.
  d.box({ x: 240, y: 384, w: 690, h: 220, color: 'white', radius: 10, key: 'chartbox' });
  d.text(258, 404, 'runners, last 24 hours', { size: 16, anchor: 'start' });
  const wave = (base, amp, phase, n = 24) => Array.from({ length: n }, (_, i) => Math.max(0.02, Math.min(0.98, base + amp * Math.sin((i + phase) / 3.2) + 0.08 * Math.sin(i * 1.7))));
  d.chart({ x: 262, y: 420, w: 650, h: 168, key: 'ch', series: [
    { values: wave(0.55, 0.3, 0), color: 'green' },
    { values: wave(0.2, 0.08, 2), color: 'blue' },
    { values: wave(0.06, 0.05, 5), color: 'orange' },
  ] });
  d.text(800, 404, 'busy', { size: 14, fill: colors.green.accent });
  d.text(845, 404, 'idle', { size: 14, fill: colors.blue.accent });
  d.text(895, 404, 'pending', { size: 14, fill: colors.orange.accent });

  // Events.
  d.box({ x: 950, y: 318, w: 280, h: 286, color: 'white', radius: 10, key: 'events' });
  d.text(968, 340, 'latest events', { size: 16, anchor: 'start' });
  const events = [
    ['red', '18:42', 'fsn1-07 not ready'],
    ['orange', '18:41', 'fc-12aa early exit'],
    ['green', '18:40', 'ubuntu-24.04 rolled out'],
    ['green', '18:33', 'fsn1-12 joined'],
    ['orange', '18:30', 'big-builds waiting'],
    ['green', '18:21', 'config reloaded'],
  ];
  events.forEach(([c, t, msg], i) => {
    const y = 374 + i * 36;
    dot(d, 974, y, c);
    d.text(988, y, t, { size: 14, anchor: 'start', fill: muted });
    d.text(1032, y, msg, { size: 15, anchor: 'start', maxWidth: 190 });
  });

  // Scale sets table.
  d.box({ x: 240, y: 620, w: 990, h: 150, color: 'white', radius: 10, key: 'table' });
  const cols = [258, 450, 600, 830, 1010];
  ['scale set', 'state', 'busy / idle / pending', 'image', 'breaker'].forEach((h, i) => d.text(cols[i], 640, h, { size: 15, anchor: 'start', fill: muted }));
  d.line([[252, 654], [1218, 654]], { width: 1, key: 'th' });
  const rows = [
    ['firecracker', 'listening', '30 / 4 / 0', 'ubuntu-24.04@3b1f', 'closed'],
    ['fc-ubuntu-26-04', 'listening', '6 / 2 / 0', 'ubuntu-26.04@9c0e', 'closed'],
    ['big-builds', 'listening', '2 / 0 / 3', 'ubuntu-24.04@3b1f', 'closed'],
  ];
  rows.forEach((r, ri) => {
    const y = 676 + ri * 30;
    r.forEach((v, i) => d.text(cols[i], y, v, { size: 16, anchor: 'start', fill: ri === 2 && i === 2 ? colors.orange.accent : undefined }));
  });
}
