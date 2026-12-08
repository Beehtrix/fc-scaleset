import { colors, muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 640,
  title: 'Server states',
  description: 'A server that joins and passes its checks is ready. With no report for 40 seconds, or a failing check, it is not ready: nothing new is placed on it. After 5 more minutes it is lost: its starting and idle runners are removed from GitHub first and replaced, and busy ones are left to GitHub. Reports bring it back to ready; a newer run means its microVMs are gone. Cordon, drain and breakers stop new runners, and drain also removes idle ones; none of them changes the state. Deleting a server revokes its token.',
};

export default function (d) {
  d.text(40, 36, 'Server states', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Decided by the controller from agent reports, timed by the controller\'s own clock.', { size: 17, anchor: 'start', fill: muted });

  // Start node.
  d.draw(d.gen.circle(70, 230, 22, d.opts('start', 's', { fill: '#1e1e1e', fillStyle: 'solid' })));
  const ready = d.box({ x: 190, y: 200, w: 190, h: 60, label: 'ready', color: 'green', radius: 30, size: 21 });
  const notReady = d.box({ x: 560, y: 200, w: 190, h: 60, label: 'not ready', color: 'yellow', radius: 30, size: 21 });
  const lost = d.box({ x: 930, y: 200, w: 190, h: 60, label: 'lost', color: 'red', radius: 30, size: 21 });
  d.arrow({ x: 82, y: 230 }, ready, { toSide: 'left', label: 'joins, connects,\nchecks pass', labelDy: -30, labelDx: 6 });

  d.arrow(ready, notReady, { fromSide: 'right', fromT: 0.3, toSide: 'left', toT: 0.3, bend: -30, label: 'no report for 40 s,\nor a check failing', labelDy: -26 });
  d.arrow(notReady, ready, { fromSide: 'left', fromT: 0.7, toSide: 'right', toT: 0.7, bend: -30, label: 'reports again,\nchecks pass', labelDy: 26 });
  d.arrow(notReady, lost, { label: '5 more minutes', labelDy: -14 });
  d.arrow(lost, ready, { fromSide: 'bottom', fromT: 0.5, toSide: 'bottom', toT: 0.5, via: [{ x: 1025, y: 330 }, { x: 285, y: 330 }], label: 'reports again', labelAt: 0.5, labelDy: -12 });

  const effect = (x, text, c) => d.note({ x, y: 370, w: 300, h: 110, text, size: 15.5, color: c });
  effect(135, 'New runners can be placed here,\nunless it\'s cordoned, draining,\nbacking off after failures, or\nshort of disk.', 'green');
  effect(505, 'Nothing new is placed here.\nIts runners are left alone: a\nblip shouldn\'t cost jobs.', 'yellow');
  effect(875, 'Starting and idle runners are\nremoved from GitHub first, then\nreplaced elsewhere. Busy ones\nare left to GitHub to finish.', 'red');

  d.box({ x: 135, y: 520, w: 520, h: 90, color: 'white', radius: 12, label: 'cordon, drain (you) and breakers (automatic)', sub: 'stop new runners (drain also removes idle ones);\nthe state above doesn\'t change', size: 17 });
  d.box({ x: 700, y: 520, w: 475, h: 90, color: 'gray', radius: 12, label: 'ctl server delete', sub: 'revokes its token: the agent gets 401, stops its\nmicroVMs and exits until it joins again', size: 17 });
  d.text(640, 120, 'After a controller restart, every server starts not ready with a full 40 s to report.', { size: 16, fill: colors.blue.accent });
}
