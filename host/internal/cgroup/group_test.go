//go:build linux && amd64

package cgroup

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"example.org/aag-host/internal/hub"
	"golang.org/x/sys/unix"
)

func TestPathScope(t *testing.T) {
	if !under("/sys/fs/cgroup/unit/session-x", "/sys/fs/cgroup/unit/session-x/guest") || under("/sys/fs/cgroup/unit/session-x", "/sys/fs/cgroup/unit/session-xyz") || under("/sys/fs/cgroup/unit/session-x", "/sys/fs/cgroup/other") {
		t.Fatal("bad path scope")
	}
	if !isGroupPath("/sys/fs/cgroup/unit") || isGroupPath(Root) || isGroupPath("/sys/fs/cgroup/../other") {
		t.Fatal("bad cgroup path")
	}
}
func TestCgroupChild(t *testing.T) {
	role := os.Getenv("AAG_CGROUP_CHILD")
	if role == "" {
		return
	}
	if os.Getenv("AAG_HOST_VM_TEST") != "1" {
		t.Fatal("child fixture guard")
	}
	if role == "leaf" {
		for {
			time.Sleep(time.Second)
		}
	}
	if role == "short" {
		time.Sleep(5 * time.Millisecond)
		return
	}
	f, e := os.Open("/proc/self/status")
	if e != nil {
		t.Fatal(e)
	}
	defer f.Close()
	start := func(role string) *exec.Cmd {
		c := exec.Command(os.Args[0], "-test.run=^TestCgroupChild$")
		c.Env = []string{"AAG_HOST_VM_TEST=1", "AAG_CGROUP_CHILD=" + role, "PATH=/bin"}
		return c
	}
	leaf := start("leaf")
	if e = leaf.Start(); e != nil {
		t.Fatal(e)
	}
	// A live descendant and an open descriptor, plus ongoing bounded fork/exit.
	fmt.Printf("READY %d %d\n", os.Getpid(), leaf.Process.Pid)
	for {
		child := start("short")
		_ = child.Run()
		time.Sleep(3 * time.Millisecond)
	}
}
func TestRealRevocation(t *testing.T) {
	if os.Getenv("AAG_HOST_VM_TEST") != "1" {
		t.Skip("disposable root VM test only")
	}
	if os.Geteuid() != 0 {
		t.Fatal("fixture requires root")
	}
	m, e := TestManager()
	if e != nil {
		t.Fatal(e)
	}
	defer func() {
		if e = m.CloseTest(); e != nil {
			t.Error(e)
		}
	}()
	for _, force := range []bool{false, true} {
		t.Run(fmt.Sprintf("forced_freezer_%t", force), func(t *testing.T) {
			id, _ := hub.RandomID()
			g, e := m.Create(id, force)
			if e != nil {
				t.Fatal(e)
			}
			defer func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if e := g.Kill(ctx); e != nil {
					t.Error(e)
					return
				}
				if e := g.Close(); e != nil {
					t.Error(e)
				}
			}()
			outside := exec.Command(os.Args[0], "-test.run=^TestCgroupChild$")
			outside.Env = []string{"AAG_HOST_VM_TEST=1", "AAG_CGROUP_CHILD=leaf"}
			if e = outside.Start(); e != nil {
				t.Fatal(e)
			}
			defer func() { _ = outside.Process.Kill(); _ = outside.Wait() }()
			cmd := exec.Command(os.Args[0], "-test.run=^TestCgroupChild$")
			cmd.Env = []string{"AAG_HOST_VM_TEST=1", "AAG_CGROUP_CHILD=holder"}
			stdout, e := cmd.StdoutPipe()
			if e != nil {
				t.Fatal(e)
			}
			cmd.Stderr = os.Stderr
			if e = g.Launch(cmd, false); e != nil {
				t.Fatal(e)
			}
			done := make(chan error, 1)
			finished := false
			defer func() {
				if !finished {
					ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					_ = g.Kill(ctx)
					cancel()
					<-done
				}
			}()
			ready := make(chan string, 1)
			go func() {
				sc := bufio.NewScanner(stdout)
				if sc.Scan() {
					ready <- sc.Text()
				}
				_, _ = io.Copy(io.Discard, stdout)
				done <- cmd.Wait()
			}()
			var line string
			select {
			case line = <-ready:
			case <-time.After(10 * time.Second):
				t.Fatal("no ready child")
			}
			f := strings.Fields(line)
			if len(f) != 3 || f[0] != "READY" {
				t.Fatalf("invalid readiness: %s", line)
			}
			leaf, _ := strconv.Atoi(f[2])
			for _, pid := range []int{cmd.Process.Pid, leaf} {
				p, e := Member(pid)
				if e != nil || !under(g.Path(), p) {
					t.Fatalf("process escaped launch group: %d %s %v", pid, p, e)
				}
			}
			// Pin a pidfd to our independently started unrelated sentinel. We check
			// it survives revocation; never use numeric kill for workload revocation.
			sent, e := unix.PidfdOpen(outside.Process.Pid, 0)
			if e != nil {
				t.Fatal(e)
			}
			defer unix.Close(sent)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			e = g.Kill(ctx)
			cancel()
			if e != nil {
				t.Fatal(e)
			}
			select {
			case <-done:
				finished = true
			case <-time.After(5 * time.Second):
				t.Fatal("runtime child survived")
			}
			if e = g.Empty(); e != nil {
				t.Fatal(e)
			}
			if e = unix.PidfdSendSignal(sent, 0, nil, 0); e != nil {
				t.Fatal("unrelated sentinel killed")
			}
			t.Log("PASS atomic launch, freeze/kill, descendant and FD holder revoked; unrelated sentinel alive; populated=0")
		})
	}
}
