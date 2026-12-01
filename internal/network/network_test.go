package network

import (
	"context"
	"errors"
	"net/netip"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSlotFor(t *testing.T) {
	prefix := netip.MustParsePrefix("172.16.0.0/16")

	slot, err := SlotFor(prefix, "fcs", 0)
	require.NoError(t, err)
	assert.Equal(t, Slot{
		Index:    0,
		Tap:      "fcs0",
		HostIP:   netip.MustParseAddr("172.16.0.1"),
		GuestIP:  netip.MustParseAddr("172.16.0.2"),
		GuestMAC: "06:00:ac:10:00:02",
	}, slot)

	// Slot 64 is the first in the next /24.
	slot, err = SlotFor(prefix, "fcs", 64)
	require.NoError(t, err)
	assert.Equal(t, "fcs64", slot.Tap)
	assert.Equal(t, "172.16.1.1", slot.HostIP.String())
	assert.Equal(t, "172.16.1.2", slot.GuestIP.String())
	assert.Equal(t, "06:00:ac:10:01:02", slot.GuestMAC)

	_, err = SlotFor(prefix, "fcs", Capacity(prefix))
	assert.Error(t, err)
	_, err = SlotFor(prefix, "fcs", -1)
	assert.Error(t, err)
}

func TestCapacity(t *testing.T) {
	assert.Equal(t, 16384, Capacity(netip.MustParsePrefix("172.16.0.0/16")))
	assert.Equal(t, 1, Capacity(netip.MustParsePrefix("10.0.0.0/30")))
	assert.Equal(t, 0, Capacity(netip.MustParsePrefix("10.0.0.0/31")))
	assert.Equal(t, 0, Capacity(netip.MustParsePrefix("fd00::/64")))
}

func TestKernelIPArg(t *testing.T) {
	slot, err := SlotFor(netip.MustParsePrefix("172.16.0.0/16"), "fcs", 1)
	require.NoError(t, err)
	dns := []netip.Addr{netip.MustParseAddr("1.1.1.1"), netip.MustParseAddr("8.8.8.8"), netip.MustParseAddr("9.9.9.9")}
	assert.Equal(t,
		"ip=172.16.0.6::172.16.0.5:255.255.255.252:fc-1:eth0:off:1.1.1.1:8.8.8.8",
		slot.KernelIPArg("fc-1", dns),
	)
	assert.Equal(t, "ip=172.16.0.6::172.16.0.5:255.255.255.252:fc-1:eth0:off", slot.KernelIPArg("fc-1", nil))
}

func TestAllocator(t *testing.T) {
	a, err := NewAllocator(netip.MustParsePrefix("172.16.0.0/16"), "fcs", 2)
	require.NoError(t, err)

	first, err := a.Acquire()
	require.NoError(t, err)
	second, err := a.Acquire()
	require.NoError(t, err)
	assert.Equal(t, []int{0, 1}, []int{first.Index, second.Index})
	assert.Equal(t, 0, a.Free())

	_, err = a.Acquire()
	assert.ErrorIs(t, err, ErrNoFreeSlot)

	a.Release(first)
	assert.Equal(t, 1, a.Free())
	again, err := a.Acquire()
	require.NoError(t, err)
	assert.Equal(t, 0, again.Index)

	_, err = NewAllocator(netip.MustParsePrefix("172.16.0.0/29"), "fcs", 3)
	assert.ErrorContains(t, err, "room for 2")
	_, err = NewAllocator(netip.MustParsePrefix("172.16.0.0/16"), "Bad_Prefix", 1)
	assert.Error(t, err)
}

func TestValidateTapPrefix(t *testing.T) {
	assert.NoError(t, ValidateTapPrefix("fcs"))
	assert.NoError(t, ValidateTapPrefix("fcs-b"))
	assert.Error(t, ValidateTapPrefix(""))
	assert.Error(t, ValidateTapPrefix("toolongprefix"))
	assert.Error(t, ValidateTapPrefix("fc s"))
	assert.ErrorContains(t, ValidateTapPrefix("fcs1"), "digit")
	assert.NoError(t, ValidateTapPrefix("fc1b"))
}

type fakeRunner struct {
	calls  []string
	fail   map[string]string
	output map[string]string
}

func (f *fakeRunner) run(_ context.Context, name string, args ...string) ([]byte, error) {
	call := strings.Join(append([]string{name}, args...), " ")
	f.calls = append(f.calls, call)
	for prefix, out := range f.fail {
		if strings.HasPrefix(call, prefix) {
			return []byte(out), errors.New("exit status 1")
		}
	}
	return []byte(f.output[call]), nil
}

func TestTapsCreate(t *testing.T) {
	slot, err := SlotFor(netip.MustParsePrefix("172.16.0.0/16"), "fcs", 2)
	require.NoError(t, err)
	f := &fakeRunner{fail: map[string]string{"ip link delete": "Cannot find device \"fcs2\""}}

	require.NoError(t, Taps{Run: f.run}.Create(context.Background(), slot, 10002, 10002))
	assert.Equal(t, []string{
		"ip link delete dev fcs2",
		"ip tuntap add dev fcs2 mode tap user 10002 group 10002",
		"ip addr add 172.16.0.9/30 dev fcs2",
		"ip link set dev fcs2 up",
	}, f.calls)
}

func TestTapsCreateRemovesTapOnFailure(t *testing.T) {
	slot, err := SlotFor(netip.MustParsePrefix("172.16.0.0/16"), "fcs", 0)
	require.NoError(t, err)
	f := &fakeRunner{fail: map[string]string{"ip addr add": "RTNETLINK answers: File exists"}}

	assert.Error(t, Taps{Run: f.run}.Create(context.Background(), slot, 1, 1))
	assert.Equal(t, "ip link delete dev fcs0", f.calls[len(f.calls)-1])
}

func TestTapsDeleteFailsOnOtherErrors(t *testing.T) {
	f := &fakeRunner{fail: map[string]string{"ip link delete": "Operation not permitted"}}
	assert.Error(t, Taps{Run: f.run}.Delete(context.Background(), "fcs0"))
}

func TestTapsList(t *testing.T) {
	f := &fakeRunner{output: map[string]string{"ip -o link show": strings.Join([]string{
		"1: lo: <LOOPBACK,UP,LOWER_UP> mtu 65536 qdisc noqueue state UNKNOWN",
		"2: enp5s0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500",
		"7: fcs0: <BROADCAST,MULTICAST,UP,LOWER_UP> mtu 1500",
		"8: fcs12: <NO-CARRIER,BROADCAST,MULTICAST,UP> mtu 1500",
		"9: fcs-b0: <BROADCAST,MULTICAST> mtu 1500",
		"10: fcsx: <BROADCAST,MULTICAST> mtu 1500",
		"11: fcs3@if2: <BROADCAST,MULTICAST> mtu 1500",
	}, "\n")}}

	names, err := Taps{Run: f.run}.List(context.Background(), "fcs")
	require.NoError(t, err)
	assert.Equal(t, []string{"fcs0", "fcs12", "fcs3"}, names)
}
