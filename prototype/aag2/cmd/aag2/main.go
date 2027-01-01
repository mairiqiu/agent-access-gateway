//go:build linux && amd64

package main

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"example.org/aag2-prototype/internal/core"
	"example.org/aag2-prototype/runtimeassets"
	"golang.org/x/sys/unix"
)

func main() {
	if e := entry(os.Args[1:]); e != nil {
		fmt.Fprintln(os.Stderr, "aag prototype:", e)
		os.Exit(1)
	}
}
func entry(args []string) error {
	if len(args) == 0 {
		return errors.New("commands: doctor, demo, install --dry-run, uninstall --dry-run; no production daemon in this prototype")
	}
	switch args[0] {
	case "doctor":
		return doctor()
	case "install", "uninstall":
		if len(args) != 2 || args[1] != "--dry-run" {
			return errors.New("only --dry-run is available")
		}
		if args[0] == "install" {
			fmt.Println("PLAN ONLY: single low-privilege agent user; root-owned /var/lib/aag; systemd aag daemon; OpenSSH per-key forced command; no writes performed.")
		} else {
			fmt.Println("PLAN ONLY: verify exact AAG-owned unit, account, sshd include and workspace manifests; retain unrelated data; no writes performed.")
		}
		return nil
	case "demo":
		if len(args) != 2 || args[1] != "--fixture" {
			return errors.New("demo --fixture required")
		}
		if os.Geteuid() != 0 || os.Getenv("AAG2_DISPOSABLE_FIXTURE") != "1" {
			return errors.New("explicit disposable root fixture required")
		}
		exe, e := os.Executable()
		if e != nil {
			return e
		}
		cmd := exec.Command(exe, "_private_demo")
		cmd.Env = []string{"AAG2_DISPOSABLE_FIXTURE=1", "AAG2_SSH_FIXTURE=" + os.Getenv("AAG2_SSH_FIXTURE"), "SUDO_USER=" + os.Getenv("SUDO_USER"), "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
		cmd.SysProcAttr = &syscall.SysProcAttr{Cloneflags: unix.CLONE_NEWNS}
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		return cmd.Run()
	case "_private_demo":
		if len(args) != 1 || os.Geteuid() != 0 || os.Getenv("AAG2_DISPOSABLE_FIXTURE") != "1" {
			return errors.New("invalid private fixture")
		}
		return privateDemo()
	case "daemon":
		if len(args) != 3 || args[1] != "--fixture" {
			return errors.New("daemon supports only the isolated fixture configuration")
		}
		return runDaemonFixture(args[2])
	case "_ssh_fixture_bridge":
		return bridgeFixture(args[1:])
	case "_session":
		if len(args) != 2 {
			return errors.New("internal fixture session expects a config")
		}
		configPath := args[1]
		fixture := filepath.Dir(filepath.Dir(configPath))
		if e := fixtureDir(fixture); e != nil {
			return e
		}
		if filepath.Base(configPath) != "session.json" {
			return errors.New("invalid config file")
		}
		st, e := os.Lstat(configPath)
		if e != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0 {
			return errors.New("invalid fixture config")
		}
		b, e := readSmall(configPath, 64<<10)
		if e != nil {
			return e
		}
		var c sessionConfig
		if e = json.Unmarshal(b, &c); e != nil {
			return e
		}
		if c.Fixture != fixture || filepath.Dir(configPath) != filepath.Join(fixture, "session-"+c.Lease.ID) || len(c.Args) < 1 || (c.Args[0] != "/bin/sh" && (len(c.Args) != 1 || c.Args[0] != "/bin/fdcheck")) {
			return errors.New("invalid exact fixture session")
		}
		check, e := checker(c)
		if e != nil {
			return e
		}
		return runSession(c, check)
	case "_submount":
		if len(args) != 2 {
			return errors.New("invalid submount test")
		}
		return submountFixture(args[1])
	default:
		return errors.New("unsupported command; this is an isolated prototype")
	}
}
func doctor() error {
	b, e := os.ReadFile("/proc/sys/kernel/osrelease")
	if e != nil {
		return e
	}
	fmt.Printf("kernel: %s", b)
	fmt.Printf("uid: %d\n", os.Geteuid())
	_, crunErr := runtimeassets.Crun()
	_, bbErr := runtimeassets.Busybox()
	fmt.Printf("verified embedded crun 1.32: %t\n", crunErr == nil)
	fmt.Printf("embedded static shell: %t\n", bbErr == nil)
	_, cgErr := os.Stat(filepath.Join(cgroupRoot, "cgroup.controllers"))
	fmt.Printf("cgroup v2 mounted: %t\n", cgErr == nil)
	_, killErr := os.Stat(filepath.Join(cgroupRoot, "cgroup.kill"))
	// cgroup.kill does not exist at the root cgroup. We test the owned child
	// in demo, and never claim support based merely on kernel version.
	fmt.Printf("root cgroup.kill visible (not a compatibility proof): %t\n", killErr == nil)
	fmt.Println("Actual mount/user namespace, OCI and cgroup kill checks require the disposable root fixture.")
	return nil
}

type memoryStore struct {
	mu         sync.Mutex
	leases     map[string]core.Lease
	operations map[string]core.Operation
}

func (s *memoryStore) Get(_ context.Context, id string) (core.Lease, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	l, ok := s.leases[id]
	return l, ok, nil
}
func (s *memoryStore) approve(l core.Lease) { s.mu.Lock(); defer s.mu.Unlock(); s.leases[l.ID] = l }
func (s *memoryStore) revoke(id string)     { s.mu.Lock(); defer s.mu.Unlock(); delete(s.leases, id) }

type fixtureController struct {
	store  *memoryStore
	server *httptest.Server
	ca     []byte
	pub    ed25519.PublicKey
	closed bool
}

func newController() (*fixtureController, error) {
	pub, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		return nil, e
	}
	store := &memoryStore{leases: map[string]core.Lease{}, operations: map[string]core.Operation{}}
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || (r.URL.Path != "/v2/fixture/check" && r.URL.Path != "/v2/fixture/consume") {
			http.NotFound(w, r)
			return
		}
		defer r.Body.Close()
		b, e := io.ReadAll(io.LimitReader(r.Body, 4097))
		if e != nil || len(b) > 4096 {
			http.Error(w, "invalid", 400)
			return
		}
		var ch core.Challenge
		if json.Unmarshal(b, &ch) != nil || !core.ValidID(ch.ID) || !core.ValidID(ch.Nonce) {
			http.Error(w, "invalid", 400)
			return
		}
		if r.URL.Path == "/v2/fixture/consume" {
			op, ok, _ := store.Take(r.Context(), ch.ID)
			if !ok {
				http.Error(w, "denied", 403)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(core.SignOperation(priv, op, ch.Nonce))
			return
		}
		lease, ok, _ := store.Get(r.Context(), ch.ID)
		if !ok || lease.Validate(time.Now()) != nil {
			http.Error(w, "denied", 403)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(core.Sign(priv, lease, ch.Nonce))
	}))
	tlsPub, tlsPriv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		server.Close()
		return nil, e
	}
	serial, e := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if e != nil {
		server.Close()
		return nil, e
	}
	if serial.Sign() == 0 {
		serial.SetInt64(1)
	}
	now := time.Now()
	tpl := x509.Certificate{SerialNumber: serial, Subject: pkix.Name{CommonName: "AAG disposable fixture"}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(5 * time.Minute), KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, BasicConstraintsValid: true, IsCA: true, IPAddresses: []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")}}
	der, e := x509.CreateCertificate(rand.Reader, &tpl, &tpl, tlsPub, tlsPriv)
	if e != nil {
		server.Close()
		return nil, e
	}
	server.TLS = &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: tlsPriv}}}
	server.StartTLS()
	return &fixtureController{store, server, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), pub, false}, nil
}
func (s *memoryStore) Take(_ context.Context, id string) (core.Operation, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.operations[id]
	if !ok || o.Validate(time.Now()) != nil {
		return o, false, nil
	}
	delete(s.operations, id)
	return o, true, nil
}
func (s *memoryStore) approveOperation(o core.Operation) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.operations[o.ID] = o
}
func (c *fixtureController) close() {
	if !c.closed {
		c.closed = true
		c.server.Close()
	}
}
func (c *fixtureController) lease(agent, dir string, mode core.Mode, ttl time.Duration, approved bool) (core.Lease, error) {
	id, e := core.RandomID()
	if e != nil {
		return core.Lease{}, e
	}
	l := core.Lease{ID: id, Agent: agent, Device: "fixture-device", Workspace: agent, Directory: dir, Mode: mode, Expires: time.Now().Add(ttl).UnixMilli()}
	if e = l.Validate(time.Now()); e != nil {
		return l, e
	}
	if approved {
		c.store.approve(l)
	}
	return l, nil
}
func checker(c sessionConfig) (core.HTTPChecker, error) {
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(c.CA) {
		return core.HTTPChecker{}, errors.New("no trusted controller CA")
	}
	transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}}
	return core.HTTPChecker{Origin: c.Origin, PublicKey: ed25519.PublicKey(c.PublicKey), Client: &http.Client{Transport: transport, Timeout: 700 * time.Millisecond}}, nil
}

type output struct {
	mu    sync.Mutex
	b     strings.Builder
	ready chan struct{}
	once  sync.Once
}

func (o *output) Write(b []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	n, e := o.b.Write(b)
	if strings.Contains(o.b.String(), "HOLDING-FD") {
		o.once.Do(func() { close(o.ready) })
	}
	return n, e
}
func (o *output) String() string { o.mu.Lock(); defer o.mu.Unlock(); return o.b.String() }
func childFixtureCmd(args ...string) (*exec.Cmd, error) {
	exe, e := os.Executable()
	if e != nil {
		return nil, e
	}
	cmd := exec.Command(exe, args...)
	cmd.Env = []string{"AAG2_DISPOSABLE_FIXTURE=1", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	cmd.SysProcAttr = &syscall.SysProcAttr{Cloneflags: unix.CLONE_NEWNS}
	return cmd, nil
}

// Parent independently checks the same exact cgroup. A dead helper cannot
// produce an affirmative test result or leave a workload running knowingly.
func emergencyCheck(id string) error {
	path := filepath.Join(cgroupRoot, "aag2-fixture-"+id)
	if _, e := os.Stat(path); os.IsNotExist(e) {
		return nil
	} else if e != nil {
		return e
	}
	cg := &containment{dir: path, launcher: filepath.Join(path, "launcher"), guest: filepath.Join(path, "guest"), fd: -1}
	if e := cg.kill(); e != nil {
		return e
	}
	if e := waitEmpty(cg); e != nil {
		return e
	}
	return fmt.Errorf("helper left an owned cgroup behind; killed and empty, needs explicit fixture cleanup")
}
func runCase(fixture string, controller *fixtureController, label string, l core.Lease, script string, expect string, trigger func()) error {
	return runCaseArgs(fixture, controller, label, l, []string{"/bin/sh", "-ceu", script}, expect, trigger)
}
func runCaseArgs(fixture string, controller *fixtureController, label string, l core.Lease, args []string, expect string, trigger func()) error {
	s := filepath.Join(fixture, "session-"+l.ID)
	if e := mkdirTraverse(s); e != nil {
		return e
	}
	c := sessionConfig{fixture, l, controller.server.URL, controller.pub, controller.ca, args}
	cfg := filepath.Join(s, "session.json")
	if e := putJSON(cfg, c); e != nil {
		return e
	}
	cmd, e := childFixtureCmd("_session", cfg)
	if e != nil {
		return e
	}
	out := &output{ready: make(chan struct{})}
	cmd.Stdout = out
	cmd.Stderr = out
	if e = cmd.Start(); e != nil {
		return fmt.Errorf("%s: private namespace unavailable: %w", label, e)
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	var err error
	if trigger != nil {
		select {
		case <-out.ready:
			trigger()
		case err = <-done:
			return errors.Join(fmt.Errorf("%s: exited before holding FD: %v\n%s", label, err, out.String()), emergencyCheck(l.ID))
		case <-time.After(15 * time.Second):
			_ = cmd.Process.Kill()
			<-done
			return errors.Join(fmt.Errorf("%s: timeout", label), emergencyCheck(l.ID))
		}
	}
	select {
	case err = <-done:
	case <-time.After(20 * time.Second):
		_ = cmd.Process.Kill()
		<-done
		return errors.Join(fmt.Errorf("%s: exceeded fixture deadline", label), emergencyCheck(l.ID))
	}
	fmt.Printf("\n[%s]\n%s", label, out.String())
	if e = emergencyCheck(l.ID); e != nil {
		return e
	}
	if expect == "" && err != nil {
		return fmt.Errorf("%s: expected success: %w", label, err)
	}
	if expect != "" && (err == nil || !strings.Contains(out.String(), expect)) {
		return fmt.Errorf("%s: expected specific refusal %q, got %v", label, expect, err)
	}
	fmt.Printf("PASS %s\n", label)
	return nil
}
func prepareDir(path string, uid int, mode os.FileMode) error {
	if e := mkdir(path, mode); e != nil {
		return e
	}
	return os.Chown(path, uid, mappedRoot)
}
func submountFixture(root string) error {
	if e := fixtureDir(root); e != nil {
		return e
	}
	a, e := os.Readlink("/proc/self/ns/mnt")
	if e != nil {
		return e
	}
	b, e := os.Readlink("/proc/1/ns/mnt")
	if e != nil || a == b {
		return errors.New("private mount namespace required")
	}
	if e = unix.Mount("", "/", "", unix.MS_PRIVATE|unix.MS_REC, ""); e != nil {
		return e
	}
	p := filepath.Join(root, "approved", "docs", "nested")
	if e = unix.Mount("tmpfs", p, "tmpfs", unix.MS_NODEV|unix.MS_NOSUID|unix.MS_NOEXEC, "size=4096"); e != nil {
		return e
	}
	defer unix.Unmount(p, 0)
	if e = rejectSubmounts(filepath.Join(root, "approved", "docs")); e == nil {
		return errors.New("nested mount unexpectedly accepted")
	}
	if fd, e := openDirBeneath(filepath.Join(root, "approved"), "docs/nested"); e == nil {
		_ = unix.Close(fd)
		return errors.New("cross-mount unexpectedly accepted")
	}
	fmt.Println("PASS nested mount and cross-mount source denied")
	return nil
}
func demo() (ret error) {
	if os.Geteuid() != 0 || os.Getenv("AAG2_DISPOSABLE_FIXTURE") != "1" {
		return errors.New("demo is restricted to an explicitly enabled disposable root fixture")
	}
	if e := doctor(); e != nil {
		return e
	}
	// Refuse to proceed without both embedded artifacts, never "fallback" to host tools.
	if _, e := runtimeassets.Crun(); e != nil {
		return e
	}
	if _, e := runtimeassets.Busybox(); e != nil {
		return e
	}
	if _, e := os.Stat(filepath.Join(cgroupRoot, "cgroup.controllers")); e != nil {
		return errors.New("cgroup2 unavailable")
	}
	f, e := os.MkdirTemp("/tmp", "aag2-fixture-")
	if e != nil {
		return e
	}
	if e = traverseDir(f); e != nil {
		return e
	}
	if e = fixtureDir(f); e != nil {
		return e
	}
	// If a failure leaves uncertain state, preserve the private fixture for
	// inspection, rather than deleting unknown paths while a workload may exist.
	complete := false
	defer func() {
		if complete {
			ret = errors.Join(ret, os.RemoveAll(f))
		} else {
			fmt.Fprintln(os.Stderr, "Fixture retained after failure; use disposable VM teardown.")
		}
	}()
	for _, d := range []string{"approved", "host-only"} {
		if e = mkdir(filepath.Join(f, d), 0700); e != nil {
			return e
		}
	}
	if e = mkdirTraverse(filepath.Join(f, "workspaces")); e != nil {
		return e
	}
	if e = prepareDir(filepath.Join(f, "approved", "docs"), mappedAgent, 0755); e != nil {
		return e
	}
	if e = prepareDir(filepath.Join(f, "workspaces", "alpha"), mappedAgent, 0750); e != nil {
		return e
	}
	if e = prepareDir(filepath.Join(f, "workspaces", "beta"), mappedAgent, 0750); e != nil {
		return e
	}
	if e = mkdir(filepath.Join(f, "approved", "docs", "nested"), 0755); e != nil {
		return e
	}
	if e = put(filepath.Join(f, "approved", "docs", "visible"), []byte("APPROVED\n"), 0644); e != nil {
		return e
	}
	if e = put(filepath.Join(f, "host-only", "secret"), []byte("fixture host only\n"), 0600); e != nil {
		return e
	}
	if e = os.Symlink(filepath.Join(f, "host-only"), filepath.Join(f, "approved", "alias")); e != nil {
		return e
	}
	if fd, e := openDirBeneath(filepath.Join(f, "approved"), "alias"); e == nil {
		_ = unix.Close(fd)
		return errors.New("symlink unexpectedly accepted")
	}
	fmt.Println("PASS symlink source denied via openat2")
	sub, e := childFixtureCmd("_submount", f)
	if e != nil {
		return e
	}
	sub.Stdout = os.Stdout
	sub.Stderr = os.Stderr
	if e = sub.Run(); e != nil {
		return e
	}
	controller, e := newController()
	if e != nil {
		return e
	}
	defer controller.close()
	if e = fixtureOperationDemo(f, controller); e != nil {
		return e
	}

	test := func(label, agent, dir string, mode core.Mode, approved bool, script, want string, trigger func(core.Lease)) error {
		lease, e := controller.lease(agent, dir, mode, 45*time.Second, approved)
		if e != nil {
			return e
		}
		var after func()
		if trigger != nil {
			after = func() { trigger(lease) }
		}
		return runCase(f, controller, label, lease, script, want, after)
	}
	if e = test("unsigned/unapproved session denied", "alpha", "", core.NoDirectory, false, "echo SHOULD_NOT_RUN", "controller denied", nil); e != nil {
		return e
	}
	wrongDevice, e := controller.lease("alpha", "", core.NoDirectory, 45*time.Second, false)
	if e != nil {
		return e
	}
	wrongDevice.Device = "another-device"
	controller.store.approve(wrongDevice)
	if e = runCase(f, controller, "signed grant for a different device refused", wrongDevice, "echo SHOULD_NOT_RUN", "permit belongs to a different device", nil); e != nil {
		return e
	}
	proof := fmt.Sprintf(`test "$(id -u)" = 1000
grep -q '^CapEff:[[:space:]]*0000000000000000$' /proc/$$/status
grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/$$/status
grep -q '^Seccomp:[[:space:]]*2$' /proc/$$/status
test ! -e /grant/visible
test ! -e %s
test ! -e /root/.ssh
test ! -e /var/run/docker.sock
test -z "$(ip route)"
if touch /bin/unexpected 2>/dev/null; then exit 11; fi
echo private > /workspace/own
echo "uid=1000; zero effective caps; no-new-privileges; seccomp active; no directory grant, no host socket, no route"`, filepath.Join(f, "host-only", "secret"))
	if e = test("no directory grant / isolated root and workspace", "alpha", "", core.NoDirectory, true, proof, "", nil); e != nil {
		return e
	}
	fdLease, e := controller.lease("alpha", "", core.NoDirectory, 45*time.Second, true)
	if e != nil {
		return e
	}
	if e = runCaseArgs(f, controller, "direct OCI initial process FD check", fdLease, []string{"/bin/fdcheck"}, "", nil); e != nil {
		return e
	}
	if e = test("different agent workspace", "beta", "", core.NoDirectory, true, "test ! -e /workspace/own; echo beta-only > /workspace/other; test -z \"$(ip route)\"", "", nil); e != nil {
		return e
	}
	if e = test("approved RO directory", "alpha", "docs", core.ReadOnly, true, "test \"$(cat /grant/visible)\" = APPROVED; if echo denied > /grant/should-not-exist; then exit 21; fi; echo RO_WRITE_DENIED", "", nil); e != nil {
		return e
	}
	if _, e = os.Stat(filepath.Join(f, "approved", "docs", "should-not-exist")); !os.IsNotExist(e) {
		return errors.New("read-only mount was modified")
	}
	if e = test("approved RW directory", "alpha", "docs", core.ReadWrite, true, "echo EXACT_RW > /grant/written; if touch /bin/forbidden 2>/dev/null; then exit 22; fi; test ! -e /grant/../host-only/secret; echo RW_SCOPED", "", nil); e != nil {
		return e
	}
	got, e := os.ReadFile(filepath.Join(f, "approved", "docs", "written"))
	if e != nil || string(got) != "EXACT_RW\n" {
		return errors.New("expected authorized host change missing")
	}
	if e = test("approved identity cannot select symlink", "alpha", "alias", core.ReadOnly, true, "echo SHOULD_NOT_RUN", "directory rejected by openat2", nil); e != nil {
		return e
	}
	hold := "exec 3</grant/visible; echo HOLDING-FD; while true; do sleep 1; done"
	if e = test("revoke while descriptor and child are open", "alpha", "docs", core.ReadOnly, true, hold, "session revoked or expired; cgroup empty", func(l core.Lease) { controller.store.revoke(l.ID) }); e != nil {
		return e
	}
	if e = test("after revoke a fresh workspace has no grant", "alpha", "", core.NoDirectory, true, "test ! -e /grant/visible; test \"$(cat /workspace/own)\" = private", "", nil); e != nil {
		return e
	}
	lease, e := controller.lease("alpha", "docs", core.ReadOnly, 8*time.Second, true)
	if e != nil {
		return e
	}
	if e = runCase(f, controller, "lease expiry kills session", lease, hold, "session revoked or expired; cgroup empty", func() {}); e != nil {
		return e
	}
	if e = test("controller loss terminates session", "alpha", "docs", core.ReadOnly, true, hold, "session revoked or expired; cgroup empty", func(core.Lease) { controller.close() }); e != nil {
		return e
	}
	fmt.Println("ALL REAL OCI FIXTURE CASES PASSED")
	if os.Getenv("AAG2_SSH_FIXTURE") == "1" {
		sshController, e := newController()
		if e != nil {
			return e
		}
		defer sshController.close()
		if e = sshFixtureDemo(f, sshController); e != nil {
			return e
		}
		fmt.Println("ALL REAL SSH FIXTURE CASES PASSED")
	}
	complete = true

	return nil
}

func fixtureOperationDemo(root string, c *fixtureController) error {
	if e := fixtureDir(root); e != nil {
		return e
	}
	check, e := checker(sessionConfig{Origin: c.server.URL, PublicKey: c.pub, CA: c.ca})
	if e != nil {
		return e
	}
	id, e := core.RandomID()
	if e != nil {
		return e
	}
	op := core.Operation{ID: id, Agent: "alpha", Device: "fixture-device", Action: "fixture-stat", Resource: "host-private-marker", Expires: time.Now().Add(20 * time.Second).UnixMilli()}
	run := func(o core.Operation) error {
		if o.Device != "fixture-device" {
			return errors.New("wrong exact fixture target")
		}
		if e := check.Consume(context.Background(), o); e != nil {
			return e
		}
		// There is no arbitrary path or command from the request.
		// Consume the exact authorization BEFORE touching the private marker.
		st, e := os.Lstat(filepath.Join(root, "host-only", "secret"))
		if e != nil {
			return e
		}
		if !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0 {
			return errors.New("unexpected fixture marker")
		}
		fmt.Println("fixture-stat: root-owned marker mode 0600 (contents never read)")
		return nil
	}
	if run(op) == nil {
		return errors.New("unapproved exact action ran")
	}
	c.store.approveOperation(op)
	bad := op
	bad.Resource = "arbitrary-path"
	if run(bad) == nil {
		return errors.New("altered privileged action ran")
	}
	bad = op
	bad.Device = "another-device"
	if run(bad) == nil {
		return errors.New("cross-device privileged action ran")
	}
	if e = run(op); e != nil {
		return e
	}
	if run(op) == nil {
		return errors.New("one-shot privileged authorization replayed")
	}
	fmt.Println("PASS exact privileged fixture action denied before approval, consumed once, replay denied")
	return nil
}

// A test-only private /run lets isolated sshd use its compiled-in
// privilege-separation pathname without creating /run/sshd on the VM host.
func privateDemo() error {
	self, e := os.Readlink("/proc/self/ns/mnt")
	if e != nil {
		return e
	}
	init, e := os.Readlink("/proc/1/ns/mnt")
	if e != nil || self == init {
		return errors.New("private fixture mount namespace required")
	}
	if e = unix.Mount("", "/", "", unix.MS_PRIVATE|unix.MS_REC, ""); e != nil {
		return e
	}
	if os.Getenv("AAG2_SSH_FIXTURE") == "1" {
		if e = unix.Mount("tmpfs", "/run", "tmpfs", unix.MS_NODEV|unix.MS_NOSUID, "mode=0755,size=67108864"); e != nil {
			return e
		}
		defer unix.Unmount("/run", unix.MNT_DETACH)
		if e = os.Mkdir("/run/sshd", 0755); e != nil {
			return e
		}
	}
	return demo()
}
