# When fc-scaleset is a fit

fc-scaleset trades a per-minute bill for servers you run. That only pays off
for some workloads, on some machines. This page says what it can't run, what
it needs, and where the cost break-even sits, so you can decide before you
rent a server.

## What it can't run

- **Windows and macOS jobs.** Guests are Linux kernels running a Linux image
  that meets the [runner contract](/design/09-runner-images). A macOS job
  needs Apple hardware, which Firecracker can't provide.
- **Jobs that need KVM inside the job.** Firecracker gives a guest no
  virtualization extensions, so there is no `/dev/kvm` in a microVM.
  [Firecracker's production host setup](https://github.com/firecracker-microvm/firecracker/blob/main/docs/prod-host-setup.md)
  recommends turning nested virtualization off on the host for that reason.
  Android emulator jobs that need hardware acceleration, Vagrant, QEMU/KVM
  tests and VM-based minikube all fall here. Docker-based tools such as
  `kind` do work, because the job gets Docker inside its own guest.
- **GPU jobs.** Firecracker emulates VirtIO net, block and vsock devices and
  a serial console, and nothing else
  ([Firecracker design](https://github.com/firecracker-microvm/firecracker/blob/main/docs/design.md)).
  There is no GPU passthrough, so a job that needs one won't find a device.
- **arm64 runners.** Servers and guests are x86_64 only for now; see
  [Overview](/design/01-overview#not-in-the-first-version).
- **Public repositories, and pull requests from forks.** A fork's pull
  request would run its code on your servers. The [Security](./security) page
  says to keep runner groups to the private repositories you trust.
- **Jobs that need your private network.** Guests reach the internet through
  NAT and are blocked from the host, other guests, the controller, and
  private and link-local ranges. `network.allow` opens specific addresses,
  but it can't open the host, another guest or the controller
  ([Security](./security)).
- **Teams that need a highly available control plane.** There is one
  controller. Jobs keep running while it restarts or is unreachable, but you
  can't run a second one
  ([Overview](/design/01-overview#not-in-the-first-version) and
  [Failures](/design/07-failures)).
- **A fleet that scales itself.** Nothing creates or deletes servers; you add
  one by starting an agent on it
  ([Overview](/design/01-overview#not-in-the-first-version)).

Two more limits change a plan rather than rule it out. Guests have no proxy
settings, so a closed network needs an image with the proxy built in. And
vCPUs can be overcommitted only at the cost of slower jobs
([Storage and sizing](./operating#storage-and-sizing)).

## What it needs

- **Servers:** x86_64 Linux with systemd, KVM (`/dev/kvm`) and cgroup v2, on
  bare metal or on a host that exposes nested virtualization. No inbound
  ports ([Installing](./install)).
- **A controller:** Linux with systemd, local disk for its SQLite database,
  outbound HTTPS to GitHub and the image registries, and an address the
  agents can reach.
- **GitHub:** a repository, organization or enterprise to register scale sets
  in, and a GitHub App or a token with the right permissions.
- **Disk:** a reflink-capable file system such as XFS or btrfs makes each
  guest's root file system copy cheap. On ext4 every boot writes the image's
  data ([Storage and sizing](./operating#storage-and-sizing)).

## Where the cost break-even is

A rough rule of thumb: it's worth comparing once your GitHub-hosted Linux
x64 overage reaches about **$1,000 a month**. Here is where that number comes
from, so you can update it when prices change.

GitHub bills a Linux 2-core x64 runner at **$0.006 per minute**, rounded up
to the whole minute per job
([GitHub's runner pricing](https://docs.github.com/en/billing/reference/actions-runner-pricing),
read on 2026-12-10).

```
minutes per month = $1,000 / $0.006 per minute = 166,667 minutes
hours per month   = 166,667 / 60               = 2,778 hours
always-busy jobs  = 166,667 / (30 x 24 x 60)   = 3.9 jobs
```

So $1,000 buys about 166,700 runner-minutes, which is four 2-core jobs busy
every minute of a 30-day month:

| Jobs busy all month | Minutes | Cost |
| --- | --- | --- |
| 1 | 43,200 | $259.20 |
| 2 | 86,400 | $518.40 |
| 4 | 172,800 | $1,036.80 |

Three things keep this honest:

- **Only overage counts.** Minutes included in your plan, and free minutes
  for public repositories, come first. Compare the rule against what you pay
  above that allowance, not against the whole bill.
- **Count real job minutes.** GitHub rounds each job up to a whole minute, so
  use the minutes your jobs actually take, not wall-clock time. Bursty
  workloads reach the same number with more, shorter jobs.
- **Add what the servers cost.** Rent, power, disk and the time to run a fleet
  are yours. This page doesn't price them; the rule only says when the
  GitHub-hosted bill is large enough that the comparison is worth doing.

If your jobs are Windows, macOS, arm64 or GPU work, the break-even doesn't
apply: those workloads can't run here at all, so keep them on GitHub-hosted
runners.

## If it does fit

Start with the [Quickstart](./quickstart) for one server running a job, then
[Installing](./install) and [Operating](./operating) for a fleet.
