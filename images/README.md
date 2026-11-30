# Guest images

Firecracker boots a kernel and a root file system, not a cloud image, so each
guest image is two files:

- `vmlinux`: Linux from [kernel.org](https://www.kernel.org) (the longterm
  series in [versions.env](../versions.env)), configured with Firecracker's own
  guest config for that series, its `ci.config` (keyboard controller, for
  Ctrl-Alt-Del), and [kernel/docker.config](kernel/docker.config), which adds
  what Docker and iptables-nft need in the guest. Everything is built in; there
  are no modules. The same kernel goes into every image.
- `rootfs.ext4`: Ubuntu 24.04 or 26.04, built from the Docker image
  `ubuntu:<version>` with [ubuntu/Dockerfile](ubuntu/Dockerfile) and turned
  into ext4.

## What goes in the root file system

The same software as [pipelineorbit/runner-images](https://github.com/pipelineorbit/runner-images),
with the same pinned versions ([ubuntu/versions.env](ubuntu/versions.env)) and
provision scripts adapted to a Docker build:

| Group | Contents |
|---|---|
| Base | systemd, git, git-lfs, curl, wget, jq, zip/unzip, tar, zstd, xz, rsync, openssh-client, build-essential, pkg-config, python3 (venv, pip) |
| Runner | [actions/runner](https://github.com/actions/runner) in `/home/runner/actions-runner`, with its system dependencies |
| Containers | Docker Engine with the buildx and compose plugins, from Docker's apt repository |
| Cloud CLIs | GitHub CLI, AWS CLI v2, Google Cloud CLI (core only), Azure CLI |
| Language runtimes | None. Workflows use `actions/setup-*`, which install into the tool cache, `/opt/hostedtoolcache`. |

System configuration:

- a `runner` user (UID 1001, as on GitHub-hosted runners) with passwordless
  sudo, in the `docker` group
- unattended-upgrades, the apt-daily timers, motd-news and maintenance timers
  off, and needrestart removed; rebuilding the image brings security updates
- `ImageOS` (`ubuntu24` or `ubuntu26`), `ImageVersion`, `RUNNER_TOOL_CACHE` and
  `AGENT_TOOLSDIRECTORY` in `/etc/environment`
- `/tmp` on disk, like GitHub-hosted runners
- no network configuration: the kernel sets eth0's address, gateway and
  hostname from the `ip=` argument the host passes, and `/etc/resolv.conf`
  links to `/proc/net/pnp`, where the kernel lists the DNS servers from the
  same argument. One image boots in every slot; `fc-runner` adds the hostname
  to `/etc/hosts` at boot.
- an empty `/etc/machine-id`, so every boot gets a new one
- `fc-runner.service` ([ubuntu/files/fc-runner](ubuntu/files/fc-runner)),
  which reads the microVM's metadata from Firecracker's MMDS and runs one job
  with the JIT config in it, or the smoke test, then reboots the guest, which
  ends the microVM
- warnings from the journal, and `fc-runner`'s output, on the serial console,
  which the host keeps as the microVM's console log
- `/etc/fc-image/manifest.json`: version, commit, build date, base image and
  the version of every tool

There's no swap (each microVM's memory is fixed) and no SSH server (nothing
connects to a guest).

## The artifact

Each image is one OCI artifact, `ghcr.io/pipelineorbit/firecrackerscaleset/ubuntu-<version>`,
tagged with its version (`YYYYMMDD.<run number>`) and `latest`:

| | Media type |
|---|---|
| Artifact type | `application/vnd.pipelineorbit.firecracker.image.v1` |
| `vmlinux.zst` | `application/vnd.pipelineorbit.firecracker.kernel.v1+zstd` |
| `rootfs.ext4.zst` | `application/vnd.pipelineorbit.firecracker.rootfs.ext4.v1+zstd` |
| `image.json` | `application/vnd.pipelineorbit.firecracker.image-info.v1+json` |

`image.json` is the root file system's manifest plus `kernel_version` and
`firecracker_version`. The artifact also has the standard
`org.opencontainers.image.*` annotations (source, revision, version, created,
description).

`firecracker-scaleset` pulls it with the registry credentials in the Docker
config file (`/root/.docker/config.json`, as `docker login` or `oras login`
write it), or anonymously. It checks every blob's digest, decompresses into
sparse files under `<state-dir>/images/<manifest digest>`, and only pulls again
when the tag points to a new digest. Pin a digest
(`...ubuntu-24.04@sha256:...`) to control when servers change images.

Pull one by hand with [oras](https://oras.land):

```sh
oras pull ghcr.io/pipelineorbit/firecrackerscaleset/ubuntu-24.04:latest -o ubuntu-24.04
zstd -d --rm ubuntu-24.04/*.zst
```

## Build locally

You need Docker with BuildKit, `jq` and `zstd`. On a machine that isn't x86_64
(an Apple Silicon Mac, say), the kernel cross-compiles in a native container,
and the root file system builds under emulation, which is slow.

```sh
./build.sh kernel          # output/kernel: vmlinux, config, kernel.json (10 to 20 minutes)
./build.sh rootfs 24.04    # output/ubuntu-24.04: rootfs.ext4, manifest.json
./build.sh package 24.04   # adds vmlinux and image.json, and the .zst files
# or all three at once:
./build.sh image 26.04
```

`IMAGE_VERSION` (default: today's date + `.0`) and `IMAGE_COMMIT` (default:
`git rev-parse HEAD`) are recorded in the image. `OUTPUT` puts the output
somewhere other than `output/`; an image needs about 20 GB while it's built.

Test it on a Linux machine with KVM, after `sudo host/setup.sh --no-service`:

```sh
./build.sh smoke 24.04 --state-dir /tmp/fcs --memory-mib 4096 --disk-gib 20
```

This builds `firecracker-scaleset` and runs `firecracker-scaleset smoke`: it
boots the image in a microVM with `{"smoke": true}` as its metadata, and the
guest runs [ubuntu/tests/smoke.sh](ubuntu/tests/smoke.sh) instead of a runner.
That checks the tools against the manifest, DNS and HTTPS, `docker run`, apt,
the environment, that the root file system was grown to the disk size, and
that no systemd unit failed. The console streams to your terminal.

Use a local build without pushing it with `--image output/ubuntu-24.04`, or
push it to your own registry:

```sh
oras login ghcr.io -u <user>
./build.sh push 24.04 ghcr.io/<owner>/<repo>/ubuntu-24.04 dev
```

## CI

[images.yml](../.github/workflows/images.yml) builds the kernel (cached until
`versions.env` or `images/kernel` changes), then both images in parallel on
GitHub-hosted runners, boots each with `./build.sh smoke` (these runners have
KVM), and pushes the ones that pass to GHCR. It runs on pushes to `main` that
touch the images, the host setup or the Go code, weekly for security updates
and runner releases, and by hand. Pull requests build and test without
pushing. The job summary lists the kernel, runner and Docker versions and the
pushed digest.

The first push creates the GHCR packages as private. Make them public in the
package settings, or log in on each server with a token that can read them.

## Updating versions

- Guest software: [ubuntu/versions.env](ubuntu/versions.env), kept current by
  Renovate. GitHub stops sending jobs to a runner version 63 days after a
  newer one is released, and the weekly build fails when the runner is more
  than 21 days behind
  ([ubuntu/check-runner-version.sh](ubuntu/check-runner-version.sh)).
- Firecracker: `FIRECRACKER_VERSION` in [versions.env](../versions.env), also
  Renovate. It sets both the host binaries `host/setup.sh` installs and the
  guest config the kernel starts from; rerun `host/setup.sh` on servers after
  changing it.
- Kernel: `KERNEL_VERSION` in [versions.env](../versions.env), by hand: take
  the newest release of the series from kernel.org. For a new series, also set
  `KERNEL_CONFIG` to Firecracker's guest config for it.
