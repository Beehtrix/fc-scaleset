import { muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 780,
  title: 'What an agent does',
  description: 'On start, the agent checks the host, locks its state directory, cleans up after an earlier run, sets up the network rules, joins the controller the first time, connects as a new run, and starts its loops: a long poll watching its assignments, a reconcile loop that takes or refuses, boots and stops microVMs and enforces stop times, an image loop that installs the pinned Firecracker release and pulls images, a status report every 10 seconds, host checks every 30 seconds and log pruning every hour. Each microVM has a jail, a copy of the root file system, a tap device, its own UID and the JIT config in MMDS, which the agent clears when the console says the runner is listening.',
};

const steps = [
  'check the host: KVM, cgroup v2, tools',
  'lock the state directory',
  'kill leftovers, and check they\'re gone',
  'network: forwarding, nftables rules',
  'join, first start only',
  'connect as a new run (number + 1)',
];

export default function (d) {
  d.text(40, 36, 'What an agent does', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Root on every server. It makes the server match its assignments, and says what it has.', { size: 17, anchor: 'start', fill: muted });

  d.group({ x: 30, y: 100, w: 980, h: 660, label: 'server' });

  // Starting up.
  d.text(215, 136, 'when it starts', { size: 19 });
  let prev;
  steps.forEach((t, i) => {
    const b = d.box({ x: 60, y: 158 + i * 60, w: 330, h: 44, color: i === 4 ? 'gray' : 'white', radius: 10, key: `st${i}` });
    d.badge(84, b.cy, i + 1, { r: 11, color: 'green' });
    d.text(104, b.cy, t, { size: 16, anchor: 'start' });
    if (prev) d.arrow(prev, b, { gap: 2 });
    prev = b;
  });
  const ready = d.box({ x: 110, y: 540, w: 230, h: 54, color: 'green', label: 'start the loops', radius: 27, size: 20 });
  d.arrow(prev, ready, { gap: 2 });
  d.note({ x: 60, y: 624, w: 330, h: 100, text: 'It reports at once, as not ready.\nReady once its checks pass and the\npinned Firecracker is installed; each\nscale set once its image is ready.', size: 15.5 });

  // Loops.
  d.text(705, 136, 'then, all the time', { size: 19 });
  const loop = (x, y, title, sub, every, c, key) => {
    const b = d.box({ x, y, w: 270, h: 96, color: c, radius: 12, key });
    d.cycle(x + 30, y + 30, { color: 'gray' });
    d.text(x + 54, y + 30, title, { size: 19, anchor: 'start' });
    d.text(x + 256, y + 30, every, { size: 15, anchor: 'end', fill: muted });
    d.text(x + 20, y + 66, sub, { size: 15, anchor: 'start', maxWidth: 236 });
    return b;
  };
  const watch = loop(430, 158, 'watch', 'long poll: what changed since N', 'always', 'blue', 'lw');
  const report = loop(718, 158, 'report', 'full state, renews the lease', '10 s', 'blue', 'lr');
  const rec = loop(430, 284, 'reconcile', 'take or refuse, boot, stop,\nenforce stop times', '5 s', 'green', 'lc');
  const imgs = loop(718, 284, 'images', 'Firecracker release, pull, prune', '5 min', 'orange', 'li');
  loop(430, 410, 'host', 'checks, network rules, usage', '30 s', 'white', 'lh');
  loop(718, 410, 'logs', 'delete console logs after 7 days', '1 h', 'white', 'll');
  d.arrow(watch, rec, { label: 'wake', labelDx: 24, labelDy: 0, dashed: true });

  // MicroVMs.
  d.text(720, 548, 'microVMs, one per runner', { size: 18 });
  for (let i = 0; i < 5; i++) {
    const x = 440 + i * 112;
    d.box({ x, y: 572, w: 100, h: 92, color: 'teal', radius: 10, key: `mv${i}` });
    d.text(x + 50, 592, `fc-${['3f2a', '9be0', '12aa', '5b10', '77c1'][i]}`, { size: 15 });
    d.text(x + 50, 617, `tap fcs${i}`, { size: 14, fill: muted });
    d.text(x + 50, 637, `uid ${10000 + i}`, { size: 14, fill: muted });
  }
  d.text(720, 690, 'each in its own jail, with a copy of the root file system,', { size: 15, fill: muted });
  d.text(720, 712, 'the JIT config in MMDS until its runner is listening, and its', { size: 15, fill: muted });
  d.text(720, 734, 'console read for fc-runner\'s "listening" line', { size: 15, fill: muted });
  d.arrow(rec, { x: 490, y: 568 }, { fromSide: 'left', fromT: 0.8, gap: 0, via: [{ x: 412, y: 361 }, { x: 412, y: 532 }, { x: 490, y: 532 }], label: 'boot, stop', labelAt: 0.82, labelDy: -12 });

  // Outside the server.
  const ctl = d.box({ x: 1050, y: 150, w: 200, h: 110, color: 'blue', label: 'controller', sub: 'agent API', size: 21 });
  const reg = d.cloud({ x: 1040, y: 290, w: 220, h: 110, label: 'registry', color: 'orange', size: 19 });
  d.arrow(watch, ctl, { fromSide: 'top', fromT: 0.5, toSide: 'top', toT: 0.5, via: [{ x: 565, y: 118 }, { x: 1150, y: 118 }], label: 'GET assignments', labelAt: 0.5, labelDy: -12 });
  d.arrow(report, ctl, { fromSide: 'right', fromT: 0.5, toSide: 'left', toT: 0.5, label: 'PUT', labelDy: -12 });
  d.arrow(imgs, reg, { fromSide: 'right', toSide: 'left', toT: 0.5, label: 'pull', labelDy: -12 });
  d.note({ x: 1040, y: 440, w: 215, h: 150, text: 'Never talks to GitHub.\nKeeps going when the\ncontroller is away:\nmicroVMs run, stop\ntimes hold, reports\nwait for it.', size: 16 });
}
