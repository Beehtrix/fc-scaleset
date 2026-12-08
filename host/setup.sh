#!/usr/bin/env bash
# Prepares a server to run fc-scaleset: checks KVM, installs the
# packages it needs, firecracker and jailer (FIRECRACKER_VERSION in
# versions.env, checked against FIRECRACKER_SHA256), the host networking
# (network-up) and the systemd service.
# Tested on Ubuntu 24.04 and Debian 12, as Hetzner's installimage sets them up.
#
#   sudo host/setup.sh [--no-service] [--uplink <interface>]
#
#   --no-service   skip the systemd service and env file (for CI and smoke tests)
#   --uplink       interface for the guests' NAT (default: the default route's)
#
# Then install the fc-scaleset binary in /usr/local/bin, fill in
# /etc/fc-scaleset/env and run `systemctl enable --now fc-scaleset`.
# Running it again is safe, and updates firecracker and jailer.
set -Eeuo pipefail
shopt -s inherit_errexit

here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=../versions.env
source "$here/../versions.env"

service=1
uplink=""
while (($# > 0)); do
  case "$1" in
    --no-service) service=0 ;;
    --uplink)
      uplink=${2:?--uplink needs an interface}
      shift
      ;;
    -h | --help)
      sed -n '2,/^set -E/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "setup.sh: unknown option $1" >&2
      exit 2
      ;;
  esac
  shift
done

log() { echo "[setup $(date -u +%H:%M:%S)] $*"; }
die() {
  log "ERROR: $*" >&2
  exit 1
}

((EUID == 0)) || die "run as root"
[[ $(uname -m) == x86_64 ]] || die "only x86_64 hosts are supported, this is $(uname -m)"

log "checking KVM"
if [[ ! -e /dev/kvm ]]; then
  modprobe kvm_intel 2>/dev/null || modprobe kvm_amd 2>/dev/null || true
fi
[[ -e /dev/kvm ]] || die "/dev/kvm is missing: turn on virtualization (VT-x or AMD-V) in the firmware, or use a server with KVM"
[[ -f /sys/fs/cgroup/cgroup.controllers ]] || die "cgroup v2 is not mounted at /sys/fs/cgroup"

log "installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q --no-install-recommends \
  ca-certificates curl tar coreutils e2fsprogs iproute2 nftables

log "installing firecracker and jailer $FIRECRACKER_VERSION"
[[ ${FIRECRACKER_SHA256:-} =~ ^[0-9a-f]{64}$ ]] ||
  die "FIRECRACKER_SHA256 in versions.env must be the release tarball's SHA-256, in lowercase hex"
tag=v$FIRECRACKER_VERSION
tarball=firecracker-$tag-x86_64.tgz
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
release=https://github.com/firecracker-microvm/firecracker/releases/download/$tag
curl -fsSL --retry 5 -o "$tmp/$tarball" "$release/$tarball"
# Checked against the hash pinned in versions.env, so a release file replaced
# after the pin was reviewed doesn't get installed.
sum=$(sha256sum "$tmp/$tarball" | cut -d ' ' -f 1)
[[ $sum == "$FIRECRACKER_SHA256" ]] ||
  die "$tarball has SHA-256 $sum, but versions.env pins $FIRECRACKER_SHA256 (after a version bump, set FIRECRACKER_SHA256 to the new release's hash)"
tar -xzf "$tmp/$tarball" -C "$tmp"
install -m 0755 "$tmp/release-$tag-x86_64/firecracker-$tag-x86_64" /usr/local/bin/firecracker
install -m 0755 "$tmp/release-$tag-x86_64/jailer-$tag-x86_64" /usr/local/bin/jailer
log "$(/usr/local/bin/firecracker --version | head -n 1)"

log "turning on IPv4 forwarding"
cat >/etc/sysctl.d/90-fc-scaleset.conf <<EOF
# From fc-scaleset's host/setup.sh: microVMs reach the internet through NAT.
net.ipv4.ip_forward = 1
EOF
sysctl -q -p /etc/sysctl.d/90-fc-scaleset.conf

log "installing network-up"
install -d -m 0755 /etc/fc-scaleset /usr/local/libexec/fc-scaleset
install -m 0755 "$here/network-up" /usr/local/libexec/fc-scaleset/network-up
if [[ ! -f /etc/fc-scaleset/network.env || -n $uplink ]]; then
  cat >/etc/fc-scaleset/network.env <<EOF
# Read by /usr/local/libexec/fc-scaleset/network-up. See host/network-up.
UPLINK=$uplink
TAP_MATCH="fcs*"
GUEST_RANGE=172.16.0.0/12
EOF
fi

if ((service)); then
  log "installing fc-scaleset.service"
  install -m 0644 "$here/fc-scaleset.service" /etc/systemd/system/fc-scaleset.service
  if [[ ! -f /etc/fc-scaleset/env ]]; then
    install -m 0600 "$here/fc-scaleset.env.example" /etc/fc-scaleset/env
    log "edit /etc/fc-scaleset/env before starting the service"
  fi
  systemctl daemon-reload
fi
# Now, not only when the service starts: smoke tests and runs by hand need
# NAT and the guest isolation rules too.
/usr/local/libexec/fc-scaleset/network-up

state=/var/lib/fc-scaleset
install -d -m 0755 "$state"
fstype=$(findmnt -n -o FSTYPE --target "$state")
if [[ $fstype != xfs && $fstype != btrfs ]]; then
  log "note: $state is on $fstype, so every microVM gets a full copy of the root file"
  log "      system's data (seconds each, longer in parallel). On XFS or btrfs the copy is instant; see"
  log "      'Scratch storage' in host/README.md."
fi
if [[ ! -x /usr/local/bin/fc-scaleset ]]; then
  log "next: install the fc-scaleset binary in /usr/local/bin"
fi
log "done"
