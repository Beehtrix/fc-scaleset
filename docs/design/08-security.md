# Security

The split keeps GitHub credentials on the controller alone. Servers get only
what they need to run their own microVMs, and the guests' isolation is
today's, with two more network rules. This page lists where each secret
lives, what each trust boundary protects, and what an attacker gets from
each part.

![Trust boundaries and where secrets live](../diagrams/trust.svg)

## Where secrets live

| Secret | Lives | Never |
|---|---|---|
| GitHub App private keys, tokens | Files on the controller host, named in the config, readable only by the controller's user | In the config file, the database, logs, or on servers |
| JIT runner configs | The controller's memory until the runner leaves `starting`, 10 minutes at most; the agent's memory; the microVM's metadata until `fc-runner` has read it, before the runner starts | On any disk, or in the database |
| Server tokens | Made by the agent, kept in its `identity.json` (mode 0600, root); the controller has only a SHA-256 | In logs, or ever sent by the controller |
| Join tokens | A SHA-256 of the secret in the database, until they expire or are deleted, used up or not, so a lost answer to a token's last join can be retried; on a new server, only until it has joined | In logs |
| The controller's CA key | `<stateDir>` on the controller, mode 0600 | On servers (they get the certificate only) |
| UI password | A bcrypt hash in a file on the controller | In the database |
| UI sessions | A hash in the database; the cookie in your browser | Readable by page scripts (`HttpOnly`) |
| Metrics token | A file on the controller | In logs |

The database holds no secret that grants access: token and session hashes,
and history. It does hold repository and workflow names, runner names, and
for 7 days the console tails of runners that failed before a job started.
Those are guest output: the runner's own messages, and anything a guest wrote
to its console. The UI shows them as plain text, and a tail is dropped when a
late job message shows the runner did run a job. Protect backups like today's
logs.

## Boundaries

| Boundary | Protected by |
|---|---|
| Controller and GitHub | HTTPS; the scale set's GitHub App (recommended) or token, with the permissions in [host/README.md](../../host/README.md#the-env-file) |
| Agents and the controller | TLS 1.3, with the controller's CA pinned from the join token, checked in the handshake before the token is sent, or a certificate you provide; a per-server bearer token; numbered runs, so a stale process can't act |
| Each agent and other servers' work | The token identifies one server, and every read and change is limited to that server's runners |
| A microVM and its host | Firecracker, jailer's chroot and seccomp filters, a UID per microVM, and nftables rules: guests can't reach the host, each other, private ranges, the controller, or port 25, and can only send from their own address |
| A guest image and its host | The image's file system is checked and grown by an unprivileged user, not root |
| You and the web UI | A password, rate limits, an `HttpOnly`, `SameSite=Strict` session cookie, TLS unless on loopback |
| You and `ctl` | The admin socket: mode 0600, in a directory only the controller's user can open |

## What each part could give away

**A job**, in its microVM, has root there. The JIT config is gone from the
metadata before the runner starts, so a job can't read it there; it can still
find it in the runner's own environment, as today, where it only identifies
that one ephemeral runner. It can't reach
the agent (the host is blocked), other microVMs, or the controller, and it
can't send from another guest's address, or from one outside the guests'
range, which would leave without NAT. Firecracker microVMs share the host's
CPU cores, so for jobs you don't trust to share hardware, see
[Mixed trust](#mixed-trust).

**A server**, as root, has its server token, so it can:

- read the assignments of runners placed on it, JIT configs included (it runs
  those jobs anyway, as any self-hosted runner's host can read its jobs);
- report false state about itself, or refuse every runner. Both only affect
  its own runners, and a refusal holds and then backs off the server, so it
  can't make the controller register and remove runners in a loop.

It can't see other servers' assignments, get GitHub credentials, register
runners, or change its labels: those come from its join token and
`ctl server label`, so it can't claim a label to attract another scale set's
jobs. Delete it with `ctl server delete` and its token stops working at once.
The join token that brought it in is gone from its disk once it has joined,
so taking over one server doesn't let an attacker join more.

**The controller host** has everything: with the GitHub credentials, an
attacker can register runners and receive any scale set's jobs and their
secrets. It doesn't give root on servers: agents only install Firecracker
releases whose hashes they were built with, prepare images unprivileged, and
run guests in jails. Protect the controller the way you'd protect the GitHub
credentials:

- The controller runs as its own unprivileged user, with systemd hardening
  (`NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, a private `/tmp`,
  `StateDirectory`, `RuntimeDirectory`). Credentials can come from files only
  that user reads, or through systemd's `LoadCredential=`.
- It needs no root, KVM or open ports beyond the agent API and, if you want,
  the web listener.
- Anything that terminates TLS in front of the agent port sees server tokens
  and JIT configs, so trust it as much as the controller
  ([Agent protocol](04-agent-protocol.md#tls)).

**A database backup** has history and hashes, no usable secrets. Restoring
one can't bring back a server or a join token revoked since it was taken
([Storage](05-storage.md#backups-restores-and-losing-the-database)).

**The UI password** shows everything in the database, read-only, for every
organization and repository the controller serves: the UI has one user. It
changes nothing in the first version.

## Mixed trust

Scale sets for groups that shouldn't share anything, such as two
organizations with different trust:

- Give each its own servers: a join token per pool, with the pool's label
  dedicated (`ctl join-token create --labels pool=a --dedicated pool`), and
  `serverLabels: {pool: a}` on that pool's scale sets. Dedicated labels keep
  scale sets that don't ask for the pool off its servers.
- Run the controller on its own host. When a server also runs the controller,
  as in the one-server setup, root on that server can read the GitHub
  credentials: the two are one trust domain.
- Turn off SMT (hyper-threading) on servers whose guests don't trust each
  other, as [Firecracker's production host setup](https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md)
  recommends, so two guests' vCPUs never share a physical core.
- Pin image digests (`image: ...@sha256:...`) for sensitive pools, so a new
  build reaches them only when you choose. A digest names exact bytes, not
  who published them.

## Defaults that matter

- Agents and controller only speak TLS 1.3 to each other: both ends are
  fc-scaleset.
- The agent API answers nothing useful without a token. Joining is
  rate-limited per address, and every request has size limits
  ([Agent protocol](04-agent-protocol.md#limits)).
- Tokens are compared by hash lookups, and the metrics token in constant
  time.
- Logs never contain credentials, tokens, JIT configs or passwords. They
  contain repository and workflow names, as today.
- The web listener is off unless configured, on loopback by default, and
  needs TLS anywhere else.
- As today, don't use these runners for public repositories: a pull request
  from a fork could run code on your servers' network. Keep the scale sets in
  runner groups limited to the repositories that need them.
