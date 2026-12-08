# Agent

The agent runs on every server, as root. It prepares the host, pulls guest
images, and boots and stops microVMs so that the server matches what the
controller assigned to it. It reports everything it has, and it keeps its
microVMs running, and their stop times enforced, while the controller is
unreachable. It never talks to GitHub.

Most of it exists today. `internal/firecracker`, `internal/network` and
`internal/image` move over with changes for several microVM sizes and images
on one server ([Migration and plan](09-migration-and-plan.md#code-layout)
lists them), and `host.go` becomes the agent's host setup. What's new is that
the decisions come from the controller.

![What an agent does when it starts, and the loops it runs](../diagrams/agent.svg)

## Configuration

`/etc/fc-scaleset/agent.yaml` holds only what's specific to the server.
Everything about runners (images, sizes, the Firecracker release) comes from
the controller.

```yaml
controller: https://ctl.example.com:8443
joinTokenFile: /etc/fc-scaleset/join-token   # read on the first start, then deleted
name: ""                    # default: the host name
stateDir: /var/lib/fc-scaleset
network:
  uplink: ""                # default: the interface with the default route
  subnet: 172.16.0.0/16     # one /30 per microVM
  tapPrefix: fcs
  dns: [185.12.64.1, 185.12.64.2]   # default 1.1.1.1 and 8.8.8.8
  blockController: true     # guests can't reach the controller's addresses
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
of each per service as today. Each microVM's Firecracker runs as
`jailUIDBase` plus its slot number; the agent checks at start that none of
those IDs belongs to an existing user or group, and that they stay below
60000, under systemd's range for dynamic users.

There are no labels here: a server's labels come from its join token and
`ctl server label` on the controller, so a server can't claim one it wasn't
given ([Controller](02-controller.md#servers)).

## Starting up

1. **Check the host**: root, x86_64, `/dev/kvm`, cgroup v2, the UID range,
   and `ip`, `nft`, `cp`, `e2fsck` and `resize2fs`. What fails is reported to
   the controller as a check, so the UI shows why the server isn't ready. The
   agent re-checks every 30 seconds and boots nothing until the checks pass.
2. **Lock** the state directory, as today, so two agents can't share it.
3. **Clean up** after an earlier run: kill leftover Firecracker processes in
   any jail (the binaries are always named `firecracker` and `jailer`,
   whatever their version, so one scan finds them all), then check `/proc`
   until none are left, before deleting leftover jails and tap devices. A
   process that won't die (stuck in the kernel) may still be running a job,
   so the agent doesn't connect as a new run until it's gone: it keeps trying
   and logs why, and the controller sees the server as not ready meanwhile.
   This comes before anything that needs the network or the registry.
4. **Set up the network**: IPv4 forwarding and the `inet fc_scaleset`
   nftables table ([Network rules](#network-rules)).
5. **Join**, the first time only: make the server's own token, save it, send
   its hash with the join token, then delete the join token file
   ([Agent protocol](04-agent-protocol.md#joining)).
6. **Connect** as a new run: add one to the run number and save it, pick a
   run ID, and connect. The controller treats the runners it had placed here
   as gone, because step 3 killed them.
7. **Start the loops** below at once, so the server reports from the first
   minute, as not ready while there's work left. Installing Firecracker and
   pulling images happen in the images loop, which can take minutes on a new
   server. The server is ready once its checks pass and Firecracker is
   installed; each scale set can use it once its image is ready too.

## Network rules

The rules are today's `host/network-up` with two additions, as a template
in the agent (`fc-scaleset agent network print` shows them):

- Guests reach the internet through NAT out of the uplink, so the network
  only sees the server's own MAC and IP address.
- Guests can't reach the host, each other, private or link-local ranges, or
  port 25. The `DOCKER-USER` exception is added when Docker runs on the host.
- A guest can only send from its own address. A job has root in its
  microVM and can change the guest's address; without this rule, a forged
  source address outside the guest range would leave the uplink without NAT,
  and providers such as Hetzner lock servers that send spoofed traffic. A
  packet from a tap device has to come from an address routed through that
  device, which is only its guest's /30 (strict reverse path filtering,
  `fib saddr . iif` in nftables), so the rule needs no list of guests to
  keep up to date. Guest traffic from outside the guest range is dropped
  too, rather than sent without NAT.
- **New:** guests can't reach the controller's addresses, which the agent
  resolves from the controller URL every few minutes: jobs have no business
  there. Set `network.blockController: false` if the controller shares an
  address with something jobs need, such as a proxy.
- **New:** a DNS server from `network.dns` that's in a private range is
  allowed on port 53, and only there, so a resolver on the local network
  works without opening the rest of it.

The agent applies the whole table in one transaction (`nft -f`), so the rules
are never half there. It checks them every 30 seconds and before every boot,
and puts them back if something removed them, such as an `nftables.service`
restart that flushed everything.

## Loops

| Loop | Runs | Does |
|---|---|---|
| Watch | Always one long poll open | Asks for assignments changed since its revision. It applies each answer under the lock reports are read under: takes or refuses every new runner, notes ends, and only then moves its observed instance and revision ([Agent protocol](04-agent-protocol.md#status)). On a new controller instance ID, or a `resync` from the controller, it asks for everything again. |
| Reconcile | On wake-ups, and every 5 seconds | Makes the microVMs match the assignments: see below. |
| Images | On new lists, and every 5 minutes | Installs the pinned Firecracker release, pulls missing images, prepares root file systems, deletes unused ones. |
| Report | Every 10 seconds, and within a second of any change | Sends the server's full state, with the next `seq` ([Agent protocol](04-agent-protocol.md#status)). |
| Host | Every 30 seconds | Re-runs the checks, the network rules included, and measures CPU, memory, disk and load. |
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
  retries that runner (the controller makes a new one). A runner whose stop
  time passes before it boots isn't booted, and is reported as failed.
- **Booted, runner not listening yet**: the agent reads the microVM's console
  as it writes the log, the way `smoke` reads it for the test result today,
  for the line `fc-runner: listening`, which the guest's `fc-runner` prints
  once the runner is listening for jobs. The agent then clears the JIT config
  from the metadata, and its next report says the runner is listening. The
  line is part of the
  [boot contract](https://github.com/pipelineorbit/fc-runner-images#boot-contract),
  like the smoke test's result lines, so the host doesn't depend on the
  runner's own wording. An image built before the line existed never counts
  as listening, so its runners end at the boot timeout, as with a
  [broken image](07-failures.md#a-broken-image).

  Clearing the metadata is a precaution, not a boundary: `fc-runner` blocks
  the metadata address before it starts the runner, and the config stays in
  the runner's own environment for the whole job anyway
  ([Security](08-security.md#what-each-part-could-give-away)).
- **Running**: if its stop time has passed, stop it.
- **Wanted stopped, still running**: stop it: Ctrl+Alt+Del, then kill after
  10 seconds, as today.
- **Gone**: keep it in every report until the controller's answer lists it in
  `done`, so the controller can't miss the exit.

MicroVMs that aren't in the assignments at all are stopped. That happens when
the controller gave up on a runner while this agent was unreachable.

The agent remembers every runner it took or refused in this run, so a
repeated assignment can't boot one twice, or boot one it refused. It forgets
one once the controller has listed it in `done` and it has seen the runner
`terminated` or missing from a full list, since a runner never comes back
from `terminated`.

## Images

The assignments list the images the server should have: each scale set's
current digest and, until that one is ready here, the newest earlier one this
server has ready, with the disk sizes to prepare. For each, the agent pulls the artifact by
digest (today's `image.Store`), and prepares a copy of the root file system
grown to each disk size. It reports every image as `pulling`, `ready` or
`failed` (with the error), and deletes images that no longer appear in the
list and that no microVM uses. A failed pull is retried with backoff. The
scheduler only uses images reported `ready`.

- **Unprivileged preparation.** `e2fsck` and `resize2fs` parse the image's
  file system, which comes from a registry. The agent runs them, and the copy
  and `truncate`, as an unprivileged system user (`fcs-image`, which
  `host/install.sh` creates), on files that user owns. A malformed image can
  then exploit a bug in e2fsprogs only as that user, not as root.
- **Declared sizes.** fc-runner-images puts each layer's size uncompressed,
  in bytes as a decimal string, in the layer descriptor's annotation
  `vnd.pipelineorbit.firecracker.uncompressed-size`. The agent sets that much
  aside before it pulls, and stops a decompression that goes past it, so a
  bad or hostile image can't fill the disk. It won't pull an image without
  the annotation, which only builds from before it was added lack; images
  already on the server are measured instead.
- **One disk budget.** Images and guests share the file system, minus the
  headroom. Space is counted as the blocks actually used, not file sizes: a
  prepared root file system is a sparse file far smaller on disk than its
  size. Before a pull starts, the agent sets aside what it'll need (the
  download, the decompressed image and its prepared copies), and the
  allocatable disk it reports already leaves that out, so the controller stops
  placing runners before the agent would have to refuse one. A pull that
  doesn't fit in what's left, after the disk set aside for the server's
  runners, isn't started, and the image is reported `failed` with "no space".

Registry credentials for private images are read as today, from
`DOCKER_CONFIG` or root's `~/.docker/config.json`. The controller needs them
too, to resolve tags to digests, so they go on both. Registry tokens that
expire have to be renewed on every one of those machines.

## Firecracker

The agent installs the release the controller pins (`firecracker.version`),
but only one its own build knows the SHA-256 of. The hashes come from
[versions.env](../../versions.env) when the agent is built, so a newer agent
knows newer releases. It downloads the release, checks it against that hash
(not against a checksum file downloaded next to it, which would only catch
corruption), and extracts only the `firecracker` and `jailer` files, in Go,
refusing links and anything else in the archive. Each version goes in
`<stateDir>/bin/firecracker-<version>/`, with the binaries under the same two
names, so cleanup finds every jail and process whatever version made them.
Old versions stay until no microVM uses them. A version string that isn't of
the form `1.18.0`, or a release the agent doesn't know, is a failed check
that names the problem: upgrade the agent, or pin a release it knows.

To install Firecracker by other means, such as a package, set
`firecracker.firecrackerBin` and `firecracker.jailerBin`. The agent then uses
those and reports their version.

## Stop times and clocks

The controller sets a stop time for every runner: `maxRunnerLifetime` after
it's registered, and 30 seconds after its job completed. The agent enforces
it itself, so it holds when the controller is unreachable.

Each assignment carries the time left until its stop time (`stopIn`),
worked out when the controller writes the response, and the agent adds it to
its monotonic clock when the response arrives. The agent's wall clock isn't
involved, so a wrong or corrected clock on a server can't stop microVMs
early or late. The agent keeps the earliest deadline it has worked out for a
runner, so a repeat of the same assignment can't push it back; a runner with
no stop time (`maxRunnerLifetime: 0`) has no deadline until its job
completes. The controller still warns when a server's clock is more than
five seconds off, from the time in its reports, since TLS and logs need it
right.

## Console logs

As today, each microVM's serial console and Firecracker's messages go to
`<stateDir>/logs/<runner>.log`, at most 32 MiB each, kept for 7 days. The
agent also keeps the last 16 KiB of each console in memory, so the tail it
sends is the real end of the output even when the file has hit its limit.
Everything that reads the console (the log file, that buffer and the line
scanner) drops output rather than block or fail, so Firecracker can never
stall on its own output.

When a microVM fails to start, or ends before its runner took a job, the
agent sends that tail with its next report, cleaned as the
[protocol](04-agent-protocol.md#status) describes, and the controller keeps it
with the runner, so the UI can show why without anyone logging in to the
server. The console carries `fc-runner`'s and the runner's own output, and
anything written to the console device, but not the steps' output, which
the runner sends to GitHub.

## When the controller is unreachable

The agent retries with backoff (1 second, doubling to 30, with jitter) and
otherwise carries on:

- Running microVMs keep running; their runners talk to GitHub directly, so
  jobs continue and finish.
- Stop times are enforced; microVMs that exit are cleaned up as usual.
- A runner already received, with its JIT config, is still booted, and its
  metadata cleared once it's listening.
- Nothing new arrives, so the server fills no further.
- When the controller is back, the next report tells it everything that
  happened.

## Restarts and shutdown

`SIGTERM` stops every microVM, busy ones included, sends a last report (it
waits up to 5 seconds for it) and exits, like the service today. The next
start is a new run, with a higher run number, and kills anything left over.

For planned work on a server (an agent upgrade, a reboot):

```sh
sudo fc-scaleset ctl server drain fsn1-04 --wait --timeout 2h   # on the controller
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
2. Install `nftables`, `e2fsprogs`, `iproute2`, `curl` and `ca-certificates`,
   and create the `fcs-image` system user.
3. Install the `fc-scaleset` binary, `/etc/fc-scaleset/agent.yaml` with the
   controller URL, and the join token (mode 0600), which the agent deletes
   once it has joined.
4. Install and start `fc-scaleset-agent.service`.

```sh
sudo host/install.sh agent --controller https://ctl.example.com:8443 --join-token-file ./token
```

`ctl join-token create` prints this command with a fresh token, and
`host/install.sh one-server` installs an agent next to the controller without
one to copy ([Controller](02-controller.md#installing-and-upgrading)). The unit
keeps today's settings: `KillMode=mixed`, so `SIGTERM` reaches only the agent,
which stops its microVMs in order; `TimeoutStopSec=90`;
`Restart=on-failure`; and a high `LimitNOFILE`. Its `RestartPreventExitStatus`
lists the exit statuses for `identity_revoked` and `run_superseded`, which
need a person rather than a restart.

## Commands that stay

`fc-scaleset smoke` and `fc-scaleset image pull` still work on a server
without a controller. As today, they use the agent's state directory and tap
prefix by default, so stop the agent first or pass other values.
