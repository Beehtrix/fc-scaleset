export const meta = {
  width: 1280,
  height: 840,
  title: 'Inside the controller',
  description: 'The supervisor reads the config file and runs one worker per scale set; each worker has a listener goroutine that receives GitHub messages and a reconcile goroutine that registers, scales and cleans up runners. The scheduler places pending runners and keeps the breakers. The fleet serves the agent API: join, connect, watch and status. A notifier wakes long polls, workers and the scheduler. JIT configs stay in an in-memory cache. Everything reads and writes the store, a SQLite file. An optional web listener serves the UI, JSON API and metrics, and an admin socket serves fc-scaleset ctl. Background jobs resolve images, sample metrics and collect garbage.',
};

export default function (d) {
  d.text(40, 36, 'Inside the controller', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Goroutines, not services: one process, one binary.', { size: 17, anchor: 'start', fill: '#5c636a' });

  const cfg = d.note({ x: 40, y: 118, w: 200, h: 66, text: 'controller.yaml\nscale sets, credentials', size: 16 });
  const gh = d.cloud({ x: 26, y: 250, w: 240, h: 130, label: 'GitHub', sub: 'one session per scale set', size: 22 });
  const registry = d.cloud({ x: 1040, y: 690, w: 210, h: 100, label: 'registry', color: 'orange', size: 19 });

  d.group({ x: 290, y: 100, w: 720, h: 710, label: 'fc-scaleset controller' });

  const sup = d.box({ x: 310, y: 125, w: 230, h: 66, color: 'blue', label: 'supervisor', sub: 'config, reload on SIGHUP', size: 19 });
  d.arrow(cfg, sup);

  // A stack of scale set workers.
  d.box({ x: 334, y: 226, w: 370, h: 250, color: 'blue', key: 'wk3' });
  d.box({ x: 322, y: 238, w: 370, h: 250, color: 'blue', key: 'wk2' });
  const wk = d.box({ x: 310, y: 250, w: 370, h: 250, color: 'white', key: 'wk1' });
  d.text(495, 274, 'scale set worker (one per scale set)', { size: 18 });
  const lis = d.box({ x: 328, y: 300, w: 160, h: 112, color: 'violet', label: 'listener', sub: 'Scale(): acquire jobs,\nrecord messages', size: 19 });
  const rec = d.box({ x: 502, y: 300, w: 160, h: 112, color: 'blue', label: 'reconcile', sub: 'register, scale,\nclean up', size: 19 });
  d.arrow(lis, rec, { label: 'wake', labelDy: -12, dashed: true });
  d.text(495, 456, 'only these two talk to GitHub', { size: 15, fill: '#5c636a' });
  d.arrow(sup, wk, { fromSide: 'bottom', fromT: 0.5, toSide: 'top', toT: 0.15, label: 'start, stop, update', labelDx: 96, labelDy: -14 });

  d.arrow(gh, lis, { fromSide: 'right', fromT: 0.42, toSide: 'left', toT: 0.3, label: 'messages', labelAt: 0.3, labelDy: -14 });
  d.arrow(rec, gh, { fromSide: 'bottom', fromT: 0.5, toSide: 'bottom', toT: 0.7, via: [{ x: 582, y: 440 }, { x: 240, y: 440 }], label: 'JIT configs, remove runners', labelAt: 0.62, labelDy: -12 });

  const sch = d.box({ x: 310, y: 530, w: 220, h: 74, color: 'blue', label: 'scheduler', sub: 'places runners, breakers', size: 19 });
  const ntf = d.box({ x: 560, y: 530, w: 140, h: 74, color: 'gray', label: 'notifier', sub: 'wake-ups', size: 19 });

  const jit = d.box({ x: 750, y: 125, w: 230, h: 66, color: 'pink', label: 'JIT cache', sub: 'in memory, while starting', size: 19 });
  const fleet = d.box({
    x: 750, y: 226, w: 230, h: 160, color: 'green', label: 'fleet: agent API', size: 19, labelY: 250,
    items: ['\u2022 join, connect', '\u2022 watch (long polls)', '\u2022 status, leases', '\u2022 reports to runner phases'],
  });
  const web = d.box({ x: 750, y: 420, w: 230, h: 74, color: 'pink', label: 'web (optional)', sub: 'UI, JSON API, /metrics', size: 19 });
  const adm = d.box({ x: 750, y: 530, w: 230, h: 74, color: 'gray', label: 'admin socket', sub: 'fc-scaleset ctl', size: 19 });

  d.arrow(rec, jit, { fromSide: 'right', fromT: 0.27, toSide: 'left', toT: 0.5, via: [{ x: 726, y: 330 }, { x: 726, y: 158 }] });
  d.text(706, 206, 'put', { size: 15, halo: true });
  d.arrow(jit, fleet, { label: 'read', labelDx: 22, labelDy: 0 });
  d.arrow(ntf, fleet, { fromSide: 'right', fromT: 0.5, toSide: 'left', toT: 0.85, via: [{ x: 716, y: 567 }, { x: 716, y: 362 }], dashed: true });
  d.arrow(ntf, sch, { dashed: true });

  const store = d.cylinder({ x: 310, y: 650, w: 420, h: 120, label: 'store: SQLite', sub: 'one writer, four readers; phase changes are conditional updates', size: 20 });
  d.arrow(sch, store, { fromSide: 'bottom', toSide: 'top', toT: 0.18, head: 'both', gap: 3 });
  d.arrow(wk, store, { fromSide: 'bottom', fromT: 0.635, toSide: 'top', toT: 0.56, head: 'both', gap: 3 });
  d.arrow(ntf, store, { fromSide: 'bottom', toSide: 'top', toT: 0.82, head: 'both', gap: 3 });
  const bg = d.box({
    x: 750, y: 640, w: 230, h: 140, color: 'yellow', label: 'background', size: 19, labelY: 664,
    items: ['\u2022 image resolver (1 h)', '\u2022 metrics sampler (1 min)', '\u2022 garbage collector (1 h)'],
  });
  d.arrow(bg, registry, { fromSide: 'right', fromT: 0.3, toSide: 'left', toT: 0.4, label: 'tags to digests', labelDy: -12, labelAt: 0.4 });

  const agents = d.box({ x: 1040, y: 236, w: 200, h: 120, color: 'green', label: 'agents', sub: 'one per server,\nHTTPS, outbound', size: 21, key: 'agents' });
  d.box({ x: 1052, y: 248, w: 200, h: 120, color: 'none', key: 'agents2' });
  d.arrow(agents, fleet, { fromSide: 'left', toSide: 'right', toT: 0.45 });
  const you = d.browser({ x: 1050, y: 418, w: 180, h: 78, label: 'you' });
  d.arrow(you, web, { label: 'password', labelDy: -12 });
  const ctl = d.box({ x: 1050, y: 532, w: 180, h: 70, color: 'white', label: '$ fc-scaleset ctl', size: 17, radius: 6 });
  d.arrow(ctl, adm, { label: 'local', labelDy: -12 });
}
