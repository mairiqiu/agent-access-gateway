//go:build linux && amd64

package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"example.org/aag2-prototype/internal/core"
	"golang.org/x/sys/unix"
)

// Test transport only: one existing non-root Unix account in a disposable VM.
// Per-key forced commands attach an identity. Production IPC requires its own
// robust per-session proof plus a dedicated account with no host shell.
type fixtureDaemonConfig struct {
	Fixture, Socket string
	UID             uint32
	Sessions        map[string]sessionConfig
}
type bridgeRequest struct{ Agent, Command string }
type bridgeReply struct {
	OK     bool
	Output string
}

func validFixtureSocket(p string) bool {
	return filepath.Base(p) == "gateway.sock" && filepath.Dir(filepath.Dir(p)) == "/run" && strings.HasPrefix(filepath.Base(filepath.Dir(p)), "aag2-sshfixture-") && filepath.Clean(p) == p
}
func peerUID(c *net.UnixConn) (uint32, error) {
	raw, e := c.SyscallConn()
	if e != nil {
		return 0, e
	}
	var uid uint32
	var inner error
	if e = raw.Control(func(fd uintptr) {
		var u *unix.Ucred
		u, inner = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
		if inner == nil {
			uid = u.Uid
		}
	}); e != nil {
		return 0, e
	}
	return uid, inner
}
func sendJSON(w io.Writer, v any) error { return json.NewEncoder(w).Encode(v) }
func recvJSON(r io.Reader, v any, max int) error {
	br := bufio.NewReaderSize(r, max+1)
	line, e := br.ReadSlice('\n')
	if e != nil || len(line) > max {
		return errors.New("invalid bridge message length")
	}
	return json.Unmarshal(line, v)
}

type cappedOutput struct {
	b     bytes.Buffer
	limit int
}

func (b *cappedOutput) Write(p []byte) (int, error) {
	n := len(p)
	left := b.limit - b.b.Len()
	if left > 0 {
		if len(p) > left {
			p = p[:left]
		}
		_, _ = b.b.Write(p)
	}
	return n, nil
}
func runDaemonFixture(configPath string) error {
	f := filepath.Dir(configPath)
	if filepath.Base(configPath) != "daemon.json" {
		return errors.New("invalid daemon config")
	}
	if e := fixtureDir(f); e != nil {
		return e
	}
	st, e := os.Lstat(configPath)
	if e != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0 {
		return errors.New("daemon config not root private")
	}
	b, e := readSmall(configPath, 64<<10)
	if e != nil {
		return e
	}
	var d fixtureDaemonConfig
	if e = json.Unmarshal(b, &d); e != nil {
		return e
	}
	if d.Fixture != f || !validFixtureSocket(d.Socket) || d.UID == 0 || len(d.Sessions) != 2 {
		return errors.New("invalid isolated daemon config")
	}
	st, e = os.Lstat(filepath.Dir(d.Socket))
	if e != nil || !st.IsDir() || st.Mode().Perm() != 0711 || st.Sys().(*syscall.Stat_t).Uid != 0 {
		return errors.New("socket directory must be root-owned, traverse-only")
	}
	for a, c := range d.Sessions {
		if !core.ValidName(a) || c.Lease.Agent != a || c.Fixture != f || c.Lease.Validate(time.Now()) != nil {
			return errors.New("invalid daemon session scope")
		}
	}
	if _, e = os.Lstat(d.Socket); !os.IsNotExist(e) {
		return errors.New("existing socket; refusing overwrite")
	}
	lis, e := net.ListenUnix("unix", &net.UnixAddr{Name: d.Socket, Net: "unix"})
	if e != nil {
		return e
	}
	defer lis.Close()
	lis.SetUnlinkOnClose(true)
	if e = os.Chown(d.Socket, int(d.UID), -1); e != nil {
		return e
	}
	if e = os.Chmod(d.Socket, 0600); e != nil {
		return e
	}
	if e = lis.SetDeadline(time.Now().Add(45 * time.Second)); e != nil {
		return e
	}
	for len(d.Sessions) > 0 {
		conn, e := lis.AcceptUnix()
		if e != nil {
			return e
		}
		func() {
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
			uid, e := peerUID(conn)
			if e != nil || uid != d.UID {
				_ = sendJSON(conn, bridgeReply{false, "wrong local transport identity"})
				return
			}
			var req bridgeRequest
			if e = recvJSON(conn, &req, 8192); e != nil || !core.ValidName(req.Agent) || req.Command == "" || len(req.Command) > 4096 || strings.ContainsRune(req.Command, 0) {
				_ = sendJSON(conn, bridgeReply{false, "bad fixture request"})
				return
			}
			c, ok := d.Sessions[req.Agent]
			if !ok {
				_ = sendJSON(conn, bridgeReply{false, "no registered fixture session"})
				return
			}
			delete(d.Sessions, req.Agent)
			// SSH_ORIGINAL_COMMAND is data for the guest shell, never a host shell.
			c.Args = []string{"/bin/sh", "-ceu", req.Command}
			s := filepath.Join(f, "session-"+c.Lease.ID)
			if e = mkdirTraverse(s); e != nil {
				_ = sendJSON(conn, bridgeReply{false, "session setup failed"})
				return
			}
			cfg := filepath.Join(s, "session.json")
			if e = putJSON(cfg, c); e != nil {
				_ = sendJSON(conn, bridgeReply{false, "session setup failed"})
				return
			}
			cmd, e := childFixtureCmd("_session", cfg)
			if e != nil {
				_ = sendJSON(conn, bridgeReply{false, "session setup failed"})
				return
			}
			out := &cappedOutput{limit: 32768}
			cmd.Stdout = out
			cmd.Stderr = out
			if e = cmd.Start(); e != nil {
				_ = sendJSON(conn, bridgeReply{false, "session setup failed"})
				return
			}
			done := make(chan error, 1)
			go func() { done <- cmd.Wait() }()
			select {
			case e = <-done:
			case <-time.After(15 * time.Second):
				_ = cmd.Process.Kill()
				<-done
				e = errors.New("fixture command timed out")
			}
			if clean := emergencyCheck(c.Lease.ID); clean != nil {
				e = errors.Join(e, clean)
			}
			msg := out.b.String()
			if e != nil {
				msg += "\n" + e.Error()
			}
			_ = sendJSON(conn, bridgeReply{e == nil, msg})
		}()
	}
	return nil
}
func bridgeFixture(args []string) error {
	if len(args) != 2 || os.Geteuid() == 0 || !validFixtureSocket(args[0]) || !core.ValidName(args[1]) {
		return errors.New("invalid unprivileged fixture bridge")
	}
	c, e := net.DialTimeout("unix", args[0], 2*time.Second)
	if e != nil {
		return e
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(20 * time.Second))
	if e = sendJSON(c, bridgeRequest{args[1], os.Getenv("SSH_ORIGINAL_COMMAND")}); e != nil {
		return e
	}
	var reply bridgeReply
	if e = recvJSON(c, &reply, 65536); e != nil {
		return e
	}
	fmt.Print(reply.Output)
	if !reply.OK {
		return errors.New("fixture authorization or workload failed")
	}
	return nil
}
func keygen(path string) error {
	if b, e := exec.Command("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", path).CombinedOutput(); e != nil {
		return fmt.Errorf("fixture keygen: %w: %s", e, b)
	}
	return nil
}
func keyLine(path string) (string, error) {
	b, e := readSmall(path, 4096)
	if e != nil {
		return "", e
	}
	f := strings.Fields(string(b))
	if len(f) < 2 || f[0] != "ssh-ed25519" {
		return "", errors.New("unexpected fixture key")
	}
	return f[0] + " " + f[1], nil
}
func waitForSocket(p string, deadline time.Duration) error {
	end := time.Now().Add(deadline)
	for time.Now().Before(end) {
		if st, e := os.Lstat(p); e == nil && st.Mode()&os.ModeSocket != 0 && st.Mode().Perm() == 0600 {
			return nil
		}
		time.Sleep(25 * time.Millisecond)
	}
	return errors.New("fixture socket did not appear")
}
func sshFixtureDemo(f string, controller *fixtureController) (ret error) {
	if e := fixtureDir(f); e != nil {
		return e
	}
	// No useradd, sudoers, systemctl, real authorized_keys or sshd main config.
	username := os.Getenv("SUDO_USER")
	if !regexp.MustCompile(`^[a-z][a-z0-9_-]{0,31}$`).MatchString(username) {
		return errors.New("fixture needs an existing ordinary sudo caller")
	}
	usr, e := user.Lookup(username)
	if e != nil {
		return e
	}
	uid, e := strconv.ParseUint(usr.Uid, 10, 32)
	if e != nil || uid == 0 {
		return errors.New("invalid fixture user")
	}
	if _, e = os.Stat("/usr/sbin/sshd"); e != nil {
		return fmt.Errorf("disposable VM sshd unavailable: %w", e)
	}
	if st, e := os.Stat("/run/sshd"); e != nil || !st.IsDir() {
		return errors.New("sshd privilege-separation directory unavailable; do not alter system dirs")
	}
	d, e := os.MkdirTemp("/run", "aag2-sshfixture-")
	if e != nil {
		return e
	}
	defer func() { ret = errors.Join(ret, os.RemoveAll(d)) }()
	if e = os.Chmod(d, 0711); e != nil {
		return e
	}
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	binary, e := os.ReadFile(exe)
	if e != nil {
		return e
	}
	bridge := filepath.Join(d, "aag")
	if e = put(bridge, binary, 0755); e != nil {
		return e
	}
	socket := filepath.Join(d, "gateway.sock")
	host := filepath.Join(f, "sshd-host")
	alpha := filepath.Join(f, "ssh-alpha")
	beta := filepath.Join(f, "ssh-beta")
	for _, k := range []string{host, alpha, beta} {
		if e = keygen(k); e != nil {
			return e
		}
	}
	ap, e := keyLine(alpha + ".pub")
	if e != nil {
		return e
	}
	bp, e := keyLine(beta + ".pub")
	if e != nil {
		return e
	}
	hp, e := keyLine(host + ".pub")
	if e != nil {
		return e
	}
	auth := filepath.Join(d, "keys")
	keys := fmt.Sprintf("restrict,command=\"%s _ssh_fixture_bridge %s alpha\" %s\nrestrict,command=\"%s _ssh_fixture_bridge %s beta\" %s\n", bridge, socket, ap, bridge, socket, bp)
	if e = put(auth, []byte(keys), 0644); e != nil {
		return e
	}
	lis, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		return e
	}
	port := lis.Addr().(*net.TCPAddr).Port
	_ = lis.Close()
	known := filepath.Join(f, "sshd-known-hosts")
	if e = put(known, []byte(fmt.Sprintf("[127.0.0.1]:%d %s\n", port, hp)), 0600); e != nil {
		return e
	}
	conf := filepath.Join(f, "sshd-fixture.conf")
	configuration := fmt.Sprintf(`Port %d
ListenAddress 127.0.0.1
HostKey %s
PidFile %s
AuthorizedKeysFile %s
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers %s
UsePAM yes
DisableForwarding yes
AllowTcpForwarding no
AllowAgentForwarding no
X11Forwarding no
PermitTTY no
PermitUserEnvironment no
PermitUserRC no
PermitTunnel no
StrictModes yes
PrintMotd no
PrintLastLog no
LogLevel ERROR
`, port, host, filepath.Join(f, "sshd-fixture.pid"), auth, username)
	if e = put(conf, []byte(configuration), 0600); e != nil {
		return e
	}
	if b, e := exec.Command("/usr/sbin/sshd", "-t", "-f", conf).CombinedOutput(); e != nil {
		return fmt.Errorf("fixture sshd config: %w %s", e, b)
	}
	sshd := exec.Command("/usr/sbin/sshd", "-D", "-e", "-f", conf)
	sshd.Stdout = os.Stdout
	sshd.Stderr = os.Stderr
	if e = sshd.Start(); e != nil {
		return e
	}
	defer func() { _ = sshd.Process.Kill(); _ = sshd.Wait() }()
	al, e := controller.lease("alpha", "", core.NoDirectory, 90*time.Second, true)
	if e != nil {
		return e
	}
	bl, e := controller.lease("beta", "", core.NoDirectory, 90*time.Second, false)
	if e != nil {
		return e
	}
	makeConfig := func(l core.Lease) sessionConfig {
		return sessionConfig{Fixture: f, Lease: l, Origin: controller.server.URL, PublicKey: controller.pub, CA: controller.ca}
	}
	cfg := fixtureDaemonConfig{f, socket, uint32(uid), map[string]sessionConfig{"alpha": makeConfig(al), "beta": makeConfig(bl)}}
	path := filepath.Join(f, "daemon.json")
	if e = putJSON(path, cfg); e != nil {
		return e
	}
	daemon := exec.Command(exe, "daemon", "--fixture", path)
	daemon.Env = []string{"AAG2_DISPOSABLE_FIXTURE=1", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	daemon.Stdout = os.Stdout
	daemon.Stderr = os.Stderr
	if e = daemon.Start(); e != nil {
		return e
	}
	done := make(chan error, 1)
	go func() { done <- daemon.Wait() }()
	finished := false
	defer func() {
		if !finished {
			select {
			case <-done:
			default:
				_ = daemon.Process.Kill()
				<-done
			}
		}
	}()
	if e = waitForSocket(socket, 5*time.Second); e != nil {
		return e
	}
	end := time.Now().Add(3 * time.Second)
	for {
		c, e := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", port), 250*time.Millisecond)
		if e == nil {
			_ = c.Close()
			break
		}
		if time.Now().After(end) {
			return e
		}
		time.Sleep(50 * time.Millisecond)
	}
	connect := func(k, command string) (string, error) {
		ctx, cancel := context.WithTimeout(context.Background(), 18*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "ssh", "-T", "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "IdentitiesOnly=yes", "-o", "ClearAllForwardings=yes", "-o", "GlobalKnownHostsFile=/dev/null", "-o", "UserKnownHostsFile="+known, "-i", k, "-p", strconv.Itoa(port), username+"@127.0.0.1", command)
		b, e := cmd.CombinedOutput()
		return string(b), e
	}
	fail, e := connect(beta, "echo SHOULD_NOT_RUN")
	if e == nil || !strings.Contains(fail, "controller denied") || strings.Contains(fail, "SHOULD_NOT_RUN") {
		return fmt.Errorf("SSH identity without authorization not refused: %v %q", e, fail)
	}
	fmt.Println("PASS standard SSH forced bridge: trusted key without operation approval refused")
	success, e := connect(alpha, "test \"$(id -u)\" = 1000; test \"$(cat /workspace/own)\" = private; test ! -e /grant/visible; echo SSH_ISOLATED_WORKSPACE")
	if e != nil || !strings.Contains(success, "SSH_ISOLATED_WORKSPACE") {
		return fmt.Errorf("SSH isolated workload failed: %v %q", e, success)
	}
	fmt.Println("PASS standard SSH forced bridge: approved Agent entered its isolated OCI workspace")
	select {
	case e = <-done:
		finished = true
		if e != nil {
			return e
		}
	case <-time.After(5 * time.Second):
		return errors.New("fixture daemon did not finish")
	}
	return nil
}
