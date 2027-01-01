//go:build linux && amd64

package hostcfg

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"example.org/aag-host/internal/hub"
	"example.org/aag-host/internal/sandbox"
	"golang.org/x/sys/unix"
)

const (
	User            = "agent"
	LibDir          = "/usr/local/libexec/aag"
	Exec            = LibDir + "/aag"
	Shell           = LibDir + "/aag-shell"
	CLI             = "/usr/local/bin/aag"
	ConfigDir       = "/etc/aag"
	ConfigFile      = ConfigDir + "/host.json"
	StateDir        = "/var/lib/aag"
	DeviceFile      = StateDir + "/device.json"
	ManifestFile    = StateDir + "/install.json"
	RegistryFile    = StateDir + "/uidmap.json"
	WorkspaceDir    = StateDir + "/workspaces"
	MarkerFile      = StateDir + "/host-private-marker"
	RunDir          = "/run/aag"
	SessionDir      = StateDir + "/runs"
	OutcomeDir      = StateDir + "/outcomes"
	DaemonLockFile  = StateDir + "/daemon.lock"
	RootSocket      = RunDir + "/root.sock"
	EntrySocket     = RunDir + "/entry.sock"
	Home            = StateDir + "/agent-home"
	UnitFile        = "/etc/systemd/system/aag-host.service"
	UnitName        = "aag-host.service"
	SSHFile         = "/etc/ssh/sshd_config.d/70-aag-agent.conf"
	DefaultUIDStart = 200000000
	DefaultUIDCount = 1024
)

type Config struct {
	Version          int                                 `json:"version"`
	TransportUID     int                                 `json:"transport_uid"`
	TransportGID     int                                 `json:"transport_gid"`
	UIDStart         uint32                              `json:"subuid_start"`
	UIDCount         uint32                              `json:"subuid_count"`
	HeartbeatSeconds int                                 `json:"heartbeat_seconds"`
	MaxSessions      int                                 `json:"max_sessions"`
	Directories      map[string]sandbox.AllowedDirectory `json:"directories"`
	Actions          map[string]string                   `json:"actions"`
}

func (c Config) Validate() error {
	if c.Version != 1 || c.TransportUID <= 0 || c.TransportGID <= 0 || c.UIDStart < 100000 || c.UIDCount < 32 || c.UIDCount%2 != 0 || uint64(c.UIDStart)+uint64(c.UIDCount) > 4294967294 || c.HeartbeatSeconds < 5 || c.HeartbeatSeconds > 15 || c.MaxSessions < 1 || c.MaxSessions > 8 {
		return errors.New("invalid root host configuration")
	}
	if len(c.Directories) > 256 || len(c.Actions) > 32 {
		return errors.New("local allowlist limit")
	}
	for id, d := range c.Directories {
		if !hub.ValidID(id) || !hub.ValidPath(d.Path) || (d.MaxMode != hub.ReadOnly && d.MaxMode != hub.ReadWrite) {
			return errors.New("invalid exact directory allowlist")
		}
	}
	for id, a := range c.Actions {
		if !hub.ValidID(id) || a != "fixture-stat" {
			return errors.New("unsupported typed host action")
		}
	}
	return nil
}

type Device struct {
	Identity hub.Identity `json:"identity"`
	CA       []byte       `json:"ca_pem,omitempty"`
}

func Root() error {
	if os.Geteuid() != 0 {
		return errors.New("host administration requires root")
	}
	return nil
}
func PrivateRead(p string, max int64) ([]byte, error) {
	fd, e := unix.Open(p, unix.O_RDONLY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
	if e != nil {
		return nil, e
	}
	f := os.NewFile(uintptr(fd), p)
	defer f.Close()
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0 {
		return nil, errors.New("expected root-owned private regular file")
	}
	b, e := io.ReadAll(io.LimitReader(f, max+1))
	if e != nil || int64(len(b)) > max {
		return nil, errors.New("invalid private file size")
	}
	return b, nil
}
func Decode(b []byte, out any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if e := d.Decode(out); e != nil {
		return e
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return errors.New("trailing JSON")
	}
	return nil
}
func RootJSON(p string, out any) error {
	b, e := PrivateRead(p, 1<<20)
	if e != nil {
		return e
	}
	return Decode(b, out)
}
func CheckDir(p string, mode os.FileMode, uid, gid int) error {
	st, e := os.Lstat(p)
	if e != nil {
		return e
	}
	s, ok := st.Sys().(*syscall.Stat_t)
	if !ok || !st.IsDir() || st.Mode().Perm() != mode || int(s.Uid) != uid || int(s.Gid) != gid {
		return fmt.Errorf("unexpected directory ownership/mode: %s", p)
	}
	return nil
}
func NewDir(p string, mode os.FileMode, uid, gid int) error {
	if e := os.Mkdir(p, 0700); e != nil {
		return e
	}
	if e := os.Chown(p, uid, gid); e != nil {
		return e
	}
	return os.Chmod(p, mode)
}
func AtomicJSON(p string, v any, replace bool) error {
	raw, e := json.MarshalIndent(v, "", "  ")
	if e != nil {
		return e
	}
	dir := filepath.Dir(p)
	st, e := os.Lstat(dir)
	if e != nil || !st.IsDir() || st.Sys().(*syscall.Stat_t).Uid != 0 || st.Mode().Perm()&0022 != 0 {
		return errors.New("private file parent must be root-owned and not writable by others")
	}
	if _, e = os.Lstat(p); e == nil {
		if !replace {
			return errors.New("refuse to overwrite existing private file")
		}
		if _, e = PrivateRead(p, 1<<20); e != nil {
			return e
		}
	} else if !os.IsNotExist(e) {
		return e
	}
	f, e := os.CreateTemp(dir, ".aag-tmp-")
	if e != nil {
		return e
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if e = f.Chmod(0600); e != nil {
		f.Close()
		return e
	}
	if _, e = f.Write(raw); e != nil {
		f.Close()
		return e
	}
	if e = errors.Join(f.Sync(), f.Close()); e != nil {
		return e
	}
	if replace {
		if e = os.Rename(tmp, p); e != nil {
			return e
		}
	} else {
		if e = os.Link(tmp, p); e != nil {
			return e
		}
		if e = os.Remove(tmp); e != nil {
			return e
		}
	}
	d, e := os.Open(dir)
	if e != nil {
		return e
	}
	defer d.Close()
	return d.Sync()
}
func Load() (Config, error) {
	var c Config
	if e := RootJSON(ConfigFile, &c); e != nil {
		return c, e
	}
	return c, c.Validate()
}
func LoadDevice() (Device, error) {
	var d Device
	e := RootJSON(DeviceFile, &d)
	if e != nil {
		return d, e
	}
	return d, d.Identity.Validate()
}
func HTTP(ca []byte) (*http.Client, error) {
	tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12}
	if len(ca) > 0 {
		if len(ca) > 1<<20 {
			return nil, errors.New("CA too large")
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(ca) {
			return nil, errors.New("invalid explicit CA")
		}
		tlsCfg.RootCAs = pool
	}
	tr := &http.Transport{Proxy: http.ProxyFromEnvironment, TLSClientConfig: tlsCfg, MaxIdleConns: 8, IdleConnTimeout: 30 * time.Second}
	return &http.Client{Transport: tr, Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, nil
}
func (d Device) Client() (hub.Client, error) {
	httpc, e := HTTP(d.CA)
	if e != nil {
		return hub.Client{}, e
	}
	return hub.Client{Identity: d.Identity, HTTP: httpc}, d.Identity.Validate()
}
func IDs() (int, int, error) {
	u, e := user.Lookup(User)
	if e != nil {
		return 0, 0, e
	}
	uid, e := strconv.Atoi(u.Uid)
	if e != nil {
		return 0, 0, e
	}
	gid, e := strconv.Atoi(u.Gid)
	if e != nil {
		return 0, 0, e
	}
	return uid, gid, nil
}
func exactSubFile(file string, start, count uint32) error {
	b, e := os.ReadFile(file)
	if e != nil {
		return e
	}
	match := 0
	for _, line := range strings.Split(string(b), "\n") {
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		f := strings.Split(line, ":")
		if len(f) != 3 {
			return fmt.Errorf("invalid subordinate ID file %s", file)
		}
		s, e := strconv.ParseUint(f[1], 10, 32)
		if e != nil {
			return e
		}
		n, e := strconv.ParseUint(f[2], 10, 32)
		if e != nil || n == 0 {
			return errors.New("invalid subordinate ID count")
		}
		a, b := uint64(start), uint64(start)+uint64(count)
		if f[0] == User && s == a && s+n == b {
			match++
			continue
		}
		if s < b && s+n > a {
			return fmt.Errorf("subordinate ID collision in %s", file)
		}
	}
	if match != 1 {
		return fmt.Errorf("missing exact dedicated %s subordinate range", file)
	}
	return nil
}
func VerifyAccount(c Config) error {
	uid, gid, e := IDs()
	if e != nil || uid != c.TransportUID || gid != c.TransportGID {
		return errors.New("dedicated agent account identity changed")
	}
	b, e := os.ReadFile("/etc/passwd")
	if e != nil {
		return e
	}
	found := false
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, ":")
		if len(f) == 7 && f[0] == User {
			if f[5] != Home || f[6] != Shell {
				return errors.New("agent home or guarded shell changed")
			}
			found = true
		}
	}
	if !found {
		return errors.New("dedicated agent account missing")
	}
	b, e = os.ReadFile("/etc/shadow")
	if e != nil {
		return e
	}
	found = false
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, ":")
		if len(f) >= 2 && f[0] == User {
			if !strings.HasPrefix(f[1], "!") && !strings.HasPrefix(f[1], "*") {
				return errors.New("agent password not locked")
			}
			found = true
		}
	}
	if !found {
		return errors.New("agent shadow entry missing")
	}
	if e = exactSubFile("/etc/subuid", c.UIDStart, c.UIDCount); e != nil {
		return e
	}
	return exactSubFile("/etc/subgid", c.UIDStart, c.UIDCount)
}

type Registry struct {
	mu      sync.Mutex
	cfg     Config
	mapping map[string]uint32
}

func OpenRegistry(c Config) (*Registry, error) {
	r := &Registry{cfg: c, mapping: map[string]uint32{}}
	if e := RootJSON(RegistryFile, &r.mapping); e != nil && !os.IsNotExist(e) {
		return nil, e
	}
	if r.mapping == nil {
		r.mapping = map[string]uint32{}
	}
	used := map[uint32]bool{}
	for id, n := range r.mapping {
		if !hub.ValidID(id) || n >= c.UIDCount/2 || used[n] {
			return nil, errors.New("invalid stored workspace allocation")
		}
		used[n] = true
	}
	if e := CheckDir(WorkspaceDir, 0711, 0, 0); e != nil {
		return nil, e
	}
	return r, nil
}
func (r *Registry) Workspace(agent string) (string, sandbox.Mapping, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !hub.ValidID(agent) {
		return "", sandbox.Mapping{}, errors.New("invalid Agent id")
	}
	n, ok := r.mapping[agent]
	if !ok {
		used := map[uint32]bool{}
		for _, v := range r.mapping {
			used[v] = true
		}
		found := false
		for i := uint32(0); i < r.cfg.UIDCount/2; i++ {
			if !used[i] {
				n = i
				found = true
				break
			}
		}
		if !found {
			return "", sandbox.Mapping{}, errors.New("dedicated identity mapping range exhausted")
		}
		r.mapping[agent] = n
		if e := AtomicJSON(RegistryFile, r.mapping, true); e != nil {
			delete(r.mapping, agent)
			return "", sandbox.Mapping{}, e
		}
	}
	m := sandbox.Mapping{Root: r.cfg.UIDStart + n*2, User: r.cfg.UIDStart + n*2 + 1}
	p := filepath.Join(WorkspaceDir, "a"+agent)
	data := filepath.Join(p, "data")
	if _, e := os.Lstat(p); os.IsNotExist(e) {
		if e = NewDir(p, 0710, 0, int(m.Root)); e != nil {
			return "", m, e
		}
	} else if e != nil {
		return "", m, e
	}
	if e := CheckDir(p, 0710, 0, int(m.Root)); e != nil {
		return "", m, e
	}
	if _, e := os.Lstat(data); os.IsNotExist(e) {
		if e = NewDir(data, 0750, int(m.User), int(m.Root)); e != nil {
			return "", m, e
		}
	} else if e != nil {
		return "", m, e
	}
	if e := CheckDir(data, 0750, int(m.User), int(m.Root)); e != nil {
		return "", m, e
	}
	return data, m, nil
}
