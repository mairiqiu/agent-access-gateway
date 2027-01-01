//go:build linux && amd64

package sandbox

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"

	"example.org/aag-host/internal/cgroup"
	"example.org/aag-host/internal/hub"
	"example.org/aag-host/runtimeassets"
	"golang.org/x/sys/unix"
)

const RunRoot = "/var/lib/aag/runs"

type Mapping struct {
	Root uint32 `json:"root"`
	User uint32 `json:"user"`
}
type AllowedDirectory struct {
	Path    string   `json:"path"`
	MaxMode hub.Mode `json:"max_mode"`
}
type Grant struct {
	ResourceID string   `json:"resource_id"`
	Path       string   `json:"path"`
	Mode       hub.Mode `json:"mode"`
}
type Config struct {
	RunID       string   `json:"run_id"`
	RunDir      string   `json:"run_dir"`
	Workspace   string   `json:"workspace"`
	Mapping     Mapping  `json:"mapping"`
	GroupGuest  string   `json:"group_guest"`
	GuestSocket string   `json:"guest_socket,omitempty"`
	Grants      []Grant  `json:"grants"`
	Args        []string `json:"args"`
}

func (m Mapping) Valid() bool { return m.Root >= 65536 && m.User == m.Root+1 && m.User < 4294967294 }
func ResolveGrants(leases []hub.Grant, allow map[string]AllowedDirectory) ([]Grant, error) {
	if len(leases) > 32 {
		return nil, errors.New("grant limit")
	}
	seen := map[string]bool{}
	out := []Grant{}
	for _, l := range leases {
		a, ok := allow[l.ResourceID]
		if !ok || !hub.ValidID(l.ResourceID) || !hub.ValidPath(l.Path) || a.Path != l.Path || l.MountPath != "/aag/grants/"+l.ResourceID || seen[l.ResourceID] || (a.MaxMode != hub.ReadOnly && a.MaxMode != hub.ReadWrite) || (l.Mode != hub.ReadOnly && l.Mode != hub.ReadWrite) || (l.Mode == hub.ReadWrite && a.MaxMode != hub.ReadWrite) {
			return nil, errors.New("Hub directory grant is not exactly in host-local allowlist")
		}
		seen[l.ResourceID] = true
		out = append(out, Grant{l.ResourceID, l.Path, l.Mode})
	}
	return out, nil
}
func put(p string, b []byte, m os.FileMode) error {
	f, e := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, m)
	if e != nil {
		return e
	}
	_, w := f.Write(b)
	return errors.Join(w, f.Chmod(m), f.Sync(), f.Close())
}
func privateMode(p string, m os.FileMode, uid, gid int) error {
	st, e := os.Lstat(p)
	if e != nil {
		return e
	}
	s, ok := st.Sys().(*syscall.Stat_t)
	if !ok || !st.IsDir() || st.Mode().Perm() != m || int(s.Uid) != uid || int(s.Gid) != gid {
		return fmt.Errorf("unexpected ownership/mode: %s", p)
	}
	return nil
}
func SafeRun(id, dir string) bool { return hub.ValidID(id) && dir == filepath.Join(RunRoot, "run-"+id) }
func PrepareRun(id string, m Mapping) (string, error) {
	if !hub.ValidID(id) || !m.Valid() {
		return "", errors.New("invalid run scope")
	}
	var fs unix.Statfs_t
	if e := unix.Statfs(RunRoot, &fs); e != nil || fs.Flags&unix.ST_NOEXEC != 0 {
		return "", fmt.Errorf("AAG executable run directory is unavailable or mounted noexec: %v", e)
	}
	dir := filepath.Join(RunRoot, "run-"+id)
	if e := os.Mkdir(dir, 0700); e != nil {
		return "", e
	}
	if e := os.Chown(dir, 0, int(m.Root)); e != nil {
		return "", e
	}
	if e := os.Chmod(dir, 0710); e != nil {
		return "", e
	}
	return dir, nil
}
func WriteConfig(c Config) (string, error) {
	if !SafeRun(c.RunID, c.RunDir) || !c.Mapping.Valid() {
		return "", errors.New("invalid exact run path")
	}
	if e := privateMode(c.RunDir, 0710, 0, int(c.Mapping.Root)); e != nil {
		return "", e
	}
	b, e := json.Marshal(c)
	if e != nil {
		return "", e
	}
	p := filepath.Join(c.RunDir, "runtime.json")
	return p, put(p, b, 0600)
}
func readSmall(p string, max int64) ([]byte, error) {
	f, e := os.Open(p)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, max+1))
	if e != nil || int64(len(b)) > max {
		return nil, errors.New("file too large")
	}
	return b, nil
}

// Open from "/" without symlinks or magic links. The explicitly configured
// approved path may be a mount root (e.g. NAS data partition); nested mount
// imports are never allowed. No recursive chmod/chown of source data.
func OpenSource(p string) (int, error) {
	if !hub.ValidPath(p) {
		return -1, errors.New("invalid canonical absolute directory")
	}
	root, e := unix.Open("/", unix.O_PATH|unix.O_DIRECTORY|unix.O_CLOEXEC, 0)
	if e != nil {
		return -1, e
	}
	defer unix.Close(root)
	fd, e := unix.Openat2(root, strings.TrimPrefix(p, "/"), &unix.OpenHow{Flags: unix.O_PATH | unix.O_DIRECTORY | unix.O_CLOEXEC, Resolve: unix.RESOLVE_BENEATH | unix.RESOLVE_NO_SYMLINKS | unix.RESOLVE_NO_MAGICLINKS})
	if e != nil {
		return -1, fmt.Errorf("safe directory open: %w", e)
	}
	actual, e := os.Readlink(fmt.Sprintf("/proc/self/fd/%d", fd))
	if e != nil || actual != p {
		_ = unix.Close(fd)
		return -1, errors.New("directory identity changed")
	}
	if e = RejectNested(p); e != nil {
		_ = unix.Close(fd)
		return -1, e
	}
	return fd, nil
}
func decodeMountPath(s string) string {
	return strings.NewReplacer("\\040", " ", "\\011", "\t", "\\012", "\n", "\\134", "\\").Replace(s)
}
func RejectNested(p string) error {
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
		if strings.HasPrefix(mp, p+"/") {
			return errors.New("approved directory contains a nested mount")
		}
	}
	return nil
}
func bindSource(staging string, g Grant, m Mapping) error {
	fd, e := OpenSource(g.Path)
	if e != nil {
		return e
	}
	defer unix.Close(fd)
	if e = os.Mkdir(staging, 0700); e != nil {
		return e
	}
	if e = os.Chown(staging, 0, int(m.Root)); e != nil {
		return e
	}
	if e = os.Chmod(staging, 0710); e != nil {
		return e
	}
	// Pin source by descriptor in this private mount namespace; non-recursive
	// bind excludes even a submount added concurrently after validation.
	if e = unix.Mount(fmt.Sprintf("/proc/self/fd/%d", fd), staging, "", unix.MS_BIND, ""); e != nil {
		return e
	}
	flags := uintptr(unix.MS_BIND | unix.MS_REMOUNT | unix.MS_NOSUID | unix.MS_NODEV | unix.MS_NOEXEC)
	if g.Mode == hub.ReadOnly {
		flags |= unix.MS_RDONLY
	}
	if e = unix.Mount("", staging, "", flags, ""); e != nil {
		return e
	}
	return nil
}
func rootfs(c Config) error {
	p := filepath.Join(c.RunDir, "rootfs")
	if e := os.Mkdir(p, 0755); e != nil {
		return e
	}
	if e := os.Chmod(p, 0755); e != nil {
		return e
	}
	for _, n := range []string{"bin", "proc", "dev", "tmp", "workspace", "aag", "aag/grants"} {
		if e := os.Mkdir(filepath.Join(p, n), 0755); e != nil {
			return e
		}
		if e := os.Chmod(filepath.Join(p, n), 0755); e != nil {
			return e
		}
	}
	for _, g := range c.Grants {
		if e := os.Mkdir(filepath.Join(p, "aag/grants", g.ResourceID), 0755); e != nil {
			return e
		}
		if e := os.Chmod(filepath.Join(p, "aag/grants", g.ResourceID), 0755); e != nil {
			return e
		}
	}
	if c.GuestSocket != "" {
		if e := put(filepath.Join(p, "aag/control.sock"), nil, 0600); e != nil {
			return e
		}
	}
	bb, e := runtimeassets.Busybox()
	if e != nil {
		return e
	}
	if e = put(filepath.Join(p, "bin/busybox"), bb, 0755); e != nil {
		return e
	}
	guest, e := runtimeassets.Guest()
	if e != nil {
		return e
	}
	if e = put(filepath.Join(p, "bin/aag"), guest, 0755); e != nil {
		return e
	}
	// Probe is accepted as a command only in the explicit disposable VM test.
	if os.Getenv("AAG_HOST_VM_TEST") == "1" && runtimeassets.ProbeEmbedded() {
		probe, e := runtimeassets.FDProbe()
		if e != nil {
			return e
		}
		if e = put(filepath.Join(p, "bin/fdcheck"), probe, 0755); e != nil {
			return e
		}
	}
	for _, n := range strings.Fields("sh cat ls touch mkdir sleep id readlink wc head grep stat env true false test printf ln rm cp mv pwd chmod find awk sed sort cut tr tail date tar gzip sha256sum base64") {
		if e = os.Symlink("busybox", filepath.Join(p, "bin", n)); e != nil {
			return e
		}
	}
	return filepath.Walk(p, func(p string, _ os.FileInfo, e error) error {
		if e != nil {
			return e
		}
		return os.Lchown(p, int(c.Mapping.Root), int(c.Mapping.Root))
	})
}

type obj = map[string]any

func mount(dst, typ, src string, opts ...string) obj {
	return obj{"destination": dst, "type": typ, "source": src, "options": opts}
}
func OCI(c Config, stages []string) obj {
	mounts := []obj{
		mount("/proc", "proc", "proc", "nosuid", "noexec", "nodev", "ro"),
		mount("/dev", "tmpfs", "tmpfs", "nosuid", "noexec", "mode=755", "size=1048576"),
		mount("/tmp", "tmpfs", "tmpfs", "nosuid", "nodev", "noexec", "mode=1777", "size=16777216"),
		mount("/workspace", "bind", c.Workspace, "bind", "rw", "nosuid", "nodev"),
	}
	for i, g := range c.Grants {
		mounts = append(mounts, mount("/aag/grants/"+g.ResourceID, "bind", stages[i], "bind", string(g.Mode), "nosuid", "nodev", "noexec"))
	}
	if c.GuestSocket != "" {
		mounts = append(mounts, mount("/aag/control.sock", "bind", c.GuestSocket, "bind", "ro", "nosuid", "nodev", "noexec"))
	}
	ns := []obj{}
	for _, n := range strings.Fields("pid mount user network ipc uts cgroup") {
		ns = append(ns, obj{"type": n})
	}
	blocked := strings.Fields("mount umount2 pivot_root fsopen fsconfig fsmount move_mount open_tree mount_setattr open_by_handle_at name_to_handle_at setns unshare bpf perf_event_open keyctl add_key request_key ptrace process_vm_readv process_vm_writev reboot init_module finit_module delete_module kexec_load kexec_file_load swapon swapoff io_uring_setup io_uring_enter io_uring_register userfaultfd fanotify_init")
	sec := []obj{{"names": blocked, "action": "SCMP_ACT_ERRNO", "errnoRet": 1}, {"names": []string{"clone3"}, "action": "SCMP_ACT_ERRNO", "errnoRet": 38},
		// Guest only needs AF_UNIX for the narrow request broker. No network
		// socket families, including AF_VSOCK; network namespace is also isolated.
		{"names": []string{"socket", "socketpair"}, "action": "SCMP_ACT_ERRNO", "errnoRet": 1, "args": []obj{{"index": 0, "value": uint64(unix.AF_UNIX), "op": "SCMP_CMP_NE"}}},
	}
	for _, flag := range []uint64{unix.CLONE_NEWNS, unix.CLONE_NEWUSER, unix.CLONE_NEWNET, unix.CLONE_NEWPID, unix.CLONE_NEWIPC, unix.CLONE_NEWUTS, unix.CLONE_NEWCGROUP} {
		sec = append(sec, obj{"names": []string{"clone"}, "action": "SCMP_ACT_ERRNO", "errnoRet": 1, "args": []obj{{"index": 0, "value": flag, "valueTwo": flag, "op": "SCMP_CMP_MASKED_EQ"}}})
	}
	return obj{
		"ociVersion": "1.0.2", "hostname": "aag-workspace", "root": obj{"path": "rootfs", "readonly": true},
		"process": obj{"terminal": false, "user": obj{"uid": 1000, "gid": 1000}, "args": c.Args, "env": []string{"PATH=/bin", "HOME=/workspace", "TERM=dumb"}, "cwd": "/workspace", "noNewPrivileges": true, "capabilities": obj{"bounding": []string{}, "effective": []string{}, "inheritable": []string{}, "permitted": []string{}, "ambient": []string{}}, "rlimits": []obj{{"type": "RLIMIT_NOFILE", "hard": 128, "soft": 128}}},
		"mounts":  mounts,
		"linux": obj{"rootfsPropagation": "private", "namespaces": ns,
			"uidMappings": []obj{{"containerID": 0, "hostID": c.Mapping.Root, "size": 1}, {"containerID": 1000, "hostID": c.Mapping.User, "size": 1}},
			"gidMappings": []obj{{"containerID": 0, "hostID": c.Mapping.Root, "size": 1}, {"containerID": 1000, "hostID": c.Mapping.User, "size": 1}},
			"cgroupsPath": c.GroupGuest,
			"resources":   obj{"memory": obj{"limit": int64(64 << 20)}, "pids": obj{"limit": 32}},
			"seccomp":     obj{"defaultAction": "SCMP_ACT_ALLOW", "architectures": []string{"SCMP_ARCH_X86_64"}, "syscalls": sec},
			"maskedPaths": []string{"/proc/kcore", "/proc/keys", "/proc/timer_list", "/proc/sched_debug"}},
	}
}
func Helper(configPath string) error {
	if os.Geteuid() != 0 {
		return errors.New("internal runtime helper requires root")
	}
	st, e := os.Lstat(configPath)
	if e != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0 {
		return errors.New("not a root-private runtime config")
	}
	b, e := readSmall(configPath, 64<<10)
	if e != nil {
		return e
	}
	var c Config
	if e = json.Unmarshal(b, &c); e != nil {
		return e
	}
	if !SafeRun(c.RunID, c.RunDir) || configPath != filepath.Join(c.RunDir, "runtime.json") || !c.Mapping.Valid() || len(c.Grants) > 32 || len(c.Args) < 1 {
		return errors.New("invalid runtime scope")
	}
	if c.Args[0] != "/bin/sh" && (os.Getenv("AAG_HOST_VM_TEST") != "1" || c.Args[0] != "/bin/fdcheck") {
		return errors.New("invalid guest entry")
	}
	if e = privateMode(c.RunDir, 0710, 0, int(c.Mapping.Root)); e != nil {
		return e
	}
	if e = privateMode(c.Workspace, 0750, int(c.Mapping.User), int(c.Mapping.Root)); e != nil {
		return e
	}
	if !strings.HasSuffix(c.GroupGuest, "/session-"+c.RunID+"/guest") || filepath.Clean(c.GroupGuest) != c.GroupGuest {
		return errors.New("invalid exact guest cgroup")
	}
	group := filepath.Join(cgroup.Root, filepath.Dir(c.GroupGuest))
	own, e := cgroup.Member(os.Getpid())
	if e != nil || own != filepath.Join(group, "launcher") {
		return errors.New("runtime helper not atomically in owned launcher")
	}
	self, e := os.Readlink("/proc/self/ns/mnt")
	if e != nil {
		return e
	}
	init, e := os.Readlink("/proc/1/ns/mnt")
	if e != nil || self == init {
		return errors.New("private mount namespace required")
	}
	if e = unix.Mount("", "/", "", unix.MS_REC|unix.MS_PRIVATE, ""); e != nil {
		return e
	}
	// Socket is the only host IPC intentionally mounted into the guest.
	if c.GuestSocket != "" {
		st, e := os.Lstat(c.GuestSocket)
		if e != nil || c.GuestSocket != filepath.Join(c.RunDir, "request.sock") || st.Mode()&os.ModeSocket == 0 || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != c.Mapping.User {
			return errors.New("invalid per-session request socket")
		}
	}
	stages := []string{}
	ids := map[string]bool{}
	for _, g := range c.Grants {
		if !hub.ValidID(g.ResourceID) || ids[g.ResourceID] || !hub.ValidPath(g.Path) || (g.Mode != hub.ReadOnly && g.Mode != hub.ReadWrite) {
			return errors.New("invalid mount grant")
		}
		ids[g.ResourceID] = true
		stage := filepath.Join(c.RunDir, "mount-"+g.ResourceID)
		if e = bindSource(stage, g, c.Mapping); e != nil {
			return e
		}
		stages = append(stages, stage)
	}
	if e = rootfs(c); e != nil {
		return e
	}
	runtime, e := runtimeassets.Crun()
	if e != nil {
		return e
	}
	// Upstream crun 1.32 recognizes a fully sealed memfd as self-cloned:
	// src/libcrun/cloned_binary.c is_self_cloned compares these exact seals.
	// Start the verified bytes this way directly, avoiding old-kernel tmpfs
	// O_PATH re-exec bugs. Do not expose the FD to the guest or override host
	// memfd-execution policy. Any failure is a hard failure, not a fallback
	// to a writable executable. The helper keeps the CLOEXEC FD until exit.
	fd, e := unix.MemfdCreate("aag-verified-crun", unix.MFD_CLOEXEC|unix.MFD_ALLOW_SEALING)
	if e != nil {
		return fmt.Errorf("verified runtime memfd unavailable: %w", e)
	}
	rf := os.NewFile(uintptr(fd), "aag-verified-crun")
	defer rf.Close()
	if n, e := rf.Write(runtime); e != nil || n != len(runtime) {
		return errors.New("verified runtime memfd write failed")
	}
	if e = rf.Chmod(0500); e != nil {
		return e
	}
	const seals = unix.F_SEAL_SEAL | unix.F_SEAL_SHRINK | unix.F_SEAL_GROW | unix.F_SEAL_WRITE
	if _, e = unix.FcntlInt(rf.Fd(), unix.F_ADD_SEALS, seals); e != nil {
		return fmt.Errorf("verified runtime cannot be sealed: %w", e)
	}
	if got, e := unix.FcntlInt(rf.Fd(), unix.F_GET_SEALS, 0); e != nil || got != seals {
		return errors.New("verified runtime seal mismatch")
	}
	// Child resolves the parent-owned FD path when executing, but does not
	// inherit it. /proc/self/exe in crun now points at the sealed memfd.
	binary := fmt.Sprintf("/proc/%d/fd/%d", os.Getpid(), fd)
	runtimeRoot := filepath.Join(c.RunDir, "runtime")
	if e = os.Mkdir(runtimeRoot, 0700); e != nil {
		return e
	}
	raw, e := json.Marshal(OCI(c, stages))
	if e != nil {
		return e
	}
	if e = put(filepath.Join(c.RunDir, "config.json"), raw, 0600); e != nil {
		return e
	}
	cmd := exec.Command(binary, "--root", runtimeRoot, "--cgroup-manager", "cgroupfs", "run", "--bundle", c.RunDir, c.RunID)
	cmd.Args[0] = "crun"
	cmd.Dir = c.RunDir
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	return cmd.Run()
}

// Called only after the supervisor proved the workload cgroup is empty.
// Private mount namespace died with all launcher/guest processes; removing
// a remaining runtime state is limited to this root-managed run directory.
func Cleanup(c Config) error {
	if !SafeRun(c.RunID, c.RunDir) {
		return errors.New("refuse unsafe cleanup path")
	}
	if e := privateMode(c.RunDir, 0710, 0, int(c.Mapping.Root)); e != nil {
		return e
	}
	// A dead workload's runtime state may contain a stale numeric PID.
	// Never execute a runtime delete against that PID. All private mounts
	// died with the verified-empty launcher/guest cgroup; Group.Close owns
	// cgroup removal separately. The root-owned per-run directory is the
	// only remaining object. Refuse any host-visible mount before removing.
	if e := RejectNested(c.RunDir); e != nil {
		return e
	}
	return os.RemoveAll(c.RunDir)
}
