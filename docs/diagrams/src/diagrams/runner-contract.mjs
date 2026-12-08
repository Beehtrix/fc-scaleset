import { muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 940,
  title: 'The runner contract',
  description: 'Sequence between the agent, Firecracker and the guest. The agent copies the image\'s root file system grown to the disk size, sets up a jail and tap device, puts the JIT config (and any CA certificates) in the metadata service, and boots the image\'s kernel with its network in ip=. The guest configures eth0 from ip=, reads the metadata with a session token, trusts the certificates, blocks the metadata address and starts the runner. It prints fc-runner: listening on the console; the agent reads that line and clears the metadata. The runner runs one job with GitHub, exits, and the guest prints its exit status and reboots, which makes Firecracker exit; the agent deletes the jail, tap device and disk copy. If the host ends a guest early, it sends Ctrl+Alt+Del and kills it 10 seconds later.',
};

export default function (d) {
  d.text(40, 36, 'The runner contract', { size: 30, anchor: 'start' });
  d.text(40, 68, 'What any image has to do. The agent waits for one console line and for the microVM to exit; the rest is plain Linux.', { size: 17, anchor: 'start', fill: muted });

  d.band({ x: 40, y: 166, w: 940, h: 150, label: 'the host prepares', color: 'gray' });
  d.band({ x: 40, y: 324, w: 940, h: 300, label: 'the guest starts the runner', color: 'teal' });
  d.band({ x: 40, y: 632, w: 940, h: 112, label: 'one job', color: 'blue' });
  d.band({ x: 40, y: 752, w: 940, h: 170, label: 'the end', color: 'gray' });

  const s = d.sequence({
    top: 96,
    bottom: 922,
    columns: [
      { id: 'agent', x: 170, label: 'agent', sub: 'the host', color: 'green' },
      { id: 'fc', x: 500, label: 'Firecracker', sub: 'metadata, console', color: 'orange' },
      { id: 'guest', x: 820, label: 'guest', sub: 'your image', color: 'teal' },
    ],
  });

  s.self('agent', 190, 'copy the root file system,\ngrown to diskGiB; jail, tap', { h: 30 });
  s.msg('agent', 'fc', 256, 'metadata: jitconfig, caCerts');
  s.msg('agent', 'fc', 296, 'boot vmlinux, network in ip=');

  s.msg('fc', 'guest', 356, 'kernel: eth0, host name, DNS');
  s.msg('guest', 'fc', 404, 'PUT token, GET / at 169.254.169.254');
  s.msg('fc', 'guest', 440, '{"runner": {...}}', { dashed: true });
  s.self('guest', 470, 'trust caCerts; block the\nmetadata address; start\nthe runner with the JIT config', { labelSide: 'left', h: 50 });
  s.msg('guest', 'agent', 560, 'console: fc-runner: listening', { color: 'green', labelAt: 0.3 });
  s.msg('agent', 'fc', 602, 'metadata: {}');

  s.self('guest', 656, 'one job, with GitHub\ndirectly', { labelSide: 'left', h: 30 });
  s.msg('guest', 'agent', 726, 'console: fc-runner: the runner exited with status 0', { labelAt: 0.45 });

  s.self('guest', 768, 'reboot', { labelSide: 'left' });
  s.msg('fc', 'agent', 822, 'Firecracker exits', { dashed: true });
  s.self('agent', 838, 'delete the jail, tap\nand disk copy', { h: 30 });
  s.msg('agent', 'guest', 900, 'ended early: Ctrl+Alt+Del, killed 10 s later', { dashed: true, color: 'red', labelAt: 0.5 });

  d.note({ x: 1010, y: 166, w: 245, h: 132, text: 'The host also gives a\nvirtio-rng device and the\nserial console. The disk is\na fresh copy, so nothing\noutlives the job.', size: 15 });
  d.note({ x: 1010, y: 324, w: 245, h: 132, text: 'caCerts only comes when\nthe scale set\'s GitHub has\na private CA. Ignore fields\nyou don\'t know: later\nversions may add some.', size: 15, color: 'teal' });
  d.note({ x: 1010, y: 476, w: 245, h: 112, text: 'The one line the agent\nreads. Not there 5 minutes\nafter the runner reached\nits server: it failed.', size: 15, color: 'green' });
  d.note({ x: 1010, y: 608, w: 245, h: 112, text: 'Never print the JIT config:\nconsole tails of failed\nrunners go to the controller\nand the UI.', size: 15, color: 'red' });
  d.note({ x: 1010, y: 740, w: 245, h: 132, text: '{"smoke": true} instead of\nrunner: run your own checks,\nprint smoke test PASS or\nFAIL, reboot. Optional;\nfc-scaleset smoke uses it.', size: 15 });
}
