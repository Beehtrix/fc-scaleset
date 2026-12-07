# Security

The split keeps GitHub credentials on the controller alone. Servers get only
what they need to run their own microVMs, and the guests' isolation is the
same as today. This page lists where each secret lives, what each trust
boundary protects, and what an attacker gets from each part.

![Trust boundaries and where secrets live](../diagrams/trust.svg)

## Where secrets live

| Secret | Lives | Never |
|---|---|---|
| GitHub App private keys, tokens | Files on the controller host, named in the config, readable only by the controller's user | In the config file, the database, logs, or on servers |
| JIT runner configs | The controller's memory until the agent reports the microVM running; the agent's memory; the microVM's MMDS until its job starts, as today | On any disk, or in the database |
| Server tokens | Made by the agent, kept in its `identity.json` (mode 0600, root); the controller has only a SHA-256 | In logs, or ever sent by the controller |
| Join tokens | A SHA-256 of the secret in the database, until they expire or run out of uses | In logs |
| The controller's CA key | `<stateDir>` on the controller, mode 0600 | On servers (they get the certificate only) |
| UI password | A bcrypt hash in a file on the controller | In the database |
| UI sessions | A hash in the database; the cookie in your browser | Readable by page scripts (`HttpOnly`) |
| Metrics token | A file on the controller | In logs |

The database holds no secret that grants access: token and session hashes,
and history. It does hold repository and workflow names, runner names and
console tails of runners that failed before a job started, like today's logs,
so protect backups accordingly.

## Boundaries

| Boundary | Protected by |
|---|---|
| Controller and GitHub | HTTPS; the scale set's GitHub App (recommended) or token, with the permissions in [host/README.md](../../host/README.md#the-env-file) |
| Agents and the controller | TLS 1.3, with the controller's CA pinned from the join token or a certificate you provide; a per-server bearer token; the run ID, so a stale process can't act |
| Each agent and other servers' work | The server token identifies one server, and the controller only ever answers it with that server's assignments |
| A microVM and its host | Unchanged: Firecracker, jailer's chroot and seccomp filters, a UID per microVM, and nftables rules that keep guests off the host, each other, private ranges and port 25 |
| You and the web UI | A password, rate limits, an `HttpOnly`, `SameSite=Strict` session cookie, TLS unless on loopback |
| You and `ctl` | The admin socket's file permissions: root and the controller's user |

## What each part could give away

**A job**, in its microVM, can read its own runner's JIT config, as today; it
only identifies that one ephemeral runner. It can't reach the agent (the host
is blocked) or other microVMs. It can reach the controller's ports only if
they're on the public internet: the agent API needs a token for anything but
joining, and join tokens are 256-bit random values with rate-limited
attempts. Put the controller on a private network where you can; guests
can't reach private ranges.

**A server**, as root, has its server token, so it can:

- read the assignments of runners placed on it, JIT configs included (it runs
  those jobs anyway, as any self-hosted runner's host can read its jobs);
- report false state about itself, or refuse every runner. Both only affect
  its own runners: a refusal opens its breaker, so it can't make the
  controller register and remove runners in a loop.

It can't see other servers' assignments, get GitHub credentials, register
runners, or change its labels: those come from its join token and
`ctl server label`, so it can't claim a label to attract another scale set's
jobs. Delete it with `ctl server delete` and its token stops working at once.
Scale sets that shouldn't share hosts, such as two organizations with
different trust, can be kept on separate servers with `serverLabels`, and a
separate join token per pool.

**The controller host** has everything: with the GitHub credentials, an
attacker can register runners and receive any scale set's jobs and their
secrets. Protect it the way you'd protect those credentials:

- The controller runs as its own unprivileged user, with systemd hardening
  (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, a private `/tmp`,
  `StateDirectory`, `RuntimeDirectory`). Credentials can come from files only
  that user reads, or through systemd's `LoadCredential=`.
- It needs no root, KVM or open ports beyond the agent API and, if you want,
  the web listener.

**A database backup** has history and hashes, no usable secrets.

**The UI password** shows everything in the database, read-only. Nothing in
the UI changes state in the first version.

## Defaults that matter

- Agents and controller only speak TLS 1.3 to each other: both ends are
  fc-scaleset.
- The agent API answers nothing useful without a token. `/agent/v1/join` is
  rate-limited per address.
- Tokens are compared by hash lookups, not string comparisons.
- Logs never contain credentials, tokens, JIT configs or passwords. They
  contain repository and workflow names, as today.
- The web listener is off unless configured, on loopback by default, and
  needs TLS anywhere else.
- As today, don't use these runners for public repositories: a pull request
  from a fork could run code on your servers' network. Keep the scale sets in
  runner groups limited to the repositories that need them.
