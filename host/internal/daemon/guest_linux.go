//go:build linux && amd64

package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"example.org/aag-host/internal/hostcfg"
	"example.org/aag-host/internal/hub"
	"example.org/aag-host/internal/sandbox"
	"example.org/aag-host/internal/wire"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

func (s *Server) guestLoop(ctx context.Context, l *net.UnixListener, c hub.Client, sess hub.Session, state *live, m sandbox.Mapping) {
	for {
		conn, e := l.AcceptUnix()
		if e != nil {
			return
		}
		func() {
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(12 * time.Second))
			u, e := peer(conn)
			if e != nil || u.Uid != m.User || u.Gid != m.User {
				return
			}
			var req wire.GuestRequest
			if e = wire.ReadJSON(conn, &req, 4096); e != nil {
				return
			}
			text, e := s.guestRequest(ctx, c, sess, state, req)
			if e != nil {
				text = e.Error()
			}
			_ = wire.WriteJSON(conn, wire.Reply{OK: e == nil, Text: text})
		}()
	}
}
func (s *Server) guestRequest(ctx context.Context, c hub.Client, sess hub.Session, state *live, r wire.GuestRequest) (string, error) {
	_, deadline, valid := state.snapshot()
	if !valid {
		return "", errors.New("no continuing signed session lease")
	}
	call, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	switch r.Kind {
	case "resources":
		dirs := map[string]hub.Mode{}
		for id, d := range s.cfg.Directories {
			dirs[id] = d.MaxMode
		}
		// Resource identifiers and permitted modes only; no unapproved host paths.
		b, e := json.MarshalIndent(map[string]any{"directories": dirs, "commands": s.cfg.Actions}, "", "  ")
		return string(b), e
	case "directory", "command":
		if r.Kind == "directory" {
			a, ok := s.cfg.Directories[r.Resource]
			if !ok || (r.Mode != "ro" && !(r.Mode == "rw" && a.MaxMode == hub.ReadWrite)) {
				return "", errors.New("resource or mode not approved for this host")
			}
		}
		if r.Kind == "command" {
			if s.cfg.Actions[r.Resource] != "fixture-stat" || r.Mode != "once" {
				return "", errors.New("typed action unavailable")
			}
		}
		req, e := c.Request(call, sess, r.Kind, r.Resource, r.Mode, r.TTL)
		if e != nil {
			return "", e
		}
		b, e := json.Marshal(req)
		return string(b), e
	case "consume":
		action := s.cfg.Actions[r.Resource]
		if action != "fixture-stat" {
			return "", errors.New("typed action not available")
		}
		n, e := s.queue.Count()
		if e != nil || n >= maxOutcomes {
			return "", errors.New("actual outcome journal not available")
		}
		got, e := c.Consume(call, sess, r.Request, r.Resource, action)
		if e != nil {
			return "", e
		}
		// No retry on a lost consume response: the Hub already atomically spends it.
		if _, _, ok := state.snapshot(); !ok || call.Err() != nil || time.Now().UnixMilli() >= got.ExpiresAt {
			s.record(c, hub.Outcome{SessionID: sess.SessionID, Kind: "command", SubjectID: r.Request, ResourceID: r.Resource, Action: action, Result: "failed"})
			return "", errors.New("consumed but no continuing local lease; action not run")
		}
		// No arbitrary argv, shell, environment, or host filesystem path from Agent.
		st, e := os.Lstat(filepath.Clean(hostcfg.MarkerFile))
		if e == nil && (!st.Mode().IsRegular() || st.Mode().Perm() != 0600 || st.Sys().(*syscall.Stat_t).Uid != 0) {
			e = errors.New("fixed root-owned status marker changed")
		}
		result := "completed"
		if e != nil {
			result = "failed"
		}
		s.record(c, hub.Outcome{SessionID: sess.SessionID, Kind: "command", SubjectID: r.Request, ResourceID: r.Resource, Action: action, Result: result})
		if e != nil {
			return "", e
		}
		return fmt.Sprintf("fixture-stat: root-owned marker mode %04o (contents not read)", st.Mode().Perm()), nil
	default:
		return "", errors.New("unsupported guest request")
	}
}
