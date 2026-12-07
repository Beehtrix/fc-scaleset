# Agent protocol

Agents talk to the controller over HTTPS with four JSON endpoints. An agent
joins once, connects every time it starts, then keeps one long poll open for
its assignments and sends its full state every 10 seconds. It's the
Kubernetes list-and-watch contract, with each watch carried by a long poll
that ends after at most 50 seconds, and every message is safe to lose or
repeat.

Agents don't ask for work. The controller's scheduler, which sees every
server, decides where each runner goes, so the fleet is used evenly rather
than by whichever agent asks first. An agent can only refuse a runner it
can't take ([Agent](03-agent.md#loops)).

![Join, connect, watch and report](../diagrams/agent-protocol.svg)

## Endpoints

| Request | Auth | Does |
|---|---|---|
| `POST /agent/v1/join` | Join token | Trades a join token for the server's identity. Once per server. |
| `POST /agent/v1/connect` | Server token | Starts a run of the agent, with a new run ID. |
| `GET /agent/v1/assignments?since=<revision>&wait=50s` | Server token | Returns the assignments that changed after `since`, waiting up to `wait` for one. |
| `PUT /agent/v1/status` | Server token | The server's full state. Also renews its lease. |

Every request after joining carries `Authorization: Bearer <server token>` and
`FCS-Run-ID: <run ID>`. Every response carries `FCS-Controller: <instance ID>`,
a random ID the controller picks each time it starts. The agent API listens
on its own address (`agents.listen`), apart from the web UI, so the UI can
stay private while servers reach the agent port.

## TLS

The agent API is always HTTPS. There are two ways to set it up:

- **The controller's own CA** (the default, when `agents.certFile` is empty):
  on first start the controller creates a CA and a serving certificate for the
  host in `agents.url`, and keeps them in its state directory. It renews the
  serving certificate before it expires; the CA stays the same. Join tokens
  carry the CA's SHA-256 fingerprint. When an agent joins, it accepts the
  controller's certificate only if it chains to a CA with that fingerprint,
  then saves that CA and trusts nothing else from then on. Nobody copies CA
  files around, and nobody needs an "insecure" flag.
- **Your own certificate**, from a public CA or your own (a reverse proxy in
  front works too): set `certFile` and `keyFile`. Join tokens then carry no
  fingerprint, and agents check the certificate against the system's roots, or
  `caFile` in their config.

Replacing the controller's CA means joining the agents again; that's rare
enough not to automate in the first version.

## Joining

```sh
$ sudo fc-scaleset ctl join-token create --ttl 24h --uses 5 --labels pool=large,region=fsn1
fcs1.k3v9q2.Zt0b8...Qw.2f6c1e...9a
```

A join token is `fcs1.<id>.<secret>.<CA fingerprint>`. The controller stores
the id with a hash of the secret, the expiry, the uses left and the labels
that servers joining with it get. It's only good for joining, so it can go
into cloud-init or a provisioning script, and it can be deleted at any time
without affecting servers that already joined.

The agent makes its own server token (32 random bytes) and saves it in
`<stateDir>/agent/identity.json` (mode 0600) before it asks, then sends only
its SHA-256:

```http
POST /agent/v1/join
{"token": "fcs1.k3v9q2.Zt0b8...", "name": "fsn1-04", "tokenHash": "9b2e..."}

200 {"serverID": "8d3f...", "labels": {"pool": "large", "region": "fsn1"}, "ca": "-----BEGIN CERTIFICATE-----..."}
```

Joining can be retried safely. If the answer is lost, or the agent crashes
before saving it, it asks again with the same token hash and gets the same
server back, even when that used up the join token's last use. The
controller never has a secret it could leak or would need to send twice: it
keeps only the hash. The agent then saves the server ID and the CA next to its
token.

Server names are unique: joining with the name of a server that's still
reporting fails, and joining with the name of one that's lost replaces it.
The labels come from the join token, never from the agent, and can be changed
later with `ctl server label` ([Controller](02-controller.md#servers)).

## Connecting

```http
POST /agent/v1/connect
FCS-Run-ID: 6f1c0e9a-...
{"agentVersion": "0.4.0"}

200 {"server": "fsn1-04", "reportInterval": "10s", "leaseDuration": "40s"}
```

An agent picks a new random run ID every time it starts. Its leftover
microVMs are already dead by then (see [Agent](03-agent.md#starting-up)), so a
new run ID makes the controller move every runner it had on that server to
`stopping`, in the same transaction that records the run ID. Only then does
the agent list its assignments, so it can't be handed a runner from before.

## Watching assignments

![How revisions keep an agent in step](../diagrams/watch.svg)

```http
GET /agent/v1/assignments?since=1840&wait=50s

200
{
  "revision": 1842,
  "full": false,
  "controllerTime": "2026-12-07T18:30:05.120Z",
  "firecracker": {"version": "1.18.0"},
  "images": [
    {"reference": "ghcr.io/pipelineorbit/fc-runner-images/ubuntu-24.04@sha256:3b1f...", "diskGiB": [40, 75]}
  ],
  "runners": [
    {
      "name": "fc-3f2a9c1d",
      "revision": 1842,
      "scaleSet": "firecracker",
      "phase": "starting",
      "desired": "running",
      "image": "ghcr.io/pipelineorbit/fc-runner-images/ubuntu-24.04@sha256:3b1f...",
      "vcpus": 4,
      "memoryMiB": 16384,
      "diskGiB": 75,
      "bootArgs": "",
      "stopAt": "2026-12-08T00:30:04Z",
      "clearMetadata": false,
      "jitConfig": "eyJk..."
    }
  ]
}
```

- A server's assignments are its runners from `starting` on. A runner the
  scheduler placed but that's still `registering` has no JIT config yet, so
  agents don't see it.
- `since=0`, the first request after connecting, returns every assignment
  that isn't `terminated`, with `"full": true`. The agent replaces what it
  knew, and stops microVMs that aren't in it.
- `since=N` returns the assignments whose revision is above `N`, terminated
  ones included, so the agent hears about every end. When there are none,
  the request waits up to `wait` (at most 55 seconds) for a change, then
  returns an empty list.
- The agent remembers `revision` and asks from there next time.
- When the `FCS-Controller` instance ID changes, the controller has restarted,
  maybe from a backup with an older counter, so the agent asks with
  `since=0` again. A full list is small: one server's runners.
- `images` and `firecracker` are small and always complete.
- `jitConfig` is only there while the runner is `starting` and the
  controller's JIT cache still has it.

How the controller answers, and why it can't skip a change:

1. Every write that agents need to see (a runner's phase, desired state, stop
   time or metadata flag) takes the next value of a single counter row in the
   same transaction, and stamps it on the row it changes. The counter is one
   row, so a second writer waits for the first to commit: commits happen in
   revision order, on SQLite and PostgreSQL alike.
2. To answer, the controller reads the counter first (`C`), then the server's
   assignments with a revision above `since` (or all of them, for a full
   list), and returns `C` as the next `revision`. Everything at or below `C`
   was committed before the read, so it's in the answer. A row that changed
   after `C` was read comes too, as it is now, and may come again next time,
   which is harmless.
3. A runner that changed several times is sent once, as it is now. The agent
   only needs the latest state.
4. If there's nothing, the handler waits on the notifier, which fires after
   every commit that touches the server (and after image or Firecracker
   changes, for every server). A lost wake-up costs at most one `wait`.

There's no event log to fall behind, so no "revision too old" error.
Answering is one indexed query on `(server_id, revision)`.

## Status

```http
PUT /agent/v1/status
FCS-Run-ID: 6f1c0e9a-...
{
  "observedController": "c41e7b...",
  "observedRevision": 1842,
  "agentTime": "2026-12-07T18:30:06.002Z",
  "host": {
    "os": "Ubuntu 24.04.3 LTS", "kernel": "6.8.0-88-generic", "cpus": 16, "memoryMiB": 128512,
    "allocatable": {"vcpus": 16, "memoryMiB": 124416, "diskGiB": 1580, "microVMs": 16384},
    "usage": {"cpuPercent": 41.5, "memoryUsedMiB": 70211, "diskFreeGiB": 812, "load1": 6.2},
    "firecracker": {"version": "1.18.0", "installed": ["1.18.0"]},
    "checks": [
      {"name": "kvm", "ok": true},
      {"name": "network", "ok": true},
      {"name": "disk", "ok": true, "message": "812 GiB free"}
    ]
  },
  "images": [
    {"digest": "sha256:3b1f...", "diskGiB": 75, "state": "ready"}
  ],
  "microVMs": [
    {"name": "fc-3f2a9c1d", "state": "running", "listening": true, "since": "2026-12-07T18:30:05.9Z"},
    {"name": "fc-9be04a7c", "state": "exited", "exit": "guest-reboot", "since": "2026-12-07T18:29:51Z"},
    {"name": "fc-12aa0b3e", "state": "failed", "error": "copy root file system: no space left on device", "consoleTail": "..."},
    {"name": "fc-5b10e2d4", "state": "refused", "error": "needs 16384 MiB of memory, 9216 MiB free"}
  ]
}

200 {"done": ["fc-9be04a7c"]}
```

MicroVM states are `preparing` (taken, from the moment it arrives, even while
it waits for a launch slot), `booting`, `running` (with `listening` once the
runner said it's listening for jobs), `stopping`, `exited` (`exit` is
`guest-reboot`, `stopped` or `crashed`), `failed` (it never started; `error`
says why) and `refused` (the agent couldn't take it; `error` says why).

The report is the whole truth about the server, every time:

- It renews the lease. The controller keeps leases in memory and writes the
  server's last-seen time to the database at most every 30 seconds.
- The fleet compares the microVMs with the runners it placed there, as the
  table in [Controller](02-controller.md#servers) describes. A runner missing
  from a report only counts as gone if `observedController` is this
  controller's instance ID and `observedRevision` is at least the revision at
  which the runner was assigned. That covers a runner placed a moment ago, a
  report the agent wrote before it read its latest assignments (which can
  happen just as a controller restarts), and a database restored from a
  backup, whose counter is lower than revisions the agent saw before. The
  agent moves both values to a new instance only once it has applied that
  instance's full list.
- Host facts, checks and images replace the previous ones. They're written to
  the database when they change, and sampled for metrics every minute.
- The answer lists, in `done`, the reported microVMs that have ended
  (`exited`, `failed` or `refused`, and cleaned up) and that the controller
  has finished with: their runners are `terminated`, or it doesn't know them.
  The agent stops reporting those, so a runner row deleted by the retention
  rules can't make an agent report an exit forever. A microVM that's still
  running is never in `done`, whatever the controller knows: if it isn't in
  the assignments, the agent stops it first and reports the exit. The agent
  still remembers every runner it took or refused in this run, so a repeated
  assignment can't boot one twice, or boot one it refused.

If a report is lost, the next one, 10 seconds later, says everything again.

## Errors and retries

| Answer | Agent does |
|---|---|
| Network error, timeout, `5xx` | Retries with backoff: 1 second, doubling to 30, with jitter. Everything carries on locally ([Agent](03-agent.md#when-the-controller-is-unreachable)). |
| `401` | Its identity was revoked (`ctl server delete`). It stops its microVMs and exits with a status that systemd won't restart (`RestartPreventExitStatus`). Join again with a new token. |
| `409` on any request with a run ID | Another agent process connected as this server later. This one stops its microVMs and exits. The controller warns if two keep taking turns, which means two machines share an identity file. |
| `426` on connect | The controller doesn't support this agent's version; the message says which ones it does. The agent retries every minute, so upgrading either side fixes it. |

Timeouts: the agent's HTTP client allows 70 seconds for a long poll and 15 for
other requests.

## Versions

The path carries the protocol version (`/agent/v1`). Within `v1`, changes are
additions only, and both sides ignore fields they don't know. The controller
supports agents of its own minor version and the one before, so upgrades go
controller first, then servers one at a time with `drain`.
