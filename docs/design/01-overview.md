# Overview

fc-scaleset today is one process per scale set per server. This design
splits it in two: a **controller** that runs many scale sets and places their
runners on many servers, and an **agent** on each server that runs the
microVMs. Agents connect out to the controller. Running jobs don't depend on
the controller, so it can restart, or be down for a while, without failing
them.

![The controller, the servers and GitHub](../diagrams/architecture.svg)

## Why

The single process works well on one server, but it doesn't grow:

- Every extra scale set is another systemd unit with its own state directory,
  tap prefix, subnet, UID range and env file
  ([host/README.md](../../host/README.md#more-than-one-scale-set-per-server)).
  Their `--max-runners` share the server's memory with nothing to enforce it.
- Every extra server is another set of those units, configured by hand, with
  no way to send a scale set's jobs to whichever server has room.
- There's no shared view of what runs where, and no history beyond
  `journalctl`.

## Goals

1. One controller runs many scale sets, one goroutine each, and spreads their
   runners over many servers by the room each server has.
2. Servers only make outgoing connections: to the controller, to the image
   registry, and (from the microVMs) to GitHub, as today.
3. Jobs keep running while the controller restarts or is unreachable.
4. Simple to run: one binary, SQLite by default, one config file for the
   controller and one for each agent.
5. Robust by construction: every step can be repeated safely, each side
   reports its full state rather than events, and no runner registration on
   GitHub can be forgotten.
6. An optional web UI that shows servers, scale sets, runners, jobs, health
   and metrics, protected by a password.

## Not in the first version

- More than one controller at a time (high availability). One controller is
  enough because the microVMs don't need it while they run; see
  [Failures](07-failures.md).
- MicroVMs that survive an agent restart. Drain the server first instead.
- Managing scale sets from the UI. The config file is the source of truth;
  the UI shows state.
- arm64 servers, and guests other than the Linux images from
  [fc-runner-images](https://github.com/pipelineorbit/fc-runner-images).
- Creating or deleting servers (cloud autoscaling). You add a server by
  starting an agent on it.

## The parts

| Part | Runs | Does |
|---|---|---|
| **Controller** (`fc-scaleset controller`) | One per installation, as an unprivileged user, anywhere that GitHub and the servers can reach | Reads the config file. Runs one goroutine per scale set that talks to GitHub. Decides which server boots each runner. Serves the agent API, the web UI and `/metrics`. Keeps state in the database. |
| **Agent** (`fc-scaleset agent`) | One per server, as root, needs KVM | Checks and sets up the host (Firecracker, network rules), pulls guest images, boots and stops microVMs as the controller asks, and reports what it has. Never talks to GitHub. |
| **Database** | SQLite file next to the controller, or a PostgreSQL server | Servers, scale sets, runners, jobs, events and metric samples. |
| **Guest image** | In each microVM | Unchanged: the [boot contract](https://github.com/pipelineorbit/fc-runner-images#boot-contract) of fc-runner-images. |
| **Web UI** | In the controller, on its own listener | Optional. Shows state; it doesn't change configuration. |
| **`fc-scaleset ctl`** | On the controller's host | Operator commands over a local socket: join tokens, cordon and drain servers, pause scale sets. |

Terms used throughout:

| Term | Means |
|---|---|
| Scale set | A GitHub runner scale set, defined in the controller's config file. |
| Scale set worker | The goroutine (with a helper or two) that runs one scale set. |
| Server | A machine running an agent. |
| Runner | One ephemeral GitHub runner, and the one microVM it runs in. |
| Assignment | A runner as its server's agent sees it: what to boot, and when to stop it. |
| Revision | A counter that goes up with every change. Agents use it to ask for what changed. |
| Run ID | A random ID an agent picks every time it starts. A new run ID tells the controller that the agent restarted and its microVMs are gone. |
| Instance ID | A random ID the controller picks every time it starts. A new one tells agents to list their assignments again. |

## How a job flows

![A job from GitHub's queue to a cleaned-up microVM](../diagrams/job-flow.svg)

1. A workflow job targets the scale set's labels. GitHub sends a
   `JobAvailable` message on the scale set's long poll. The scale set worker
   acquires the job, and the statistics now count one more assigned job.
2. The worker wants `min(maxRunners, minRunners + assigned jobs)` runners and
   has one fewer, so it writes a new runner in phase `pending`. Nothing exists
   on GitHub or on any server yet.
3. The scheduler picks a server that matches the scale set, has its image
   ready and has room for its vCPUs, memory and disk, and moves the runner to
   `registering`.
4. The worker asks GitHub for a just-in-time (JIT) runner config, keeps it in
   memory, and moves the runner to `starting`. That change wakes the long poll
   of the chosen server's agent.
5. The agent receives the runner with its JIT config, and boots a microVM the
   way fc-scaleset does today: a jail, a copy of the root file system, a tap
   device, and the JIT config in the metadata service (MMDS).
6. Inside the microVM, the runner connects to GitHub. When it prints that
   it's listening for jobs, the agent reports it and the runner is `idle`.
   GitHub gives it one of the scale set's jobs, not necessarily the one that
   set this off (see below).
7. GitHub sends `JobStarted`. The runner is `busy`, and the controller tells
   the agent to clear the metadata, as the scaler does today.
8. GitHub sends `JobCompleted`. The runner is `stopping` and no longer counts
   toward the desired number. The guest reboots, Firecracker exits, the agent
   deletes the jail and tap device and reports the exit.
9. GitHub has already removed the ephemeral runner, so the runner becomes
   `terminated`. Its row stays for the history and stats, then is deleted.

The controller places runners, not jobs. It decides how many runners each
scale set has and which server boots each one. GitHub decides which job runs
on which runner: any idle runner of a scale set can take any of its jobs, and
a JIT config names a runner, not a job, so a job can't be pinned to one. With
`minRunners: 1`, for example, a new job goes to the warm runner, and the
runner created for it becomes the next warm one. The controller learns the
pairing from `JobStarted`, which names the runner. A scale set's runners are
identical, so the pairing doesn't matter; to send jobs to particular servers,
give them their own scale set with `serverLabels`. Today's service works the
same way.

## Where it runs

![One server, or a controller with a fleet](../diagrams/deployment.svg)

- **One server**: the controller and an agent on the same machine, SQLite, the
  web UI on `127.0.0.1` (reach it over SSH). This replaces today's single
  service; see [Migration](09-migration-and-plan.md#migrating-from-the-single-service).
- **A fleet**: the controller on a small VM, or on one of the servers, with
  SQLite or PostgreSQL. Agents connect to its agent port. The servers still
  need no open ports.

## Key decisions

| Decision | Choice | Why |
|---|---|---|
| Where scale sets are defined | A YAML file the controller reads, with paths to secrets rather than secrets | The UI is optional, so it can't be the only way in. A file can be reviewed and versioned, and nothing secret has to go in the database. |
| How agents get work | List and watch, like Kubernetes, carried over long-poll HTTP requests with a revision cursor | Every request is short and independent, works through any proxy, and can't leave a half-open stream. It's also the pattern the controller already uses with GitHub's message API. See [Agent protocol](04-agent-protocol.md). |
| How agents report | The full state of the server every 10 seconds, and at once when something changes | A lost or repeated report doesn't matter: the next one carries everything. |
| Who talks to GitHub | Only the controller | GitHub credentials stay on one machine. A server can't register runners. |
| JIT configs | Kept in memory: the controller's, the agent's and the microVM's MMDS | Never written to disk or the database, as today. |
| Who changes a runner | Each phase change is a conditional update from an expected phase | The scale set worker, the scheduler and agent reports can't overwrite each other, without locks, on SQLite and PostgreSQL alike. Phases only move forward, as in today's scaler. |
| Storage | SQLite (pure Go driver) by default, PostgreSQL as an option; queries with sqlc, migrations with goose | SQLite needs nothing to run. The same schema and queries are generated for both, and the build fails if they drift apart. See [Storage](05-storage.md). |
| Controllers | One, enforced by a lock | Simplest, and enough: the microVMs and their jobs don't need the controller while they run. |
| Who places runners | The controller's scheduler, which sees every server and spreads runners over them by default. Agents don't ask for work: they run what they're given, and refuse at once a runner that doesn't fit. | The fleet is used evenly, instead of by whichever agent asks first, and a server that fails fast can't take the whole queue. One writer can't double-book a server. |
| Images | The controller resolves a tag to a digest; agents pull by digest | The whole fleet runs the same build, and a new build shows up as a visible rollout. |
| Firecracker | The controller pins the release; agents download and verify it | One version across the fleet, and no setup script to rerun on each server when it changes. |
| Agent restarts | Stop every microVM, as the service does today | Simple and safe. `ctl drain` empties a server before maintenance. |
| Web UI | React and Vite, built into the binary, served by Chi on its own listener with a password | Nothing extra to deploy, and the UI can stay on a private address while agents reach the agent port. |
