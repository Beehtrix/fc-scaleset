export const meta = {
  width: 1280,
  height: 930,
  title: 'A job from GitHub to a cleaned-up microVM',
  description: 'Sequence: GitHub sends JobAvailable to the controller, which acquires the job, adds a pending runner, places it on a server, gets a JIT config from GitHub and answers the agent\'s long poll with it. The agent boots the microVM and reports it running; the runner connects to GitHub and gets the job. JobStarted makes the runner busy and the agent clears the metadata. JobCompleted makes it stopping; the guest reboots, the agent reports the exit and the runner is terminated.',
};

export default function (d) {
  d.text(40, 36, 'How a job flows', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Numbers match the steps in the overview. The controller column is the scale set worker and the scheduler.', { size: 17, anchor: 'start', fill: '#5c636a' });

  d.band({ x: 70, y: 168, w: 1180, h: 344, label: 'scale up', color: 'blue' });
  d.band({ x: 70, y: 520, w: 1180, h: 178, label: 'run the job', color: 'green' });
  d.band({ x: 70, y: 706, w: 1180, h: 196, label: 'clean up', color: 'gray' });

  const s = d.sequence({
    top: 96,
    bottom: 905,
    columns: [
      { id: 'gh', x: 190, label: 'GitHub', sub: 'scale set API', color: 'violet' },
      { id: 'ctl', x: 500, label: 'controller', sub: 'worker, scheduler', color: 'blue' },
      { id: 'agent', x: 830, label: 'agent', sub: 'server B', color: 'green' },
      { id: 'vm', x: 1120, label: 'microVM', sub: 'fc-3f2a', color: 'teal' },
    ],
  });

  s.msg('agent', 'ctl', 196, 'GET assignments?since=1840 (held open)', { dashed: true });
  d.badge(98, 226, 1);
  s.msg('gh', 'ctl', 226, 'JobAvailable');
  s.msg('ctl', 'gh', 262, 'acquire job');
  d.badge(98, 302, 2);
  s.self('ctl', 290, 'worker: want 1, have 0: add fc-3f2a, pending');
  d.badge(98, 352, 3);
  s.self('ctl', 340, 'scheduler: server B has room: registering');
  d.badge(98, 404, 4);
  s.msg('ctl', 'gh', 404, 'JIT config for fc-3f2a');
  s.msg('gh', 'ctl', 438, 'JIT config', { dashed: true });
  d.badge(98, 476, 5);
  s.msg('ctl', 'agent', 476, 'fc-3f2a + JIT config: starting');
  s.msg('agent', 'vm', 498, 'jail, rootfs, tap, MMDS, boot', { labelDy: -11 });

  s.msg('vm', 'gh', 556, 'the runner connects: "Listening for Jobs" on the console', { color: 'violet', labelAt: 0.3 });
  d.badge(98, 600, 6);
  s.msg('agent', 'ctl', 600, 'status: fc-3f2a listening: idle');
  d.badge(98, 640, 7);
  s.msg('gh', 'ctl', 640, 'JobStarted: busy');
  s.msg('ctl', 'agent', 668, 'clear metadata', { labelDy: -11 });
  s.msg('agent', 'vm', 688, 'MMDS emptied', { labelDy: -11 });

  d.badge(98, 744, 8);
  s.msg('gh', 'ctl', 744, 'JobCompleted: stopping');
  s.self('vm', 762, 'guest reboots,\nFirecracker exits', { labelSide: 'left', h: 30 });
  s.msg('agent', 'ctl', 826, 'status: fc-3f2a exited (jail, tap deleted)');
  d.badge(98, 870, 9);
  s.self('ctl', 858, 'GitHub removed it already: terminated');
}
