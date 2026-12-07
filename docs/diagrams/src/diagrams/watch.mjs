import { colors, muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 740,
  title: 'How revisions keep an agent in step',
  description: 'Every change agents need to see takes the next value of one counter. Agent B asks for its runners changed after its cursor: first since 1840, when the counter is 1843, which returns fc-3f2a at 1842; then since 1843, when the counter is 1847, which returns fc-3f2a once in its latest state (1844) and fc-5b10 (1847); then since 1847, which waits for a wake-up or 50 seconds. Writers update the counter row first, so a second writer waits for the first to commit, and commits happen in revision order.',
};

const rev0 = 1840;
const X0 = 120;
const STEP = 130;
const x = (r) => X0 + (r - rev0) * STEP;

export default function (d) {
  d.text(40, 36, 'How revisions keep an agent in step', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Server B\'s agent asks for its runners that changed after the last revision it saw.', { size: 17, anchor: 'start', fill: muted });

  const changes = [
    [1841, 'A', 'fc-1aa idle'],
    [1842, 'B', 'fc-3f2a starting'],
    [1843, 'C', 'fc-08d2 stopping'],
    [1844, 'B', 'fc-3f2a clear MMDS'],
    [1845, 'A', 'fc-77c1 busy'],
    [1846, 'C', 'fc-08d2 terminated'],
    [1847, 'B', 'fc-5b10 starting'],
    [1848, 'A', 'fc-1aa busy'],
  ];
  d.text(40, 124, 'changes', { size: 17, anchor: 'start', fill: muted });
  for (const [r, srv, what] of changes) {
    const isB = srv === 'B';
    d.box({ x: x(r) - 60, y: 140, w: 120, h: 62, color: isB ? 'blue' : 'white', radius: 8, strokeWidth: isB ? 2.2 : 1.3, key: `chg${r}` });
    d.text(x(r), 158, `server ${srv}`, { size: 15, fill: isB ? colors.blue.accent : muted });
    d.text(x(r), 182, what, { size: 14.5, maxWidth: 114 });
    d.line([[x(r), 204], [x(r), 238]], { width: 1.1, dashed: true, color: '#868e96', key: `drop${r}` });
  }

  // The counter as a number line.
  d.line([[x(rev0) - 16, 250], [x(1848) + 60, 250]], { width: 2, key: 'axis' });
  d.text(40, 250, 'counter', { size: 17, anchor: 'start', fill: muted });
  for (let r = rev0; r <= 1848; r++) {
    d.line([[x(r), 242], [x(r), 258]], { width: 1.6, key: `tick${r}` });
    d.text(x(r), 276, String(r), { size: 16 });
  }

  // Agent B's requests.
  const req = (y, from, to, n, title, result, c) => {
    d.badge(56, y, n, { color: c });
    d.text(78, y, title, { size: 16, anchor: 'start' });
    d.line([[x(from) + 6, y + 30], [x(to), y + 30]], { color: c, width: 3, key: `rq${n}` });
    d.line([[x(from) + 6, y + 22], [x(from) + 6, y + 38]], { color: c, width: 2, key: `rqa${n}` });
    d.line([[x(to), y + 22], [x(to), y + 38]], { color: c, width: 2, key: `rqb${n}` });
    d.text(x(from) + 14, y + 54, result, { size: 15.5, anchor: 'start', fill: colors[c].accent });
  };
  req(318, 1840, 1843, 1, 'GET since=1840. Read the counter first (1843), then B\'s runners above 1840.', 'fc-3f2a (1842). Next: since=1843.', 'blue');
  req(418, 1843, 1847, 2, 'GET since=1843. The counter reads 1847. A row changed after that read comes too.', 'fc-3f2a once, as it is now (1844), and fc-5b10 (1847). Next: since=1847.', 'blue');
  d.badge(56, 518, 3, { color: 'gray' });
  d.text(78, 518, 'GET since=1847. Nothing for server B above 1847 yet: wait for a wake-up, at most 50 s.', { size: 16, anchor: 'start' });
  d.line([[x(1847) + 6, 548], [x(1848) + 60, 548]], { color: 'gray', width: 3, dashed: true, key: 'rq3' });

  // Why commits come in order.
  d.group({ x: 40, y: 596, w: 1200, h: 124, label: 'why nothing is skipped' });
  d.text(60, 636, 'writer 1', { size: 16, anchor: 'start' });
  d.text(60, 686, 'writer 2', { size: 16, anchor: 'start' });
  d.box({ x: 140, y: 618, w: 230, h: 36, color: 'yellow', label: 'counter + 1 = 1843', size: 15, radius: 6, key: 'w1a' });
  d.box({ x: 380, y: 618, w: 200, h: 36, color: 'white', label: 'update fc-08d2', size: 15, radius: 6, key: 'w1b' });
  d.box({ x: 590, y: 618, w: 100, h: 36, color: 'green', label: 'commit', size: 15, radius: 6, key: 'w1c' });
  d.box({ x: 200, y: 668, w: 480, h: 36, color: 'gray', label: 'counter + 1: waits for writer 1\'s lock on the row', size: 15, radius: 6, key: 'w2a', dashed: true });
  d.box({ x: 700, y: 668, w: 130, h: 36, color: 'yellow', label: 'gets 1844', size: 15, radius: 6, key: 'w2b' });
  d.box({ x: 840, y: 668, w: 150, h: 36, color: 'white', label: 'update fc-3f2a', size: 15, radius: 6, key: 'w2c' });
  d.box({ x: 1000, y: 668, w: 100, h: 36, color: 'green', label: 'commit', size: 15, radius: 6, key: 'w2d' });
  d.text(1120, 636, 'So everything at or', { size: 15, anchor: 'start', fill: muted });
  d.text(1120, 656, 'below the counter', { size: 15, anchor: 'start', fill: muted });
  d.text(1120, 676, 'is committed when', { size: 15, anchor: 'start', fill: muted });
  d.text(1120, 696, 'the counter is read.', { size: 15, anchor: 'start', fill: muted });
}
