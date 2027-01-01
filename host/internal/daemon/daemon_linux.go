//go:build linux && amd64

package daemon

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"example.org/aag-host/internal/cgroup"
	"example.org/aag-host/internal/hostcfg"
	"example.org/aag-host/internal/hub"
	"example.org/aag-host/internal/sandbox"
	"example.org/aag-host/internal/wire"
	"golang.org/x/sys/unix"
)

type token struct {
	device, agent, fp string
	expires           time.Time
}
type sessionInfo struct {
	AgentID    string `json:"agent_id"`
	SessionID  string `json:"session_id,omitempty"`
	State      string `json:"state"`
	GrantCount int    `json:"grant_count"`
}
type Server struct {
	cfg          hostcfg.Config
	cg           *cgroup.Manager
	registry     *hostcfg.Registry
	queue        *Queue
	mu           sync.Mutex
	tokens       map[string]token
	agents       map[string]sessionInfo
	poisoned     map[string]bool
	auditBlocked bool
	wg           sync.WaitGroup
}

func peer(c *net.UnixConn) (*unix.Ucred, error) {
	raw, e := c.SyscallConn()
	if e != nil {
		return nil, e
	}
	var u *unix.Ucred
	var inner error
	if e = raw.Control(func(fd uintptr) { u, inner = unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED) }); e != nil {
		return nil, e
	}
	return u, inner
}
func listen(p string, uid, gid int) (*net.UnixListener, error) {
	if _, e := os.Lstat(p); !os.IsNotExist(e) {
		return nil, fmt.Errorf("existing socket; refuse overwrite: %s", p)
	}
	l, e := net.ListenUnix("unix", &net.UnixAddr{Name: p, Net: "unix"})
	if e != nil {
		return nil, e
	}
	l.SetUnlinkOnClose(true)
	if e = os.Chown(p, uid, gid); e != nil {
		l.Close()
		return nil, e
	}
	if e = os.Chmod(p, 0600); e != nil {
		l.Close()
		return nil, e
	}
	return l, nil
}
func client() (hub.Client, error) {
	d, e := hostcfg.LoadDevice()
	if e != nil {
		return hub.Client{}, e
	}
	return d.Client()
}
func lockDaemon() (*os.File, error) {
	p := hostcfg.DaemonLockFile
	fd, e := unix.Open(p, unix.O_RDWR|unix.O_CREAT|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0600)
	if e != nil {
		return nil, e
	}
	f := os.NewFile(uintptr(fd), p)
	st, e := f.Stat()
	if e != nil || !st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0 {
		f.Close()
		return nil, errors.New("invalid daemon lock file")
	}
	if e = unix.Flock(fd, unix.LOCK_EX|unix.LOCK_NB); e != nil {
		f.Close()
		return nil, errors.New("daemon already running")
	}
	return f, nil
}
func Serve() error {
	if e := hostcfg.Root(); e != nil {
		return e
	}
	lock, e := lockDaemon()
	if e != nil {
		return e
	}
	defer lock.Close()
	cfg, e := hostcfg.Load()
	if e != nil {
		return e
	}
	if e = hostcfg.VerifyAccount(cfg); e != nil {
		return e
	}
	if e = hostcfg.CheckDir(hostcfg.RunDir, 0711, 0, 0); e != nil {
		return fmt.Errorf("systemd RuntimeDirectory missing or unsafe: %w", e)
	}
	if _, e = os.Lstat(hostcfg.SessionDir); os.IsNotExist(e) {
		if e = hostcfg.NewDir(hostcfg.SessionDir, 0711, 0, 0); e != nil {
			return e
		}
	} else if e != nil {
		return e
	}
	if e = hostcfg.CheckDir(hostcfg.SessionDir, 0711, 0, 0); e != nil {
		return e
	}
	cg, e := cgroup.FromSystemd()
	if e != nil {
		return e
	}
	recoverCtx, recoverCancel := context.WithTimeout(context.Background(), 10*time.Second)
	e = cg.Recover(recoverCtx)
	recoverCancel()
	if e != nil {
		return e
	}
	reg, e := hostcfg.OpenRegistry(cfg)
	if e != nil {
		return e
	}
	q, e := NewQueue()
	if e != nil {
		return e
	}
	s := &Server{cfg: cfg, cg: cg, registry: reg, queue: q, tokens: map[string]token{}, agents: map[string]sessionInfo{}, poisoned: map[string]bool{}}
	root, e := listen(hostcfg.RootSocket, 0, 0)
	if e != nil {
		return e
	}
	defer root.Close()
	entry, e := listen(hostcfg.EntrySocket, cfg.TransportUID, cfg.TransportGID)
	if e != nil {
		return e
	}
	defer entry.Close()
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer cancel()
	go func() { <-ctx.Done(); _ = root.Close(); _ = entry.Close() }()
	s.wg.Add(1)
	go func() { defer s.wg.Done(); s.auditLoop(ctx) }()
	s.wg.Add(1)
	go func() { defer s.wg.Done(); s.accept(ctx, root, true) }()
	log.Println("AAG host daemon ready; only signed, authenticated workspace sessions permitted")
	s.accept(ctx, entry, false)
	cancel()
	_ = root.Close()
	s.wg.Wait()
	return nil
}
func (s *Server) auditLoop(ctx context.Context) {
	tick := time.NewTicker(10 * time.Second)
	defer tick.Stop()
	for {
		c, e := client()
		if e == nil {
			if e = s.queue.Flush(ctx, c); e != nil && ctx.Err() == nil {
				log.Printf("actual outcome still unacknowledged: %v", e)
			}
		}

		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
	}
}
func (s *Server) record(c hub.Client, o hub.Outcome) {
	if e := s.queue.Add(c.Identity.DeviceID, o); e != nil {
		s.mu.Lock()
		s.auditBlocked = true
		s.mu.Unlock()
		log.Printf("CRITICAL outcome journal failure (no false acknowledgment): %v", e)
	}
}
func (s *Server) accept(ctx context.Context, l *net.UnixListener, admin bool) {
	limit := make(chan struct{}, 32)
	for {
		c, e := l.AcceptUnix()
		if e != nil {
			return
		}
		select {
		case limit <- struct{}{}:
		default:
			_ = c.Close()
			continue
		}
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			defer func() { <-limit }()
			defer c.Close()
			// Pending/read handlers cannot prevent shutdown forever.
			done := make(chan struct{})
			defer close(done)
			go func() {
				select {
				case <-ctx.Done():
					_ = c.Close()
				case <-done:
				}
			}()
			if admin {
				s.admin(ctx, c)
			} else {
				s.entry(ctx, c)
			}
		}()
	}
}
func parseKey(typ, k string) (string, error) {
	if typ != "ssh-ed25519" || len(k) > 100 {
		return "", errors.New("Ed25519 key required")
	}
	b, e := base64.StdEncoding.DecodeString(k)
	if e != nil || len(b) != 51 || base64.StdEncoding.EncodeToString(b) != k || binary.BigEndian.Uint32(b[:4]) != 11 || string(b[4:15]) != "ssh-ed25519" || binary.BigEndian.Uint32(b[15:19]) != 32 {
		return "", errors.New("invalid OpenSSH Ed25519 public key")
	}
	h := sha256.Sum256(b)
	return "SHA256:" + base64.RawStdEncoding.EncodeToString(h[:]), nil
}
func (s *Server) keyLookup(ctx context.Context, r wire.AdminRequest) (string, error) {
	if r.User != hostcfg.User {
		return "", errors.New("wrong dedicated account")
	}
	fp, e := parseKey(r.Type, r.Key)
	if e != nil {
		return "", e
	}
	c, e := client()
	if e != nil {
		return "", errors.New("device not paired")
	}
	k, e := c.KeyCheck(ctx, fp)
	if e != nil {
		return "", e
	}
	id, e := hub.RandomID()
	if e != nil {
		return "", e
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for k, t := range s.tokens {
		if !now.Before(t.expires) {
			delete(s.tokens, k)
		}
	}
	if len(s.tokens) >= 256 {
		return "", errors.New("key confirmation backlog")
	}
	s.tokens[id] = token{c.Identity.DeviceID, k.AgentID, k.Fingerprint, now.Add(30 * time.Second)}
	// Only root-authorized key lookup sees this random nonce. OpenSSH verifies
	// private-key possession before executing the key-specific forced command.
	// The dedicated account's executable login shell accepts no other command.
	return fmt.Sprintf("restrict,command=\"aag-session %s\" ssh-ed25519 %s", id, r.Key), nil
}
func (s *Server) admin(ctx context.Context, c *net.UnixConn) {
	u, e := peer(c)
	if e != nil || u.Uid != 0 {
		return
	}
	_ = c.SetDeadline(time.Now().Add(12 * time.Second))
	var r wire.AdminRequest
	if e = wire.ReadJSON(c, &r, 8192); e != nil {
		return
	}
	respond := func(text string, e error) {
		if e != nil {
			text = e.Error()
		}
		_ = wire.WriteJSON(c, wire.Reply{OK: e == nil, Text: text})
	}
	switch r.Kind {
	case "lookup":
		v, e := s.keyLookup(ctx, r)
		respond(v, e)
	case "sessions":
		s.mu.Lock()
		v := []sessionInfo{}
		for _, x := range s.agents {
			v = append(v, x)
		}
		s.mu.Unlock()
		b, _ := json.MarshalIndent(v, "", "  ")
		respond(string(b), nil)
	case "status":
		s.mu.Lock()
		n := len(s.agents)
		p := len(s.poisoned)
		blocked := s.auditBlocked
		s.mu.Unlock()
		q, _ := s.queue.Count()
		status := "unpaired"
		if c, e := client(); e == nil {
			if v, e := c.Status(ctx); e == nil {
				status = v.Status
			} else {
				status = "Hub unreachable/refused"
			}
		}
		b, _ := json.MarshalIndent(map[string]any{"daemon": "running", "device_status": status, "active_or_pending_sessions": n, "blocked_workspaces": p, "pending_actual_outcomes": q, "audit_blocked": blocked}, "", "  ")
		respond(string(b), nil)
	default:
		respond("", errors.New("unsupported root operation"))
	}
}
func (s *Server) take(id string) (token, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.tokens[id]
	delete(s.tokens, id)
	if !ok || !time.Now().Before(t.expires) {
		return token{}, errors.New("missing or expired SSH proof nonce")
	}
	if s.auditBlocked || s.poisoned[t.agent] || len(s.agents) >= s.cfg.MaxSessions {
		return token{}, errors.New("host capacity or prior cleanup not confirmed")
	}
	if _, ok = s.agents[t.agent]; ok {
		return token{}, errors.New("workspace already active")
	}
	s.agents[t.agent] = sessionInfo{AgentID: t.agent, State: "opening"}
	return t, nil
}
func (s *Server) setInfo(agent string, i sessionInfo) {
	s.mu.Lock()
	s.agents[agent] = i
	s.mu.Unlock()
}
func (s *Server) release(agent string) { s.mu.Lock(); delete(s.agents, agent); s.mu.Unlock() }
func (s *Server) poison(agent string, e error) {
	s.mu.Lock()
	s.poisoned[agent] = true
	s.mu.Unlock()
	log.Printf("CRITICAL workspace %s blocked: %v", agent, e)
}

type deadlineWriter struct{ c *net.UnixConn }

func (w deadlineWriter) Write(b []byte) (int, error) {
	_ = w.c.SetWriteDeadline(time.Now().Add(5 * time.Second))
	return w.c.Write(b)
}
func errText(w *wire.Writer, e error) { _ = w.Send('R', []byte("AAG: "+e.Error()+"\n")) }
func exit(w *wire.Writer, code int)   { b, _ := json.Marshal(code); _ = w.Send('X', b) }
func parseCommand(raw string) (resume, script string, e error) {
	if len(raw) > 16384 || strings.ContainsRune(raw, 0) {
		return "", "", errors.New("invalid SSH command")
	}
	if strings.HasPrefix(raw, "aag-resume ") {
		id, rest, ok := strings.Cut(strings.TrimPrefix(raw, "aag-resume "), " -- ")
		if !ok || !hub.ValidID(id) {
			return "", "", errors.New("usage: aag-resume SESSION_ID -- COMMAND")
		}
		resume, raw = id, rest
	}
	if strings.HasPrefix(raw, "internal-sftp") || strings.HasPrefix(raw, "/usr/lib/openssh/sftp-server") || raw == "sftp" || strings.HasPrefix(raw, "scp -t ") || strings.HasPrefix(raw, "scp -f ") {
		return "", "", errors.New("SFTP/SCP subsystem disabled")
	}
	if raw == "" {
		raw = "exec /bin/sh"
	}
	return resume, raw, nil
}
func (s *Server) entry(parent context.Context, conn *net.UnixConn) {
	u, e := peer(conn)
	if e != nil || int(u.Uid) != s.cfg.TransportUID || int(u.Gid) != s.cfg.TransportGID {
		return
	}
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	f, e := wire.ReadFrame(conn)
	if e != nil || f.Kind != 'Q' {
		return
	}
	var req wire.EntryRequest
	if e = hostcfg.Decode(f.Data, &req); e != nil || !hub.ValidID(req.Token) {
		return
	}
	_ = conn.SetReadDeadline(time.Time{})
	w := &wire.Writer{W: deadlineWriter{conn}}
	if n, e := s.queue.Count(); e != nil || n >= maxOutcomes {
		errText(w, errors.New("actual-outcome queue blocked"))
		exit(w, 1)
		return
	}
	t, e := s.take(req.Token)
	if e != nil {
		errText(w, e)
		exit(w, 1)
		return
	}
	defer s.release(t.agent)
	resume, script, e := parseCommand(req.Command)
	if e != nil {
		errText(w, e)
		exit(w, 1)
		return
	}
	if resume != "" {
		stopped, e := s.queue.HasPendingStop(resume)
		if e != nil || stopped {
			errText(w, errors.New("terminal runtime outcome pending; open a new session, not resume"))
			exit(w, 1)
			return
		}
	}
	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	pr, pw := io.Pipe()
	defer pr.Close()
	defer pw.Close()
	go func() {
		defer pw.Close()
		eof := false
		for {
			fr, e := wire.ReadFrame(conn)
			if e != nil {
				cancel()
				return
			}
			switch fr.Kind {
			case 'I':
				if eof {
					cancel()
					return
				}
				if _, e = pw.Write(fr.Data); e != nil {
					cancel()
					return
				}
			case 'E':
				if eof || len(fr.Data) != 0 {
					cancel()
					return
				}
				eof = true
				_ = pw.Close()
			default:
				cancel()
				return
			}
		}
	}()
	c, e := client()
	if e != nil || c.Identity.DeviceID != t.device {
		errText(w, errors.New("device identity unavailable or changed"))
		exit(w, 1)
		return
	}
	sess, e := c.SessionOpen(ctx, t.fp, t.agent, resume)
	if e != nil {
		errText(w, e)
		exit(w, 1)
		return
	}
	s.setInfo(t.agent, sessionInfo{AgentID: t.agent, SessionID: sess.SessionID, State: sess.Status})
	_ = w.Send('R', []byte("AAG session "+sess.SessionID+"\n"))
	lease, e := s.waitLease(ctx, c, sess, w)
	if e != nil {
		errText(w, e)
		exit(w, 1)
		return
	}
	e = s.run(ctx, c, sess, lease, script, pr, w)
	if e != nil {
		errText(w, e)
		exit(w, 1)
		return
	}
	exit(w, 0)
}
func (s *Server) waitLease(ctx context.Context, c hub.Client, sess hub.Session, w *wire.Writer) (hub.Lease, error) {
	waitCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	for {
		l, e := c.Lease(waitCtx, sess)
		if e != nil {
			return l, e
		}
		if l.Status == "active" {
			return l, nil
		}
		if l.Status != "pending" {
			return l, errors.New("session not authorized")
		}
		_ = w.Send('R', []byte("AAG waiting for owner approval (no environment started)\n"))
		select {
		case <-waitCtx.Done():
			return l, waitCtx.Err()
		case <-time.After(5 * time.Second):
		}
	}
}

type live struct {
	mu       sync.Mutex
	lease    hub.Lease
	deadline time.Time
	accept   bool
}

func localDeadline(l hub.Lease) time.Time {
	end := l.LeaseUntil
	if l.ExpiresAt < end {
		end = l.ExpiresAt
	}
	for _, g := range l.Grants {
		if g.ExpiresAt < end {
			end = g.ExpiresAt
		}
	}
	now := time.Now()
	return now.Add(time.UnixMilli(end).Sub(now))
}
func (l *live) update(x hub.Lease) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lease = x
	l.deadline = localDeadline(x)
	l.accept = true
}
func (l *live) stop() { l.mu.Lock(); l.accept = false; l.mu.Unlock() }
func (l *live) snapshot() (hub.Lease, time.Time, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.lease, l.deadline, l.accept && time.Now().Before(l.deadline)
}
func sameGrants(a, b []hub.Grant) bool {
	a = append([]hub.Grant{}, a...)
	b = append([]hub.Grant{}, b...)
	sort.Slice(a, func(i, j int) bool { return a[i].ResourceID < a[j].ResourceID })
	sort.Slice(b, func(i, j int) bool { return b[i].ResourceID < b[j].ResourceID })
	return reflect.DeepEqual(a, b)
}

// A locally elapsed directory deadline invalidates the entire running OCI
// mount namespace, but does not falsely report the owner's logical SSH session
// revoked. A fresh SSH proof can resume if Hub continues to approve the session.
// If no grant is known expired or the session itself expired, treat the failure
// conservatively as a terminal local stop pending reconciliation with the Hub.
func expiredScope(lease hub.Lease, now time.Time, removed map[string]bool) (terminal bool) {
	if lease.ExpiresAt <= now.UnixMilli() {
		return true
	}
	found := false
	for _, g := range lease.Grants {
		if g.ExpiresAt <= now.UnixMilli() {
			removed[g.RequestID] = true
			found = true
		}
	}
	return !found
}
func (s *Server) run(ctx context.Context, c hub.Client, sess hub.Session, first hub.Lease, script string, stdin io.Reader, w *wire.Writer) (ret error) {
	grants, e := sandbox.ResolveGrants(first.Grants, s.cfg.Directories)
	if e != nil {
		return e
	}
	ws, m, e := s.registry.Workspace(sess.AgentID)
	if e != nil {
		return e
	}
	id, e := hub.RandomID()
	if e != nil {
		return e
	}
	g, e := s.cg.Create(id, false)
	if e != nil {
		return e
	}
	// Every return after allocating a group verifies termination. No cleanup of
	// mounts/workspaces or replacement session is allowed with uncertain state.
	var conf sandbox.Config
	launched := false
	defer func() {
		killctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		defer cancel()
		if e := g.Kill(killctx); e != nil {
			s.poison(sess.AgentID, e)
			ret = errors.Join(ret, e)
			return
		}
		if launched || conf.RunDir != "" {
			if e := sandbox.Cleanup(conf); e != nil {
				s.poison(sess.AgentID, e)
				ret = errors.Join(ret, e)
			}
		}
		if e := g.Close(); e != nil {
			s.poison(sess.AgentID, e)
			ret = errors.Join(ret, e)
		}
	}()
	runDir, e := sandbox.PrepareRun(id, m)
	if e != nil {
		return e
	}
	conf = sandbox.Config{RunID: id, RunDir: runDir, Workspace: ws, Mapping: m, GroupGuest: g.GuestPath(), GuestSocket: filepath.Join(runDir, "request.sock"), Grants: grants, Args: []string{"/bin/sh", "-ceu", script}}
	cfg, e := sandbox.WriteConfig(conf)
	if e != nil {
		return e
	}
	l := &live{}
	l.update(first)
	broker, e := listen(conf.GuestSocket, int(m.User), int(m.User))
	if e != nil {
		return e
	}
	defer broker.Close()
	brokerCtx, brokerCancel := context.WithCancel(ctx)
	defer brokerCancel()
	brokerDone := make(chan struct{})
	go func() { defer close(brokerDone); s.guestLoop(brokerCtx, broker, c, sess, l, m) }()
	defer func() { l.stop(); brokerCancel(); _ = broker.Close(); <-brokerDone }()
	// Reconfirm just before the only atomic launch. No automatic command replay
	// on a grant change; the proven SSH key may resume the authorized session.
	again, e := c.Lease(ctx, sess)
	if e != nil {
		return e
	}
	if again.Status != "active" || !sameGrants(first.Grants, again.Grants) {
		return errors.New("grant set changed before launch; reconnect with aag-resume " + sess.SessionID + " -- COMMAND")
	}
	l.update(again)
	first = again
	_, deadline, valid := l.snapshot()
	if !valid {
		return errors.New("lease expired before launch")
	}
	cmd := exec.Command(hostcfg.Exec, "_runtime", cfg)
	cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	cmd.WaitDelay = time.Second
	cmd.Stdin = stdin
	cmd.Stdout = wire.Adapter{W: w, Kind: 'O'}
	cmd.Stderr = wire.Adapter{W: w, Kind: 'R'}
	if e = g.Launch(cmd, true); e != nil {
		return e
	}
	launched = true
	s.setInfo(sess.AgentID, sessionInfo{AgentID: sess.AgentID, SessionID: sess.SessionID, State: "running", GrantCount: len(grants)})
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	// Observe real guest mount table before recording mount outcomes. The
	// observation never grants authority and runs separately from revocation.
	obsCtx, obsCancel := context.WithCancel(ctx)
	obsDone := make(chan map[string]bool, 1)
	go func() { obsDone <- s.observe(obsCtx, c, sess, g, first.Grants) }()
	var workload error
	var reason error
	terminal := false
	removed := map[string]bool{}
	completed := false
loop:
	for {
		remaining := time.Until(deadline)
		if remaining <= 0 {
			reason = errors.New("signed lease expired")
			last, _, _ := l.snapshot()
			terminal = expiredScope(last, time.Now(), removed)
			break
		}
		interval := time.Duration(s.cfg.HeartbeatSeconds) * time.Second
		if candidate := remaining * 2 / 3; candidate < interval {
			interval = candidate
		}
		timer := time.NewTimer(interval)
		expiry := time.NewTimer(remaining)
		select {
		case workload = <-done:
			completed = true
			timer.Stop()
			expiry.Stop()
			break loop
		case <-ctx.Done():
			reason = errors.New("SSH disconnected or daemon stopping")
			timer.Stop()
			expiry.Stop()
			break loop
		case <-expiry.C:
			reason = errors.New("signed lease expired")
			last, _, _ := l.snapshot()
			terminal = expiredScope(last, time.Now(), removed)
			timer.Stop()
			break loop
		case <-timer.C:
			expiry.Stop()
			call, cancel := context.WithDeadline(ctx, deadline)
			current, e := c.Lease(call, sess)
			cancel()
			if e != nil || current.Status != "active" {
				reason = errors.New("Hub lease refused/unreachable; execution stopped")
				terminal = true
				// At a known directory deadline an in-flight renewal can
				// legitimately time out while the logical session stays valid.
				// Stop the entire mount namespace; don't falsely report the
				// session revoked or prevent a new signed, owner-approved lease.
				// A signed/status refusal (as distinct from timeout) remains terminal.
				var status *hub.HTTPError
				if e != nil && !errors.As(e, &status) && !time.Now().Before(deadline) {
					last, _, _ := l.snapshot()
					terminal = expiredScope(last, time.Now(), removed)
				}
				break loop
			}
			if !sameGrants(first.Grants, current.Grants) {
				remain := map[string]hub.Grant{}
				for _, gr := range current.Grants {
					remain[gr.RequestID] = gr
				}
				for _, gr := range first.Grants {
					if now, ok := remain[gr.RequestID]; !ok || now != gr {
						removed[gr.RequestID] = true
					}
				}

				reason = errors.New("directory grant changed; reconnect with aag-resume " + sess.SessionID + " -- COMMAND")
				break loop
			}
			l.update(current)
			_, deadline, valid = l.snapshot()
			if !valid {
				reason = errors.New("Hub lease expired")
				terminal = expiredScope(current, time.Now(), removed)
				break loop
			}
		}
	}
	// Block new privileged actions before ending the cgroup. No direct host
	// command/FD survives grant revocation. Guest bridge closed on return.
	l.stop()
	obsCancel()
	_ = <-obsDone
	kctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	e = g.Kill(kctx)
	cancel()
	if e != nil {
		s.poison(sess.AgentID, e)
		return errors.Join(reason, e)
	}
	if !completed {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
			s.poison(sess.AgentID, errors.New("launcher not reaped"))
			return errors.New("launcher not reaped")
		}
	}
	if e = g.Empty(); e != nil {
		s.poison(sess.AgentID, e)
		return e
	}
	for _, gr := range first.Grants {
		if terminal || removed[gr.RequestID] || gr.ExpiresAt <= time.Now().UnixMilli() {
			s.record(c, hub.Outcome{SessionID: sess.SessionID, Kind: "directory", SubjectID: gr.RequestID, ResourceID: gr.ResourceID, Mode: gr.Mode, Result: "removed"})
		}
	}
	if terminal {
		s.record(c, hub.Outcome{SessionID: sess.SessionID, Kind: "session", SubjectID: sess.SessionID, Result: "stopped"})
	}
	if reason != nil {
		return reason
	}
	return workload
}
func (s *Server) observe(ctx context.Context, c hub.Client, sess hub.Session, g *cgroup.Group, grants []hub.Grant) map[string]bool {
	seen := map[string]bool{}
	if len(grants) == 0 {
		return seen
	}
	tick := time.NewTicker(200 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return seen
		case <-tick.C:
		}
		if len(seen) == len(grants) {
			return seen
		}
		// Observe only actual guest cgroup members through a pinned proc
		// directory descriptor. Do not execute a second root runtime or trust
		// a stale OCI state's PID after recycling. This is a read-only fact.
		b, e := guestMountInfo(g)
		if e != nil {
			continue
		}
		for _, gr := range grants {
			if seen[gr.ResourceID] {
				continue
			}
			for _, line := range strings.Split(string(b), "\n") {
				f := strings.Fields(line)
				if len(f) < 6 || f[4] != "/aag/grants/"+gr.ResourceID {
					continue
				}
				for _, m := range strings.Split(f[5], ",") {
					if m == string(gr.Mode) {
						seen[gr.ResourceID] = true
						s.record(c, hub.Outcome{SessionID: sess.SessionID, Kind: "directory", SubjectID: gr.RequestID, ResourceID: gr.ResourceID, Mode: gr.Mode, Result: "mounted"})
						break
					}
				}
			}
		}
	}
}

func guestMountInfo(g *cgroup.Group) ([]byte, error) {
	guest := g.GuestPath()
	raw, e := os.ReadFile(filepath.Join(cgroup.Root, guest, "cgroup.procs"))
	if e != nil {
		return nil, e
	}
	pids := strings.Fields(string(raw))
	if len(pids) > 32 {
		return nil, errors.New("unexpected guest PID count")
	}
	for _, p := range pids {
		n, e := strconv.Atoi(p)
		if e != nil || n <= 0 {
			continue
		}
		fd, e := unix.Open("/proc/"+p, unix.O_PATH|unix.O_DIRECTORY|unix.O_NOFOLLOW|unix.O_CLOEXEC, 0)
		if e != nil {
			continue
		}
		read := func(name string, max int64) ([]byte, error) {
			sub, e := unix.Openat(fd, name, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_NOFOLLOW, 0)
			if e != nil {
				return nil, e
			}
			f := os.NewFile(uintptr(sub), name)
			defer f.Close()
			b, e := io.ReadAll(io.LimitReader(f, max+1))
			if e != nil || int64(len(b)) > max {
				return nil, errors.New("invalid proc record")
			}
			return b, nil
		}
		cg, e := read("cgroup", 4096)
		if e == nil && strings.TrimSpace(string(cg)) == "0::"+guest {
			b, e := read("mountinfo", 8<<20)
			cg2, again := read("cgroup", 4096)
			unix.Close(fd)
			if e == nil && again == nil && reflect.DeepEqual(cg, cg2) {
				return b, nil
			}
		} else {
			unix.Close(fd)
		}
	}
	return nil, errors.New("no confirmed running guest mount table")
}
