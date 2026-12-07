export const meta = {
  width: 1280,
  height: 790,
  title: 'fc-scaleset: one controller, many servers',
  description: 'The controller holds one goroutine per scale set that long-polls GitHub, a scheduler, the agent API and an optional web UI, with its state in SQLite or PostgreSQL. Each server runs an agent that connects out to the controller, pulls guest images and boots one Firecracker microVM per runner. Runners in the microVMs talk to GitHub directly.',
};

export default function (d) {
  d.text(40, 36, 'The big picture', { size: 30, anchor: 'start' });
  d.text(40, 70, 'Every connection is outbound from the servers. Only the controller needs an open port.', { size: 17, anchor: 'start', fill: '#5c636a' });

  const github = d.cloud({ x: 380, y: 96, w: 400, h: 150, label: 'GitHub Actions', sub: 'scale set API, job messages' });
  const registry = d.cloud({ x: 960, y: 40, w: 290, h: 130, label: 'Registry (GHCR)', sub: 'guest images, OCI', color: 'orange', size: 20 });

  const ctl = d.box({
    x: 40, y: 300, w: 450, h: 250, color: 'blue', label: 'controller', sub: 'one process, no root, no KVM', size: 24,
    items: [
      '\u2022 one goroutine per scale set (GitHub listener)',
      '\u2022 scheduler: picks a server for every runner',
      '\u2022 fleet: agent leases, server health',
      '\u2022 agent API: HTTPS, long poll',
      '\u2022 web UI and JSON API (optional, password)',
      '\u2022 reads scale sets from a config file',
    ],
  });
  const db = d.cylinder({ x: 100, y: 620, w: 330, h: 130, label: 'SQLite (default) or PostgreSQL', sub: 'runners, servers, jobs, metrics' });
  d.arrow(ctl, db, { head: 'both', fromT: 0.48, toT: 0.5, label: 'sqlc, goose', labelDx: 44, labelDy: 0 });

  const browser = d.browser({ x: 465, y: 655, w: 150, h: 95, label: 'you' });
  d.arrow(browser, ctl, { fromSide: 'top', fromT: 0.35, toSide: 'bottom', toT: 0.94, label: 'web UI', labelDx: 34, labelDy: 0 });

  d.group({ x: 640, y: 270, w: 610, h: 500, label: 'servers: one agent each' });
  const servers = [];
  for (const [i, y] of [[1, 300], [2, 455], [3, 610]]) {
    d.box({ x: 670, y, w: 550, h: 135, color: 'green', key: `server${i}` });
    d.text(700, y + 22, `server ${i}`, { size: 18, anchor: 'start' });
    const agent = d.box({ x: 690, y: y + 42, w: 150, h: 76, color: 'white', label: 'agent', sub: 'root, KVM', size: 20, key: `agent${i}` });
    const count = i === 3 ? 3 : 5;
    for (let v = 0; v < count; v++) d.vm({ x: 870 + v * 66, y: y + 60, w: 54, h: 40, label: 'job', key: `vm${i}-${v}` });
    if (i === 3) d.text(1100, y + 80, 'free', { size: 16, fill: '#5c636a' });
    servers.push({ agent });
  }

  d.arrow(ctl, github, { fromSide: 'top', fromT: 0.86, toSide: 'bottom', toT: 0.14, label: 'long poll for jobs,\nregister runners', labelDx: -86, labelDy: 0 });
  d.arrow(servers[0].agent, ctl, { fromSide: 'left', toSide: 'right', toT: 0.36, label: 'watch assignments (long poll)', labelDx: -14, labelDy: -14 });
  d.arrow(servers[1].agent, ctl, { fromSide: 'left', toSide: 'right', toT: 0.62, label: 'report status', labelDy: 16 });
  d.arrow(servers[2].agent, ctl, { fromSide: 'left', toSide: 'right', toT: 0.86 });
  d.arrow({ x: 1000, y: 352 }, github, { toSide: 'right', toT: 0.75, dashed: true, color: 'violet', label: 'runners talk to GitHub', labelDx: 30, labelDy: -14, via: [{ x: 1000, y: 196 }] });
  d.arrow({ x: 1180, y: 300 }, registry, { toSide: 'bottom', toT: 0.7, label: 'pull images', labelDx: 50, labelDy: 0 });
}
