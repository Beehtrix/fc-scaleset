# Agent

The agent runs on every server, as root. It prepares the host, pulls guest
images, and boots and stops microVMs so that the server matches what the
controller assigned to it. It reports everything it has, and it keeps its
microVMs running, and their stop times enforced, while the controller is
unreachable. It never talks to GitHub.

Most of it exists today: `internal/firecracker`, `internal/network` and
`internal/image` move over unchanged, and `host.go` becomes the agent's host
setup. What's new is that the decisions come from the controller.

![What an agent does when it starts, and the loops it runs](../diagrams/agent.svg)

## Configuration

`/etc/fc-scaleset/agent.yaml` holds only what's specific to the server.
Everything about runners (images, sizes, the Firecracker release) comes from
the controller.

```yaml
controller: https://ctl.example.com:8443
joinTokenFile: /etc/fc-scaleset/join-token   # read on the first start only
name: ""                    # default: the host name
stateDir: /var/lib/fc-scaleset
network:
  uplink: ""                # default: the interface with the default route
  subnet: 172.16.0.0/16     # one /30 per microVM
  tapPrefix: fcs
  dns: [185.12.64.1, 185.12.64.2]   # default 1.1.1.1 and 8.8.8.8
jailUIDBase: 10000
reserved:                   # kept back for the host
  memoryMiB: 4096
  vcpus: 0
cpuOvercommit: 1.0          # allocatable vCPUs = cores x this - reserved
diskOvercommit: 1.0         # allocatable disk = (file system - headroom - images) x this
maxMicroVMs: 0              # 0: as many as fit
maxParallelLaunches: 4      # root file system copies compete for the disk on ext4
firecracker:                # optional: use these instead of installing the pinned release
  firecrackerBin: ""
  jailerBin: ""
```

One agent runs every scale set's microVMs on its server, so a server has one
state directory, one subnet, one tap prefix and one UID range, instead of one
of each per service as today.

There are no labels here: a server's labels come from its join token and
`ctl server label` on the controller, so a server can't claim one it wasn't
given ([Controller](02-controller.md#servers)).

## Starting up

1. **Check the host**: root, x86_64, `/dev/kvm`, cgroup v2, and `ip`, `nft`,
   `cp`, `e2fsck` and `resize2fs`. What fails is reported to the controller as
   a check, so the UI shows why the server isn't ready. The agent re-checks
   every minute and boots nothing until the checks pass.
2. **Lock** the state directory, as today, so two agents can't share it.
3. **Clean up** after an earlier run: kill leftover Firecracker processes,
   delete leftover jails and tap devices (today's `CleanupStale`). This comes
   before anything that needs the network or the registry.
4. **Set up the network**: IPv4 forwarding, and the `inet fc_scaleset`
   nftables table with the rules from today's `host/network-up` (NAT out of
   the uplink; guests can't reach the host, each other, private or link-local
   ranges, or port 25), plus the `DOCKER-USER` exception when Docker runs. The
   rules are a template in the agent; `fc-scaleset agent network print`
   shows them. The agent checks them every five minutes and puts them back if
   something removed them.
5. **Join**, the first time only: make the server's own token, save it, and
   send its hash with the join token ([Agent protocol](04-agent-protocol.md#joining)).
6. **Connect** with a new run ID. The controller treats the runners it had
   placed here as gone, because step 3 killed them.
7. **Start the loops** below at once, so the server reports from the first
   minute, as not ready while there's work left. Installing Firecracker and
   pulling images happen in the images loop, which can take minutes on a new
   server: the release the controller pins is downloaded, checked against the
   release's SHA-256 file (as `host/setup.sh` does today), and kept at
   `<stateDir>/bin/firecracker-<version>/`. Old versions stay until no microVM
   uses them. The server is ready once its checks pass and Firecracker is
   installed; each scale set can use it once its image is ready too.

## Loops

| Loop | Runs | Does |
|---|---|---|
| Watch | Always one long poll open | Asks for assignments changed since its revision, and wakes the reconcile loop when there are any. When the controller's instance ID changes (it restarted), it asks for everything again, and only after applying that full list does it report the new instance and revision as observed ([Agent protocol](04-agent-protocol.md#status)). |
| Reconcile | On wake-ups, and every 5 seconds | Makes the microVMs match the assignments: see below. |
| Images | On new lists, and every 5 minutes | Installs the pinned Firecracker release, pulls missing images, prepares root file systems, deletes unused ones. |
| Report | Every 10 seconds, and within a second of any change | Sends the server's full state ([Agent protocol](04-agent-protocol.md#status)). |
| Host | Every minute | Re-runs the checks and measures CPU, memory, disk and load. |
| Logs | Every hour | Deletes console logs older than 7 days, as today. |

The reconcile loop, for every assignment:

- **New**: as soon as a runner arrives, the agent decides once whether it can
  take it. It refuses it at once if it wouldn't fit, in vCPUs, memory, disk
  or microVMs, next to everything the server already holds: microVMs running,
  booting or stopping (strays included), and runners it has taken but not
  booted yet. It also refuses one whose image isn't ready here at its disk
  size. The controller's view should never allow either, but the agent is
  the one that knows what's physically there, and refusing at once lets the
  controller replace the runner on another server instead of waiting out the
  boot timeout. A refused runner is in the next report, within a second, as
  `refused` with the reason, and is never booted. A runner that arrives
  without a JIT config, and that the agent doesn't already have, is neither
  taken nor refused: it's left alone and not reported. That only happens
  after the controller restarted and lost the config, and the controller
  ends it.
- **Taken, not started yet**: boot it, at most `maxParallelLaunches` at a
  time; waiting for a launch slot isn't a reason to refuse. Booting is
  today's launch: a network slot, a jail with the kernel and a copy of the
  prepared root file system, a tap device owned by the slot's UID, jailer and
  Firecracker, and the JIT config in MMDS. From the moment it's taken, the
  runner is in every report as `preparing`, even while it waits for a launch
  slot, so the controller always knows the agent has it. An agent boots each
  runner once per run; if the boot fails, it reports the failure and never
  retries that runner (the controller makes a new one).
- **Booted, runner not listening yet**: the agent reads the microVM's console
  as it writes the log, the way `smoke` reads it for the test result today.
  The guest's `fc-runner` copies the runner's output to the console, so the
  runner's `Listening for Jobs` line marks it ready, and the next report says
  so. The [boot contract](https://github.com/pipelineorbit/fc-runner-images#boot-contract)
  will name that line, so a runner release can't change it unnoticed.
- **Wanted running, running**: if the controller asked to clear the metadata
  (its job started), clear it once. If the stop time has passed, stop it.
- **Wanted stopped, still running**: stop it: Ctrl+Alt+Del, then kill after
  10 seconds, as today.
- **Gone**: keep it in every report until the controller's answer to a report
  says it has finished with it, so it can't miss the exit.

MicroVMs that aren't in the assignments at all are stopped. That happens when
the controller gave up on a runner while this agent was unreachable.

## Images

The assignments list the images the server should have: each scale set's
current digest and, during a rollout, its previous one, with the disk sizes
to prepare. For each, the agent pulls the artifact by digest (today's
`image.Store`), and prepares a copy of the root file system grown to each disk
size. It reports every image as `pulling`, `ready` or `failed` (with the
error), and deletes images that no longer appear in the list and that no
microVM uses. A failed pull is retried with backoff. Images and guests share
one disk budget: the file system minus the headroom has to hold the images,
the space a pull needs while it runs, and the disk set aside for the runners
the server already has (each runner's disk divided by `diskOvercommit`). A
pull that doesn't fit in what's left isn't started, and the image is reported
`failed` with "no space". The scheduler only uses images reported `ready`.

Registry credentials for private images are read as today, from
`DOCKER_CONFIG` or root's `~/.docker/config.json`.

## Stop times and clocks

The controller sets a stop time for every runner: `maxRunnerLifetime` after
it's registered, and 30 seconds after its job completed. The agent enforces
it itself, so it holds when the controller is unreachable.

The controller sends its own clock with every assignments response, and the
agent turns each stop time into a local deadline (`stop time - controller
time + local time when received`). A wrong clock on a server then can't stop
microVMs early or late. The controller still warns when a server's clock is
more than five seconds off, since TLS and logs need it right.

## Console logs

As today, each microVM's serial console and Firecracker's messages go to
`<stateDir>/logs/<runner>.log`, at most 32 MiB each, kept for 7 days. When a
microVM fails to start or ends before its job started, the agent sends the
last 16 KiB of the log with its next report, and the controller keeps it with
the runner, so the UI can show why without anyone logging in to the server.

## When the controller is unreachable

The agent retries with backoff (1 second, doubling to 30, with jitter) and
otherwise carries on:

- Running microVMs keep running; their runners talk to GitHub directly, so
  jobs continue and finish.
- Stop times are enforced; microVMs that exit are cleaned up as usual.
- A runner already received, with its JIT config, is still booted.
- Nothing new arrives, so the server fills no further.
- When the controller is back, the next report tells it everything that
  happened.

## Restarts and shutdown

`SIGTERM` stops every microVM, busy ones included, sends a last report (it
waits up to 5 seconds for it) and exits, like the service today. The next
start picks a new run ID and kills anything left over.

For planned work on a server (an agent upgrade, a reboot):

```sh
sudo fc-scaleset ctl server drain fsn1-04 --wait   # on the controller
# upgrade or reboot the server
sudo fc-scaleset ctl server uncordon fsn1-04
```

Keeping microVMs alive across agent restarts is possible later (Firecracker's
API socket and processes can be found again from their jails), but not in the
first version.

## Installing an agent

`host/install.sh agent` replaces `host/setup.sh`. It does what the agent
can't do for itself:

1. Check the CPU architecture, KVM and cgroup v2, and fail early if they're
   missing.
2. Install `nftables`, `e2fsprogs`, `iproute2`, `curl` and `ca-certificates`.
3. Install the `fc-scaleset` binary, `/etc/fc-scaleset/agent.yaml` with the
   controller URL, and the join token (mode 0600).
4. Install and start `fc-scaleset-agent.service`.

```sh
sudo host/install.sh agent --controller https://ctl.example.com:8443 --join-token-file ./token
```

`ctl join-token create` prints this command with a fresh token. The unit
keeps today's settings: `KillMode=mixed`, so `SIGTERM` reaches only the agent,
which stops its microVMs in order; `TimeoutStopSec=90`;
`Restart=on-failure`; and a high `LimitNOFILE`.

## Commands that stay

`fc-scaleset smoke` and `fc-scaleset image pull` still work on a server
without a controller. As today, they use the agent's state directory and tap
prefix by default, so stop the agent first or pass other values.
