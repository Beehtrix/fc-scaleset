package main

import (
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/netip"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/actions/scaleset"

	"github.com/pipelineorbit/firecrackerscaleset/internal/network"
)

const (
	defaultImage          = "ghcr.io/pipelineorbit/firecrackerscaleset/ubuntu-24.04:latest"
	defaultStateDir       = "/var/lib/firecracker-scaleset"
	defaultFirecrackerBin = "/usr/local/bin/firecracker"
	defaultJailerBin      = "/usr/local/bin/jailer"
	defaultSubnet         = "172.16.0.0/16"
	defaultTapPrefix      = "fcs"
	defaultUIDBase        = 10000
)

var defaultDNS = []string{"1.1.1.1", "8.8.8.8"}

// LogConfig is shared by every command.
type LogConfig struct {
	LogLevel  string
	LogFormat string
}

// ScaleSetConfig locates a scale set and authenticates with GitHub.
type ScaleSetConfig struct {
	RegistrationURL string
	ScaleSetName    string
	RunnerGroup     string
	GitHubApp       scaleset.GitHubAppAuth
	// PrivateKeyFile, if set, is read into GitHubApp.PrivateKey by Validate.
	PrivateKeyFile string
	Token          string
}

// VMConfig describes the microVMs and where their files live on the host.
type VMConfig struct {
	Image          string
	StateDir       string
	FirecrackerBin string
	JailerBin      string
	VCPUs          int
	MemoryMiB      int
	DiskGiB        int
	Subnet         string
	TapPrefix      string
	UIDBase        int
	DNS            []string
	BootArgs       string
}

// Config is the configuration of the main command.
type Config struct {
	LogConfig
	ScaleSetConfig
	VMConfig
	Labels            []string
	MinRunners        int
	MaxRunners        int
	MaxRunnerLifetime time.Duration
	IdleTimeout       time.Duration
}

func (c *LogConfig) Validate() error {
	if c.LogLevel == "" {
		c.LogLevel = "info"
	}
	if c.LogFormat == "" {
		c.LogFormat = "text"
	}
	switch strings.ToLower(c.LogLevel) {
	case "debug", "info", "warn", "error":
	default:
		return fmt.Errorf("invalid log level %q: use debug, info, warn, or error", c.LogLevel)
	}
	switch c.LogFormat {
	case "text", "json", "none":
	default:
		return fmt.Errorf("invalid log format %q: use text, json, or none", c.LogFormat)
	}
	return nil
}

func (c *ScaleSetConfig) Validate() error {
	if c.RunnerGroup == "" {
		c.RunnerGroup = scaleset.DefaultRunnerGroup
	}
	if c.PrivateKeyFile != "" {
		if c.GitHubApp.PrivateKey != "" {
			return errors.New("give the GitHub App private key with --app-private-key or --app-private-key-file, not both")
		}
		key, err := os.ReadFile(c.PrivateKeyFile)
		if err != nil {
			return fmt.Errorf("failed to read the GitHub App private key: %w", err)
		}
		c.GitHubApp.PrivateKey = string(key)
		c.PrivateKeyFile = ""
	}
	u, err := url.ParseRequestURI(c.RegistrationURL)
	if err != nil {
		return fmt.Errorf("invalid registration URL: %w", err)
	}
	if (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return errors.New("registration URL must be a full HTTP or HTTPS URL, e.g. https://github.com/org/repo")
	}
	if c.Token == "" {
		if err := c.GitHubApp.Validate(); err != nil {
			return errors.New("provide GitHub App credentials (client ID, installation ID and private key) or a personal access token via --token or GITHUB_TOKEN")
		}
	}
	if strings.TrimSpace(c.ScaleSetName) == "" {
		return errors.New("scale set name is required")
	}
	return nil
}

func (c *VMConfig) Validate() error {
	if strings.TrimSpace(c.Image) == "" {
		return errors.New("image is required")
	}
	if !strings.HasPrefix(c.StateDir, "/") {
		return fmt.Errorf("state directory %q must be an absolute path", c.StateDir)
	}
	for name, path := range map[string]string{"firecracker": c.FirecrackerBin, "jailer": c.JailerBin} {
		if !strings.HasPrefix(path, "/") {
			return fmt.Errorf("%s binary %q must be an absolute path", name, path)
		}
	}
	// Firecracker accepts 1 or an even number of vCPUs, up to 32.
	if c.VCPUs < 1 || c.VCPUs > 32 || (c.VCPUs > 1 && c.VCPUs%2 != 0) {
		return fmt.Errorf("vcpus must be 1 or an even number up to 32, not %d", c.VCPUs)
	}
	if c.MemoryMiB < 512 {
		return fmt.Errorf("memory-mib must be at least 512, not %d", c.MemoryMiB)
	}
	if c.DiskGiB < 4 || c.DiskGiB > 16384 {
		return fmt.Errorf("disk-gib must be between 4 and 16384, not %d", c.DiskGiB)
	}
	if _, err := c.SubnetPrefix(); err != nil {
		return err
	}
	if err := network.ValidateTapPrefix(c.TapPrefix); err != nil {
		return err
	}
	if c.UIDBase < 1 {
		return fmt.Errorf("jail-uid-base must be positive, not %d", c.UIDBase)
	}
	if _, err := c.DNSAddrs(); err != nil {
		return err
	}
	return nil
}

// SubnetPrefix parses --subnet.
func (c *VMConfig) SubnetPrefix() (netip.Prefix, error) {
	prefix, err := netip.ParsePrefix(c.Subnet)
	if err != nil || network.Capacity(prefix) == 0 {
		return netip.Prefix{}, fmt.Errorf("subnet %q must be an IPv4 prefix of /30 or larger, e.g. %s", c.Subnet, defaultSubnet)
	}
	return prefix.Masked(), nil
}

// DNSAddrs parses --dns.
func (c *VMConfig) DNSAddrs() ([]netip.Addr, error) {
	if len(c.DNS) == 0 || len(c.DNS) > 2 {
		return nil, errors.New("give one or two DNS servers")
	}
	addrs := make([]netip.Addr, 0, len(c.DNS))
	for _, s := range c.DNS {
		addr, err := netip.ParseAddr(strings.TrimSpace(s))
		if err != nil || !addr.Is4() {
			return nil, fmt.Errorf("DNS server %q is not an IPv4 address", s)
		}
		addrs = append(addrs, addr)
	}
	return addrs, nil
}

// DiskBytes is the size of each microVM's root disk.
func (c *VMConfig) DiskBytes() int64 {
	return int64(c.DiskGiB) << 30
}

func (c *Config) Validate() error {
	if err := c.LogConfig.Validate(); err != nil {
		return err
	}
	if err := c.ScaleSetConfig.Validate(); err != nil {
		return err
	}
	if err := c.VMConfig.Validate(); err != nil {
		return err
	}
	for i, label := range c.Labels {
		if strings.TrimSpace(label) == "" {
			return fmt.Errorf("label at index %d is empty", i)
		}
	}
	if c.MinRunners < 0 {
		return errors.New("min-runners cannot be negative")
	}
	if c.MaxRunners < 0 || c.MaxRunners > math.MaxInt32 {
		return fmt.Errorf("max-runners must be between 0 and %d", math.MaxInt32)
	}
	if c.MaxRunners < c.MinRunners {
		return errors.New("max-runners cannot be less than min-runners")
	}
	prefix, _ := c.SubnetPrefix()
	if capacity := network.Capacity(prefix); c.MaxRunners > capacity {
		return fmt.Errorf("subnet %s has room for %d microVMs, but max-runners is %d", prefix, capacity, c.MaxRunners)
	}
	if c.MaxRunnerLifetime < 0 {
		return errors.New("max-runner-lifetime cannot be negative")
	}
	if c.IdleTimeout < 0 {
		return errors.New("idle-timeout cannot be negative")
	}
	return nil
}

func systemInfo(scaleSetID int) scaleset.SystemInfo {
	return scaleset.SystemInfo{
		System:     applicationName,
		Subsystem:  "firecracker",
		CommitSHA:  commitSHA,
		Version:    version,
		ScaleSetID: scaleSetID,
	}
}

func (c *ScaleSetConfig) ScalesetClient(logger *slog.Logger) (*scaleset.Client, error) {
	if err := c.GitHubApp.Validate(); err == nil {
		return scaleset.NewClientWithGitHubApp(
			scaleset.ClientWithGitHubAppConfig{
				GitHubConfigURL: c.RegistrationURL,
				GitHubAppAuth:   c.GitHubApp,
				SystemInfo:      systemInfo(0),
			},
			scaleset.WithLogger(logger),
		)
	}
	return scaleset.NewClientWithPersonalAccessToken(
		scaleset.NewClientWithPersonalAccessTokenConfig{
			GitHubConfigURL:     c.RegistrationURL,
			PersonalAccessToken: c.Token,
			SystemInfo:          systemInfo(0),
		},
		scaleset.WithLogger(logger),
	)
}

func (c *LogConfig) Logger() *slog.Logger {
	var lvl slog.Level
	switch strings.ToLower(c.LogLevel) {
	case "debug":
		lvl = slog.LevelDebug
	case "warn":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}
	opts := &slog.HandlerOptions{AddSource: true, Level: lvl}
	switch c.LogFormat {
	case "json":
		return slog.New(slog.NewJSONHandler(os.Stdout, opts))
	case "text":
		return slog.New(slog.NewTextHandler(os.Stdout, opts))
	default:
		return slog.New(slog.DiscardHandler)
	}
}

// BuildLabels returns custom labels, or the scale set name when none are provided.
func (c *Config) BuildLabels() []scaleset.Label {
	if len(c.Labels) > 0 {
		labels := make([]scaleset.Label, len(c.Labels))
		for i, name := range c.Labels {
			labels[i] = scaleset.Label{Name: strings.TrimSpace(name)}
		}
		return labels
	}
	return []scaleset.Label{{Name: c.ScaleSetName}}
}
