package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"time"

	"github.com/actions/scaleset"
	"github.com/actions/scaleset/listener"
	"github.com/google/uuid"
)

// maxLaunchFailures is how many runners in a row may fail to start, or end
// before they take a job, before Scale returns an error and the application
// stops, so a broken host or image doesn't keep registering runners that never
// run anything. A runner that starts a job resets the count.
const maxLaunchFailures = 3

// completionGrace is how long a microVM may keep running after its job
// completed. The guest normally reboots, which ends it, within seconds.
const completionGrace = 30 * time.Second

// stopGrace is how long Stop waits for a guest to reboot before killing it.
const stopGrace = 10 * time.Second

// earlyExitMemory is how long the scaler remembers a runner whose microVM
// ended before its JobStarted message arrived. A short job can finish, and its
// guest reboot, before that message is delivered.
const earlyExitMemory = 10 * time.Minute

// VM is a running microVM, as the scaler sees it.
type VM interface {
	Done() <-chan struct{}
	// SetMetadata replaces the microVM's MMDS content.
	SetMetadata(ctx context.Context, contents any) error
	Stop(ctx context.Context, grace time.Duration)
	Kill()
	// LogPath is the microVM's console log.
	LogPath() string
}

// Launcher boots a microVM for a runner.
type Launcher interface {
	Launch(ctx context.Context, name, jitConfig string) (VM, error)
	// Free is how many more microVMs can be started now.
	Free() int
}

// runnerRegistry is the part of *scaleset.Client the scaler uses.
type runnerRegistry interface {
	GenerateJitRunnerConfig(ctx context.Context, setting *scaleset.RunnerScaleSetJitRunnerSetting, scaleSetID int) (*scaleset.RunnerScaleSetJitRunnerConfig, error)
	RemoveRunner(ctx context.Context, runnerID int64) error
}

// jobAcquirer is the part of the message session client the scaler uses.
type jobAcquirer interface {
	AcquireJobs(ctx context.Context, requestIDs []int64) ([]int64, error)
}

type runnerPhase int

const (
	phaseIdle runnerPhase = iota
	phaseBusy
	// phaseDone: the job completed or the runner was removed, and the microVM
	// is on its way out. It still holds a slot until it exits.
	phaseDone
)

type runner struct {
	name       string
	id         int64
	vm         VM
	phase      runnerPhase
	launchedAt time.Time
	// deregistered means the runner is gone from GitHub: its job completed,
	// so GitHub removed the ephemeral runner, or the scaler removed it.
	deregistered bool
}

type Scaler struct {
	logger      *slog.Logger
	registry    runnerRegistry
	jobs        jobAcquirer
	launcher    Launcher
	journal     *runnerJournal
	scaleSetID  int
	minRunners  int
	maxRunners  int
	maxLifetime time.Duration
	idleTimeout time.Duration
	now         func() time.Time

	// ctx is canceled by shutdown. microVM watchers use it to reconcile after
	// a microVM exits, outside of Scale.
	ctx    context.Context
	cancel context.CancelFunc

	// scaleMu serializes Scale with reconciles started by microVM exits.
	scaleMu        sync.Mutex
	assignedJobs   int
	haveStatistics bool
	launchFailures int
	// earlyExits: runners whose microVM ended while they were still idle, and
	// when. A late job message for one of them shows its job did run.
	earlyExits map[string]time.Time

	mu      sync.Mutex
	runners map[string]*runner
	watches sync.WaitGroup
}

var _ listener.Scaler = (*Scaler)(nil)

func (s *Scaler) Scale(ctx context.Context, msg *scaleset.RunnerScaleSetMessage) error {
	s.logMessage(ctx, msg)
	s.scaleMu.Lock()
	defer s.scaleMu.Unlock()

	if msg != nil {
		// Acquire first so jobs are assigned as early as possible. If a later
		// step fails, the message is redelivered and acquiring an already
		// acquired job is a no-op.
		if len(msg.JobAvailableMessages) > 0 {
			requestIDs := make([]int64, 0, len(msg.JobAvailableMessages))
			for _, job := range msg.JobAvailableMessages {
				requestIDs = append(requestIDs, job.RunnerRequestID)
			}
			acquiredIDs, err := s.jobs.AcquireJobs(ctx, requestIDs)
			if err != nil {
				return fmt.Errorf("failed to acquire jobs: %w", err)
			}
			s.logger.DebugContext(ctx, "Jobs acquired",
				slog.Any("requestedRunnerRequestIds", requestIDs),
				slog.Any("acquiredRunnerRequestIds", acquiredIDs),
			)
		}
		for _, job := range msg.JobStartedMessages {
			s.handleJobStarted(ctx, job)
		}
		for _, job := range msg.JobCompletedMessages {
			s.handleJobCompleted(ctx, job)
		}
		if msg.Statistics != nil {
			s.assignedJobs = msg.Statistics.TotalAssignedJobs
			s.haveStatistics = true
		}
	}

	// Empty polls reconcile too, with the last statistics, so runners lost
	// to failed launches or crashed microVMs are replaced.
	return s.reconcile(ctx)
}

func (s *Scaler) logMessage(ctx context.Context, msg *scaleset.RunnerScaleSetMessage) {
	if !s.logger.Enabled(ctx, slog.LevelDebug) {
		return
	}
	payload, err := json.Marshal(msg)
	if err != nil {
		s.logger.ErrorContext(ctx, "Failed to marshal scale set message for logging", slog.String("error", err.Error()))
		return
	}
	s.logger.DebugContext(ctx, "Received scale set message",
		slog.Bool("hasMessage", msg != nil),
		slog.Bool("initial", msg != nil && msg.MessageID == listener.InitialMessageID),
		slog.Any("message", jsonLogValue{RawMessage: payload}),
	)
}

// Preserve nested JSON in JSON logs and readable JSON in text logs.
type jsonLogValue struct {
	json.RawMessage
}

func (v jsonLogValue) String() string {
	return string(v.RawMessage)
}

// desiredRunners is min(max-runners, min-runners + assigned jobs).
func (s *Scaler) desiredRunners() int {
	return min(s.maxRunners, s.minRunners+s.assignedJobs)
}

// reconcile starts runners up to the desired count, as far as free slots
// allow, and removes surplus idle runners. Callers hold scaleMu.
func (s *Scaler) reconcile(ctx context.Context) error {
	if !s.haveStatistics || s.ctx.Err() != nil {
		return nil
	}
	desired := s.desiredRunners()
	active := s.countActive()

	if desired > active {
		if s.launchFailures >= maxLaunchFailures {
			return fmt.Errorf("%d runners in a row failed to start or ended before taking a job", s.launchFailures)
		}
		missing := desired - active
		start := min(missing, s.launcher.Free())
		s.logger.Info("Scaling up runners",
			slog.Int("currentCount", active),
			slog.Int("desiredCount", desired),
			slog.Int("scaleUp", start),
		)
		if start < missing {
			s.logger.Info("Waiting for finished microVMs to exit before starting more", slog.Int("waiting", missing-start))
		}
		// In parallel: copying each microVM's root file system takes seconds.
		errs := make([]error, start)
		var wg sync.WaitGroup
		for i := range start {
			wg.Go(func() { errs[i] = s.startRunner(ctx) })
		}
		wg.Wait()
		if ctx.Err() != nil {
			return ctx.Err()
		}
		for _, err := range errs {
			if err == nil {
				continue
			}
			s.launchFailures++
			s.logger.Error("Failed to start runner", slog.String("error", err.Error()), slog.Int("failuresInARow", s.launchFailures))
			if s.launchFailures >= maxLaunchFailures {
				return fmt.Errorf("%d runners in a row failed to start or ended before taking a job, last: %w", s.launchFailures, err)
			}
		}
		// Failed runners are tried again on the next message or microVM exit.
		return nil
	}

	if desired < active && s.idleTimeout > 0 {
		s.removeSurplusIdle(ctx, active-desired)
	}
	return nil
}

func (s *Scaler) startRunner(ctx context.Context) error {
	name := "fc-" + uuid.NewString()[:8]
	jit, err := s.registry.GenerateJitRunnerConfig(ctx, &scaleset.RunnerScaleSetJitRunnerSetting{Name: name}, s.scaleSetID)
	if err != nil {
		return fmt.Errorf("failed to generate JIT config: %w", err)
	}
	var runnerID int64
	if jit.Runner != nil {
		runnerID = int64(jit.Runner.ID)
	}
	// Recorded before the microVM starts, so a crash can't leave an
	// unrecorded registration behind.
	if err := s.journal.add(name, runnerID); err != nil {
		s.removeRegistration(context.WithoutCancel(ctx), name, runnerID)
		return fmt.Errorf("failed to record runner %s: %w", name, err)
	}

	vm, err := s.launcher.Launch(ctx, name, jit.EncodedJITConfig)
	if err != nil {
		s.removeRegistration(context.WithoutCancel(ctx), name, runnerID)
		return fmt.Errorf("failed to launch microVM %s: %w", name, err)
	}

	r := &runner{name: name, id: runnerID, vm: vm, phase: phaseIdle, launchedAt: s.now()}
	s.mu.Lock()
	s.runners[name] = r
	s.mu.Unlock()
	s.logger.Info("Started runner", slog.String("name", name), slog.Int64("runnerId", runnerID))

	s.watches.Add(1)
	go s.watch(r)
	return nil
}

// watch waits for a runner's microVM to exit, stops it if it outlives
// max-runner-lifetime, then forgets the runner and reconciles.
func (s *Scaler) watch(r *runner) {
	defer s.watches.Done()
	var lifetime <-chan time.Time
	if s.maxLifetime > 0 {
		timer := time.NewTimer(s.maxLifetime)
		defer timer.Stop()
		lifetime = timer.C
	}

	select {
	case <-r.vm.Done():
	case <-lifetime:
		s.logger.Warn("Stopping a runner that reached max-runner-lifetime", slog.String("name", r.name), slog.Duration("lifetime", s.maxLifetime))
		s.setPhase(r, phaseDone)
		r.vm.Stop(s.ctx, stopGrace)
	case <-s.ctx.Done():
	}
	if s.ctx.Err() != nil {
		// shutdown stops the microVM and removes the runner.
		return
	}

	// Under scaleMu, so job messages see the runner either as running or as
	// an early exit, never as neither.
	s.scaleMu.Lock()
	s.mu.Lock()
	delete(s.runners, r.name)
	phase, deregistered := r.phase, r.deregistered
	s.mu.Unlock()
	earlyExit := phase == phaseIdle
	if earlyExit {
		// Counted as a failed launch, unless a late job message shows the job
		// ran, and replaced on the next message rather than now, so a broken
		// image or network doesn't boot microVMs in a tight loop.
		s.launchFailures++
		s.rememberEarlyExit(r.name)
	}
	s.scaleMu.Unlock()

	if earlyExit {
		s.logger.Warn("Runner's microVM exited before its job was reported as started", slog.String("name", r.name), slog.String("consoleLog", r.vm.LogPath()))
	} else {
		s.logger.Info("Runner's microVM exited", slog.String("name", r.name))
	}
	// GitHub removes an ephemeral runner after its job. A runner that never
	// ran one, or whose microVM was killed, is still registered.
	if deregistered {
		s.journal.remove(r.name)
	} else {
		s.removeRegistration(s.ctx, r.name, r.id)
	}
	if earlyExit {
		return
	}

	s.scaleMu.Lock()
	defer s.scaleMu.Unlock()
	if err := s.reconcile(s.ctx); err != nil && s.ctx.Err() == nil {
		s.logger.Error("Failed to reconcile after a microVM exited", slog.String("error", err.Error()))
	}
}

// rememberEarlyExit records a runner that ended while idle. Callers hold scaleMu.
func (s *Scaler) rememberEarlyExit(name string) {
	if s.earlyExits == nil {
		s.earlyExits = make(map[string]time.Time)
	}
	now := s.now()
	for n, at := range s.earlyExits {
		if now.Sub(at) > earlyExitMemory {
			delete(s.earlyExits, n)
		}
	}
	s.earlyExits[name] = now
}

// jobRanOnExitedRunner handles a job message for a runner whose microVM has
// already ended: the job ran, so the exit wasn't a failed launch. Callers
// hold scaleMu. Reports whether name was such a runner.
func (s *Scaler) jobRanOnExitedRunner(name string) bool {
	if _, ok := s.earlyExits[name]; !ok {
		return false
	}
	delete(s.earlyExits, name)
	s.launchFailures = 0
	return true
}

// removeRegistration removes a runner from GitHub, unless it's already gone,
// and from the journal.
func (s *Scaler) removeRegistration(ctx context.Context, name string, id int64) {
	if id != 0 {
		err := s.registry.RemoveRunner(ctx, id)
		if err != nil && !errors.Is(err, scaleset.NotFoundError) && !errors.Is(err, scaleset.RunnerNotFoundError) {
			s.logger.Error("Failed to remove runner from GitHub", slog.String("name", name), slog.Int64("runnerId", id), slog.String("error", err.Error()))
			return
		}
	}
	s.journal.remove(name)
}

func (s *Scaler) handleJobStarted(ctx context.Context, job *scaleset.JobStarted) {
	s.logger.Info("Job started",
		slog.Int64("runnerRequestId", job.RunnerRequestID),
		slog.String("jobId", job.JobID),
		slog.String("runnerName", job.RunnerName),
	)
	r := s.lookup(job.RunnerName)
	if r == nil {
		if !s.jobRanOnExitedRunner(job.RunnerName) {
			s.logger.Warn("Job started on an unknown runner", slog.String("runnerName", job.RunnerName))
		}
		return
	}
	s.setPhase(r, phaseBusy)
	s.launchFailures = 0
	// The guest has read its JIT config by now. Clear it so job steps can't.
	mctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	if err := r.vm.SetMetadata(mctx, struct{}{}); err != nil {
		s.logger.Warn("Failed to clear the runner's metadata", slog.String("name", r.name), slog.String("error", err.Error()))
	}
}

func (s *Scaler) handleJobCompleted(ctx context.Context, job *scaleset.JobCompleted) {
	s.logger.Info("Job completed",
		slog.Int64("runnerRequestId", job.RunnerRequestID),
		slog.String("jobId", job.JobID),
		slog.String("runnerName", job.RunnerName),
		slog.String("result", job.Result),
	)
	r := s.lookup(job.RunnerName)
	if r == nil {
		// Its microVM already exited, or the job never reached a runner.
		s.jobRanOnExitedRunner(job.RunnerName)
		return
	}
	s.mu.Lock()
	r.deregistered = true
	s.mu.Unlock()
	if !s.setPhase(r, phaseDone) {
		return
	}
	// The runner exits after its job and the guest reboots, which ends the
	// microVM. Stop it if that doesn't happen.
	go func() {
		timer := time.NewTimer(completionGrace)
		defer timer.Stop()
		select {
		case <-r.vm.Done():
		case <-s.ctx.Done():
		case <-timer.C:
			s.logger.Warn("Stopping a microVM that kept running after its job", slog.String("name", r.name))
			r.vm.Stop(s.ctx, stopGrace)
		}
	}()
}

// removeSurplusIdle removes up to surplus runners that have been idle for
// longer than idle-timeout, oldest first. GitHub refuses to remove a runner
// that has just been given a job, so those stay.
func (s *Scaler) removeSurplusIdle(ctx context.Context, surplus int) {
	s.mu.Lock()
	var idle []*runner
	for _, r := range s.runners {
		if r.phase == phaseIdle && s.now().Sub(r.launchedAt) >= s.idleTimeout {
			idle = append(idle, r)
		}
	}
	s.mu.Unlock()
	sort.Slice(idle, func(i, j int) bool { return idle[i].launchedAt.Before(idle[j].launchedAt) })

	for _, r := range idle[:min(surplus, len(idle))] {
		if err := s.registry.RemoveRunner(ctx, r.id); err != nil &&
			!errors.Is(err, scaleset.NotFoundError) && !errors.Is(err, scaleset.RunnerNotFoundError) {
			s.logger.Info("Keeping an idle runner that GitHub didn't remove", slog.String("name", r.name), slog.String("error", err.Error()))
			continue
		}
		s.mu.Lock()
		r.deregistered = true
		s.mu.Unlock()
		if !s.setPhase(r, phaseDone) {
			continue
		}
		s.logger.Info("Removed a surplus idle runner", slog.String("name", r.name))
		go r.vm.Stop(s.ctx, stopGrace)
	}
}

func (s *Scaler) lookup(name string) *runner {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.runners[name]
}

// setPhase moves a runner forward and reports whether it moved. Phases only
// advance, because job messages can arrive late or more than once.
func (s *Scaler) setPhase(r *runner, phase runnerPhase) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if phase <= r.phase {
		return false
	}
	r.phase = phase
	return true
}

// countActive counts runners that are idle or busy. Runners whose job is
// done don't count, but keep their slot until their microVM exits.
func (s *Scaler) countActive() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, r := range s.runners {
		if r.phase != phaseDone {
			n++
		}
	}
	return n
}

// shutdown kills every microVM, including busy ones, and removes their
// runners from GitHub.
func (s *Scaler) shutdown(ctx context.Context) {
	s.logger.Info("Shutting down runners")
	// Under scaleMu, so a reconcile that is starting a runner finishes first
	// and no later one starts any.
	s.scaleMu.Lock()
	s.cancel()
	s.scaleMu.Unlock()

	s.mu.Lock()
	runners := make([]*runner, 0, len(s.runners))
	for _, r := range s.runners {
		runners = append(runners, r)
	}
	clear(s.runners)
	s.mu.Unlock()

	var wg sync.WaitGroup
	for _, r := range runners {
		wg.Go(func() {
			s.logger.Info("Stopping runner", slog.String("name", r.name))
			r.vm.Kill()
			<-r.vm.Done()
			s.removeRegistration(ctx, r.name, r.id)
		})
	}
	wg.Wait()
	s.watches.Wait()
}
