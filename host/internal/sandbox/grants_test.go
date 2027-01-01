//go:build linux && amd64

package sandbox

import (
	"example.org/aag-host/internal/hub"
	"strings"
	"testing"
)

func TestResolveGrantsExactAllowlist(t *testing.T) {
	id := strings.Repeat("1", 32)
	gr := hub.Grant{ResourceID: id, Path: "/tmp/fixture", MountPath: "/aag/grants/" + id, Mode: hub.ReadOnly}
	allow := map[string]AllowedDirectory{id: {Path: gr.Path, MaxMode: hub.ReadOnly}}
	if got, e := ResolveGrants([]hub.Grant{gr}, allow); e != nil || len(got) != 1 {
		t.Fatalf("exact RO: %v", e)
	}
	rw := gr
	rw.Mode = hub.ReadWrite
	escaped := gr
	escaped.Path = "/tmp/fixture/../outside"
	changed := gr
	changed.MountPath = "/workspace"
	for _, v := range [][]hub.Grant{{rw}, {escaped}, {changed}, {gr, gr}} {
		if _, e := ResolveGrants(v, allow); e == nil {
			t.Fatalf("accepted unexpected grant: %+v", v)
		}
	}
	if _, e := ResolveGrants([]hub.Grant{gr}, map[string]AllowedDirectory{}); e == nil {
		t.Fatal("Hub grant alone not enough")
	}
}
