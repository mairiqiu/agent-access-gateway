//go:build linux && amd64

// Package cgroup owns a single delegated cgroup v2 subtree. Revocation never
// uses kill(PID). On kernels without cgroup.kill, freeze the private subtree,
// acquire pidfds for all tasks while frozen, verify exact membership, signal,
// then verify populated=0. No untrusted process can migrate across that boundary.
package cgroup

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"example.org/aag-host/internal/hub"
	"golang.org/x/sys/unix"
)

const Root = "/sys/fs/cgroup"
const Unit = "aag-host.service"
const maxProcesses = 256

func isGroupPath(p string) bool {
	return filepath.IsAbs(p) && filepath.Clean(p) == p && strings.HasPrefix(p, Root+"/") && !strings.ContainsAny(p, "\x00\r\n")
}
func rootGroup(name string) (string, error) {
	b, e := os.ReadFile("/proc/" + name + "/cgroup")
	if e != nil {
		return "", e
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "0::") {
			p := strings.TrimPrefix(line, "0::")
			if !filepath.IsAbs(p) || filepath.Clean(p) != p {
				return "", errors.New("invalid unified cgroup path")
			}
			return filepath.Join(Root, p), nil
		}
	}
	return "", errors.New("no unified cgroup v2 membership")
}
func Member(pid int) (string, error) {
	if pid <= 0 {
		return "", errors.New("invalid pid")
	}
	return rootGroup(strconv.Itoa(pid))
}
func events(dir string) (map[string]int, error) {
	b, e := os.ReadFile(filepath.Join(dir, "cgroup.events"))
	if e != nil {
		return nil, e
	}
	m := map[string]int{}
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(line)
		if len(f) != 2 {
			continue
		}
		v, e := strconv.Atoi(f[1])
		if e != nil {
			return nil, e
		}
		m[f[0]] = v
	}
	if _, ok := m["populated"]; !ok {
		return nil, errors.New("missing cgroup populated state")
	}
	return m, nil
}
func writeControl(dir, file, value string) error {
	return os.WriteFile(filepath.Join(dir, file), []byte(value), 0)
}
func validDir(p string) error {
	if !isGroupPath(p) {
		return errors.New("not an owned child cgroup")
	}
	st, e := os.Lstat(p)
	if e != nil {
		return e
	}
	if !st.IsDir() || st.Sys().(*syscall.Stat_t).Uid != 0 {
		return errors.New("cgroup must be root owned")
	}
	var stat unix.Statfs_t
	if e = unix.Statfs(p, &stat); e != nil {
		return e
	}
	if stat.Type != unix.CGROUP2_SUPER_MAGIC {
		return errors.New("cgroup v2 required")
	}
	return nil
}

type Manager struct{ root string }

// Adopt only the configured systemd unit's own delegated subtree. No global
// controller configuration. Move just the daemon into a supervisor child.
func FromSystemd() (*Manager, error) {
	if os.Geteuid() != 0 {
		return nil, errors.New("root service required")
	}
	own, e := Member(os.Getpid())
	if e != nil {
		return nil, e
	}
	if filepath.Base(own) != Unit {
		return nil, fmt.Errorf("not in delegated %s cgroup", Unit)
	}
	if e = validDir(own); e != nil {
		return nil, e
	}
	supervisor := filepath.Join(own, "supervisor")
	if e = os.Mkdir(supervisor, 0755); e != nil && !os.IsExist(e) {
		return nil, e
	}
	if e = validDir(supervisor); e != nil {
		return nil, e
	}
	if e = writeControl(supervisor, "cgroup.procs", strconv.Itoa(os.Getpid())); e != nil {
		return nil, e
	}
	if current, e := Member(os.Getpid()); e != nil || current != supervisor {
		return nil, errors.New("failed to enter service-owned supervisor")
	}
	if e = enable(own); e != nil {
		return nil, e
	}
	return &Manager{own}, nil
}

// A deliberately separate constructor for an explicitly enabled disposable VM.
func TestManager() (*Manager, error) {
	if os.Geteuid() != 0 || os.Getenv("AAG_HOST_VM_TEST") != "1" {
		return nil, errors.New("not an explicitly enabled test VM")
	}
	id, e := hub.RandomID()
	if e != nil {
		return nil, e
	}
	p := filepath.Join(Root, "aag-host-test-"+id)
	if e = os.Mkdir(p, 0755); e != nil {
		return nil, e
	}
	if e = validDir(p); e != nil {
		_ = os.Remove(p)
		return nil, e
	}
	if e = enable(p); e != nil {
		_ = os.Remove(p)
		return nil, e
	}
	return &Manager{p}, nil
}
func enable(p string) error {
	b, e := os.ReadFile(filepath.Join(p, "cgroup.controllers"))
	if e != nil {
		return e
	}
	have := map[string]bool{}
	for _, v := range strings.Fields(string(b)) {
		have[v] = true
	}
	if !have["memory"] || !have["pids"] {
		return errors.New("memory and pids controllers required")
	}
	return writeControl(p, "cgroup.subtree_control", "+memory +pids")
}
func (m *Manager) Path() string { return m.root }
func (m *Manager) CloseTest() error {
	if os.Getenv("AAG_HOST_VM_TEST") != "1" || filepath.Dir(m.root) != Root || !strings.HasPrefix(filepath.Base(m.root), "aag-host-test-") {
		return errors.New("not test manager")
	}
	return os.Remove(m.root)
}

type Group struct {
	mu                   sync.Mutex
	dir, launcher, guest string
	fd                   int
	launched, stopped    bool
	forceFreeze          bool
}

func (m *Manager) Create(id string, forceFreeze bool) (*Group, error) {
	if !hub.ValidID(id) {
		return nil, errors.New("invalid runtime id")
	}
	if forceFreeze && os.Getenv("AAG_HOST_VM_TEST") != "1" {
		return nil, errors.New("test override forbidden")
	}
	if e := validDir(m.root); e != nil {
		return nil, e
	}
	p := filepath.Join(m.root, "session-"+id)
	g := &Group{dir: p, launcher: filepath.Join(p, "launcher"), guest: filepath.Join(p, "guest"), fd: -1, forceFreeze: forceFreeze}
	if e := os.Mkdir(p, 0755); e != nil {
		return nil, e
	}
	success := false
	defer func() {
		if !success {
			_ = g.Close()
		}
	}()
	if e := enable(p); e != nil {
		return nil, e
	}
	if e := writeControl(p, "pids.max", "128"); e != nil {
		return nil, e
	}
	if e := writeControl(p, "memory.max", strconv.Itoa(192<<20)); e != nil {
		return nil, e
	}
	if e := g.checkKillFeature(); e != nil {
		return nil, e
	}
	if e := os.Mkdir(g.launcher, 0755); e != nil {
		return nil, e
	}
	fd, e := unix.Open(g.launcher, unix.O_RDONLY|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if e != nil {
		return nil, e
	}
	g.fd = fd
	success = true
	return g, nil
}
func (g *Group) checkKillFeature() error {
	if !g.forceFreeze {
		if _, e := os.Stat(filepath.Join(g.dir, "cgroup.kill")); e == nil {
			return nil
		} else if !os.IsNotExist(e) {
			return e
		}
	}
	if _, e := os.Stat(filepath.Join(g.dir, "cgroup.freeze")); e != nil {
		return errors.New("neither cgroup.kill nor cgroup v2 freezer available")
	}
	pidfd, e := unix.PidfdOpen(os.Getpid(), 0)
	if e != nil {
		return fmt.Errorf("pidfd required for freezer fallback: %w", e)
	}
	defer unix.Close(pidfd)
	if e = unix.PidfdSendSignal(pidfd, 0, nil, 0); e != nil {
		return fmt.Errorf("pidfd signal is unavailable: %w", e)
	}
	if ev, e := events(g.dir); e != nil {
		return e
	} else if _, ok := ev["frozen"]; !ok {
		return errors.New("cgroup freezer state missing")
	}
	return nil
}
func (g *Group) Path() string      { return g.dir }
func (g *Group) GuestPath() string { return strings.TrimPrefix(g.guest, Root) }
func (g *Group) Launch(cmd *exec.Cmd, privateMount bool) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.stopped || g.launched || g.fd < 0 {
		return errors.New("group launch not permitted")
	}
	if e := g.checkKillFeature(); e != nil {
		return e
	}
	// clone3(CLONE_INTO_CGROUP): no process ever executes outside the owned
	// boundary. No fallback to cmd.Start() then echo PID into cgroup.procs.
	if cmd.SysProcAttr != nil {
		return errors.New("unexpected external process attributes")
	}
	attrs := &syscall.SysProcAttr{UseCgroupFD: true, CgroupFD: g.fd}
	if privateMount {
		attrs.Cloneflags = unix.CLONE_NEWNS
	}
	cmd.SysProcAttr = attrs
	if e := cmd.Start(); e != nil {
		return fmt.Errorf("atomic cgroup launch failed: %w", e)
	}
	g.launched = true
	return nil
}
func waitEvent(ctx context.Context, p, key string, want int) error {
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for {
		ev, e := events(p)
		if e != nil {
			return e
		}
		if v, ok := ev[key]; ok && v == want {
			return nil
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("cgroup %s not confirmed %d: %w", key, want, ctx.Err())
		case <-ticker.C:
		}
	}
}
func (g *Group) Empty() error {
	ev, e := events(g.dir)
	if e != nil {
		return e
	}
	if ev["populated"] != 0 {
		return errors.New("cgroup remains populated")
	}
	return nil
}
func (g *Group) Kill(ctx context.Context) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.stopped = true
	if g.Empty() == nil {
		return nil
	}
	if !g.forceFreeze {
		if _, e := os.Stat(filepath.Join(g.dir, "cgroup.kill")); e == nil {
			if e = writeControl(g.dir, "cgroup.kill", "1"); e != nil {
				return fmt.Errorf("atomic cgroup.kill failed: %w", e)
			}
			return waitEvent(ctx, g.dir, "populated", 0)
		} else if !os.IsNotExist(e) {
			return e
		}
	}
	return g.freezeKill(ctx)
}
func descendants(dir string) ([]string, error) {
	var paths []string
	e := filepath.WalkDir(dir, func(p string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if d.Type()&os.ModeSymlink != 0 {
			return errors.New("unexpected symlink in cgroup")
		}
		if d.IsDir() {
			if len(paths) >= 64 {
				return errors.New("too many nested cgroups")
			}
			paths = append(paths, p)
		}
		return nil
	})
	return paths, e
}
func guardedPIDs(dir string) ([]int, error) {
	ps, e := descendants(dir)
	if e != nil {
		return nil, e
	}
	seen := map[int]bool{}
	var ids []int
	for _, p := range ps {
		b, e := os.ReadFile(filepath.Join(p, "cgroup.procs"))
		if e != nil {
			return nil, e
		}
		for _, s := range strings.Fields(string(b)) {
			pid, e := strconv.Atoi(s)
			if e != nil || pid <= 0 {
				return nil, errors.New("invalid cgroup pid")
			}
			if !seen[pid] {
				if len(ids) >= maxProcesses {
					return nil, errors.New("unexpected process count")
				}
				seen[pid] = true
				ids = append(ids, pid)
			}
		}
	}
	return ids, nil
}
func under(dir, p string) bool { return p == dir || strings.HasPrefix(p, dir+"/") }

// Fatal signals may cause a transient change in the frozen event while a
// task exits. Re-confirm frozen or already empty, while the parent's freeze
// request remains set. Never unfreeze to finish revocation.
func (g *Group) frozenOrEmpty(ctx context.Context) (bool, error) {
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		request, e := os.ReadFile(filepath.Join(g.dir, "cgroup.freeze"))
		if e != nil {
			return false, e
		}
		if strings.TrimSpace(string(request)) != "1" {
			return false, errors.New("owned freeze request was removed")
		}
		ev, e := events(g.dir)
		if e != nil {
			return false, e
		}
		if ev["populated"] == 0 {
			return true, nil
		}
		if ev["frozen"] == 1 {
			return false, nil
		}
		select {
		case <-ctx.Done():
			return false, ctx.Err()
		case <-tick.C:
		}
	}
}
func (g *Group) freezeKill(ctx context.Context) error {
	// A failure leaves freeze requested and no further launch permitted.
	if e := writeControl(g.dir, "cgroup.freeze", "1"); e != nil {
		return e
	}
	for {
		empty, e := g.frozenOrEmpty(ctx)
		if e != nil {
			return e
		}
		if empty {
			return nil
		}
		ids, e := guardedPIDs(g.dir)
		if e != nil {
			return e
		}
		for _, pid := range ids {
			if e = ctx.Err(); e != nil {
				return e
			}
			fd, e := unix.PidfdOpen(pid, 0)
			if errors.Is(e, unix.ESRCH) {
				continue
			}
			if e != nil {
				return e
			}
			empty, e = g.frozenOrEmpty(ctx)
			if e != nil || empty {
				_ = unix.Close(fd)
				return e
			}
			// Check membership AFTER opening the pidfd and confirming freeze. A
			// recycled PID outside our private group is never a signal target.
			p, e := Member(pid)
			if os.IsNotExist(e) || errors.Is(e, unix.ESRCH) {
				_ = unix.Close(fd)
				continue
			}
			if e != nil {
				_ = unix.Close(fd)
				return e
			}
			if !under(g.dir, p) {
				_ = unix.Close(fd)
				continue
			}
			e = unix.PidfdSendSignal(fd, unix.SIGKILL, nil, 0)
			_ = unix.Close(fd)
			if e != nil && !errors.Is(e, unix.ESRCH) {
				return e
			}
		}
		// Tasks killed while frozen may leave asynchronously. Re-enumerate if
		// anything remains rather than assuming the first enumeration was full.
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(10 * time.Millisecond):
		}
	}
}
func (g *Group) Close() error {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.stopped = true
	if g.fd >= 0 {
		_ = unix.Close(g.fd)
		g.fd = -1
	}
	if e := g.Empty(); e != nil {
		return e
	}
	dirs, e := descendants(g.dir)
	if e != nil {
		return e
	}
	for i := len(dirs) - 1; i >= 0; i-- {
		if e = os.Remove(dirs[i]); e != nil {
			return e
		}
	}
	return nil
}

// Recover stale runtime groups in this service-owned unit only. Failure
// aborts daemon startup rather than reuse a workspace with surviving tasks.
func (m *Manager) Recover(ctx context.Context) error {
	entries, e := os.ReadDir(m.root)
	if e != nil {
		return e
	}
	for _, entry := range entries {
		if !entry.IsDir() || entry.Name() == "supervisor" {
			continue
		}
		name := strings.TrimPrefix(entry.Name(), "session-")
		if !strings.HasPrefix(entry.Name(), "session-") || !hub.ValidID(name) {
			return errors.New("unexpected cgroup child; refuse recovery")
		}
		p := filepath.Join(m.root, entry.Name())
		if e = validDir(p); e != nil {
			return e
		}
		g := &Group{dir: p, launcher: filepath.Join(p, "launcher"), guest: filepath.Join(p, "guest"), fd: -1}
		if e = g.Kill(ctx); e != nil {
			return fmt.Errorf("stale session cannot be terminated: %w", e)
		}
		if e = g.Close(); e != nil {
			return e
		}
	}
	return nil
}
