import { colors, muted } from '../sketch.mjs';

export const meta = {
  width: 1280,
  height: 790,
  title: 'Trust boundaries and where secrets live',
  description: 'The controller host holds the GitHub credentials, the UI password hash and, in memory, JIT configs while each runner is starting; its database holds the CA key, hashes and history, so its backups are secret. Each server holds its own server token and the CA certificate, and JIT configs for its own runners in memory. A microVM holds its own JIT config in MMDS until its runner is listening, and can\'t reach the host, other microVMs, the controller, or private addresses its server doesn\'t allow, or send from another address. Agents reach the controller over TLS 1.3 with a pinned CA, a server token and a numbered run; you reach the UI with a password and a session cookie.',
};

function lock(d, x, y, c = 'ink') {
  const stroke = c === 'ink' ? '#1e1e1e' : colors[c].accent;
  d.draw(d.gen.rectangle(x - 9, y - 2, 18, 14, d.opts('lockbody', `${x},${y}`, { fill: stroke, fillStyle: 'solid', stroke, strokeWidth: 1.2, roughness: 0.5 })));
  d.draw(d.gen.arc(x, y - 2, 12, 16, Math.PI, 2 * Math.PI, false, d.opts('lockarc', `${x},${y}`, { stroke, strokeWidth: 2, roughness: 0.4 })));
}

export default function (d) {
  d.text(40, 36, 'Trust boundaries', { size: 30, anchor: 'start' });
  d.text(40, 68, 'GitHub credentials stay on the controller. Servers get only what their own microVMs need.', { size: 17, anchor: 'start', fill: muted });

  const gh = d.cloud({ x: 470, y: 92, w: 340, h: 116, label: 'GitHub', size: 22 });

  d.group({ x: 30, y: 240, w: 570, h: 390, label: 'controller host: protect it like the GitHub credentials' });
  const ctl = d.box({ x: 60, y: 276, w: 240, h: 72, color: 'blue', label: 'controller', sub: 'its own unprivileged user', size: 20 });
  d.box({
    x: 60, y: 370, w: 510, h: 212, color: 'white', radius: 12, label: 'holds', size: 18, labelY: 392,
    items: [
      '\u2022 GitHub App keys and tokens: files only it can read',
      '\u2022 the UI password, as a bcrypt hash',
      '\u2022 JIT configs in memory, while their runner is starting',
      '\u2022 the database: the CA key, token and session hashes,',
      '   history; keep its backups as safe as this host',
      '\u2022 never: secrets in the config file or in logs',
    ],
  });

  d.group({ x: 650, y: 240, w: 600, h: 520, label: 'each server' });
  const agent = d.box({ x: 680, y: 276, w: 200, h: 72, color: 'green', label: 'agent', sub: 'root', size: 20 });
  d.box({
    x: 680, y: 370, w: 540, h: 158, color: 'white', radius: 12, label: 'holds', size: 18, labelY: 392,
    items: [
      '\u2022 its own server token, and the CA certificate (mode 0600)',
      '\u2022 JIT configs of its own runners, in memory',
      '\u2022 labels set by the controller, from its join token',
      '\u2022 can\'t see other servers\' work, get GitHub',
      '   credentials, register runners or claim labels',
    ],
  });
  d.group({ x: 680, y: 550, w: 540, h: 198, label: 'each microVM', color: 'teal' });
  d.text(700, 586, '\u2022 its JIT config, in MMDS until its runner is listening', { size: 16, anchor: 'start' });
  d.text(700, 613, '\u2022 Firecracker, jailer\'s chroot and seccomp, its own UID', { size: 16, anchor: 'start' });
  d.text(700, 640, '\u2022 can\'t reach the host, other microVMs, the controller or', { size: 16, anchor: 'start' });
  d.text(700, 667, '   port 25, or private addresses its server doesn\'t allow', { size: 16, anchor: 'start' });
  d.text(700, 694, '\u2022 can only send from its own address', { size: 16, anchor: 'start' });
  d.text(700, 721, '\u2022 a job has passwordless sudo: the microVM is the boundary', { size: 16, anchor: 'start' });

  d.arrow(ctl, gh, { fromSide: 'top', fromT: 0.5, toSide: 'left', toT: 0.6, via: [{ x: 180, y: 162 }], head: 'both', label: 'HTTPS, App or token', labelAt: 0.25, labelDx: 82, labelDy: 0 });
  lock(d, 180, 222);
  d.arrow(agent, ctl, { label: 'TLS 1.3, pinned CA,\nserver token, run', labelDy: -26 });
  lock(d, 625, 312, 'green');
  d.arrow({ x: 1150, y: 544 }, gh, { toSide: 'right', toT: 0.6, via: [{ x: 1150, y: 162 }], dashed: true, color: 'violet', label: 'its runner only', labelAt: 0.35, labelDx: 56, labelDy: 0 });

  const you = d.browser({ x: 60, y: 668, w: 170, h: 90, label: 'you' });
  d.arrow(you, { x: 300, y: 632 }, { fromSide: 'right', fromT: 0.4, via: [{ x: 300, y: 704 }], label: 'password, HttpOnly cookie,\nTLS unless on loopback', labelAt: 0.1, labelDx: 92, labelDy: 0, labelAnchor: 'start' });
  lock(d, 300, 650, 'pink');
}
