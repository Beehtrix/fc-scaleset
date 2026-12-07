# Failures

Each part can fail without taking down the others. Running microVMs don't
need the controller. A broken image or server slows one scale set or one
server, not the whole process. Every fact has one source of truth, and the
controller rebuilds its view from them after any interruption.

![What keeps working when each part fails](../diagrams/failures.svg)

## Principles

- **The data plane doesn't need the control plane.** A runner in a microVM
  talks to GitHub directly, and the agent enforces stop times itself. Jobs
  that are running finish whatever happens to the controller.
- **Each fact has one owner.** GitHub owns job state: started, completed,
  result. The agent owns microVM state: what runs on its server. The database
  owns intent: which runners should exist and where. When they disagree, the
  owner wins, and the controller changes the database to match.
- **Full state, not events.** Agents report everything they have, and the
  controller serves the latest state of every assignment. A lost message is
  corrected by the next one.
- **Every step can be repeated.** Phases only move forward, job records are
  upserts, removing a runner that's already gone isn't an error, and a
  message from GitHub is acknowledged only after it's recorded.
- **Failures stay where they happen.** A scale set or a server backs off
  instead of the process exiting, as it does today after three failed runners.

## At a glance

| What fails | Noticed by | What happens | Recovery |
|---|---|---|---|
| Controller process | systemd; agents' requests fail | No new runners. Running and idle runners carry on; idle ones still take jobs. | Restarts in 15 seconds; agents list again, and it reconciles from the database and their reports. |
| PostgreSQL | Failed writes; the lock's connection | The controller stops changing things; messages from GitHub aren't acknowledged, so they come again. It exits if the lock's connection drops. | Restarts and waits for the database and the lock. |
| Agent process | systemd; a new run ID | Its microVMs are killed and their runners end, as a service restart does today. | Restarts in 15 seconds; replacements go elsewhere at once. |
| A whole server | Its lease: not ready after 40 seconds, lost after 5 minutes | No new runners on it; once lost, its runners are replaced elsewhere. | It connects with a new run ID when it's back. |
| The network between a server and the controller | Its lease | Jobs carry on; after 5 minutes its idle runners are replaced elsewhere. | The agent stops what the controller gave up on. |
| GitHub's API | Listener and API errors | That scale set's worker backs off. Others carry on. | Automatic, once GitHub answers. |
| The image registry | Agents' pulls | A new digest doesn't roll out; servers keep using the previous one. | Pulls are retried with backoff. |
| A broken guest image | Runners ending before their job | That scale set's breaker opens: one runner at a time, with growing waits. | Pin a digest that works and reload. |
| A broken server (disk, network, Firecracker) | Boot failures, refusals, host checks | That server's breaker opens, or its checks make it unschedulable. | Fix it; the breaker closes on the next good runner. |

## The controller restarts

While it's down:

- Running microVMs keep running and their jobs finish. Agents enforce stop
  times and clean up microVMs that end.
- Idle runners are registered and connected, so GitHub still gives them jobs.
- Jobs that need a new runner wait in GitHub's queue.
- Agents retry with backoff and keep the latest state to report.

When it starts again:

1. It takes the lock, migrates, loads the config and the database.
2. Every server starts not ready, with a full 40 seconds to report, so the
   restart doesn't make servers look lost.
3. Its responses carry a new instance ID, so every agent lists its
   assignments from scratch.
4. JIT configs were only in memory. A `starting` runner whose agent already
   got its config carries on: the agent lists it in its reports from the
   moment it arrives. One the agent never got shows up in its new list
   without a config; the agent leaves it alone, and once a report shows the
   agent has applied this instance's full list and seen that assignment (its
   observed instance and revision) without listing it, the runner ends as
   `interrupted`. That counts against nobody, its
   registration is removed, and a new runner replaces it. The observed
   revision matters here: a report written just before an old response
   arrived doesn't list the runner either, and mustn't end it.
5. Runners in `registering` may or may not exist on GitHub. They end as
   `interrupted` once the worker has looked them up by name and removed
   them.
6. Each worker opens a new message session. If the old one wasn't closed (a
   crash), GitHub answers `409` until it expires, and the worker retries. The
   session's first message carries the statistics, and scaling resumes.

A clean stop (`SIGTERM`) closes the message sessions so the next start gets
new ones at once. Unlike today's service, it leaves every microVM running.

## A server goes away

![Server states](../diagrams/server-lifecycle.svg)

- **40 seconds without a report**: the server is *not ready*. The scheduler
  stops using it; nothing else changes, because a blip shouldn't cost jobs.
- **5 minutes not ready**: it's *lost*. Its `registering`, `starting` and
  `idle` runners end as `lost`: they're removed from GitHub and replaced on
  other servers. If one of them took a job in the meantime, GitHub refuses
  the removal, and it stays until GitHub reports its job done.
- **Busy runners** on a lost server are left to GitHub. If the server is
  really gone, GitHub fails the job once the runner stops answering, and
  sends `JobCompleted`. The runner's stop time is a backstop.
- **It comes back** after a reboot: the agent connects with a new run ID,
  everything the controller still had there ends as `agent-restarted`, and
  the server is ready again once its checks pass.

## The server and the controller can't reach each other

Both still reach GitHub, so:

- Busy runners finish their jobs. GitHub still sends `JobStarted` and
  `JobCompleted` to the controller, which keeps their phases right without
  hearing from the server.
- Idle runners there still get jobs from GitHub, and become `busy` the same
  way.
- After 5 minutes the server is lost, and its idle runners are removed from
  GitHub and replaced elsewhere. When the network is back, the agent finds
  them `terminated` in its assignments and stops their microVMs.
- One thing is weaker meanwhile: the controller can't tell the agent to clear
  a runner's metadata when its job starts. The guest's own block on the
  metadata address still applies, as it does today.

## An agent restarts

`SIGTERM` stops every microVM, as the service does today, and a crash ends
them too (systemd kills the unit's processes). On the next start the agent
kills anything left over, connects with a new run ID, and the controller ends
the runners that were there. Busy jobs on them fail on GitHub, as they do
today when the service restarts. For planned restarts, drain the server
first ([Agent](03-agent.md#restarts-and-shutdown)).

## A broken image

Runners that boot but end before their job starts count against their scale
set. After three in a row, the scheduler stops placing that scale set's
runners for 30 seconds, then lets one through; each failure doubles the wait,
up to 10 minutes, and a runner that starts a job resets it. The scale set
page shows the end reason and the console tail of each failed runner. To
roll back, put the previous digest in the config (`image: ...@sha256:...`)
and reload. Other scale sets aren't affected. Today the whole service exits
and restarts every 15 seconds instead.

A guest that boots but whose runner never connects (a broken runner, or no
network in the guest) is caught the same way: its runner never says it's
listening, so it stays `starting` and ends at the 5-minute boot timeout,
counted against the scale set. Today such a runner looks idle until its
lifetime runs out.

## A broken server

When an agent can't start a microVM (no disk space, a tap device it can't
create, Firecracker failing), or one doesn't come up within 5 minutes, the
failure counts against the server. Three in a row open the server's breaker,
with the same waits as above. A runner the agent refuses opens it at once:
the server's reports promised room or an image it didn't have, so the
controller stops trusting them for a while, and the replacement goes to
another server. Host checks failing, or disk pressure, make the server
unschedulable without waiting for failures. Its runners go to other servers,
and the server page shows why.

## GitHub fails

- **The message long poll fails** (network, `5xx`, authentication): the worker
  records the error and restarts the listener with backoff, 30 seconds
  doubling to 10 minutes. The message that was being handled wasn't
  acknowledged, so GitHub sends it again.
- **A JIT config request fails or times out**: the runner ends as
  `registration-failed`. If the request may have reached GitHub, the worker
  looks the runner up by name and removes it, and keeps looking (after 1 and
  10 minutes, then hourly for a day), since a request that timed out on our
  side can still complete on GitHub's. After a day GitHub has removed such a
  runner itself, because it never connected. A new runner replaces it after
  the worker's backoff.
- **Removing a runner fails**: the runner stays `stopping` and the worker
  tries again on its next pass. Its microVM is already gone, so it holds a
  row but no room on its server.
- **GitHub is slow, or rate-limits**: every call other than the message long
  poll has a 30-second deadline that includes the scaleset client's retries
  and waits, and a reconcile pass spends at most 30 seconds on GitHub calls,
  after its bookkeeping (timeouts, scaling decisions). A slow GitHub delays
  registrations and clean-up, not the rest. At most 5 runners per scale set
  wait in `registering`, so it can't hold room on many servers.

## The database fails

With PostgreSQL, the database can go away while the controller runs:

- A transaction fails as a whole, so no runner is half-moved.
- `Scale` returns the error and the message isn't acknowledged; GitHub sends
  it again once the listener restarts.
- Agent reports get `503`, and agents retry. Their microVMs keep running.
- If the connection that holds the controller lock drops, the controller
  stops its workers and exits, and systemd starts it again. It can't keep
  going without the lock, since another controller may have taken it.

With SQLite, the equivalent is a full disk. The controller stops changing
things in the same way, and the UI and logs say why.

## Mistakes

- **Two controllers on one database**: the lock stops the second one at start.
- **Two controllers on two databases with the same config**: unsupported.
  GitHub allows one message session per scale set, and a worker only adds
  runners while its listener holds the session and has fresh statistics, so
  the second one mostly waits on `409`. But registering and removing runners
  don't go through the session, so the session isn't a real lock: if the
  first controller's listener drops and the second takes over, both can
  hold runners for a while. Give each scale set to one controller.
- **Two servers with one identity** (a copied state directory): each connect
  makes the other one's requests fail with `409`, and the controller warns
  that the server's run ID keeps changing.
- **A wrong clock on a server**: stop times are converted to the agent's own
  clock ([Agent](03-agent.md#stop-times-and-clocks)) and leases are timed by
  the controller's clock, so a skew can't stop microVMs early. The controller
  warns above 5 seconds.
