// Package image fetches guest images (a kernel and an ext4 root file system)
// published as OCI artifacts, and keeps them in a local store.
package image

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/klauspost/compress/zstd"
	ocispec "github.com/opencontainers/image-spec/specs-go/v1"
	"oras.land/oras-go/v2"
	"oras.land/oras-go/v2/content"
	"oras.land/oras-go/v2/registry"
	"oras.land/oras-go/v2/registry/remote"
	"oras.land/oras-go/v2/registry/remote/auth"
	"oras.land/oras-go/v2/registry/remote/credentials"
	"oras.land/oras-go/v2/registry/remote/retry"

	"github.com/pipelineorbit/fc-scaleset/internal/network"
)

// Media types of the guest image artifact. pipelineorbit/fc-runner-images
// publishes it; see "The artifact" in its README.
const (
	ArtifactType    = "application/vnd.pipelineorbit.firecracker.image.v1"
	KernelMediaType = "application/vnd.pipelineorbit.firecracker.kernel.v1+zstd"
	RootfsMediaType = "application/vnd.pipelineorbit.firecracker.rootfs.ext4.v1+zstd"
	InfoMediaType   = "application/vnd.pipelineorbit.firecracker.image-info.v1+json"
)

// File names in an image directory, whether pulled or built locally.
const (
	KernelFile = "vmlinux"
	RootfsFile = "rootfs.ext4"
	InfoFile   = "image.json"
)

// Info is image.json: what the image is and what it contains.
type Info struct {
	Image         string            `json:"image"`
	Version       string            `json:"version"`
	Commit        string            `json:"commit"`
	UbuntuVersion string            `json:"ubuntu_version"`
	KernelVersion string            `json:"kernel_version"`
	Tools         map[string]string `json:"tools"`
}

// Image is a guest image in the store.
type Image struct {
	// Key identifies the image in the store: sha256-<manifest digest> for a
	// pulled image, local-<hash> for a local directory.
	Key    string
	Source string
	Kernel string
	Rootfs string
	Info   Info
}

// Store keeps pulled images and prepared root file systems under Dir.
type Store struct {
	Dir    string
	Run    network.Runner
	Logger *slog.Logger
}

func (s *Store) logger() *slog.Logger {
	if s.Logger == nil {
		return slog.New(slog.DiscardHandler)
	}
	return s.Logger
}

// Get returns the image named by source: a directory containing vmlinux and
// rootfs.ext4 (as fc-runner-images' build.sh writes them), or an OCI reference
// such as ghcr.io/pipelineorbit/fc-runner-images/ubuntu-24.04:latest.
func (s *Store) Get(ctx context.Context, source string) (*Image, error) {
	if info, err := os.Stat(source); err == nil && info.IsDir() {
		return s.Local(source)
	}
	target, reference, err := NewRemote(source)
	if err != nil {
		return nil, err
	}
	return s.Pull(ctx, target, source, reference)
}

// Local returns an image from a directory, without copying it.
func (s *Store) Local(dir string) (*Image, error) {
	dir, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	img := &Image{Source: dir, Kernel: filepath.Join(dir, KernelFile), Rootfs: filepath.Join(dir, RootfsFile)}
	rootfs, err := os.Stat(img.Rootfs)
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(img.Kernel); err != nil {
		return nil, err
	}
	// A rebuilt image gets a new key, so its prepared copies are made again.
	sum := sha256.Sum256(fmt.Appendf(nil, "%s|%d|%d", dir, rootfs.Size(), rootfs.ModTime().UnixNano()))
	img.Key = "local-" + hex.EncodeToString(sum[:8])
	if err := readInfo(filepath.Join(dir, InfoFile), &img.Info); err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	return img, nil
}

// NewRemote returns a registry repository for an OCI reference, using
// credentials from the Docker config file (as written by `docker login` or
// `oras login`) when there are any, and anonymous access otherwise.
func NewRemote(source string) (oras.ReadOnlyTarget, string, error) {
	ref, err := registry.ParseReference(source)
	if err != nil {
		return nil, "", fmt.Errorf("%q is neither a directory nor an OCI reference: %w", source, err)
	}
	repo, err := remote.NewRepository(ref.Registry + "/" + ref.Repository)
	if err != nil {
		return nil, "", err
	}
	client := &auth.Client{Client: retry.DefaultClient, Cache: auth.NewCache()}
	if path := DockerConfigPath(os.Getenv, user.Current); path != "" {
		if store, err := credentials.NewStore(path, credentials.StoreOptions{}); err == nil {
			client.Credential = credentials.Credential(store)
		}
	}
	repo.Client = client
	host, _, err := net.SplitHostPort(ref.Registry)
	if err != nil {
		host = ref.Registry
	}
	repo.PlainHTTP = host == "localhost" || host == "127.0.0.1"
	return repo, ref.ReferenceOrDefault(), nil
}

// DockerConfigPath returns the Docker config file that holds registry
// credentials: $DOCKER_CONFIG/config.json, else ~/.docker/config.json. systemd
// doesn't set HOME for system services, so the home directory falls back to
// the user database (/root for the service), where `sudo oras login` and
// `sudo docker login` write. Empty if neither is known.
func DockerConfigPath(getenv func(string) string, current func() (*user.User, error)) string {
	if dir := getenv("DOCKER_CONFIG"); dir != "" {
		return filepath.Join(dir, "config.json")
	}
	home := getenv("HOME")
	if home == "" {
		if u, err := current(); err == nil {
			home = u.HomeDir
		}
	}
	if home == "" {
		return ""
	}
	return filepath.Join(home, ".docker", "config.json")
}

// Pull resolves reference in src and stores the image, unless the store
// already has that manifest digest.
func (s *Store) Pull(ctx context.Context, src oras.ReadOnlyTarget, source, reference string) (*Image, error) {
	desc, err := src.Resolve(ctx, reference)
	if err != nil {
		return nil, fmt.Errorf("failed to resolve %s: %w", source, err)
	}
	key := strings.ReplaceAll(desc.Digest.String(), ":", "-")
	dir := filepath.Join(s.Dir, key)
	img := &Image{Key: key, Source: source + "@" + desc.Digest.String(), Kernel: filepath.Join(dir, KernelFile), Rootfs: filepath.Join(dir, RootfsFile)}
	if _, err := os.Stat(filepath.Join(dir, InfoFile)); err == nil {
		s.logger().Info("Image is already in the store", slog.String("image", img.Source))
		return img, readInfo(filepath.Join(dir, InfoFile), &img.Info)
	}

	if desc.MediaType != ocispec.MediaTypeImageManifest {
		return nil, fmt.Errorf("%s is a %s, not an image manifest", source, desc.MediaType)
	}
	raw, err := content.FetchAll(ctx, src, desc)
	if err != nil {
		return nil, fmt.Errorf("failed to fetch the manifest of %s: %w", source, err)
	}
	var manifest ocispec.Manifest
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, fmt.Errorf("failed to parse the manifest of %s: %w", source, err)
	}
	if artifactType := manifestArtifactType(manifest); artifactType != ArtifactType {
		return nil, fmt.Errorf("%s has artifact type %q, expected %q", source, artifactType, ArtifactType)
	}
	layers := map[string]ocispec.Descriptor{}
	for _, layer := range manifest.Layers {
		if _, dup := layers[layer.MediaType]; dup {
			return nil, fmt.Errorf("%s has more than one %s layer", source, layer.MediaType)
		}
		layers[layer.MediaType] = layer
	}
	for _, mediaType := range []string{KernelMediaType, RootfsMediaType, InfoMediaType} {
		if _, ok := layers[mediaType]; !ok {
			return nil, fmt.Errorf("%s has no %s layer", source, mediaType)
		}
	}

	if err := os.MkdirAll(s.Dir, 0o755); err != nil {
		return nil, err
	}
	tmp, err := os.MkdirTemp(s.Dir, ".pull-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmp)

	s.logger().Info("Pulling image", slog.String("image", img.Source), slog.Int64("bytes", layers[KernelMediaType].Size+layers[RootfsMediaType].Size))
	if err := fetchDecompressed(ctx, src, layers[KernelMediaType], filepath.Join(tmp, KernelFile)); err != nil {
		return nil, fmt.Errorf("kernel: %w", err)
	}
	if err := fetchDecompressed(ctx, src, layers[RootfsMediaType], filepath.Join(tmp, RootfsFile)); err != nil {
		return nil, fmt.Errorf("root file system: %w", err)
	}
	info, err := content.FetchAll(ctx, src, layers[InfoMediaType])
	if err != nil {
		return nil, fmt.Errorf("image info: %w", err)
	}
	if err := json.Unmarshal(info, &img.Info); err != nil {
		return nil, fmt.Errorf("image info: %w", err)
	}
	// Written last: its presence marks a complete image.
	if err := os.WriteFile(filepath.Join(tmp, InfoFile), info, 0o644); err != nil {
		return nil, err
	}
	if err := os.Chmod(tmp, 0o755); err != nil {
		return nil, err
	}
	if err := os.RemoveAll(dir); err != nil {
		return nil, err
	}
	if err := os.Rename(tmp, dir); err != nil {
		return nil, err
	}
	return img, nil
}

func manifestArtifactType(m ocispec.Manifest) string {
	if m.ArtifactType != "" {
		return m.ArtifactType
	}
	return m.Config.MediaType
}

// fetchDecompressed streams a zstd blob into path as a sparse file, checking
// the blob's digest and size.
func fetchDecompressed(ctx context.Context, src content.Fetcher, desc ocispec.Descriptor, path string) error {
	rc, err := src.Fetch(ctx, desc)
	if err != nil {
		return err
	}
	defer rc.Close()
	verify := content.NewVerifyReader(rc, desc)
	dec, err := zstd.NewReader(verify, zstd.WithDecoderConcurrency(0))
	if err != nil {
		return err
	}
	defer dec.Close()
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	w := &sparseWriter{f: f}
	if _, err := io.Copy(w, dec); err != nil {
		f.Close()
		return err
	}
	if err := w.Close(); err != nil {
		return err
	}
	return verify.Verify()
}

func readInfo(path string, info *Info) error {
	raw, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return json.Unmarshal(raw, info)
}

// Prepare returns a copy of the image's root file system grown to diskSize
// bytes, making it the first time. Each microVM gets a copy of this file.
func (s *Store) Prepare(ctx context.Context, img *Image, diskSize int64) (string, error) {
	dir := filepath.Join(s.Dir, img.Key)
	path := filepath.Join(dir, "rootfs-"+strconv.FormatInt(diskSize, 10)+".ext4")
	if _, err := os.Stat(path); err == nil {
		return path, nil
	}
	info, err := os.Stat(img.Rootfs)
	if err != nil {
		return "", err
	}
	if diskSize < info.Size() {
		return "", fmt.Errorf("disk size %d is smaller than the image's root file system (%d bytes)", diskSize, info.Size())
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	tmp := path + ".tmp"
	defer os.Remove(tmp)
	s.logger().Info("Preparing the root file system", slog.String("path", path), slog.Int64("bytes", diskSize))
	steps := [][]string{
		{"cp", "--reflink=auto", "--sparse=always", img.Rootfs, tmp},
		{"truncate", "--size", strconv.FormatInt(diskSize, 10), tmp},
		{"e2fsck", "-f", "-p", tmp},
		{"resize2fs", tmp},
	}
	for _, step := range steps {
		if _, err := s.Run(ctx, step[0], step[1:]...); err != nil {
			return "", err
		}
	}
	if err := os.Chmod(tmp, 0o644); err != nil {
		return "", err
	}
	return path, os.Rename(tmp, path)
}

// Prune removes every image and prepared file system except those of keep.
func (s *Store) Prune(keep *Image) error {
	entries, err := os.ReadDir(s.Dir)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	var errs []error
	for _, entry := range entries {
		if !entry.IsDir() || entry.Name() == keep.Key {
			continue
		}
		s.logger().Info("Removing an unused image", slog.String("key", entry.Name()))
		if err := os.RemoveAll(filepath.Join(s.Dir, entry.Name())); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}
