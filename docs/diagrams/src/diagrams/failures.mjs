import { colors, muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 880,
  title: 'What keeps working when something fails',
  description: 'Four cases. The controller is down: microVMs keep running and talking to GitHub, agents retry, new jobs wait. A server goes away: after 40 seconds it is not ready, after 5 more minutes lost, and its runners are replaced on other servers. The network between a server and the controller breaks: jobs finish, GitHub still reports them, idle runners are replaced once the server is lost. A bad image or server: three failures in a row open a breaker that waits 30 seconds, doubling to 10 minutes, letting one runner through each time, until a runner placed after it opened is listening. Early exits count against the scale set on that server, boot failures against the server.',
};

function vms(d, x, y, n, key, c = 'teal') {
  for (let i = 0; i < n; i++) d.vm({ x: x + i * 44, y, w: 38, h: 30, label: '', color: c, key: `${key}${i}` });
}

export default function (d) {
  d.text(40, 36, 'When something fails', { size: 30, anchor: 'start' });
  d.text(40, 68, 'The microVMs never need the controller while they run. Failures stay where they happen.', { size: 17, anchor: 'start', fill: muted });

  // 1. The controller is down.
  d.group({ x: 30, y: 104, w: 600, h: 370, label: 'the controller is down' });
  const gh1 = d.cloud({ x: 50, y: 124, w: 220, h: 96, label: 'GitHub', size: 19 });
  const c1 = d.box({ x: 390, y: 134, w: 200, h: 76, color: 'red', label: 'controller', sub: 'restarting', size: 19 });
  d.bolt(578, 140);
  d.box({ x: 60, y: 270, w: 530, h: 104, color: 'green', key: 'p1s' });
  const a1 = d.box({ x: 80, y: 290, w: 120, h: 64, color: 'white', label: 'agent', size: 18, key: 'p1a' });
  vms(d, 240, 306, 4, 'p1v');
  d.check(436, 322);
  d.text(456, 322, 'jobs carry on', { size: 15, anchor: 'start', fill: colors.green.accent });
  d.arrow({ x: 300, y: 304 }, gh1, { toSide: 'bottom', toT: 0.75, dashed: true, color: 'violet' });
  d.arrow(a1, c1, { fromSide: 'top', fromT: 0.7, toSide: 'bottom', toT: 0.3, via: [{ x: 164, y: 246 }, { x: 450, y: 246 }], dashed: true, color: 'red', label: 'retries, 1 s to 30 s', labelAt: 0.55, labelDy: -12 });
  d.text(330, 404, 'Idle runners still take jobs. Jobs that need a new runner wait', { size: 15.5 });
  d.text(330, 426, 'in GitHub\'s queue. On restart, the controller rebuilds from', { size: 15.5 });
  d.text(330, 448, 'the database and the agents\' reports.', { size: 15.5 });

  // 2. A server goes away.
  d.group({ x: 650, y: 104, w: 600, h: 370, label: 'a server goes away' });
  const s2 = d.box({ x: 670, y: 134, w: 250, h: 104, color: 'red', key: 'p2a' });
  d.text(690, 154, 'server 2', { size: 17, anchor: 'start' });
  vms(d, 690, 182, 4, 'p2v', 'gray');
  d.bolt(905, 140);
  const s3 = d.box({ x: 670, y: 300, w: 250, h: 104, color: 'green', key: 'p2b' });
  d.text(690, 320, 'server 5', { size: 17, anchor: 'start' });
  vms(d, 690, 348, 2, 'p2w');
  vms(d, 778, 348, 2, 'p2n', 'green');
  d.arrow(s2, s3, { fromSide: 'bottom', fromT: 0.3, toSide: 'top', toT: 0.3, color: 'green', label: 'idle runners replaced', labelDx: 92, labelDy: 0 });
  const steps = [
    ['0 s', 'reports stop'],
    ['40 s', 'not ready: nothing new placed'],
    ['+5 min', 'lost: idle runners removed'],
    ['', 'and replaced elsewhere'],
    ['', 'busy ones: GitHub fails the'],
    ['', 'job, then reports it done'],
  ];
  steps.forEach(([t, s], i) => {
    d.text(945, 150 + i * 30, t, { size: 15, anchor: 'start', fill: muted });
    d.text(995, 150 + i * 30, s, { size: 15.5, anchor: 'start' });
  });
  d.text(1060, 404, 'A new run when it comes', { size: 15.5 });
  d.text(1060, 426, 'back: everything it had ends,', { size: 15.5 });
  d.text(1060, 448, 'and it starts afresh.', { size: 15.5 });

  // 3. The network between them breaks.
  d.group({ x: 30, y: 494, w: 600, h: 370, label: 'the server and the controller can\'t reach each other' });
  const gh3 = d.cloud({ x: 220, y: 512, w: 220, h: 92, label: 'GitHub', size: 19 });
  const c3 = d.box({ x: 60, y: 650, w: 170, h: 76, color: 'blue', label: 'controller', size: 19 });
  const s4 = d.box({ x: 400, y: 640, w: 200, h: 96, color: 'green', key: 'p3s' });
  d.text(418, 660, 'server 3', { size: 17, anchor: 'start' });
  vms(d, 418, 688, 4, 'p3v');
  d.line([[230, 688], [400, 688]], { dashed: true, color: 'red', width: 2, key: 'cut' });
  d.cross(315, 688, { size: 18 });
  d.arrow(c3, gh3, { fromSide: 'top', fromT: 0.6, toSide: 'left', toT: 0.7, via: [{ x: 162, y: 576 }], head: 'both', label: 'job events', labelAt: 0.2, labelDx: -44, labelDy: 0 });
  d.arrow({ x: 480, y: 686 }, gh3, { toSide: 'bottom', toT: 0.8, dashed: true, color: 'violet' });
  d.check(196, 620);
  d.check(520, 620);
  d.text(330, 772, 'Busy runners finish, and GitHub still tells the controller.', { size: 15.5 });
  d.text(330, 794, 'Once the server is lost, its idle runners are removed and', { size: 15.5 });
  d.text(330, 816, 'replaced. When the link is back, the agent stops them.', { size: 15.5 });

  // 4. A bad image or a bad server.
  d.group({ x: 650, y: 494, w: 600, h: 370, label: 'a bad image, or a bad server' });
  d.text(670, 536, 'early exits count against the scale set on that server;', { size: 16, anchor: 'start' });
  d.text(670, 560, 'boot failures count against the server', { size: 16, anchor: 'start' });
  const row = 620;
  const marks = [['x', 690], ['x', 730], ['x', 770]];
  for (const [, x] of marks) d.cross(x, row);
  d.box({ x: 800, y: row - 22, w: 110, h: 44, color: 'yellow', label: 'wait 30 s', size: 15, radius: 8, key: 'w1' });
  d.cross(935, row);
  d.box({ x: 960, y: row - 22, w: 110, h: 44, color: 'yellow', label: 'wait 1 min', size: 15, radius: 8, key: 'w2' });
  d.check(1095, row + 2, { size: 20 });
  d.box({ x: 1120, y: row - 22, w: 110, h: 44, color: 'green', label: 'closed', size: 15, radius: 8, key: 'w3' });
  d.text(730, 664, '3 in a row', { size: 15, fill: muted });
  d.text(935, 664, 'one runner', { size: 15, fill: muted });
  d.text(1095, 664, 'listening', { size: 15, fill: muted });
  d.text(950, 724, 'Open on two servers, a scale set backs off everywhere.', { size: 15.5 });
  d.text(950, 746, 'Waits double up to 10 minutes. Other scale sets and', { size: 15.5 });
  d.text(950, 768, 'servers carry on; today, three failures in a row stop', { size: 15.5 });
  d.text(950, 790, 'the whole process.', { size: 15.5 });
}
