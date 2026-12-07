# Controller

The controller is one process that reads a config file, runs a goroutine per
scale set that talks to GitHub, places runners on servers, and serves the
agents. It never runs a microVM, needs no root and no KVM. Everything it
knows is in the database or can be rebuilt from GitHub and agent reports.

![Goroutines inside the controller](../diagrams/controller.svg)

## Inside the controller

| Part | Does |
|---|---|
| Supervisor | Loads the config file. Starts, stops and updates scale set workers, and reloads on `SIGHUP`. |
| Scale set worker | One per scale set: a *listener* goroutine (`listener.Run` from [actions/scaleset](https://github.com/actions/scaleset), with a `Scaler` that writes to the database) and a *reconcile* goroutine that registers, removes and scales runners. Only these two talk to GitHub for that scale set. |
| Scheduler | One goroutine that places pending runners on servers. |
| Fleet | Handles agent requests (join, connect, watch, status), tracks each server's lease, and turns agent reports into runner changes. |
| Notifier | In-memory wake-ups: "server X has changes" for long polls, "scale set Y has work" for workers, "something to place" for the scheduler. A lost wake-up only delays work until the next tick. |
| JIT cache | Runner name to JIT config, in memory only, until the agent reports the microVM running. |
| Store | The database ([Storage](05-storage.md)). |
| Web | The UI, JSON API and `/metrics`, if configured ([Web UI](06-web-ui.md)). |
| Admin socket | `fc-scaleset ctl` commands, on a Unix socket only root and the controller's user can open. |
| Background | Image resolver, a metrics sampler every minute, and a garbage collector every hour. |

Every loop is level-triggered: it reads the current state, decides, and acts.
Wake-ups make it act sooner, and a tick makes sure it acts at all.

## The config file

`/etc/fc-scaleset/controller.yaml`. It holds paths to secrets, never secrets,
so it can live in version control.

```yaml
agents:                       # the agent API; always HTTPS
  listen: ":8443"
  url: https://ctl.example.com:8443   # what agents dial; written into join tokens
  certFile: ""                # empty: the controller makes its own CA and certificate
  keyFile: ""

web:                          # optional: leave it out to turn the UI, JSON API and /metrics off
  listen: "127.0.0.1:8080"
  passwordFile: /etc/fc-scaleset/ui-password   # a bcrypt hash; see `fc-scaleset controller hash-password`
  metricsTokenFile: ""        # optional bearer token for Prometheus
  certFile: ""                # required unless listen is a loopback address
  keyFile: ""

stateDir: /var/lib/fc-scaleset-controller      # SQLite database, CA, lock
database: ""                  # empty: SQLite in stateDir; or postgres://fcs@db.internal/fcs?sslmode=verify-full

firecracker:
  version: 1.18.0             # agents install this release and boot new microVMs with it

scheduling:
  strategy: spread            # spread: most free memory first; pack: fill servers in turn

serverLostAfter: 5m           # not ready this long: replace the server's runners elsewhere

retention:                    # how long history is kept
  runners: 30d
  jobs: 30d
  events: 14d
  samples: 14d

github:                       # credentials, referenced by name
  - name: acme
    app:
      clientID: Iv23xxxxxxxxxxxxxxxx
      installationID: 12345678
      privateKeyFile: /etc/fc-scaleset/acme.pem
  - name: enterprise
    tokenFile: /etc/fc-scaleset/enterprise.token   # a classic token, for an enterprise scale set

defaults:                     # for every scale set that doesn't set them
  image: ghcr.io/pipelineorbit/fc-runner-images/ubuntu-24.04:latest
  vcpus: 2
  memoryMiB: 8192
  diskGiB: 40
  idleTimeout: 10m
  maxRunnerLifetime: 6h

scaleSets:
  - name: firecracker         # unique here; also the name on GitHub unless scaleSetName says otherwise
    url: https://github.com/acme
    github: acme
    runnerGroup: firecracker
    maxRunners: 20
    vcpus: 4
    memoryMiB: 16384
    diskGiB: 75

  - name: fc-ubuntu-26-04
    url: https://github.com/acme/app
    github: acme
    labels: [fc-ubuntu-26-04, firecracker]
    image: ghcr.io/pipelineorbit/fc-runner-images/ubuntu-26.04:latest
    minRunners: 1
    maxRunners: 4
    serverLabels: {pool: large}   # only servers with this label (set by their join token)
```

The scale set fields are today's flags (see
[Migration](09-migration-and-plan.md#migrating-from-the-single-service)), plus
`github` and `serverLabels`. Durations accept `s`, `m`, `h` and `d`.

Rules:

- Unknown keys are errors, so a misspelled key fails at start, as a misspelled
  flag does today. The whole file is validated before anything starts:
  credentials files readable, URLs, sizes, names unique, no two entries for the
  same scale set on GitHub, `minRunners <= maxRunners`.
- A scale set's shape (vCPUs, memory) must fit at least one server's capacity,
  or it's flagged in the UI as unschedulable. That isn't a config error,
  because servers come and go.
- `systemctl reload` sends `SIGHUP`. The controller validates the new file and,
  if anything is wrong, keeps running the old config and reports why in the
  log, the UI and `ctl status`. It never applies part of a file.
- At start, the controller checks the file against the scale sets in its
  database by the same rules as a reload (below), so stopping it, editing the
  file and starting it again can't get around them. A change a reload would
  reject fails the start, with the reason.

What a reload changes:

| Change | Applied |
|---|---|
| Scale set added | Its worker starts. |
| Scale set removed | Its worker drains it: it stops listening, cancels pending runners, removes idle ones and lets busy ones finish. Its row stays until its last runner is terminated, and its name can't be reused until then. The scale set stays on GitHub until `ctl scaleset delete`. |
| `minRunners`, `maxRunners`, `idleTimeout`, `maxRunnerLifetime` | At once. `maxRunners` also goes to the listener (`SetMaxRunners`). |
| `image`, `vcpus`, `memoryMiB`, `diskGiB`, `bootArgs`, `serverLabels` | For new runners. Running ones finish as they are. |
| `labels` | GitHub keeps the labels a scale set was created with. As today, a warning lists both sets; delete and recreate the scale set to change them. |
| `url`, `github`, `runnerGroup`, `scaleSetName` | Rejected while the scale set has runners, because cleaning them up needs the old identity. Remove it, wait for it to drain (`ctl scalesets` shows when), then add it back, or add the new one under another name. |
| A `github` entry removed | Rejected while a scale set, a draining one included, still uses it. |
| A credentials file's contents | The workers that use it restart. |
| `firecracker.version` | Agents install it and use it for new microVMs. |
| `agents`, `web`, `stateDir`, `database` | Need a restart; the reload says so. |

## Scale set workers

A worker starts the way `run` does today: it creates the GitHub client,
resolves the runner group, finds or creates the scale set (turning off runner
self-updates), opens a message session and runs the listener. It reports each
step in the scale set's status, which the UI shows.

**The listener's `Scale`** stays quick and touches only the database, so a
message is acknowledged as soon as it's recorded:

1. Acquire every `JobAvailable`, as today.
2. In one transaction: record the job messages in `jobs`; move the runner of
   each `JobStarted` to `busy` and ask its agent to clear the metadata; move
   the runner of each `JobCompleted` to `stopping`, mark its registration as
   gone (GitHub removes an ephemeral runner after its job), and give it 30
   seconds to exit; save the statistics.
3. Wake the reconcile goroutine.

A redelivered message changes nothing the second time: phases only move
forward and jobs are upserts. A job message for a runner that already ended
early (its microVM exited before `JobStarted` arrived) marks it as having run
its job and resets the scale set's failure count, which replaces today's
in-memory `earlyExits` map.

**The reconcile goroutine** runs on wake-ups and every 15 seconds. It does its
bookkeeping first and its GitHub calls last, so a slow GitHub can't hold up
the rest:

1. Time out: runners that have been `starting` for 5 minutes without their
   runner listening end as `boot-timeout`. If the microVM never started, that
   counts against the server; otherwise against the scale set.
2. Scale: the desired count is `min(maxRunners, minRunners + assigned jobs)`,
   as today, and active runners are those `pending` to `busy`. Below it, add
   `pending` runners, but only while the listener holds a session and has
   statistics from it: when it's down the counts are stale, and the session
   is also what keeps a second controller, pointed at the same scale set by
   mistake, from adding runners at the same time. Above it, cancel `pending`
   runners first (they cost nothing), then pick idle runners that have been
   idle for `idleTimeout`, oldest first, for step 4.
3. Register, on GitHub: for each runner the scheduler moved to `registering`,
   ask for a JIT config, put it in the JIT cache, then move the runner to
   `starting` with its stop time (`now + maxRunnerLifetime`). That commit is
   what makes the runner visible to its agent, so an agent never sees a
   runner it can't boot yet. If the request fails or times out, the runner
   ends as `registration-failed` with its registration `unknown`, and a new
   one replaces it after the worker's backoff. Retrying the same name could
   collide with a registration that did reach GitHub. Registering, like
   adding runners, needs a live listener: if the scale set was paused or lost
   its session while a request was out, the new registration is removed
   instead of published.
4. Scale down, on GitHub: remove each picked idle runner from GitHub first,
   and only then move it to `stopping`, as today. GitHub refuses to remove a
   runner that was just given a job, so that one stays and becomes `busy`.
5. Clean up, on GitHub: for runners that are `stopping` with their microVM
   gone, remove the registration if there is one, then mark them
   `terminated`. An `unknown` registration is looked up by name now, again
   after 1 and 10 minutes, then every hour for a day, because a request that
   timed out may still complete on GitHub. After a day the row can go:
   [GitHub removes an ephemeral runner that hasn't connected for a day](https://docs.github.com/en/actions/how-tos/manage-runners/self-hosted-runners/remove-runners),
   and these never connect. Until then the scale set counts as draining.
6. Save a summary for the UI: counts by phase, the listener's state, the last
   error.

Every GitHub call other than the message long poll has a 30-second deadline
that covers the scaleset client's own retries and rate-limit waits. The long
poll keeps the client's own timeouts, since a quiet poll normally takes about
50 seconds. Calls run a few at a time, and a pass spends at most 30 seconds on
them in all; what's left waits for the next pass, so the bookkeeping steps run
at least every 45 seconds however slow GitHub is.

Errors don't stop the controller. A failed GitHub call is retried on the next
pass. If the listener fails (network, authentication, a `409` because the last
controller's session hasn't expired), the worker records the error, waits
(30 seconds, doubling to 10 minutes) and starts it again. Other scale sets
aren't affected.

`ctl scaleset pause` closes the message session, so GitHub stops sending
jobs; existing runners finish. `resume` opens it again.

## Runner lifecycle

![Runner phases and who moves a runner between them](../diagrams/runner-lifecycle.svg)

| Phase | Means | Moved here by | Counts toward desired | Holds server room |
|---|---|---|---|---|
| `pending` | Wanted, waiting for a server | Scale set worker | yes | no |
| `registering` | Server chosen, JIT config being requested from GitHub. Agents don't see it yet. | Scheduler | yes | yes |
| `starting` | Registered on GitHub; the agent is booting the microVM, and the runner isn't listening yet | Scale set worker | yes | yes |
| `idle` | The runner is listening for jobs | Agent report | yes | yes |
| `busy` | Running a job | GitHub's `JobStarted` | yes | yes |
| `stopping` | Done or being removed; its microVM or its registration may still exist | Any of them | no | until its microVM is gone |
| `terminated` | MicroVM gone and no registration left on GitHub | Scale set worker or fleet | no | no |

`idle` means more than a running microVM: the guest's `fc-runner` copies the
runner's output to the serial console, and the agent waits for the runner to
say it's listening for jobs ([Agent](03-agent.md#loops)). A guest that boots
but whose runner never connects stays `starting` and times out after 5
minutes, instead of looking idle until its lifetime runs out.

Rules:

- **Phases only move forward.** Every change is
  `UPDATE runners SET phase = $new ... WHERE name = $name AND phase = $expected`.
  If no row changed, someone else moved the runner first: re-read it and
  decide again. This replaces the scaler's mutexes, and works the same on
  SQLite and PostgreSQL.
- **A registration is never forgotten.** The runner's row is written before
  its registration is requested, and is only deleted once the registration is
  gone. Its `registration` column is `none`, `unknown` (requested, answer not
  recorded), `registered` or `removed`. After a crash or a timeout, `unknown`
  registrations are looked up by name, more than once, and removed. This
  replaces the runner journal.
- **Each end has a reason**: `completed`, `scaled-down`, `lifetime`,
  `early-exit` (the microVM ended before a job started), `boot-failed`,
  `boot-timeout`, `refused` (the agent couldn't take it),
  `registration-failed`, `lost` (server lost), `agent-restarted`,
  `interrupted` (the controller restarted mid-way), `removed` (scale set left
  the config), `stopped` (operator).

Failures are counted where they belong, instead of stopping the whole process
after three in a row as today:

| Failure | Probably the fault of | Counted against |
|---|---|---|
| The agent couldn't start the microVM (jail, copy, tap, Firecracker), or it didn't start within the boot timeout | The server | The server |
| The agent refused the runner: it didn't fit, or its image wasn't ready there | The controller's view of the server, which was out of date | The server |
| The microVM started, but ended or never had its runner listening before a job started | The image, its config, or the guest's network | The scale set |

Three in a row trip a breaker: the scheduler stops placing that scale set's
runners, or stops using that server, for 30 seconds, doubling to 10 minutes.
After the wait it lets one runner through. A runner that starts a job closes
both breakers again. The UI shows open breakers with the last console output.
Counting the two kinds apart keeps a broken image from taking every server
out, and a broken server from stopping a scale set.

A single refusal trips the server's breaker. The controller's view of that
server was wrong, and without the breaker the replacement would go straight
back to it: the refused runner's room is free again, so the same server looks
just as good to the scheduler. With it, the replacement goes to another
server (or waits out the breaker, with only one server), and a server can't
refuse in a loop.

## Scheduling

![Placing pending runners on servers](../diagrams/scheduling.svg)

Each agent reports what its server can take:

- vCPUs: cores times `cpuOvercommit` (default 1), minus reserved vCPUs.
- Memory: total minus reserved memory (default 4 GiB). Memory isn't
  overcommitted: guests touch all of it soon enough.
- Disk: the state directory's file system, minus headroom (10%, and at least
  20 GiB) and the space images take, times `diskOvercommit` (default 1, so each
  runner's whole disk is set aside). Disks are sparse, so raise it if your jobs
  write much less than their disk size; at 1, a full disk can't happen.
- MicroVMs: `maxMicroVMs`, if set.

A runner uses its vCPUs, memory and disk on its server from `registering`
until the agent says its microVM is gone (or the server is lost). Removing
its registration from GitHub can take longer, but doesn't hold room. The
scheduler adds this up from the database on every pass, so there's no counter
to drift.

On a wake-up or every 5 seconds, the scheduler takes the `pending` runners,
oldest first across all scale sets, and for each one checks the servers in
this order, remembering the first check that failed:

1. Ready: a report in the last 40 seconds, and its host checks pass.
2. Not cordoned, not draining, no open breaker, no disk pressure.
3. Has every label in the scale set's `serverLabels`.
4. Has the scale set's image prepared at its disk size.
5. Has room for the runner's vCPUs, memory and disk, and for one more
   microVM.

From the servers left, `spread` picks the one with the most free memory after
placing, and `pack` the one with the least. Ties go to the server with fewer
runners, then by name. The scheduler moves the runner to `registering` on that
server and wakes its scale set's worker. It keeps at most 5 of a scale set's
runners in `registering` at once, so a slow GitHub can't hold room on many
servers, and it skips scale sets that are paused, draining, or without a
live listener.

A runner that fits nowhere stays `pending` with the reason ("no ready server
with 16 GiB free", "image not ready on any server with label pool=large"),
which the UI shows. Smaller runners behind it can still be placed. Only one
goroutine places runners, so two can't take the same room.

## Servers

An agent's reports decide its server's status. The
[server lifecycle](07-failures.md#a-server-goes-away) has a diagram.

- **Ready**: reported in the last 40 seconds, and its checks pass (KVM,
  network rules, Firecracker installed).
- **Not ready**: no report for 40 seconds, or a check failing. No new runners;
  the ones it has are left alone.
- **Lost**: not ready for 5 minutes (`serverLostAfter`). Its `registering`,
  `starting` and `idle` runners are stopped and removed from GitHub, and
  replaced elsewhere.
  Its `busy` runners are left to GitHub, which fails their jobs when the
  runners stop answering and then sends `JobCompleted`; they also end at their
  stop time. If the agent comes back with the same run ID, it stops the
  microVMs the controller gave up on.

When the controller starts, every server starts *not ready* with a full 40
seconds to report, so a controller restart never makes servers look lost.

Agents report every microVM they have, from the moment they receive its
runner. The fleet compares that with the runners it placed there:

| Agent reports | Runner was | Becomes |
|---|---|---|
| preparing, booting, or running without the runner listening yet | `starting` | stays `starting` |
| running, and the runner is listening | `starting` | `idle` |
| failed to start | `starting` | `stopping` (`boot-failed`), counted against the server |
| refused | `starting` | `stopping` (`refused`), its room free at once. Counted against the server, whose breaker opens, and replaced at once by a new runner, which goes to another server. |
| exited | `starting` or `idle` | `stopping` (`early-exit`), counted against the scale set. A full report can skip `running`, so `starting` is handled too. |
| exited | `busy` or `stopping` | `stopping`; the worker removes the registration if GitHub hasn't |
| nothing, though the agent has seen the runner | `starting` to `stopping` | gone, as if it exited; see below |

"Has seen" means the report was written after the agent applied a full list
from this controller instance, and its observed revision is at least the
revision at which the runner was assigned. So a runner placed a moment ago, a
report written before the agent read its latest assignments, or one counted
against a database restored with an older counter, is never taken for a
missing one ([Agent protocol](04-agent-protocol.md#status)). A `starting`
runner that's missing although seen ends as `interrupted` when the JIT cache
no longer has its config (the controller restarted before the agent got it),
which counts against nobody; otherwise as `boot-failed`. MicroVMs the
controller doesn't know, or has terminated, aren't in the agent's
assignments, and the agent stops them on its own.

A connect with a new run ID means the agent restarted and its microVMs are
gone: every runner on that server moves to `stopping` (`agent-restarted`).

A server's **labels**, which scale sets' `serverLabels` match, are set on the
controller: by the join token it joined with, and by `ctl server label`.
Agents can't choose them. Labels decide which scale sets' jobs, and secrets,
a server gets, so a server mustn't be able to claim a label it wasn't given.

Operators:

| Command | Does |
|---|---|
| `ctl server cordon <name>` | No new runners on it. |
| `ctl server drain <name> [--wait]` | Cordon, then remove its idle runners; busy ones finish. `--wait` returns once it has none. |
| `ctl server uncordon <name>` | Undo either. |
| `ctl server label <name> key=value ... [key-]` | Set or remove labels. New runners follow them; running ones aren't moved. |
| `ctl server delete <name>` | Forget the server and revoke its token. Refuses while it has runners, unless `--force`. |

## Images and Firecracker

The controller resolves each scale set's `image` tag to a digest when it
starts, on reload, and every hour; an image given by digest
(`...@sha256:...`) is never re-resolved. It reads registry credentials the
way the service does today (`DOCKER_CONFIG`, else `~/.docker/config.json`).

A new digest is a rollout: the controller records an event, and the
assignments of every server that can run the scale set list the new digest.
Agents pull it and prepare it at the scale set's disk size. Until a server has
it, the scheduler can still place the scale set's runners there with the
previous digest, so a new build never leaves a gap in capacity. The previous
digest is dropped from the lists once no server needs it, and agents delete
images nobody lists and nothing uses.

`firecracker.version` works the same way: the assignments carry it, agents
download and verify the release, and boot new microVMs with it once it's
installed. The UI shows which version each server runs.

## Operator commands

`fc-scaleset ctl` talks to the running controller over its admin socket
(`/run/fc-scaleset/controller.sock`):

| Command | Does |
|---|---|
| `ctl status` | Health, servers, scale sets and problems on one screen. |
| `ctl join-token create [--ttl 24h] [--uses 1] [--labels k=v,...]` | A token for new agents; the servers that join with it get its labels ([Agent protocol](04-agent-protocol.md#joining)). |
| `ctl join-token list`, `ctl join-token delete <id>` | |
| `ctl servers`, `ctl server cordon/uncordon/drain/delete` | See [Servers](#servers). |
| `ctl scalesets`, `ctl scaleset pause/resume <name>` | |
| `ctl scaleset delete <name>` | Delete a scale set from GitHub. It must be out of the config file and drained. |
| `ctl runners [--scale-set x] [--server y]`, `ctl runner stop <name>` | |

`fc-scaleset controller` subcommands manage the process itself: run it,
`hash-password`, `migrate status`, and `backup <file>` for SQLite.

## Timings

| What | Default |
|---|---|
| Agent status report | every 10 s, and on every change |
| Server not ready without a report | 40 s |
| Server lost after not ready | 5 min (`serverLostAfter`) |
| Agent long poll | up to 50 s |
| Scale set reconcile | every 15 s, and on wake-ups |
| Scheduler | every 5 s, and on wake-ups |
| Boot timeout (`starting`, until the runner listens) | 5 min |
| Time to exit after a job completes | 30 s, as today |
| Ctrl+Alt+Del before a kill | 10 s, as today |
| Breakers | 3 failures in a row, or 1 refusal; 30 s doubling to 10 min |
| Re-resolving image tags | 1 h |
| A GitHub call other than the long poll, retries included | 30 s; at most 30 s of calls per pass |
| Runners `registering` per scale set | 5 at most |
