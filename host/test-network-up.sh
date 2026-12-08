#!/usr/bin/env bash
# Tests network-up's guest isolation without touching this machine's own
# network: the host, the internet and three guests are network namespaces,
# and the guests' veth devices are named like fc-scaleset's tap devices.
# network-up runs with the default settings, whatever this machine's
# /etc/fc-scaleset/network.env says. Needs root, nftables, iproute2, ping,
# sysctl and unshare.
#
#   sudo host/test-network-up.sh [network-up]
set -Eeuo pipefail
shopt -s inherit_errexit

here=$(cd "$(dirname "$0")" && pwd)
network_up=$(realpath "${1:-$here/network-up}")
((EUID == 0)) || {
  echo "test-network-up.sh: run as root" >&2
  exit 1
}
for tool in nft ip ping sysctl unshare; do
  command -v "$tool" >/dev/null || {
    echo "test-network-up.sh: $tool is missing (packages: nftables, iproute2, iputils-ping, procps, util-linux)" >&2
    exit 1
  }
done

prefix=fcs-test-$$
host=$prefix-host
net=$prefix-net
namespaces=()
cleanup() {
  local name
  for name in ${namespaces[@]+"${namespaces[@]}"}; do
    ip netns del "$name" 2>/dev/null || true
  done
}
trap cleanup EXIT

add_netns() {
  ip netns add "$1"
  namespaces+=("$1")
  ip -n "$1" link set lo up
}
add_netns "$host"
add_netns "$net"
# As systemd sets it, loose: forged packets get past the kernel's own check,
# so only network-up's rules can stop them.
ip netns exec "$host" sysctl -q -w net.ipv4.conf.all.rp_filter=2

# The internet: 198.51.100.2 answers pings, and each kind of forged packet
# below goes to an address of its own there, so it can be counted.
ip -n "$host" link add up0 type veth peer name eth0 netns "$net"
ip -n "$host" addr add 198.51.100.1/24 dev up0
ip -n "$host" link set up0 up
ip -n "$host" route add default via 198.51.100.2
for address in 198.51.100.2/24 198.51.100.10/32 198.51.100.11/32 198.51.100.12/32 198.51.100.13/32; do
  ip -n "$net" addr add "$address" dev eth0
done
ip -n "$net" link set eth0 up
# Like the internet, take packets from any source address: reverse path
# filtering here would drop forged ones before they're counted.
ip netns exec "$net" sysctl -q -w net.ipv4.conf.all.rp_filter=0 net.ipv4.conf.eth0.rp_filter=0

# guest <name> <tap> <host address> <guest address>, as fc-scaleset sets up
# a slot: the host end of the tap gets the first address of the /30.
guest() {
  add_netns "$prefix-$1"
  ip -n "$host" link add "$2" type veth peer name eth0 netns "$prefix-$1"
  ip -n "$host" addr add "$3/30" dev "$2"
  ip -n "$host" link set "$2" up
  ip -n "$prefix-$1" addr add "$4/30" dev eth0
  ip -n "$prefix-$1" link set eth0 up
  ip -n "$prefix-$1" route add default via "$3"
}
guest g0 fcs0 172.16.0.1 172.16.0.2
guest g1 fcs1 172.16.0.5 172.16.0.6
# On a subnet outside GUEST_RANGE (172.16.0.0/12), like a --subnet that the
# setting doesn't cover.
guest g2 fcs2 10.99.0.1 10.99.0.2
# The sources g0 forges: a public address, g1's, and an unused one in the
# guest range.
for address in 203.0.113.7 172.16.0.6 172.16.9.9; do
  ip -n "$prefix-g0" addr add "$address/32" dev eth0
done

# In the host namespace, and in a mount namespace of its own where an empty
# directory hides this machine's network.env, if it has one.
run_network_up() {
  # shellcheck disable=SC2016 # expanded by sh -c
  ip netns exec "$host" unshare --mount sh -c \
    'if [ -d /etc/fc-scaleset ]; then mount -t tmpfs tmpfs /etc/fc-scaleset; fi && exec "$0"' "$network_up"
}
run_network_up
# Twice, as at every service start.
run_network_up >/dev/null

ip netns exec "$net" nft -f - <<'EOF'
table inet witness {
  counter forged_public {}
  counter forged_guest {}
  counter forged_unused {}
  counter outside_range {}
  counter not_nated {}
  chain input {
    type filter hook input priority filter; policy accept;
    icmp type != echo-request accept
    ip daddr 198.51.100.10 counter name forged_public
    ip daddr 198.51.100.11 counter name forged_guest
    ip daddr 198.51.100.12 counter name forged_unused
    ip daddr 198.51.100.13 counter name outside_range
    ip saddr != 198.51.100.1 counter name not_nated
  }
}
EOF

ping_from() { # guest, then ping's arguments
  local name=$1
  shift
  ip netns exec "$prefix-$name" ping -n -q -c 2 -i 0.2 -W 1 "$@" >/dev/null 2>&1
}
arrived() {
  ip netns exec "$net" nft list counter inet witness "$1" | awk '$1 == "packets" { print $2 }'
}

failures=0
check() { # description expected actual
  if [[ $2 == "$3" ]]; then
    echo "ok    $1"
  else
    echo "FAIL  $1: expected $2, got $3"
    failures=$((failures + 1))
  fi
}

if ping_from g0 198.51.100.2; then g0=yes; else g0=no; fi
if ping_from g1 198.51.100.2; then g1=yes; else g1=no; fi
check "g0 reaches the internet" yes "$g0"
check "g1 reaches the internet" yes "$g1"
ping_from g0 -I 203.0.113.7 198.51.100.10 || true
ping_from g0 -I 172.16.0.6 198.51.100.11 || true
ping_from g0 -I 172.16.9.9 198.51.100.12 || true
ping_from g2 198.51.100.13 || true
check "packets from g0 with a public source address that arrived" 0 "$(arrived forged_public)"
check "packets from g0 with g1's address that arrived" 0 "$(arrived forged_guest)"
check "packets from g0 with an unused guest range address that arrived" 0 "$(arrived forged_unused)"
check "packets from a guest outside GUEST_RANGE that arrived" 0 "$(arrived outside_range)"
check "packets that arrived without NAT" 0 "$(arrived not_nated)"

if ((failures > 0)); then
  echo "$failures of 7 checks failed"
  exit 1
fi
echo "all 7 checks passed"
