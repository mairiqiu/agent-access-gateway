//go:build linux && amd64

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"example.org/aag2-prototype/internal/core"
	"example.org/aag2-prototype/runtimeassets"
	"golang.org/x/sys/unix"
)

const mappedRoot = 200000
const mappedAgent = 200001
const cgroupRoot = "/sys/fs/cgroup"

type sessionConfig struct {
	Fixture   string
	Lease     core.Lease
	Origin    string
	PublicKey []byte
	CA        []byte
	Args      []string
}

func fixtureDir(p string) error {
	if os.Geteuid() != 0 || os.Getenv("AAG2_DISPOSABLE_FIXTURE") != "1" {
		return errors.New("only an explicitly enabled root fixture may run")
	}
	if filepath.Dir(p) != "/tmp" || !strings.HasPrefix(filepath.Base(p), "aag2-fixture-") || filepath.Clean(p) != p {
		return errors.New("invalid fixture path")
	}
	st, e := os.Lstat(p)
	if e != nil {
		return e
	}
	if !st.IsDir() || st.Mode().Perm() != 0710 || st.Sys().(*syscall.Stat_t).Uid != 0 || st.Sys().(*syscall.Stat_t).Gid != mappedRoot {
		return errors.New("fixture must be root-owned, only mapped runtime root may traverse")
	}
	return nil
}
func mkdir(p string, m os.FileMode) error { return os.Mkdir(p, m) }

// Group execute only for the mapped runtime root (not the guest user); all
// metadata and private state remain root-owned and non-readable to this group.
func traverseDir(p string) error {
	if e := os.Chown(p, 0, mappedRoot); e != nil {
		return e
	}
	return os.Chmod(p, 0710)
}
func mkdirTraverse(p string) error {
	if e := mkdir(p, 0700); e != nil {
		return e
	}
	return traverseDir(p)
}
func put(p string, b []byte, m os.FileMode) error {
	f, e := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, m)
	if e != nil {
		return e
	}
	_, w := f.Write(b)
	c := f.Close()
	return errors.Join(w, c)
}
func putJSON(p string, x any) error {
	b, e := json.MarshalIndent(x, "", "  ")
	if e != nil {
		return e
	}
	return put(p, b, 0600)
}
func readSmall(p string, max int64) ([]byte, error) {
	f, e := os.Open(p)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, max+1))
	if e != nil || int64(len(b)) > max {
		return nil, errors.New("invalid file length")
	}
	return b, nil
}
func baseRootfs(p string) error {
	if e := mkdir(p, 0755); e != nil {
		return e
	}
	for _, n := range []string{"bin", "proc", "dev", "tmp", "workspace", "grant"} {
		if e := mkdir(filepath.Join(p, n), 0755); e != nil {
			return e
		}
	}
	bb, e := runtimeassets.Busybox()
	if e != nil {
		return fmt.Errorf("embedded shell missing: %w", e)
	}
	if e = put(filepath.Join(p, "bin", "busybox"), bb, 0755); e != nil {
		return e
	}
	probe, e := runtimeassets.FDProbe()
	if e != nil {
		return fmt.Errorf("embedded FD probe missing: %w", e)
	}
	if e = put(filepath.Join(p, "bin", "fdcheck"), probe, 0755); e != nil {
		return e
	}
	for _, n := range []string{"sh", "cat", "ls", "touch", "mkdir", "sleep", "id", "readlink", "ip", "wc", "head", "grep", "stat", "env", "true", "false", "test", "printf", "ln", "rm", "mount"} {
		if e = os.Symlink("busybox", filepath.Join(p, "bin", n)); e != nil {
			return e
		}
	}
	// Rootfs is owned by root in the guest mapping, not by host uid zero,
	// which is unmapped in the inner user namespace.
	return filepath.Walk(p, func(path string, info os.FileInfo, e error) error {
		if e != nil {
			return e
		}
		return os.Lchown(path, mappedRoot, mappedRoot)
	})
}
func openDirBeneath(base, relative string) (int, error) {
	if !core.ValidRelative(relative) {
		return -1, errors.New("invalid relative directory")
	}
	root, e := unix.Open(base, unix.O_PATH|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if e != nil {
		return -1, e
	}
	defer unix.Close(root)
	fd, e := unix.Openat2(root, relative, &unix.OpenHow{Flags: unix.O_PATH | unix.O_DIRECTORY | unix.O_CLOEXEC, Resolve: unix.RESOLVE_BENEATH | unix.RESOLVE_NO_SYMLINKS | unix.RESOLVE_NO_MAGICLINKS | unix.RESOLVE_NO_XDEV})
	if e != nil {
		return -1, fmt.Errorf("directory rejected by openat2: %w", e)
	}
	return fd, nil
}
func decodeMountPath(s string) string {
	return strings.NewReplacer("\\040", " ", "\\011", "\t", "\\012", "\n", "\\134", "\\").Replace(s)
}
func rejectSubmounts(source string) error {
	b, e := readSmall("/proc/self/mountinfo", 8<<20)
	if e != nil {
		return e
	}
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) < 6 {
			continue
		}
		mp := filepath.Clean(decodeMountPath(f[4]))
		if mp == source || strings.HasPrefix(mp, source+"/") {
			return errors.New("directory is or contains a submount")
		}
	}
	return nil
}

// Only in the helper's private mount namespace. Pin the exact opened object;
// a later path replacement cannot redirect this nonrecursive bind. Nothing
// about the descriptor is inherited into crun or into the workload.
func sealSource(base, relative, staging string, ro bool) error {
	fd, e := openDirBeneath(base, relative)
	if e != nil {
		return e
	}
	defer unix.Close(fd)
	if e = rejectSubmounts(filepath.Join(base, relative)); e != nil {
		return e
	}
	if e = unix.Mount(fmt.Sprintf("/proc/self/fd/%d", fd), staging, "", unix.MS_BIND, ""); e != nil {
		return fmt.Errorf("nonrecursive pinned bind: %w", e)
	}
	flags := uintptr(unix.MS_BIND | unix.MS_REMOUNT | unix.MS_NODEV | unix.MS_NOSUID | unix.MS_NOEXEC)
	if ro {
		flags |= unix.MS_RDONLY
	}
	if e = unix.Mount("", staging, "", flags, ""); e != nil {
		_ = unix.Unmount(staging, unix.MNT_DETACH)
		return fmt.Errorf("restrict pinned bind: %w", e)
	}
	return nil
}

type obj = map[string]any

func mount(dst, typ, src string, opts ...string) obj {
	return obj{"destination": dst, "type": typ, "source": src, "options": opts}
}
func oci(c sessionConfig, workspace, stage, cgroup string) obj {
	mounts := []obj{
		mount("/proc", "proc", "proc", "nosuid", "noexec", "nodev", "ro"),
		mount("/dev", "tmpfs", "tmpfs", "nosuid", "noexec", "mode=755", "size=1048576"),
		mount("/tmp", "tmpfs", "tmpfs", "nosuid", "noexec", "nodev", "mode=1777", "size=16777216"),
		mount("/workspace", "bind", workspace, "bind", "rw", "nosuid", "nodev", "noexec"),
	}
	if stage != "" {
		mounts = append(mounts, mount("/grant", "bind", stage, "bind", string(c.Lease.Mode), "nosuid", "nodev", "noexec"))
	}
	ns := []obj{}
	for _, n := range []string{"pid", "mount", "user", "network", "ipc", "uts", "cgroup"} {
		ns = append(ns, obj{"type": n})
	}
	blocked := []string{"mount", "umount2", "pivot_root", "open_by_handle_at", "name_to_handle_at", "setns", "unshare", "bpf", "perf_event_open", "keyctl", "add_key", "request_key", "ptrace", "process_vm_readv", "process_vm_writev", "reboot", "init_module", "finit_module", "delete_module", "kexec_load", "kexec_file_load", "swapon", "swapoff"}
	sec := []obj{{"names": blocked, "action": "SCMP_ACT_ERRNO", "errnoRet": 1}, {"names": []string{"clone3"}, "action": "SCMP_ACT_ERRNO", "errnoRet": 38}}
	// Prevent nested user/mount/network/PID/... namespaces even with clone(2).
	for _, flag := range []uint64{unix.CLONE_NEWNS, unix.CLONE_NEWUSER, unix.CLONE_NEWNET, unix.CLONE_NEWPID, unix.CLONE_NEWIPC, unix.CLONE_NEWUTS, unix.CLONE_NEWCGROUP} {
		sec = append(sec, obj{"names": []string{"clone"}, "action": "SCMP_ACT_ERRNO", "errnoRet": 1, "args": []obj{{"index": 0, "value": flag, "valueTwo": flag, "op": "SCMP_CMP_MASKED_EQ"}}})
	}
	return obj{
		"ociVersion": "1.0.2",
		"hostname":   "aag-fixture",
		"root":       obj{"path": "rootfs", "readonly": true},
		"process":    obj{"terminal": false, "user": obj{"uid": 1000, "gid": 1000}, "args": c.Args, "env": []string{"PATH=/bin", "HOME=/workspace", "TERM=dumb"}, "cwd": "/workspace", "noNewPrivileges": true, "capabilities": obj{"bounding": []string{}, "effective": []string{}, "inheritable": []string{}, "permitted": []string{}, "ambient": []string{}}, "rlimits": []obj{{"type": "RLIMIT_NOFILE", "hard": 64, "soft": 64}}},
		"mounts":     mounts,
		"linux": obj{"rootfsPropagation": "private", "namespaces": ns,
			"uidMappings": []obj{{"containerID": 0, "hostID": mappedRoot, "size": 1}, {"containerID": 1000, "hostID": mappedAgent, "size": 1}},
			"gidMappings": []obj{{"containerID": 0, "hostID": mappedRoot, "size": 1}, {"containerID": 1000, "hostID": mappedAgent, "size": 1}},
			"cgroupsPath": cgroup,
			"resources":   obj{"memory": obj{"limit": int64(64 << 20)}, "pids": obj{"limit": 32}},
			"seccomp":     obj{"defaultAction": "SCMP_ACT_ALLOW", "architectures": []string{"SCMP_ARCH_X86_64"}, "syscalls": sec},
			"maskedPaths": []string{"/proc/kcore", "/proc/keys", "/proc/timer_list", "/proc/sched_debug"},
		},
	}
}

type containment struct {
	dir, launcher, guest string
	fd                   int
}

func createContainment(id string) (*containment, error) {
	if !core.ValidID(id) {
		return nil, errors.New("invalid group ID")
	}
	dir := filepath.Join(cgroupRoot, "aag2-fixture-"+id)
	cg := &containment{dir: dir, launcher: filepath.Join(dir, "launcher"), guest: filepath.Join(dir, "guest"), fd: -1}
	if e := os.Mkdir(dir, 0700); e != nil {
		return nil, e
	}
	success := false
	defer func() {
		if !success {
			_ = cg.close()
		}
	}()
	if _, e := os.Stat(filepath.Join(dir, "cgroup.kill")); e != nil {
		return nil, errors.New("cgroup.kill required in prototype; older kernels unverified")
	}
	if e := os.WriteFile(filepath.Join(dir, "cgroup.subtree_control"), []byte("+memory +pids"), 0); e != nil {
		return nil, fmt.Errorf("enable private child controllers: %w", e)
	}
	if e := os.Mkdir(cg.launcher, 0700); e != nil {
		return nil, e
	}
	fd, e := unix.Open(cg.launcher, unix.O_DIRECTORY|unix.O_RDONLY|unix.O_CLOEXEC, 0)
	if e != nil {
		return nil, e
	}
	cg.fd = fd
	success = true
	return cg, nil
}
func (cg *containment) kill() error {
	return os.WriteFile(filepath.Join(cg.dir, "cgroup.kill"), []byte("1"), 0)
}
func (cg *containment) empty() error {
	b, e := os.ReadFile(filepath.Join(cg.dir, "cgroup.events"))
	if e != nil {
		return e
	}
	for _, line := range strings.Split(string(b), "\n") {
		if line == "populated 0" {
			return nil
		}
	}
	return errors.New("session cgroup still populated")
}
func (cg *containment) close() error {
	if cg.fd >= 0 {
		_ = unix.Close(cg.fd)
		cg.fd = -1
	}
	var out error
	for _, p := range []string{cg.guest, cg.launcher, cg.dir} {
		if e := os.Remove(p); e != nil && !os.IsNotExist(e) {
			out = errors.Join(out, e)
		}
	}
	return out
}
func waitEmpty(cg *containment) error {
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if cg.empty() == nil {
			return nil
		}
		time.Sleep(50 * time.Millisecond)
	}
	return cg.empty()
}
func runSession(c sessionConfig, check core.Checker) (ret error) {
	if e := fixtureDir(c.Fixture); e != nil {
		return e
	}
	if c.Lease.Device != "fixture-device" {
		return errors.New("permit belongs to a different device")
	}
	if e := c.Lease.Validate(time.Now()); e != nil {
		return e
	}
	if e := check.Check(context.Background(), c.Lease); e != nil {
		return e
	}
	// This helper was launched with CLONE_NEWNS. Do not make a host-wide mount.
	ownNS, e := os.Readlink("/proc/self/ns/mnt")
	if e != nil {
		return e
	}
	initNS, e := os.Readlink("/proc/1/ns/mnt")
	if e != nil || ownNS == initNS {
		return errors.New("private mount namespace required")
	}
	if e = unix.Mount("", "/", "", unix.MS_REC|unix.MS_PRIVATE, ""); e != nil {
		return e
	}
	sessionDir := filepath.Join(c.Fixture, "session-"+c.Lease.ID)
	// The parent created a unique, private session directory and config.
	if s, e := os.Lstat(sessionDir); e != nil || !s.IsDir() || s.Mode().Perm() != 0710 || s.Sys().(*syscall.Stat_t).Uid != 0 || s.Sys().(*syscall.Stat_t).Gid != mappedRoot {
		return errors.New("invalid session directory")
	}
	workspace := filepath.Join(c.Fixture, "workspaces", c.Lease.Workspace)
	if s, e := os.Lstat(workspace); e != nil || !s.IsDir() || s.Sys().(*syscall.Stat_t).Uid != mappedAgent {
		return errors.New("invalid owned workspace")
	}
	bin := filepath.Join(sessionDir, "crun")
	data, e := runtimeassets.Crun()
	if e != nil {
		return e
	}
	if e = put(bin, data, 0700); e != nil {
		return e
	}
	root := filepath.Join(sessionDir, "rootfs")
	if e = baseRootfs(root); e != nil {
		return e
	}
	stage := ""
	if c.Lease.Mode != core.NoDirectory {
		stage = filepath.Join(sessionDir, "stage")
		if e = mkdirTraverse(stage); e != nil {
			return e
		}
		if e = sealSource(filepath.Join(c.Fixture, "approved"), c.Lease.Directory, stage, c.Lease.Mode == core.ReadOnly); e != nil {
			return e
		}
		defer func() { ret = errors.Join(ret, unix.Unmount(stage, 0)) }()
	}
	cg, e := createContainment(c.Lease.ID)
	if e != nil {
		return e
	}
	defer func() { ret = errors.Join(ret, cg.close()) }()
	if e = putJSON(filepath.Join(sessionDir, "config.json"), oci(c, workspace, stage, "/"+filepath.Base(cg.guestParent())+"/guest")); e != nil {
		return e
	}
	runtimeRoot := filepath.Join(sessionDir, "runtime")
	if e = mkdir(runtimeRoot, 0700); e != nil {
		return e
	}
	// Re-check immediately before execution: staging itself never grants authority.
	if e = check.Check(context.Background(), c.Lease); e != nil {
		return e
	}
	prefix := []string{"--root", runtimeRoot, "--cgroup-manager", "cgroupfs"}
	args := append(append([]string{}, prefix...), "run", "--bundle", sessionDir, c.Lease.ID)
	cmd := exec.Command(bin, args...)
	cmd.Dir = sessionDir
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	// Atomically start the runtime inside an owned launcher child cgroup. All
	// runtime descendants and the OCI guest are inside the outer kill boundary.
	cmd.SysProcAttr = &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: cg.fd}
	if e = cmd.Start(); e != nil {
		return fmt.Errorf("atomic cgroup launch unavailable: %w", e)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	var workload error
	revoked := false
loop:
	for {
		select {
		case workload = <-done:
			break loop
		case <-tick.C:
			if e = check.Check(context.Background(), c.Lease); e != nil {
				revoked = true
				fmt.Fprintln(os.Stderr, "AAG2 lease lost; terminating the entire owned cgroup.")
				if e = cg.kill(); e != nil {
					return fmt.Errorf("critical: cgroup kill failed: %w", e)
				}
				select {
				case <-done:
				case <-time.After(3 * time.Second):
					return errors.New("critical: runtime did not terminate")
				}
				break loop
			}
		}
	}
	// Even when OCI exit was normal, do not leave detached descendants.
	if cg.empty() != nil {
		if e = cg.kill(); e != nil {
			return e
		}
	}
	if e = waitEmpty(cg); e != nil {
		return e
	}
	// Runtime housekeeping only; cgroup has been verified empty before cleanup.
	cleanupCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	cleanup := exec.CommandContext(cleanupCtx, bin, append(append([]string{}, prefix...), "delete", "--force", c.Lease.ID)...)
	cleanup.Env = cmd.Env
	_ = cleanup.Run()
	if _, e = os.Stat(filepath.Join(runtimeRoot, c.Lease.ID)); !os.IsNotExist(e) {
		return errors.New("runtime state still present")
	}
	if revoked {
		return errors.New("session revoked or expired; cgroup empty")
	}
	return workload
}
func (cg *containment) guestParent() string { return filepath.Dir(cg.guest) }
