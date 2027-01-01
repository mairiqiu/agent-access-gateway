//go:build linux

package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBundledInstallDefaultsToReadOnlyPlan(t *testing.T) {
	var out bytes.Buffer
	// Standard bash startup hooks and helper lookup PATH are intentionally not inherited.
	hook := filepath.Join(t.TempDir(), "benign-hook")
	if e := os.WriteFile(hook, []byte("echo unexpected-hook\n"), 0600); e != nil {
		t.Fatal(e)
	}
	t.Setenv("BASH_ENV", hook)
	t.Setenv("PATH", "/no/such/path")
	if e := run([]string{"install"}, nil, &out); e != nil {
		t.Fatal(e)
	}
	if !strings.HasPrefix(out.String(), "PLAN ONLY. No changes.") || strings.Contains(out.String(), "unexpected-hook") {
		t.Fatal(out.String())
	}
	for _, args := range [][]string{{"install", "anything"}, {"install", "--admin", "owner"}, {"install", "--apply"}} {
		if e := run(args, nil, &out); e == nil {
			t.Fatalf("unexpected acceptance of %v", args)
		}
	}
}
