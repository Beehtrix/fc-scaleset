# Server setup

`firecracker-scaleset` needs an x86_64 Linux server with KVM. This is how to
set one up, with notes for a Hetzner dedicated server; any bare-metal server
(or a VM with nested virtualization) works the same way.

## Hetzner dedicated server

1. Order a server with an AMD or Intel CPU: KVM is available on Hetzner's
   dedicated servers. Size it for your runners (see [Sizing](#sizing)).
2. From the rescue system, install **Ubuntu 24.04** (or Debian 12) with
   `installimage`. The default software RAID 1 over both NVMe drives is fine
   for the OS; see [Scratch storage](#scratch-storage) for the microVMs'
   disks.
3. Log in, clone this repository and run the setup as root:

   ```sh
   git clone https://github.com/pipelineorbit/firecrackerscaleset
   cd firecrackerscaleset
   sudo host/setup.sh
   ```

4. Build and install the binary (with Go 1.27.3 or newer, on the server or
   elsewhere with `GOOS=linux GOARCH=amd64`):

   ```sh
   go build -o firecracker-scaleset . && sudo install -m 0755 firecracker-scaleset /usr/local/bin/
   ```

5. Optionally boot the image once: `sudo firecracker-scaleset smoke`.
6. Put the GitHub App key in `/etc/firecracker-scaleset/app.pem` (mode 0600),
   fill in `/etc/firecracker-scaleset/env`, and start the service:

   ```sh
   sudo systemctl enable --now firecracker-scaleset
   journalctl -u firecracker-scaleset -f
   ```

Nothing needs to be reachable from the internet. If you use the
[Hetzner Robot firewall](https://docs.hetzner.com/robot/dedicated-server/firewall/),
which is stateless, allow SSH from your own addresses and keep a rule that
lets replies to outgoing connections in: the server, and the microVMs behind
its NAT, only make outgoing connections.

## What setup.sh does

[setup.sh](setup.sh) is safe to run again; rerun it after changing
`FIRECRACKER_VERSION` in [versions.env](../versions.env).

- Checks the CPU architecture, `/dev/kvm` (loading `kvm_intel` or `kvm_amd`
  if needed) and cgroup v2.
- Installs `nftables`, `e2fsprogs`, `iproute2` and `curl`.
- Installs `firecracker` and `jailer` from the pinned
  [Firecracker release](https://github.com/firecracker-microvm/firecracker/releases),
  after checking the release's SHA-256, into `/usr/local/bin`.
- Turns on IPv4 forwarding (`/etc/sysctl.d/90-firecracker-scaleset.conf`).
- Installs [network-up](network-up) and `/etc/firecracker-scaleset/network.env`.
- Installs [firecracker-scaleset.service](firecracker-scaleset.service) and,
  the first time, `/etc/firecracker-scaleset/env` from
  [the example](firecracker-scaleset.env.example), unless you pass
  `--no-service` (for CI and smoke tests).
- Applies the network rules right away; the service applies them again at
  every start, so they survive reboots.

## Networking

Each microVM has a tap device (`fcs0`, `fcs1`, ...) and a /30 of `--subnet`:
the host side gets the first address, the guest the second. The kernel
configures the guest from its `ip=` argument, so there's no DHCP.

Hetzner, like most dedicated server providers, drops traffic from MAC
addresses it didn't assign, so microVMs can't be bridged onto the uplink.
Instead [network-up](network-up), which the service runs before every start,
masquerades guest traffic out of the uplink, so the network only sees the
server's own MAC and IP. It also:

- drops everything from guests to the host itself (Firecracker answers their
  metadata requests before those reach the tap device)
- drops guest traffic to other guests, private ranges (RFC 1918, CGNAT),
  link-local and multicast addresses, and the other interfaces
- drops outgoing mail (TCP port 25), which providers watch for abuse
- adds exceptions to Docker's `DOCKER-USER` chain if Docker runs on the host,
  because Docker's `FORWARD` policy would otherwise drop guest traffic

The rules are in their own nftables table, `inet firecracker_scaleset`, and
don't touch other tables. Settings are in
`/etc/firecracker-scaleset/network.env`: `UPLINK` (detected from the default
route when empty), `TAP_MATCH` (`fcs*`) and `GUEST_RANGE` (`172.16.0.0/12`,
which contains every `--subnet` you use). Guests have IPv4 only.

Guests resolve names with the servers in `--dns` (default `1.1.1.1` and
`8.8.8.8`). Hetzner's own resolvers, `185.12.64.1` and `185.12.64.2`, are
closer: `--dns 185.12.64.1,185.12.64.2`.

## Scratch storage

Each microVM gets its own copy of the prepared root file system in
`/var/lib/firecracker-scaleset/jail`. On XFS (with reflinks, the default for
new XFS file systems) or btrfs, the copy is instant and shares blocks until
the guest writes. On ext4, `cp --sparse=always` copies the image's data, about
3.5 GB, and parallel copies compete for the disk.

Measured on an Azure `Standard_D8ds_v5` with nested virtualization, from
scaling decision to microVMs booting:

| State directory | 1 microVM | 3 to 4 microVMs at once |
|---|---|---|
| ext4 (local temp disk) | about 6 s | 23 to 37 s |
| XFS (loop file on the OS disk) | under 1 s | 1 to 2 s |

With XFS, jobs were running 12 seconds after the workflow was queued.

Data in the state directory is disposable, so a dedicated XFS volume is a
good fit. For example, with the second drive left out of the RAID in
`installimage`:

```sh
sudo systemctl stop firecracker-scaleset
sudo mkfs.xfs -f /dev/nvme1n1
echo '/dev/nvme1n1 /var/lib/firecracker-scaleset xfs defaults,noatime 0 0' | sudo tee -a /etc/fstab
sudo mount /var/lib/firecracker-scaleset
sudo systemctl start firecracker-scaleset   # pulls the image again
```

## Sizing

Firecracker uses a few MiB per microVM. Guest memory is only taken from the
host as the guest touches it, but a busy guest's page cache soon touches all
of it, so plan for `--max-runners` × `--memory-mib` and leave 2 to 4 GiB for
the host. vCPUs can be overcommitted, at the cost of slower jobs when all
runners are busy. Disks are sparse: plan for what jobs actually write, plus
the image (about 5 GB) and its prepared copy.

For example, a server with 16 cores, 128 GB of RAM and 2 × 1 TB NVMe runs
`--max-runners 7 --vcpus 4 --memory-mib 16384 --disk-gib 75` with room to
spare.

## More than one scale set per server

Run one service per scale set, each with its own `--state-dir`,
`--tap-prefix` (starting with `fcs` and not ending in a digit, such as
`fcsb`) and `--subnet` (inside
`172.16.0.0/12`, such as `172.17.0.0/16`), for example as copies of the unit
with other env files. The process takes a lock on its state directory and tap
prefix, so two instances can't use the same ones. Share `--jail-uid-base`
ranges carefully: two microVMs with the same UID weaken their isolation, so
give the second instance, for example, `--jail-uid-base 20000`.

## Troubleshooting

- `journalctl -u firecracker-scaleset`: scaling decisions, job events, and a
  warning with the console log's path for every microVM that ended before it
  ran a job.
- `/var/lib/firecracker-scaleset/logs/<runner>.log`: the guest's serial
  console (kernel, systemd warnings, `fc-runner`) and Firecracker's messages,
  up to 32 MiB per microVM. Logs older than 7 days are removed hourly.
- `sudo firecracker-scaleset smoke` (with the service stopped): boots the
  image and runs its smoke test, with the console in your terminal.
- `sudo nft list table inet firecracker_scaleset`: the guest network rules.
