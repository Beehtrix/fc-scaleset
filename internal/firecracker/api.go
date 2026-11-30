// Package firecracker starts microVMs through jailer and configures them over
// Firecracker's API socket.
package firecracker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"
)

// Client talks to one Firecracker process over its API socket.
type Client struct {
	http *http.Client
}

// NewClient returns a client for the API socket at socketPath.
func NewClient(socketPath string) *Client {
	transport := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socketPath)
		},
		DisableKeepAlives: true,
	}
	return &Client{http: &http.Client{Transport: transport, Timeout: 30 * time.Second}}
}

// MachineConfig is the body of PUT /machine-config.
type MachineConfig struct {
	VCPUCount  int  `json:"vcpu_count"`
	MemSizeMiB int  `json:"mem_size_mib"`
	SMT        bool `json:"smt"`
}

// BootSource is the body of PUT /boot-source. Paths are relative to the jail.
type BootSource struct {
	KernelImagePath string `json:"kernel_image_path"`
	BootArgs        string `json:"boot_args"`
}

// Drive is the body of PUT /drives/{drive_id}.
type Drive struct {
	DriveID      string `json:"drive_id"`
	PathOnHost   string `json:"path_on_host"`
	IsRootDevice bool   `json:"is_root_device"`
	IsReadOnly   bool   `json:"is_read_only"`
}

// NetworkInterface is the body of PUT /network-interfaces/{iface_id}.
type NetworkInterface struct {
	IfaceID     string `json:"iface_id"`
	HostDevName string `json:"host_dev_name"`
	GuestMAC    string `json:"guest_mac,omitempty"`
}

// MMDSConfig is the body of PUT /mmds/config.
type MMDSConfig struct {
	Version           string   `json:"version"`
	NetworkInterfaces []string `json:"network_interfaces"`
}

type action struct {
	ActionType string `json:"action_type"`
}

func (c *Client) PutMachineConfig(ctx context.Context, cfg MachineConfig) error {
	return c.do(ctx, http.MethodPut, "/machine-config", cfg)
}

func (c *Client) PutBootSource(ctx context.Context, src BootSource) error {
	return c.do(ctx, http.MethodPut, "/boot-source", src)
}

func (c *Client) PutDrive(ctx context.Context, drive Drive) error {
	return c.do(ctx, http.MethodPut, "/drives/"+drive.DriveID, drive)
}

func (c *Client) PutNetworkInterface(ctx context.Context, iface NetworkInterface) error {
	return c.do(ctx, http.MethodPut, "/network-interfaces/"+iface.IfaceID, iface)
}

// PutEntropy adds a virtio-rng device, so the guest's random number generator
// is ready early in boot.
func (c *Client) PutEntropy(ctx context.Context) error {
	return c.do(ctx, http.MethodPut, "/entropy", struct{}{})
}

func (c *Client) PutMMDSConfig(ctx context.Context, cfg MMDSConfig) error {
	return c.do(ctx, http.MethodPut, "/mmds/config", cfg)
}

// PutMMDS replaces the whole metadata store.
func (c *Client) PutMMDS(ctx context.Context, contents any) error {
	return c.do(ctx, http.MethodPut, "/mmds", contents)
}

func (c *Client) InstanceStart(ctx context.Context) error {
	return c.do(ctx, http.MethodPut, "/actions", action{ActionType: "InstanceStart"})
}

// SendCtrlAltDel asks the guest to reboot, which ends the microVM because
// guests boot with reboot=k.
func (c *Client) SendCtrlAltDel(ctx context.Context) error {
	return c.do(ctx, http.MethodPut, "/actions", action{ActionType: "SendCtrlAltDel"})
}

// APIError is a non-2xx response from Firecracker.
type APIError struct {
	Method, Path string
	StatusCode   int
	Fault        string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("firecracker %s %s: status %d: %s", e.Method, e.Path, e.StatusCode, e.Fault)
}

func (c *Client) do(ctx context.Context, method, path string, body any) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://localhost"+path, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("firecracker %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		return nil
	}
	var fault struct {
		FaultMessage string `json:"fault_message"`
	}
	if json.Unmarshal(respBody, &fault) != nil || fault.FaultMessage == "" {
		fault.FaultMessage = string(bytes.TrimSpace(respBody))
	}
	return &APIError{Method: method, Path: path, StatusCode: resp.StatusCode, Fault: fault.FaultMessage}
}
