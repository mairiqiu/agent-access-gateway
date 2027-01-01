//go:build linux && amd64

package install

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"example.org/aag-host/internal/hostcfg"
	"example.org/aag-host/internal/sandbox"
	"example.org/aag-host/runtimeassets"
	"golang.org/x/sys/unix"
)

const journal = hostcfg.StateDir + "/install.pending.json"

type Entry struct {
	Path       string `json:"path"`
	Kind       string `json:"kind"`
	Mode       uint32 `json:"mode"`
	UID, GID   uint32
	Dev, Inode uint64
	Digest     string `json:"digest,omitempty"`
	Link       string `json:"link,omitempty"`
}
type Manifest struct {
	Version            int     `json:"version"`
	Status             string  `json:"status"`
	Entries            []Entry `json:"entries"`
	UID, GID           int
	UIDStart, UIDCount uint32
	UserCreated        bool
	UnitEnabled        bool
}

const unitContent = `[Unit]
Description=AAG Host (local isolated Agent executor)
After=network-online.target ssh.service
Wants=network-online.target
[Service]
Type=simple
ExecStart=/usr/local/libexec/aag/aag daemon
User=root
Group=root
Delegate=yes
KillMode=control-group
SendSIGKILL=yes
TimeoutStopSec=20
Restart=on-failure
RestartSec=3
RuntimeDirectory=aag
RuntimeDirectoryMode=0711
UMask=0077
LimitNOFILE=1024
[Install]
WantedBy=multi-user.target
`
const sshContent = `# AAG-owned match only. Root-only key lookup produces a one-use
# per-key forced command. The account shell is the guarded aag-shell, not sh.
Match User agent
    AuthorizedKeysFile none
    AuthorizedKeysCommand /usr/local/libexec/aag/aag lookup %u %t %k
    AuthorizedKeysCommandUser root
    AuthenticationMethods publickey
    PubkeyAuthentication yes
    PubkeyAcceptedKeyTypes ssh-ed25519
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    DisableForwarding yes
    AllowTcpForwarding no
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTunnel no
    PermitTTY no
    PermitUserRC no
    MaxSessions 1
Match all
`

func Plan() string {
	return "AAG Host install plan (no writes unless --apply):\n" +
		"  " + hostcfg.CLI + " -> " + hostcfg.Exec + "\n" +
		"  " + hostcfg.LibDir + " (root), " + hostcfg.ConfigDir + " (root), " + hostcfg.StateDir + " (root)\n" +
		"  create dedicated locked agent user/group, guarded shell " + hostcfg.Shell + "; reserve verified non-overlapping subordinate IDs\n" +
		"  " + hostcfg.SSHFile + " (only Match User agent); validate effective sshd config, reload active SSH unit only\n" +
		"  " + hostcfg.UnitFile + " (Delegated cgroup v2); enable/start only AAG\n" +
		"  record exact ownership/digests in " + hostcfg.ManifestFile + "; rollback owned objects on failure\n" +
		"  no default directory grants; pairing performed separately; no change to existing user keys/admin accounts."
}
func command(name string, args ...string) (string, error) {
	var binary string
	for _, d := range []string{"/usr/sbin", "/usr/bin", "/sbin", "/bin"} {
		p := filepath.Join(d, name)
		if st, e := os.Stat(p); e == nil && st.Mode().IsRegular() && st.Mode().Perm()&0111 != 0 && st.Sys().(*syscall.Stat_t).Uid == 0 {
			binary = p
			break
		}
	}
	if binary == "" {
		return "", fmt.Errorf("missing trusted system command %s", name)
	}
	c := exec.Command(binary, args...)
	c.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	b, e := c.CombinedOutput()
	if e != nil {
		return string(b), fmt.Errorf("%s %v: %w: %s", name, args, e, strings.TrimSpace(string(b)))
	}
	return string(b), nil
}
func exists(p string) (bool, error) {
	_, e := os.Lstat(p)
	if e == nil {
		return true, nil
	}
	if os.IsNotExist(e) {
		return false, nil
	}
	return false, e
}
func rootParent(p string) error {
	st, e := os.Lstat(p)
	if e != nil || !st.IsDir() || st.Sys().(*syscall.Stat_t).Uid != 0 || st.Mode().Perm()&0022 != 0 {
		return fmt.Errorf("parent must be root-owned and not group/world writable: %s", p)
	}
	return nil
}
func accountAbsent(kind string) error {
	c := exec.Command("getent", kind, hostcfg.User)
	c.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	e := c.Run()
	if e == nil {
		return fmt.Errorf("pre-existing %s agent; refuse adoption", kind)
	}
	ee, ok := e.(*exec.ExitError)
	if !ok || ee.ExitCode() != 2 {
		return fmt.Errorf("cannot verify %s absence: %w", kind, e)
	}
	return nil
}
func RangeAvailable(start, count uint32) error {
	a, b := uint64(start), uint64(start)+uint64(count)
	if start < 100000 || count < 32 || count%2 != 0 || b > 4294967294 {
		return errors.New("invalid subordinate ID reservation")
	}
	for _, file := range []string{"/etc/passwd", "/etc/group"} {
		raw, e := os.ReadFile(file)
		if e != nil {
			return e
		}
		for _, line := range strings.Split(string(raw), "\n") {
			if line == "" {
				continue
			}
			f := strings.Split(line, ":")
			if len(f) < 3 {
				return fmt.Errorf("malformed account file %s", file)
			}
			v, e := strconv.ParseUint(f[2], 10, 32)
			if e != nil {
				return e
			}
			if v >= a && v < b {
				return fmt.Errorf("reserved range conflicts with existing ID in %s", file)
			}
		}
	}
	for _, file := range []string{"/etc/subuid", "/etc/subgid"} {
		raw, e := os.ReadFile(file)
		if e != nil {
			return e
		}
		for _, line := range strings.Split(string(raw), "\n") {
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			f := strings.Split(line, ":")
			if len(f) != 3 {
				return fmt.Errorf("malformed subordinate ID file %s", file)
			}
			s, e := strconv.ParseUint(f[1], 10, 32)
			if e != nil {
				return e
			}
			n, e := strconv.ParseUint(f[2], 10, 32)
			if e != nil || n == 0 {
				return errors.New("invalid existing allocation")
			}
			if s < b && s+n > a {
				return fmt.Errorf("reserved range already overlaps %s", file)
			}
		}
	}
	return nil
}
func Preflight(start, count uint32) error {
	if e := hostcfg.Root(); e != nil {
		return e
	}
	comm, e := os.ReadFile("/proc/1/comm")
	if e != nil || strings.TrimSpace(string(comm)) != "systemd" {
		return errors.New("systemd PID1 required for host install")
	}
	var fs unix.Statfs_t
	if e = unix.Statfs("/sys/fs/cgroup", &fs); e != nil || fs.Type != unix.CGROUP2_SUPER_MAGIC {
		return errors.New("cgroup v2 required")
	}
	if e = unix.Statfs("/var/lib", &fs); e != nil || fs.Flags&unix.ST_NOEXEC != 0 {
		return errors.New("executable root-owned /var/lib filesystem required (noexec is never remounted)")
	}
	if _, e = runtimeassets.Crun(); e != nil {
		return fmt.Errorf("embedded runtime unavailable: %w", e)
	}
	if _, e = runtimeassets.Busybox(); e != nil {
		return e
	}
	if _, e = runtimeassets.Guest(); e != nil {
		return e
	}
	for _, tool := range []string{"sshd", "systemctl", "useradd", "usermod", "userdel", "groupdel", "getent"} {
		if _, e = exec.LookPath(tool); e != nil {
			return fmt.Errorf("missing system dependency %s", tool)
		}
	}
	for _, d := range []string{"/usr/local", "/usr/local/bin", "/etc", "/etc/ssh", "/etc/ssh/sshd_config.d", "/etc/systemd/system", "/var/lib"} {
		if e = rootParent(d); e != nil {
			return e
		}
	}
	if yes, e := exists("/usr/local/libexec"); e != nil {
		return e
	} else if yes {
		if e = rootParent("/usr/local/libexec"); e != nil {
			return e
		}
	}
	for _, p := range []string{hostcfg.LibDir, hostcfg.CLI, hostcfg.ConfigDir, hostcfg.StateDir, hostcfg.SSHFile, hostcfg.UnitFile, hostcfg.RunDir} {
		if yes, e := exists(p); e != nil {
			return e
		} else if yes {
			return fmt.Errorf("existing path outside new installation: %s", p)
		}
	}
	if e = accountAbsent("passwd"); e != nil {
		return e
	}
	if e = accountAbsent("group"); e != nil {
		return e
	}
	if e = RangeAvailable(start, count); e != nil {
		return e
	}
	if _, e = command("sshd", "-t"); e != nil {
		return fmt.Errorf("existing sshd config not valid; no change made: %w", e)
	}
	return nil
}
func capture(p, kind string) (Entry, error) {
	st, e := os.Lstat(p)
	if e != nil {
		return Entry{}, e
	}
	s := st.Sys().(*syscall.Stat_t)
	v := Entry{Path: p, Kind: kind, Mode: uint32(st.Mode().Perm()), UID: s.Uid, GID: s.Gid, Dev: uint64(s.Dev), Inode: s.Ino}
	switch kind {
	case "dir", "state-dir", "config-dir":
		if !st.IsDir() {
			return v, errors.New("not directory")
		}
	case "link":
		if st.Mode()&os.ModeSymlink == 0 {
			return v, errors.New("not symlink")
		}
		v.Link, e = os.Readlink(p)
	case "file", "data":
		if !st.Mode().IsRegular() {
			return v, errors.New("not regular file")
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return v, err
		}
		v.Digest = fmt.Sprintf("%x", sha256.Sum256(b))
	default:
		return v, errors.New("unknown manifest kind")
	}
	return v, e
}
func verify(v Entry, content bool) error {
	a, e := capture(v.Path, v.Kind)
	if e != nil {
		return e
	}
	if a.UID != v.UID || a.GID != v.GID || a.Dev != v.Dev || a.Inode != v.Inode || a.Mode != v.Mode || a.Link != v.Link || (content && a.Digest != v.Digest) {
		return fmt.Errorf("owned object changed; refusing removal: %s", v.Path)
	}
	return nil
}
func knownEntry(v Entry) bool {
	switch v.Path {
	case "/usr/local/libexec", hostcfg.LibDir, hostcfg.Home, hostcfg.WorkspaceDir, hostcfg.SessionDir, hostcfg.OutcomeDir:
		return v.Kind == "dir"
	case hostcfg.StateDir:
		return v.Kind == "state-dir"
	case hostcfg.ConfigDir:
		return v.Kind == "config-dir"
	case hostcfg.CLI, hostcfg.Shell:
		return v.Kind == "link" && v.Link == hostcfg.Exec
	case hostcfg.Exec, hostcfg.UnitFile, hostcfg.SSHFile:
		return v.Kind == "file"
	case hostcfg.ConfigFile, hostcfg.MarkerFile, hostcfg.DaemonLockFile:
		return v.Kind == "data"
	}
	return false
}
func installFile(p string, b []byte, mode os.FileMode) error {
	f, e := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if e != nil {
		return e
	}
	_, w := f.Write(b)
	return errors.Join(w, f.Chmod(mode), f.Sync(), f.Close())
}
func effectiveSSH() error {
	out, e := command("sshd", "-T", "-C", "user=agent,host=localhost,addr=127.0.0.1")
	if e != nil {
		return e
	}
	values := map[string][]string{}
	for _, line := range strings.Split(out, "\n") {
		k, v, ok := strings.Cut(line, " ")
		if ok {
			values[k] = append(values[k], strings.TrimSpace(v))
		}
	}
	exact := map[string]string{
		"authorizedkeysfile": "none", "authorizedkeyscommand": hostcfg.Exec + " lookup %u %t %k", "authorizedkeyscommanduser": "root",
		"authenticationmethods": "publickey", "pubkeyauthentication": "yes", "pubkeyacceptedalgorithms": "ssh-ed25519", "passwordauthentication": "no", "kbdinteractiveauthentication": "no",
		"disableforwarding": "yes", "allowtcpforwarding": "no", "allowstreamlocalforwarding": "no", "allowagentforwarding": "no", "x11forwarding": "no", "permittunnel": "no", "permittty": "no", "permituserrc": "no", "permituserenvironment": "no", "maxsessions": "1", "forcecommand": "none", "usepam": "yes",
	}
	if len(values["pubkeyacceptedalgorithms"]) == 0 {
		values["pubkeyacceptedalgorithms"] = values["pubkeyacceptedkeytypes"]
	}
	for k, w := range exact {
		if len(values[k]) != 1 || values[k][0] != w {
			return fmt.Errorf("effective SSH restriction mismatch %s (must be %s)", k, w)
		}
	}
	for _, val := range values["acceptenv"] {
		for _, v := range strings.Fields(val) {
			if v != "LANG" && v != "LC_*" && !strings.HasPrefix(v, "LC_") {
				return errors.New("unsafe global AcceptEnv for agent; owner review required")
			}
		}
	}
	// Do not relax any pre-existing user/group allow/deny rules.
	for _, k := range []string{"allowusers", "allowgroups"} {
		if len(values[k]) > 0 {
			match := false
			for _, v := range values[k] {
				for _, p := range strings.Fields(v) {
					yes, _ := filepath.Match(p, hostcfg.User)
					if yes {
						match = true
					}
				}
			}
			if !match {
				return fmt.Errorf("existing %s excludes dedicated account; owner must review", k)
			}
		}
	}
	for _, k := range []string{"denyusers", "denygroups"} {
		for _, v := range values[k] {
			for _, p := range strings.Fields(v) {
				yes, _ := filepath.Match(p, hostcfg.User)
				if yes {
					return fmt.Errorf("existing %s excludes dedicated account; owner must review", k)
				}
			}
		}
	}
	return nil
}
func reloadSSH() error {
	for _, u := range []string{"ssh.service", "sshd.service"} {
		if _, e := command("systemctl", "is-active", "--quiet", u); e == nil {
			_, e = command("systemctl", "reload", u)
			return e
		}
	}
	return nil
}

type transaction struct {
	m      Manifest
	active bool
}

func (t *transaction) save() error { return hostcfg.AtomicJSON(journal, t.m, true) }
func (t *transaction) add(p, k string) error {
	v, e := capture(p, k)
	if e != nil {
		return e
	}
	t.m.Entries = append(t.m.Entries, v)
	return t.save()
}
func (t *transaction) dir(p, k string, mode os.FileMode) error {
	if e := hostcfg.NewDir(p, mode, 0, 0); e != nil {
		return e
	}
	return t.add(p, k)
}
func (t *transaction) file(p, k string, b []byte, mode os.FileMode) error {
	if e := installFile(p, b, mode); e != nil {
		return e
	}
	return t.add(p, k)
}
func (t *transaction) link(p string) error {
	if e := os.Symlink(hostcfg.Exec, p); e != nil {
		return e
	}
	return t.add(p, "link")
}
func removeAccount(m Manifest) error {
	if !m.UserCreated {
		return nil
	}
	uid, gid, e := hostcfg.IDs()
	if e != nil || uid != m.UID || gid != m.GID {
		return errors.New("created agent identity changed; preserve for operator")
	}
	// Verify exact shell/home before account removal. No pre-existing user is
	// touched, never userdel -r.
	b, e := os.ReadFile("/etc/passwd")
	if e != nil {
		return e
	}
	found := false
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, ":")
		if len(f) == 7 && f[0] == hostcfg.User {
			if f[5] != hostcfg.Home || f[6] != hostcfg.Shell {
				return errors.New("agent account attributes changed")
			}
			found = true
		}
	}
	if !found {
		return errors.New("agent account not found")
	}
	if _, e = command("userdel", hostcfg.User); e != nil {
		return e
	}
	if accountAbsent("passwd") != nil {
		return errors.New("dedicated account still present")
	}
	if accountAbsent("group") != nil {
		if _, e = command("groupdel", hostcfg.User); e != nil {
			return e
		}
	}
	return nil
}
func (t *transaction) rollback() error {
	var out error
	if t.m.UnitEnabled {
		_, e := command("systemctl", "disable", "--now", hostcfg.UnitName)
		out = errors.Join(out, e)
	}
	if t.m.UserCreated {
		if e := removeAccount(t.m); e != nil {
			return errors.Join(out, e)
		}
	}
	for i := len(t.m.Entries) - 1; i >= 0; i-- {
		v := t.m.Entries[i]
		if v.Path == hostcfg.StateDir {
			continue
		}
		if e := verify(v, true); e != nil {
			out = errors.Join(out, e)
			continue
		}
		out = errors.Join(out, os.Remove(v.Path))
	}
	if _, e := command("systemctl", "daemon-reload"); e != nil {
		out = errors.Join(out, e)
	}
	if _, e := command("sshd", "-t"); e != nil {
		out = errors.Join(out, e)
	} else {
		out = errors.Join(out, reloadSSH())
	}
	if out == nil {
		out = errors.Join(os.Remove(journal), os.Remove(hostcfg.StateDir))
	}
	return out
}
func Install(start, count uint32) (ret error) {
	if e := Preflight(start, count); e != nil {
		return e
	}
	t := &transaction{m: Manifest{Version: 1, Status: "installing", UIDStart: start, UIDCount: count}}
	if e := hostcfg.NewDir(hostcfg.StateDir, 0711, 0, 0); e != nil {
		return e
	}
	v, e := capture(hostcfg.StateDir, "state-dir")
	if e != nil {
		return e
	}
	t.m.Entries = append(t.m.Entries, v)
	if e = t.save(); e != nil {
		_ = os.Remove(hostcfg.StateDir)
		return e
	}
	ok := false
	defer func() {
		if !ok {
			ret = errors.Join(ret, t.rollback())
			if ret != nil {
				fmt.Fprintln(os.Stderr, "Installation rollback attempted; any ambiguous or modified object was preserved. Inspect root journal if present.")
			}
		}
	}()
	if yes, e := exists("/usr/local/libexec"); e != nil {
		return e
	} else if !yes {
		if e = t.dir("/usr/local/libexec", "dir", 0755); e != nil {
			return e
		}
	}
	for _, d := range []struct {
		p, k string
		m    os.FileMode
	}{{hostcfg.LibDir, "dir", 0755}, {hostcfg.ConfigDir, "config-dir", 0700}, {hostcfg.WorkspaceDir, "dir", 0711}, {hostcfg.Home, "dir", 0755}, {hostcfg.SessionDir, "dir", 0711}, {hostcfg.OutcomeDir, "dir", 0700}} {
		if e = t.dir(d.p, d.k, d.m); e != nil {
			return e
		}
	}
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	self, e := os.ReadFile(exe)
	if e != nil {
		return e
	}
	if e = t.file(hostcfg.Exec, "file", self, 0755); e != nil {
		return e
	}
	if e = t.link(hostcfg.CLI); e != nil {
		return e
	}
	if e = t.link(hostcfg.Shell); e != nil {
		return e
	}
	if _, e = command("useradd", "--system", "--user-group", "--no-create-home", "--home-dir", hostcfg.Home, "--shell", hostcfg.Shell, "--password", "*", hostcfg.User); e != nil {
		return e
	}
	uid, gid, e := hostcfg.IDs()
	if e != nil {
		return e
	}
	t.m.UID = uid
	t.m.GID = gid
	t.m.UserCreated = true
	if e = t.save(); e != nil {
		return e
	}
	rangeText := fmt.Sprintf("%d-%d", start, uint64(start)+uint64(count)-1)
	if _, e = command("usermod", "--add-subuids", rangeText, "--add-subgids", rangeText, hostcfg.User); e != nil {
		return e
	}
	c := hostcfg.Config{Version: 1, TransportUID: uid, TransportGID: gid, UIDStart: start, UIDCount: count, HeartbeatSeconds: 10, MaxSessions: 1, Directories: map[string]sandbox.AllowedDirectory{}, Actions: map[string]string{}}
	if e = hostcfg.VerifyAccount(c); e != nil {
		return e
	}
	if e = hostcfg.AtomicJSON(hostcfg.ConfigFile, c, false); e != nil {
		return e
	}
	if e = t.add(hostcfg.ConfigFile, "data"); e != nil {
		return e
	}
	if e = t.file(hostcfg.DaemonLockFile, "data", nil, 0600); e != nil {
		return e
	}
	if e = t.file(hostcfg.MarkerFile, "data", []byte("AAG exact status marker\n"), 0600); e != nil {
		return e
	}
	if e = t.file(hostcfg.UnitFile, "file", []byte(unitContent), 0644); e != nil {
		return e
	}
	if e = t.file(hostcfg.SSHFile, "file", []byte(sshContent), 0644); e != nil {
		return e
	}
	// A deliberate rollback test is enabled only in a disposable root VM.
	if os.Getenv("AAG_HOST_VM_TEST") == "1" && os.Getenv("AAG_HOST_INSTALL_TEST_FAIL") == "before-service" {
		return errors.New("injected disposable install rollback")
	}
	if _, e = command("sshd", "-t"); e != nil {
		return e
	}
	if e = effectiveSSH(); e != nil {
		return e
	}
	if _, e = command("systemctl", "daemon-reload"); e != nil {
		return e
	}
	// Mark before enable: partial systemctl success is rolled back too.
	t.m.UnitEnabled = true
	if e = t.save(); e != nil {
		return e
	}
	if _, e = command("systemctl", "enable", "--now", hostcfg.UnitName); e != nil {
		return e
	}
	end := time.Now().Add(12 * time.Second)
	ready := false
	for time.Now().Before(end) {
		if st, e := os.Lstat(hostcfg.RootSocket); e == nil && st.Mode()&os.ModeSocket != 0 && st.Mode().Perm() == 0600 && st.Sys().(*syscall.Stat_t).Uid == 0 {
			if _, e = command("systemctl", "is-active", "--quiet", hostcfg.UnitName); e == nil {
				ready = true
				break
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	if !ready {
		return errors.New("AAG daemon did not become ready; rolling back")
	}
	if os.Getenv("AAG_HOST_VM_TEST") == "1" && os.Getenv("AAG_HOST_INSTALL_TEST_FAIL") == "after-service" {
		return errors.New("injected post-service disposable rollback")
	}
	if e = reloadSSH(); e != nil {
		return e
	}
	t.m.Status = "installed"
	if e = hostcfg.AtomicJSON(hostcfg.ManifestFile, t.m, false); e != nil {
		return e
	}
	if e = os.Remove(journal); e != nil {
		return e
	}
	ok = true
	return nil
}
func LoadManifest() (Manifest, error) {
	var m Manifest
	if e := hostcfg.RootJSON(hostcfg.ManifestFile, &m); e != nil {
		return m, e
	}
	if m.Version != 1 || m.Status != "installed" || !m.UserCreated || m.UID <= 0 || m.GID <= 0 {
		return m, errors.New("invalid active ownership manifest")
	}
	seen := map[string]bool{}
	for _, v := range m.Entries {
		if !knownEntry(v) || seen[v.Path] || v.UID != 0 {
			return m, errors.New("invalid manifest ownership scope")
		}
		seen[v.Path] = true
	}
	for _, p := range []string{hostcfg.StateDir, hostcfg.LibDir, hostcfg.Exec, hostcfg.CLI, hostcfg.Shell, hostcfg.SSHFile, hostcfg.UnitFile, hostcfg.ConfigDir, hostcfg.Home, hostcfg.WorkspaceDir, hostcfg.ConfigFile, hostcfg.MarkerFile, hostcfg.SessionDir, hostcfg.OutcomeDir, hostcfg.DaemonLockFile} {
		if !seen[p] {
			return m, errors.New("incomplete install manifest")
		}
	}
	return m, nil
}
func UninstallPlan(purge bool) (string, error) {
	m, e := LoadManifest()
	if e != nil {
		return "", e
	}
	var b strings.Builder
	fmt.Fprintln(&b, "AAG uninstall plan (no changes): stop/disable only AAG, remove only verified SSH match and installed executable/unit, remove exact dedicated agent account.")
	for _, v := range m.Entries {
		if v.Kind == "data" || v.Kind == "state-dir" || v.Kind == "config-dir" || (v.Path == hostcfg.WorkspaceDir || v.Path == hostcfg.OutcomeDir || v.Path == hostcfg.SessionDir) {
			if !purge {
				fmt.Fprintln(&b, "preserve", v.Path)
				continue
			}
		}
		fmt.Fprintln(&b, "remove if exact owned object:", v.Path)
	}
	if purge {
		fmt.Fprintln(&b, "Explicit purge also removes the AAG state/workspace and configuration trees after nested-mount check.")
	}
	return b.String(), nil
}

// Never force userdel or kill unrelated processes. OpenSSH/PAM can retain
// the dedicated transport session/user manager briefly after SSH disconnect.
// Wait only for the verified AAG-owned numeric transport UID and fail without
// removing the SSH rule/account if it is still in use.
func waitTransportGone(uid int, limit time.Duration) error {
	deadline := time.Now().Add(limit)
	for {
		entries, e := os.ReadDir("/proc")
		if e != nil {
			return e
		}
		active := 0
		for _, ent := range entries {
			if _, e := strconv.Atoi(ent.Name()); e != nil || !ent.IsDir() {
				continue
			}
			b, e := os.ReadFile("/proc/" + ent.Name() + "/status")
			if e != nil {
				if os.IsNotExist(e) {
					continue
				}
				return e
			}
			for _, line := range strings.Split(string(b), "\n") {
				if !strings.HasPrefix(line, "Uid:") {
					continue
				}
				for _, field := range strings.Fields(strings.TrimPrefix(line, "Uid:")) {
					if field == strconv.Itoa(uid) {
						active++
						break
					}
				}
				break
			}
		}
		if active == 0 {
			return nil
		}
		if !time.Now().Before(deadline) {
			return fmt.Errorf("dedicated AAG transport UID still has %d process(es); daemon stopped, SSH rule/account preserved. Retry after sessions finish", active)
		}
		time.Sleep(200 * time.Millisecond)
	}
}
func Uninstall(purge bool) error {
	if e := hostcfg.Root(); e != nil {
		return e
	}
	m, e := LoadManifest()
	if e != nil {
		return e
	}
	// Refuse BEFORE stopping services if executable/drop-in/unit/account were
	// changed. Config/data are designed to be edited; preserve unless purge.
	for _, v := range m.Entries {
		if v.Kind == "data" {
			continue
		}
		if e = verify(v, true); e != nil {
			return e
		}
	}
	c, e := hostcfg.Load()
	if e != nil {
		return e
	}
	if e = hostcfg.VerifyAccount(c); e != nil {
		return e
	}
	if c.TransportUID != m.UID || c.TransportGID != m.GID || c.UIDStart != m.UIDStart || c.UIDCount != m.UIDCount {
		return errors.New("account manifest mismatch")
	}
	if purge {
		if e = sandbox.RejectNested(hostcfg.StateDir); e != nil {
			return e
		}
		if e = sandbox.RejectNested(hostcfg.ConfigDir); e != nil {
			return e
		}
	}
	if _, e = command("systemctl", "disable", "--now", hostcfg.UnitName); e != nil {
		return e
	}
	if e = waitTransportGone(m.UID, 25*time.Second); e != nil {
		return e
	}
	// Temporarily move the exact installed drop-in outside *.conf rather
	// than unlinking it. A failure restores its original inode and bytes so
	// the ownership manifest remains valid for a subsequent retry.
	backup := hostcfg.SSHFile + ".aag-uninstall"
	if e = unix.Renameat2(unix.AT_FDCWD, hostcfg.SSHFile, unix.AT_FDCWD, backup, unix.RENAME_NOREPLACE); e != nil {
		return e
	}
	restore := func(failure error) error {
		e := unix.Renameat2(unix.AT_FDCWD, backup, unix.AT_FDCWD, hostcfg.SSHFile, unix.RENAME_NOREPLACE)
		if e != nil {
			return errors.Join(failure, e)
		}
		_, validation := command("sshd", "-t")
		if validation != nil {
			return errors.Join(failure, validation)
		}
		return errors.Join(failure, reloadSSH())
	}
	if _, e = command("sshd", "-t"); e != nil {
		return restore(e)
	}
	if e = reloadSSH(); e != nil {
		return restore(e)
	}
	if e = removeAccount(m); e != nil {
		return restore(e)
	}
	for _, v := range m.Entries {
		if v.Path == hostcfg.SSHFile {
			v.Path = backup
			if e = verify(v, true); e != nil {
				return e
			}
		}
	}
	if e = os.Remove(backup); e != nil {
		return e
	}
	for i := len(m.Entries) - 1; i >= 0; i-- {
		v := m.Entries[i]
		if v.Path == hostcfg.SSHFile || v.Kind == "data" || v.Kind == "state-dir" || v.Kind == "config-dir" || (v.Path == hostcfg.WorkspaceDir || v.Path == hostcfg.OutcomeDir || v.Path == hostcfg.SessionDir) {
			continue
		}
		if v.Path == hostcfg.Home && !purge {
			continue
		}
		if e = verify(v, true); e != nil {
			return e
		}
		if e = os.Remove(v.Path); e != nil {
			return e
		}
	}
	if _, e = command("systemctl", "daemon-reload"); e != nil {
		return e
	}
	if purge {
		if e = os.RemoveAll(hostcfg.ConfigDir); e != nil {
			return e
		}
		return os.RemoveAll(hostcfg.StateDir)
	}
	m.Status = "uninstalled-data-preserved"
	return hostcfg.AtomicJSON(hostcfg.ManifestFile, m, true)
}
