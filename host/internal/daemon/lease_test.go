//go:build linux && amd64

package daemon

import (
	"example.org/aag-host/internal/hub"
	"testing"
	"time"
)

func TestExpiredScope(t *testing.T) {
	now := time.Now()
	l := hub.Lease{Session: hub.Session{ExpiresAt: now.Add(time.Minute).UnixMilli()}, LeaseUntil: now.UnixMilli(), Grants: []hub.Grant{{RequestID: "a", ExpiresAt: now.Add(-time.Second).UnixMilli()}, {RequestID: "b", ExpiresAt: now.Add(time.Second).UnixMilli()}}}
	removed := map[string]bool{}
	if expiredScope(l, now, removed) || !removed["a"] || removed["b"] {
		t.Fatal("directory-only expiry must not terminally revoke logical session")
	}
	l.ExpiresAt = now.UnixMilli()
	if !expiredScope(l, now, map[string]bool{}) {
		t.Fatal("expired session must stop")
	}
	l.ExpiresAt = now.Add(time.Minute).UnixMilli()
	l.Grants = nil
	if !expiredScope(l, now, map[string]bool{}) {
		t.Fatal("expired session lease without expired directory must stop")
	}
}
func TestLocalDeadlineEarliestGrant(t *testing.T) {
	now := time.Now()
	l := hub.Lease{Session: hub.Session{ExpiresAt: now.Add(time.Minute).UnixMilli()}, LeaseUntil: now.Add(30 * time.Second).UnixMilli(), Grants: []hub.Grant{{ExpiresAt: now.Add(5 * time.Second).UnixMilli()}}}
	if got := localDeadline(l); got.UnixMilli() != l.Grants[0].ExpiresAt {
		t.Fatalf("deadline %v not earliest signed grant", got)
	}
}
