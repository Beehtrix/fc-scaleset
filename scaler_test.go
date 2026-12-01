package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/actions/scaleset"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeVM struct {
	name     string
	jit      string
	launcher *fakeLauncher
	done     chan struct{}
	once     sync.Once

	mu       sync.Mutex
	metadata []any
	stopped  bool
	killed   bool
}

func (v *fakeVM) Done() <-chan struct{} { return v.done }
func (v *fakeVM) LogPath() string       { return "/var/lib/test/logs/" + v.name + ".log" }

func (v *fakeVM) SetMetadata(_ context.Context, contents any) error {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.metadata = append(v.metadata, contents)
	return nil
}

func (v *fakeVM) Stop(context.Context, time.Duration) {
	v.mu.Lock()
	v.stopped = true
	v.mu.Unlock()
	v.exit()
}

func (v *fakeVM) Kill() {
	v.mu.Lock()
	v.killed = true
	v.mu.Unlock()
	v.exit()
}

// exit ends the microVM; like the real launcher, its slot is free before Done closes.
func (v *fakeVM) exit() {
	v.once.Do(func() {
		v.launcher.mu.Lock()
		v.launcher.free++
		v.launcher.mu.Unlock()
		close(v.done)
	})
}

func (v *fakeVM) state() (stopped, killed bool, metadata []any) {
	v.mu.Lock()
	defer v.mu.Unlock()
	return v.stopped, v.killed, append([]any(nil), v.metadata...)
}

type fakeLauncher struct {
	mu   sync.Mutex
	free int
	fail error
	vms  []*fakeVM
}

func (l *fakeLauncher) Launch(_ context.Context, name, jitConfig string) (VM, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.fail != nil {
		return nil, l.fail
	}
	if l.free <= 0 {
		return nil, errors.New("no free slot")
	}
	l.free--
	vm := &fakeVM{name: name, jit: jitConfig, launcher: l, done: make(chan struct{})}
	l.vms = append(l.vms, vm)
	return vm, nil
}

func (l *fakeLauncher) Free() int {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.free
}

func (l *fakeLauncher) launched() []*fakeVM {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]*fakeVM(nil), l.vms...)
}

type fakeRegistry struct {
	mu        sync.Mutex
	nextID    int
	ids       map[string]int64
	removed   []int64
	removeErr map[int64]error
}

func (r *fakeRegistry) GenerateJitRunnerConfig(_ context.Context, setting *scaleset.RunnerScaleSetJitRunnerSetting, _ int) (*scaleset.RunnerScaleSetJitRunnerConfig, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.nextID++
	if r.ids == nil {
		r.ids = map[string]int64{}
	}
	r.ids[setting.Name] = int64(r.nextID)
	return &scaleset.RunnerScaleSetJitRunnerConfig{
		Runner:           &scaleset.RunnerReference{ID: r.nextID, Name: setting.Name},
		EncodedJITConfig: "jit-" + setting.Name,
	}, nil
}

func (r *fakeRegistry) RemoveRunner(_ context.Context, id int64) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.removed = append(r.removed, id)
	return r.removeErr[id]
}

func (r *fakeRegistry) removedIDs() []int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	ids := append([]int64(nil), r.removed...)
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

func (r *fakeRegistry) id(name string) int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.ids[name]
}

type fakeJobs struct {
	acquired [][]int64
}

func (f *fakeJobs) AcquireJobs(_ context.Context, ids []int64) ([]int64, error) {
	f.acquired = append(f.acquired, ids)
	return ids, nil
}

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

type scalerTest struct {
	scaler   *Scaler
	launcher *fakeLauncher
	registry *fakeRegistry
	jobs     *fakeJobs
	clock    *fakeClock
	journal  string
}

func newScalerTest(t *testing.T, minRunners, maxRunners, free int) *scalerTest {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	st := &scalerTest{
		launcher: &fakeLauncher{free: free},
		registry: &fakeRegistry{},
		jobs:     &fakeJobs{},
		clock:    &fakeClock{now: time.Date(2026, 11, 30, 12, 0, 0, 0, time.UTC)},
		journal:  t.TempDir(),
	}
	st.scaler = &Scaler{
		logger:     slog.New(slog.DiscardHandler),
		registry:   st.registry,
		jobs:       st.jobs,
		launcher:   st.launcher,
		journal:    &runnerJournal{dir: st.journal, logger: slog.New(slog.DiscardHandler)},
		scaleSetID: 7,
		minRunners: minRunners,
		maxRunners: maxRunners,
		now:        st.clock.Now,
		ctx:        ctx,
		cancel:     cancel,
		runners:    make(map[string]*runner),
	}
	t.Cleanup(func() {
		cancel()
		st.scaler.watches.Wait()
	})
	return st
}

func statistics(assigned int) *scaleset.RunnerScaleSetMessage {
	return &scaleset.RunnerScaleSetMessage{Statistics: &scaleset.RunnerScaleSetStatistic{TotalAssignedJobs: assigned}}
}

func (st *scalerTest) journalNames(t *testing.T) []string {
	t.Helper()
	entries, err := st.scaler.journal.entries()
	require.NoError(t, err)
	var names []string
	for _, e := range entries {
		names = append(names, e.Name)
	}
	sort.Strings(names)
	return names
}

func TestScaleStartsMinPlusAssigned(t *testing.T) {
	st := newScalerTest(t, 1, 5, 5)

	require.NoError(t, st.scaler.Scale(context.Background(), statistics(2)))

	vms := st.launcher.launched()
	require.Len(t, vms, 3)
	var names []string
	for _, vm := range vms {
		assert.Regexp(t, `^fc-[0-9a-f]{8}$`, vm.name)
		assert.Equal(t, "jit-"+vm.name, vm.jit)
		names = append(names, vm.name)
	}
	sort.Strings(names)
	assert.Equal(t, names, st.journalNames(t), "every registered runner is recorded")
	assert.Equal(t, 3, st.scaler.countActive())
}

func TestScaleIsCappedByMaxRunners(t *testing.T) {
	st := newScalerTest(t, 2, 3, 10)
	require.NoError(t, st.scaler.Scale(context.Background(), statistics(5)))
	assert.Len(t, st.launcher.launched(), 3)
}

func TestScaleWaitsForStatistics(t *testing.T) {
	st := newScalerTest(t, 1, 5, 5)
	require.NoError(t, st.scaler.Scale(context.Background(), nil))
	assert.Empty(t, st.launcher.launched())
}

func TestScaleIsLimitedByFreeSlots(t *testing.T) {
	st := newScalerTest(t, 0, 5, 1)
	require.NoError(t, st.scaler.Scale(context.Background(), statistics(3)))
	assert.Len(t, st.launcher.launched(), 1)
}

func TestScaleAcquiresAvailableJobs(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	msg := statistics(0)
	msg.JobAvailableMessages = []*scaleset.JobAvailable{
		{JobMessageBase: scaleset.JobMessageBase{RunnerRequestID: 11}},
		{JobMessageBase: scaleset.JobMessageBase{RunnerRequestID: 12}},
	}
	require.NoError(t, st.scaler.Scale(context.Background(), msg))
	assert.Equal(t, [][]int64{{11, 12}}, st.jobs.acquired)
}

func TestJobLifecycle(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	ctx := context.Background()
	require.NoError(t, st.scaler.Scale(ctx, statistics(1)))
	vm := st.launcher.launched()[0]

	started := statistics(1)
	started.JobStartedMessages = []*scaleset.JobStarted{{RunnerName: vm.name, JobMessageBase: scaleset.JobMessageBase{JobID: "job-1"}}}
	require.NoError(t, st.scaler.Scale(ctx, started))
	_, _, metadata := vm.state()
	assert.Equal(t, []any{struct{}{}}, metadata, "the JIT config is cleared once the job starts")

	completed := statistics(0)
	completed.JobCompletedMessages = []*scaleset.JobCompleted{{RunnerName: vm.name, Result: "succeeded", JobMessageBase: scaleset.JobMessageBase{JobID: "job-1"}}}
	require.NoError(t, st.scaler.Scale(ctx, completed))
	assert.Equal(t, 0, st.scaler.countActive())

	// The guest reboots after the job, which ends the microVM.
	vm.exit()
	require.Eventually(t, func() bool { return st.scaler.lookup(vm.name) == nil }, time.Second, 5*time.Millisecond)
	require.Eventually(t, func() bool { return len(st.journalNames(t)) == 0 }, time.Second, 5*time.Millisecond)
	assert.Empty(t, st.registry.removedIDs(), "GitHub already removed the ephemeral runner")
	assert.Len(t, st.launcher.launched(), 1)
}

func TestMicroVMExitBeforeJobIsReplacedOnNextMessage(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	ctx := context.Background()
	require.NoError(t, st.scaler.Scale(ctx, statistics(1)))
	first := st.launcher.launched()[0]

	first.exit()

	require.Eventually(t, func() bool {
		st.scaler.scaleMu.Lock()
		defer st.scaler.scaleMu.Unlock()
		return st.scaler.launchFailures == 1
	}, time.Second, 5*time.Millisecond)
	require.Eventually(t, func() bool { return len(st.journalNames(t)) == 0 }, time.Second, 5*time.Millisecond)
	assert.Equal(t, []int64{st.registry.id(first.name)}, st.registry.removedIDs())
	assert.Len(t, st.launcher.launched(), 1, "not relaunched in a tight loop")

	require.NoError(t, st.scaler.Scale(ctx, nil))
	require.Len(t, st.launcher.launched(), 2)
	assert.Equal(t, []string{st.launcher.launched()[1].name}, st.journalNames(t))
}

func TestRunnersEndingBeforeTheirJobStopTheScaler(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	ctx := context.Background()
	require.NoError(t, st.scaler.Scale(ctx, statistics(1)))

	var err error
	for i := range maxLaunchFailures {
		st.launcher.launched()[i].exit()
		require.Eventually(t, func() bool {
			st.scaler.scaleMu.Lock()
			defer st.scaler.scaleMu.Unlock()
			return st.scaler.launchFailures == i+1
		}, time.Second, 5*time.Millisecond)
		err = st.scaler.Scale(ctx, nil)
	}
	require.ErrorContains(t, err, "3 runners in a row failed to start or ended before taking a job")
	assert.Len(t, st.launcher.launched(), maxLaunchFailures)
}

func TestShortJobsAreNotLaunchFailures(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	ctx := context.Background()
	require.NoError(t, st.scaler.Scale(ctx, statistics(1)))

	for i := range maxLaunchFailures {
		vm := st.launcher.launched()[i]
		// The job finishes and the guest reboots before JobStarted arrives.
		vm.exit()
		require.Eventually(t, func() bool {
			st.scaler.scaleMu.Lock()
			defer st.scaler.scaleMu.Unlock()
			_, ok := st.scaler.earlyExits[vm.name]
			return ok
		}, time.Second, 5*time.Millisecond)

		late := statistics(1)
		late.JobStartedMessages = []*scaleset.JobStarted{{RunnerName: vm.name}}
		late.JobCompletedMessages = []*scaleset.JobCompleted{{RunnerName: vm.name, Result: "succeeded"}}
		require.NoError(t, st.scaler.Scale(ctx, late))
		assert.Equal(t, 0, st.scaler.launchFailures)
	}
	assert.Len(t, st.launcher.launched(), maxLaunchFailures+1)
}

func TestJournalFailureAbortsLaunch(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	blocker := filepath.Join(t.TempDir(), "file")
	require.NoError(t, os.WriteFile(blocker, nil, 0o600))
	st.scaler.journal.dir = filepath.Join(blocker, "runners")

	require.NoError(t, st.scaler.Scale(context.Background(), statistics(1)))

	assert.Empty(t, st.launcher.launched(), "no microVM without a record")
	assert.Equal(t, []int64{1}, st.registry.removedIDs(), "the registration is removed")
	assert.Equal(t, 1, st.scaler.launchFailures)
}

func TestJobStartResetsFailures(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	ctx := context.Background()
	require.NoError(t, st.scaler.Scale(ctx, statistics(1)))
	st.scaler.launchFailures = maxLaunchFailures - 1

	started := statistics(1)
	started.JobStartedMessages = []*scaleset.JobStarted{{RunnerName: st.launcher.launched()[0].name}}
	require.NoError(t, st.scaler.Scale(ctx, started))
	assert.Equal(t, 0, st.scaler.launchFailures)
}

func TestSlotFreedByExitStartsWaitingRunner(t *testing.T) {
	st := newScalerTest(t, 0, 5, 1)
	ctx := context.Background()
	require.NoError(t, st.scaler.Scale(ctx, statistics(2)))
	vm := st.launcher.launched()[0]

	done := statistics(1)
	done.JobCompletedMessages = []*scaleset.JobCompleted{{RunnerName: vm.name}}
	require.NoError(t, st.scaler.Scale(ctx, done))
	assert.Len(t, st.launcher.launched(), 1, "no slot until the finished microVM exits")

	vm.exit()
	require.Eventually(t, func() bool { return len(st.launcher.launched()) == 2 }, time.Second, 5*time.Millisecond)
}

func TestLaunchFailures(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	st.launcher.fail = errors.New("cp: No space left on device")
	ctx := context.Background()

	require.NoError(t, st.scaler.Scale(ctx, statistics(2)))
	err := st.scaler.Scale(ctx, nil)
	require.ErrorContains(t, err, "3 runners in a row failed to start")

	assert.Equal(t, []int64{1, 2, 3, 4}, st.registry.removedIDs(), "registrations of runners that never started are removed")
	assert.Empty(t, st.journalNames(t))
}

func TestRemoveSurplusIdleRunners(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	st.scaler.idleTimeout = 5 * time.Minute
	ctx := context.Background()
	require.NoError(t, st.scaler.Scale(ctx, statistics(2)))
	vms := st.launcher.launched()
	st.registry.removeErr = map[int64]error{st.registry.id(vms[1].name): scaleset.JobStillRunningError}

	st.clock.Advance(time.Minute)
	require.NoError(t, st.scaler.Scale(ctx, statistics(0)))
	assert.Empty(t, st.registry.removedIDs(), "idle for less than idle-timeout")

	st.clock.Advance(5 * time.Minute)
	require.NoError(t, st.scaler.Scale(ctx, nil))

	require.Eventually(t, func() bool { stopped, _, _ := vms[0].state(); return stopped }, time.Second, 5*time.Millisecond)
	stopped, _, _ := vms[1].state()
	assert.False(t, stopped, "GitHub refused to remove it, so it stays")
	require.Eventually(t, func() bool { return st.scaler.lookup(vms[0].name) == nil }, time.Second, 5*time.Millisecond)
	assert.NotNil(t, st.scaler.lookup(vms[1].name))
}

func TestMaxRunnerLifetime(t *testing.T) {
	st := newScalerTest(t, 0, 5, 5)
	st.scaler.maxLifetime = 20 * time.Millisecond
	require.NoError(t, st.scaler.Scale(context.Background(), statistics(1)))
	vm := st.launcher.launched()[0]

	require.Eventually(t, func() bool { stopped, _, _ := vm.state(); return stopped }, time.Second, 5*time.Millisecond)
	require.Eventually(t, func() bool {
		ids := st.registry.removedIDs()
		return len(ids) > 0 && ids[0] == st.registry.id(vm.name)
	}, time.Second, 5*time.Millisecond)
}

func TestShutdown(t *testing.T) {
	st := newScalerTest(t, 2, 5, 5)
	require.NoError(t, st.scaler.Scale(context.Background(), statistics(0)))
	vms := st.launcher.launched()
	require.Len(t, vms, 2)

	st.scaler.shutdown(context.Background())

	for _, vm := range vms {
		_, killed, _ := vm.state()
		assert.True(t, killed)
	}
	assert.ElementsMatch(t, []int64{st.registry.id(vms[0].name), st.registry.id(vms[1].name)}, st.registry.removedIDs())
	assert.Empty(t, st.journalNames(t))
}

func TestRemoveRecordedRunners(t *testing.T) {
	dir := t.TempDir()
	journal := &runnerJournal{dir: dir, logger: slog.New(slog.DiscardHandler)}
	require.NoError(t, journal.add("fc-gone", 1))
	require.NoError(t, journal.add("fc-stale", 2))
	require.NoError(t, journal.add("fc-error", 3))
	require.NoError(t, os.WriteFile(filepath.Join(dir, "junk.json"), []byte("{"), 0o600))
	registry := &fakeRegistry{removeErr: map[int64]error{
		1: fmt.Errorf("wrapped: %w", scaleset.RunnerNotFoundError),
		3: errors.New("service unavailable"),
	}}

	removeRecordedRunners(context.Background(), slog.New(slog.DiscardHandler), registry, journal)

	assert.Equal(t, []int64{1, 2, 3}, registry.removedIDs())
	entries, err := journal.entries()
	require.NoError(t, err)
	require.Len(t, entries, 1)
	assert.Equal(t, journalEntry{Name: "fc-error", ID: 3}, entries[0], "kept for the next start")
}
