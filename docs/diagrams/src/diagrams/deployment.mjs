export const meta = {
  width: 1280,
  height: 760,
  title: 'Where it runs: one server, or a fleet',
  description: 'Left: on one server, the controller with SQLite and the agent run side by side; the agent connects to the controller on 127.0.0.1 and the web UI is reached over SSH. Right: a fleet, with the controller and its database on a small VM and servers in two locations whose agents connect out to the controller\'s agent port; the UI is reached through a VPN or proxy. In both, runners in microVMs talk to GitHub directly.',
};

function server(d, x, y, label, key) {
  d.box({ x, y, w: 128, h: 168, color: 'green', key: `srv${key}` });
  d.text(x + 64, y + 20, label, { size: 16 });
  d.box({ x: x + 14, y: y + 36, w: 100, h: 44, color: 'white', label: 'agent', size: 17, key: `ag${key}` });
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < 3; i++) d.vm({ x: x + 14 + i * 35, y: y + 94 + r * 32, w: 29, h: 24, label: '', key: `v${key}${r}${i}` });
  }
}

export default function (d) {
  d.text(40, 36, 'Where it runs', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Same binary, same config files. Only the addresses change.', { size: 17, anchor: 'start', fill: '#5c636a' });

  // One server.
  d.group({ x: 30, y: 110, w: 590, h: 620, label: 'one server (replaces today\'s service)' });
  const gh1 = d.cloud({ x: 370, y: 120, w: 220, h: 100, label: 'GitHub', size: 20 });
  d.box({ x: 55, y: 245, w: 540, h: 350, color: 'green', key: 'single' });
  d.text(75, 266, 'server', { size: 18, anchor: 'start' });
  const ctl1 = d.box({ x: 80, y: 295, w: 215, h: 110, color: 'blue', label: 'controller', sub: 'web UI on 127.0.0.1:8080', size: 21 });
  const db1 = d.cylinder({ x: 95, y: 450, w: 150, h: 95, label: 'SQLite' });
  const ag1 = d.box({ x: 395, y: 295, w: 175, h: 110, color: 'white', label: 'agent', sub: 'root, KVM', size: 21 });
  for (let i = 0; i < 4; i++) d.vm({ x: 395 + i * 44, y: 460, w: 38, h: 32, label: '', key: `sv${i}` });
  d.text(482, 516, 'microVMs', { size: 15, fill: '#5c636a' });
  d.arrow(ag1, ctl1, { label: '127.0.0.1:8443', labelDy: 16 });
  d.arrow(ctl1, db1, { head: 'both', fromT: 0.4, toT: 0.5 });
  d.arrow(ctl1, gh1, { fromSide: 'top', fromT: 0.75, toSide: 'left', toT: 0.5, via: [{ x: 241, y: 170 }] });
  d.arrow({ x: 567, y: 476 }, gh1, { toSide: 'bottom', toT: 0.84, via: [{ x: 584, y: 476 }, { x: 584, y: 232 }], dashed: true, color: 'violet', label: 'runners', labelAt: 0.9, labelDx: -34, labelDy: 0 });
  const you1 = d.browser({ x: 300, y: 625, w: 150, h: 78, label: 'you' });
  d.arrow(you1, ctl1, { fromSide: 'top', toSide: 'bottom', toT: 0.9, label: 'ssh -L 8080', labelDx: 52, labelDy: 0 });

  // A fleet.
  d.group({ x: 660, y: 110, w: 590, h: 620, label: 'a fleet' });
  const db2 = d.cylinder({ x: 675, y: 135, w: 135, h: 100, label: 'SQLite or\nPostgreSQL', size: 16 });
  const ctl2 = d.box({ x: 835, y: 140, w: 210, h: 96, color: 'blue', label: 'controller', sub: 'a small VM, or on a server', size: 21 });
  const gh2 = d.cloud({ x: 1070, y: 122, w: 170, h: 96, label: 'GitHub', size: 20 });
  d.arrow(ctl2, db2, { head: 'both' });
  d.arrow(ctl2, gh2, { fromSide: 'right', fromT: 0.3, toSide: 'left', toT: 0.5 });
  const you2 = d.browser({ x: 680, y: 262, w: 130, h: 68, label: 'you' });
  d.arrow(you2, ctl2, { fromSide: 'right', fromT: 0.35, toSide: 'left', toT: 0.85 });
  d.text(745, 346, 'VPN or proxy', { size: 15, fill: '#5c636a' });

  d.line([[700, 372], [1180, 372]], { width: 2.2, key: 'bus' });
  d.text(960, 356, 'agent port 8443, HTTPS', { size: 15, anchor: 'start', fill: '#5c636a' });
  d.arrow({ x: 940, y: 372 }, ctl2, { toSide: 'bottom', toT: 0.5 });

  d.group({ x: 668, y: 420, w: 284, h: 290, label: 'location A' });
  d.group({ x: 960, y: 420, w: 284, h: 290, label: 'location B' });
  const xs = [680, 816, 972, 1108];
  xs.forEach((x, i) => {
    server(d, x, 450, `server ${i + 1}`, i);
    d.arrow({ x: x + 64, y: 450 }, { x: x + 64, y: 375 }, { gap: 0 });
  });
  d.arrow({ x: 1214, y: 450 }, gh2, { toSide: 'bottom', toT: 0.85, dashed: true, color: 'violet', label: 'runners', labelAt: 0.55, labelDx: -32, labelDy: 0 });
}
