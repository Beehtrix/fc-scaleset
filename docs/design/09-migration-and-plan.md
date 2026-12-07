# Migration and plan

How an existing single-server install moves to the controller and agent, how
the code is laid out, the order to build it in, and what's still open.

## Migrating from the single service

The controller and agent replace the single service; there's no standalone
mode afterwards. A one-server install becomes a controller and an agent on
the same machine.

1. Stop the old service: `sudo systemctl disable --now fc-scaleset`. A clean
   stop removes its runners from GitHub. `/var/lib/fc-scaleset/runners` should
   then be empty; any file left there is a runner to remove in GitHub's
   settings (or leave: GitHub removes it within a day).
2. Install the controller, write `/etc/fc-scaleset/controller.yaml` from the
   old env file (table below), and start it.
3. Create a join token and install the agent on the same machine, pointing at
   `https://127.0.0.1:8443`. It keeps `/var/lib/fc-scaleset`, so images already
   pulled are reused.
4. The controller finds the existing scale set on GitHub by name and runner
   group and reuses it, as the service did on every start.

Several services on one server (the
[old way](../../host/README.md#more-than-one-scale-set-per-server) to run more
than one scale set) become one agent and several entries in `scaleSets`. The
extra state directories, tap prefixes, subnets and UID ranges go away.

| Old flag | Now |
|---|---|
| `--url`, `--name`, `--labels`, `--runner-group` | Scale set `url`, `name`, `labels`, `runnerGroup` |
| `--min-runners`, `--max-runners` | Scale set `minRunners`, `maxRunners`. `maxRunners` no longer limits a server; its capacity does. |
| `--idle-timeout`, `--max-runner-lifetime` | Scale set `idleTimeout`, `maxRunnerLifetime` |
| `--app-client-id`, `--app-installation-id`, `--app-private-key-file`, `--token`, `GITHUB_TOKEN` | A `github` entry (`app` or `tokenFile`), named by the scale set's `github`. `--app-private-key` (the key itself) has no equivalent: keys stay in files. |
| `--image`, `--vcpus`, `--memory-mib`, `--disk-gib`, `--boot-args` | Scale set `image`, `vcpus`, `memoryMiB`, `diskGiB`, `bootArgs` |
| `--state-dir`, `--subnet`, `--tap-prefix`, `--jail-uid-base`, `--dns` | Agent config `stateDir`, `network.subnet`, `network.tapPrefix`, `jailUIDBase`, `network.dns` |
| `--firecracker`, `--jailer` | Agent config `firecracker.firecrackerBin`, `firecracker.jailerBin`; by default the agent installs the release the controller pins |
| `--log-level`, `--log-format` | The same flags on `fc-scaleset controller` and `fc-scaleset agent` |
| `fc-scaleset delete` | `fc-scaleset ctl scaleset delete` |
| `fc-scaleset smoke`, `fc-scaleset image pull` | Unchanged, on a server |
| `host/setup.sh`, `host/network-up` | `host/install.sh agent`; the agent applies the network rules itself |

## Code layout

```text
main.go                    commands: controller, agent, ctl, smoke, image
internal/controller/       config, supervisor, scale set workers, scheduler, fleet, notifier, JIT cache
internal/agent/            start-up, loops, host setup, microVM manager
internal/agentapi/         the protocol's request and response types, and the agent's client
internal/store/            queries, migrations, generated code, the Store
internal/web/              Chi handlers: UI, JSON API, /metrics
internal/firecracker/      unchanged
internal/network/          unchanged
internal/image/            unchanged
web/                       the React app
docs/                      these documents
```

What happens to today's code:

| Today | Becomes |
|---|---|
| `internal/firecracker`, `internal/network`, `internal/image` | Used by the agent as they are. |
| `scaler.go` | Split. Acquiring jobs, the desired count, early-exit accounting, JIT configs and removing runners go to the scale set worker. Booting, stop grace and stopping after a job go to the agent, driven by stop times. Its tests move with each part. |
| `host.go` | The agent's host setup and launcher. |
| `journal.go` | Replaced by the `runners` table and its `registration` column. |
| `config.go`, `main.go` | The two config files, and the new commands. |

## Build order

Each step ends with something that runs and is tested.

1. **Store**: schema, queries, both engines, migrations, the conformance
   suite, PostgreSQL in CI.
2. **Agent and protocol**: join, connect, watch and status against a fake
   controller; the agent's host setup, image sync and microVM loop, on today's
   launcher. `smoke` keeps working throughout. In fc-runner-images, the boot
   contract names the runner's "listening for jobs" line, which the agent
   uses to tell a ready runner from a booted microVM.
3. **Controller core**: config, scale set workers, scheduler, fleet, JIT
   cache. End to end on one server with a real scale set.
4. **Failures and operations**: leases, lost servers, breakers, restart
   reconciliation, drain and cordon, `ctl`, config reload. A test for every
   case in [Failures](07-failures.md).
5. **Web**: JSON API, the React app, stats, Prometheus.
6. **Release**: `host/install.sh`, systemd units, builds with the UI built in,
   the README and host/README rewritten, the standalone mode removed.

## Testing

- **Unit tests with fakes**, as today: GitHub, Firecracker's API and the
  registry. No KVM, root or credentials needed.
- **Store**: the conformance suite on SQLite always, and on PostgreSQL in CI.
- **Controller**: a fake GitHub behind the small interfaces the worker uses
  (the listener's client, and the JIT, remove and lookup calls), and fake
  agents that speak the real protocol in-process. Each failure in
  [Failures](07-failures.md) gets a test: a lost report, a restart mid-way, a
  server that goes away, a `409` session.
- **Agent**: a fake launcher and a fake controller.
- **CI on a KVM runner**: today's smoke job grows into a controller and an
  agent on one machine, with a fake GitHub, booting the published image.
- **By hand**: a real scale set on a test repository, as during the first
  implementation.

## Open questions

- Should the UI get buttons for cordon, drain and pause, now that it has a
  password? The API would then need CSRF tokens.
- When the fleet is full, should some scale sets go first (priorities or
  quotas)? For now it's oldest pending runner first.
- A standby controller: PostgreSQL's advisory lock makes waiting for the lock
  easy, but taking over a scale set waits for GitHub to expire the old
  message session.
- Keeping microVMs across agent restarts, by finding their Firecracker
  processes and API sockets again from their jails.
- Full console logs in the UI: agents have no open port, so the controller
  would ask over the watch and the agent would upload.
- Preparing a runner's jail while it's still `registering`, to take the root
  file system copy out of the boot time on ext4.
- arm64 servers, which need arm64 images and Firecracker builds.
- Moving data between SQLite and PostgreSQL.
- Disk overcommit: the default (1) sets each runner's whole disk aside, which
  is safe but may leave room unused on servers whose jobs write little.
- A sweep for registrations nobody tracks any more (after a lost database),
  instead of waiting for GitHub to remove them. The scaleset client has no
  call to list a scale set's runners, so it would need the REST API.
