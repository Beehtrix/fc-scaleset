import { muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 870,
  title: 'The agent protocol',
  description: 'Once, the agent joins with a join token and the hash of a server token it made itself, and gets its server ID and labels. On every start it connects as a new run, with a higher run number, which ends the runners from its last run, then lists its assignments from revision 0. After that it keeps one long poll open: the controller holds it until something for the server changes (a worker placing a runner wakes it) or 50 seconds pass, and answers with the changes and the new revision. Every 10 seconds, and on any change, the agent reports its full state.',
};

export default function (d) {
  d.text(40, 36, 'The agent protocol', { size: 30, anchor: 'start' });
  d.text(40, 68, 'Four HTTPS endpoints. Every message is safe to lose or repeat: the next one carries the same information.', { size: 17, anchor: 'start', fill: muted });

  d.band({ x: 40, y: 166, w: 940, h: 86, label: 'once per server', color: 'gray' });
  d.band({ x: 40, y: 262, w: 940, h: 196, label: 'every time the agent starts', color: 'green' });
  d.band({ x: 40, y: 468, w: 940, h: 372, label: 'all the time', color: 'blue' });

  const s = d.sequence({
    top: 96,
    bottom: 846,
    columns: [
      { id: 'agent', x: 200, label: 'agent', sub: 'server B', color: 'green' },
      { id: 'fleet', x: 560, label: 'controller', sub: 'agent API', color: 'blue' },
      { id: 'work', x: 880, label: 'controller', sub: 'workers, scheduler', color: 'blue' },
    ],
  });

  s.msg('agent', 'fleet', 196, 'POST /join  {join token, name, hash of its own token}');
  s.msg('fleet', 'agent', 232, 'server ID, labels from the join token, CA', { dashed: true });

  s.msg('agent', 'fleet', 294, 'POST /connect  run 42');
  s.self('fleet', 312, 'runners from the last run: stopping');
  s.msg('fleet', 'agent', 362, '200', { dashed: true });
  s.msg('agent', 'fleet', 398, 'GET /assignments?since=0');
  s.msg('fleet', 'agent', 434, 'everything, revision 1840', { dashed: true });

  s.msg('agent', 'fleet', 500, 'GET /assignments?since=1840&wait=50s');
  d.box({ x: 553, y: 506, w: 14, h: 112, color: 'gray', radius: 3, key: 'held' });
  d.text(578, 548, 'held', { size: 15, anchor: 'start', fill: muted });
  s.self('work', 520, 'place fc-3f2a:\nrevision 1842', { labelSide: 'left', h: 30 });
  s.msg('work', 'fleet', 584, 'wake server B', { dashed: true });
  s.msg('fleet', 'agent', 620, 'fc-3f2a + JIT config, revision 1842', { dashed: true });
  s.msg('agent', 'fleet', 668, 'GET /assignments?since=1842&wait=50s');
  s.msg('fleet', 'agent', 712, 'after 50 s: nothing new, revision 1851', { dashed: true });
  s.msg('agent', 'fleet', 762, 'PUT /status  seq 318, observed 1842, fc-3f2a listening');
  s.msg('fleet', 'agent', 798, 'done with: fc-9be0 (stop reporting it)', { dashed: true });
  d.text(200, 826, 'every 10 s, and on any change', { size: 15, fill: muted });

  d.note({ x: 1010, y: 166, w: 245, h: 110, text: 'The agent makes its own token\nand sends only its hash, so a\nlost answer can be retried.\nLabels come from the token.', size: 15 });
  d.note({ x: 1010, y: 300, w: 245, h: 132, text: 'A higher run number means\nthe agent restarted and killed\nits microVMs: their runners end\nbefore it lists anything. An\nolder run changes nothing.', size: 15 });
  d.note({ x: 1010, y: 480, w: 245, h: 150, text: 'One counter, bumped by every\nchange agents need to see.\nThe controller reads it first,\nthen the server\'s runners\nabove since. Commits come in\norder, so nothing is skipped.', size: 15, color: 'blue' });
  d.note({ x: 1010, y: 660, w: 245, h: 160, text: 'Lost a response? The next\nrequest asks from the same\nrevision. Lost a report? The\nnext one has everything. A new\ncontroller instance ID in an\nanswer? List from 0 again.', size: 15, color: 'green' });
}
