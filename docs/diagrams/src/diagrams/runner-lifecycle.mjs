export const meta = {
  width: 1280,
  height: 830,
  title: 'Runner phases',
  description: 'A runner moves forward through pending, registering, starting, idle, busy, stopping and terminated. The scheduler moves it to registering, the scale set worker to starting after getting a JIT config, an agent report to idle, GitHub\'s JobStarted to busy (from starting too, if it arrives before the agent\'s report) and JobCompleted to stopping. It reaches terminated once its microVM is gone and no registration of it can run a job. Side exits lead to stopping from registering, starting and idle, and from pending straight to terminated. Pending to busy count toward the desired number; registering to stopping hold server capacity; starting to terminated are visible to the agent.',
};

import { colors, muted } from '../sketch.mjs';

const W = 124;
const H = 58;
const Y = 200;
const phases = [
  ['pending', 'yellow'],
  ['registering', 'blue'],
  ['starting', 'blue'],
  ['idle', 'green'],
  ['busy', 'green'],
  ['stopping', 'gray'],
  ['terminated', 'gray'],
];
const px = (i) => 40 + i * 172;

export default function (d) {
  d.text(40, 36, 'Runner phases', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Phases only move forward. Every change is UPDATE ... WHERE phase IN (<the phases it may come from>).', { size: 17, anchor: 'start', fill: '#5c636a' });

  const pills = phases.map(([name, c], i) => d.box({ x: px(i), y: Y, w: W, h: H, label: name, color: c, radius: 28, size: 20 }));

  const main = [
    ['scheduler:\npicks a server', 'blue'],
    ['worker:\nJIT config', 'blue'],
    ['agent: runner\nlistening', 'green'],
    ['GitHub:\nJobStarted', 'violet'],
    ['GitHub:\nJobCompleted', 'violet'],
    ['gone, and\nderegistered', null],
  ];
  main.forEach(([label, c], i) => {
    d.arrow(pills[i], pills[i + 1], { gap: 3 });
    d.text(px(i) + W + 24, Y - 34, label, { size: 15, fill: c ? colors[c].accent : muted, halo: true });
  });
  // Color the "who" words by actor.
  d.text(40, 120, 'Who moves a runner:', { size: 16, anchor: 'start' });
  d.text(190, 120, 'the controller', { size: 16, anchor: 'start', fill: '#1971c2' });
  d.text(300, 120, 'an agent report', { size: 16, anchor: 'start', fill: '#2f9e44' });
  d.text(418, 120, 'a GitHub message', { size: 16, anchor: 'start', fill: '#6741d9' });

  // Side exits, on nested lanes so they never cross.
  const stop = pills[5];
  const lanes = [
    { from: 3, y: 312, t: 0.25, label: 'scaled down, early exit, lifetime, server lost', at: 0.32 },
    { from: 2, y: 348, t: 0.5, label: 'refused, boot failed or timed out, agent restarted', at: 0.3 },
    { from: 1, y: 384, t: 0.75, label: 'JIT request failed, controller interrupted', at: 0.25 },
  ];
  for (const l of lanes) {
    const sx = px(l.from) + W / 2;
    const tx = stop.x + stop.w * l.t;
    d.arrow({ x: sx, y: Y + H + 3 }, { x: tx, y: Y + H + 3 }, { via: [{ x: sx, y: l.y }, { x: tx, y: l.y }], gap: 0, color: '#495057' });
    d.text(sx + 14, l.y - 11, l.label, { size: 15, anchor: 'start', halo: true, maxWidth: tx - sx - 24 });
  }
  const term = pills[6];
  d.arrow({ x: px(0) + W / 2, y: Y + H + 3 }, { x: term.cx, y: Y + H + 3 }, { via: [{ x: px(0) + W / 2, y: 420 }, { x: term.cx, y: 420 }], gap: 0, color: '#495057' });
  d.text(px(0) + W / 2 + 14, 409, 'cancelled while pending: fewer runners wanted, nothing to clean up', { size: 15, anchor: 'start', halo: true });

  // What each range of phases means.
  const bracket = (from, to, y, label, c) => {
    const x1 = px(from);
    const x2 = px(to) + W;
    d.line([[x1, y - 8], [x1, y], [x2, y], [x2, y - 8]], { color: c, width: 2, key: `br${label}` });
    d.text(x1 + 10, y + 16, label, { size: 16, anchor: 'start' });
  };
  bracket(0, 4, 478, 'counts toward the desired number: min(maxRunners, minRunners + assigned jobs)', 'blue');
  bracket(1, 5, 530, 'holds vCPUs, memory and disk on its server, until its microVM is gone', 'green');
  bracket(2, 6, 582, 'in its agent\'s assignments (registering ones have no JIT config yet)', 'teal');

  d.note({ x: 40, y: 630, w: 590, h: 78, text: 'A registration is never forgotten: the row is written before the\nJIT config is requested, and deleted only once no registration of\nit can run a job. That replaces today\'s runner journal.', size: 16 });
  d.note({ x: 660, y: 630, w: 580, h: 78, text: 'A runner that may be running is removed from GitHub first.\nGitHub refuses to remove one that just got a job, so a scale-\ndown, a drain or a lost server never kills a job.', size: 16, color: 'green' });
  d.note({ x: 40, y: 726, w: 590, h: 78, text: 'Every change names the phases it may come from. JobStarted\ncan arrive before the agent\'s report that the runner is\nlistening, so it moves a runner from starting or idle.', size: 16, color: 'blue' });
  d.note({ x: 660, y: 726, w: 580, h: 78, text: 'Failures are counted where they belong: boot failures against\nthe server, early exits against the scale set on that server.\nThree in a row back that off, not the whole process.', size: 16, color: 'red' });
}
