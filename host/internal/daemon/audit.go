//go:build linux && amd64

package daemon

import (
	"context"
	"errors"
	"example.org/aag-host/internal/hostcfg"
	"example.org/aag-host/internal/hub"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

const outcomeDir = hostcfg.StateDir + "/outcomes"
const maxOutcomes = 256

type queued struct {
	DeviceID string
	At       int64
	Outcome  hub.Outcome
}
type Queue struct{ mu sync.Mutex }

func NewQueue() (*Queue, error) {
	if _, e := os.Lstat(outcomeDir); os.IsNotExist(e) {
		if e = hostcfg.NewDir(outcomeDir, 0700, 0, 0); e != nil {
			return nil, e
		}
	} else if e != nil {
		return nil, e
	}
	if e := hostcfg.CheckDir(outcomeDir, 0700, 0, 0); e != nil {
		return nil, e
	}
	return &Queue{}, nil
}
func (q *Queue) entries() ([]string, error) {
	entries, e := os.ReadDir(outcomeDir)
	if e != nil {
		return nil, e
	}
	var paths []string
	for _, d := range entries {
		if !d.Type().IsRegular() || filepath.Ext(d.Name()) != ".json" {
			return nil, errors.New("unexpected outcome journal entry")
		}
		paths = append(paths, filepath.Join(outcomeDir, d.Name()))
	}
	sort.Strings(paths)
	return paths, nil
}
func (q *Queue) Count() (int, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	ps, e := q.entries()
	return len(ps), e
}
func (q *Queue) Add(device string, o hub.Outcome) error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !hub.ValidID(device) {
		return errors.New("invalid device outcome")
	}
	if e := o.Validate(); e != nil {
		return e
	}
	ps, e := q.entries()
	if e != nil {
		return e
	}
	for _, p := range ps {
		var v queued
		if e = hostcfg.RootJSON(p, &v); e != nil {
			return e
		}
		if v.DeviceID == device && v.Outcome == o {
			return nil
		}
	}
	if len(ps) >= maxOutcomes {
		return errors.New("unacknowledged outcome journal full; refuse new work")
	}
	nonce, e := hub.RandomID()
	if e != nil {
		return e
	}
	at := time.Now().UnixMilli()
	return hostcfg.AtomicJSON(filepath.Join(outcomeDir, fmt.Sprintf("%013d-%s.json", at, nonce)), queued{device, at, o}, false)
}
func (q *Queue) HasPendingStop(session string) (bool, error) {
	q.mu.Lock()
	defer q.mu.Unlock()
	ps, e := q.entries()
	if e != nil {
		return false, e
	}
	for _, p := range ps {
		var v queued
		if e = hostcfg.RootJSON(p, &v); e != nil {
			return false, e
		}
		if v.Outcome.SessionID == session && v.Outcome.Kind == "session" && v.Outcome.Result == "stopped" {
			return true, nil
		}
	}
	return false, nil
}
func (q *Queue) missed(v queued) error {
	path := hostcfg.StateDir + "/outcome-missed.json"
	var items []queued
	if e := hostcfg.RootJSON(path, &items); e != nil && !os.IsNotExist(e) {
		return e
	}
	items = append(items, v)
	if len(items) > 64 {
		items = items[len(items)-64:]
	}
	return hostcfg.AtomicJSON(path, items, true)
}
func (q *Queue) Flush(ctx context.Context, c hub.Client) error {
	q.mu.Lock()
	ps, e := q.entries()
	q.mu.Unlock()
	if e != nil {
		return e
	}
	var result error
	for i, p := range ps {
		if i >= 8 || ctx.Err() != nil {
			break
		}
		var v queued
		if e = hostcfg.RootJSON(p, &v); e != nil {
			return e
		}
		if v.DeviceID != c.Identity.DeviceID {
			return errors.New("pending outcome belongs to different device identity")
		}
		call, cancel := context.WithTimeout(ctx, 8*time.Second)
		e = c.Report(call, v.Outcome)
		cancel()
		if e != nil {
			var h *hub.HTTPError
			if !errors.As(e, &h) {
				return errors.Join(result, e)
			}
			// A late mounted fact after expiration/revocation is permanently stale.
			// Keep a bounded missed diagnostic; never block later drained outcomes.
			if h.Status == 409 && v.Outcome.Kind == "directory" && v.Outcome.Result == "mounted" {
				q.mu.Lock()
				d := q.missed(v)
				if d == nil {
					d = os.Remove(p)
				}
				q.mu.Unlock()
				if d != nil {
					return errors.Join(result, d)
				}
				continue
			}
			result = errors.Join(result, e)
			continue
		}
		q.mu.Lock()
		e = os.Remove(p)
		q.mu.Unlock()
		if e != nil {
			return e
		}
	}
	return result
}
