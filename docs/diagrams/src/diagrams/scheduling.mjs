import { colors, muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 680,
  title: 'Placing pending runners',
  description: 'The scheduler takes pending runners with scale sets in turn, oldest first within each. For each, it filters servers: ready, not cordoned or backing off, labels match (dedicated ones too), image ready, room for the vCPUs, memory and disk, and not too many boots in flight. Spread then picks the server with the most free memory after placing. A runner that fits nowhere waits with a reason, and smaller runners behind it are still placed.',
};

function card(d, x, y, name, scaleSet, shape, c, key) {
  d.box({ x, y, w: 270, h: 70, color: c, radius: 10, key });
  d.text(x + 14, y + 22, name, { size: 18, anchor: 'start' });
  d.text(x + 256, y + 22, scaleSet, { size: 15, anchor: 'end', fill: muted });
  d.text(x + 14, y + 49, shape, { size: 16, anchor: 'start' });
}

function server(d, x, y, { name, labels, cpu, mem, newCpu = 0, newMem = 0, note, picked, cordoned, key }) {
  const box = d.box({ x, y, w: 360, h: 140, color: picked ? 'green' : 'white', strokeWidth: picked ? 2.6 : 1.6, key });
  d.text(x + 16, y + 22, name, { size: 19, anchor: 'start' });
  d.text(x + 344, y + 22, labels, { size: 15, anchor: 'end', fill: muted });
  const rows = [['vCPU', cpu, newCpu], ['memory', mem, newMem]];
  rows.forEach(([label, used, add], i) => {
    const by = y + 48 + i * 30;
    d.text(x + 16, by + 7, label, { size: 15, anchor: 'start' });
    d.bar({ x: x + 90, y: by, w: 250, h: 15, parts: [{ frac: used, color: 'gray' }, { frac: add, color: 'green', fillStyle: 'solid' }], key: `${key}${label}` });
  });
  d.text(x + 16, y + 118, note, { size: 16, anchor: 'start', fill: picked ? colors.green.accent : cordoned ? colors.red.accent : ink() });
  if (cordoned) d.cross(x + 330, y + 118, { size: 16 });
  if (picked) d.check(x + 330, y + 117, { size: 20 });
  return box;
}

const ink = () => '#1e1e1e';

export default function (d) {
  d.text(40, 36, 'Placing pending runners', { size: 30, anchor: 'start' });
  d.text(40, 68, 'One scheduler goroutine places every runner, so two can\'t take the same room.', { size: 17, anchor: 'start', fill: muted });

  d.text(175, 116, 'pending: scale sets take turns', { size: 18 });
  card(d, 40, 136, 'fc-91aa', 'firecracker', '4 vCPU, 16 GiB', 'yellow', 'c1');
  card(d, 40, 222, 'fc-77d2', 'big-builds', '16 vCPU, 96 GiB', 'red', 'c2');
  card(d, 40, 308, 'fc-0c3e', 'fc-ubuntu-26-04', '2 vCPU, 8 GiB, pool=large', 'white', 'c3');
  card(d, 40, 394, 'fc-5b10', 'firecracker', '4 vCPU, 16 GiB', 'white', 'c4');
  d.note({ x: 40, y: 484, w: 270, h: 92, text: 'fc-77d2 fits nowhere: it waits,\nshowing "no ready server with\n96 GiB free". The ones behind it\nare still placed.', size: 15, color: 'red' });

  // The filter funnel.
  const fx = 360;
  const fy = 118;
  const top = 340;
  const bottom = 200;
  const fh = 360;
  const poly = [[fx, fy], [fx + top, fy], [fx + top - (top - bottom) / 2, fy + fh], [fx + (top - bottom) / 2, fy + fh]];
  d.draw(d.gen.polygon(poly, d.opts('funnel', 'f', { fill: colors.blue.fill, fillStyle: 'solid' })));
  const steps = [
    'ready: a report in the last\n40 s, host checks passing',
    'not cordoned, draining,\nbacking off or low on disk',
    'labels match, and the\nserver\'s dedicated ones',
    'image ready at\nits disk size',
    'room: vCPUs, memory,\ndisk, boots in flight',
  ];
  steps.forEach((t, i) => {
    const y = fy + 44 + i * 64;
    const edge = fx + ((top - bottom) / 2) * ((y - fy) / fh);
    d.text(fx + top / 2 + 12, y, t, { size: 15.5 });
    d.badge(edge + 24, y, i + 1, { r: 11 });
  });
  d.box({ x: fx + 70, y: fy + fh + 24, w: top - 140, h: 64, color: 'green', label: 'spread: most free\nmemory after placing', size: 16, radius: 12 });

  d.arrow({ x: 310, y: 171 }, { x: fx + 14, y: 171 }, { label: 'take one', labelDy: -12, gap: 0 });

  // Servers.
  d.text(1060, 116, 'servers', { size: 18 });
  server(d, 880, 136, { name: 'server 1', labels: 'pool=general', cpu: 0.75, mem: 0.62, newCpu: 0, newMem: 0, note: 'fits, 34 GiB free after', key: 's1' });
  server(d, 880, 296, { name: 'server 2', labels: 'pool=general', cpu: 0.25, mem: 0.3, newCpu: 0.125, newMem: 0.13, note: 'fits, 72 GiB free after: picked', picked: true, key: 's2' });
  server(d, 880, 456, { name: 'server 3', labels: 'pool=large', cpu: 0.1, mem: 0.1, note: 'cordoned for maintenance', cordoned: true, key: 's3' });
  d.text(1060, 622, 'grey: runners from registering to stopping', { size: 15, fill: muted });
  d.text(1060, 646, 'green: the runner being placed', { size: 15, fill: colors.green.accent });

  d.arrow({ x: fx + top - 70, y: fy + fh + 56 }, { x: 880, y: 366 }, { via: [{ x: 800, y: fy + fh + 56 }, { x: 800, y: 366 }], gap: 0, color: 'green', label: 'registering on server 2', labelAt: 0.3, labelDy: -12 });
}
