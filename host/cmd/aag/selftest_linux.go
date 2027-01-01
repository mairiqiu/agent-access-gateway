//go:build linux && amd64

package main

import (
	"bufio"
	"context"
	"errors"
	"example.org/aag-host/internal/cgroup"
	"example.org/aag-host/internal/hostcfg"
	"example.org/aag-host/internal/hub"
	"example.org/aag-host/internal/sandbox"
	"example.org/aag-host/runtimeassets"
	"fmt"
	"golang.org/x/sys/unix"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"
)

func selftestKernel() error {
	if os.Geteuid() != 0 || os.Getenv("AAG_HOST_VM_TEST") != "1" {
		return errors.New("disposable VM kernel selftest only")
	}
	exe, e := os.Executable()
	if e != nil {
		return e
	}
	c := exec.Command(exe, "_selftest_private")
	c.Env = []string{"AAG_HOST_VM_TEST=1", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	c.SysProcAttr = &syscall.SysProcAttr{Cloneflags: unix.CLONE_NEWNS}
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	return c.Run()
}
func privateSelftest() (ret error) {
	if os.Geteuid() != 0 || os.Getenv("AAG_HOST_VM_TEST") != "1" {
		return errors.New("fixture guard")
	}
	self, e := os.Readlink("/proc/self/ns/mnt")
	if e != nil {
		return e
	}
	init, e := os.Readlink("/proc/1/ns/mnt")
	if e != nil || self == init {
		return errors.New("private fixture namespace required")
	}
	if e = unix.Mount("", "/", "", unix.MS_PRIVATE|unix.MS_REC, ""); e != nil {
		return e
	}
	if _, e = os.Lstat(hostcfg.StateDir); !os.IsNotExist(e) {
		return errors.New("selftest refuses an existing AAG runtime tree")
	}
	if e = hostcfg.NewDir(hostcfg.StateDir, 0711, 0, 0); e != nil {
		return e
	}
	defer func() { ret = errors.Join(ret, os.Remove(hostcfg.StateDir)) }()
	if e = hostcfg.NewDir(hostcfg.SessionDir, 0711, 0, 0); e != nil {
		return e
	}
	defer func() { ret = errors.Join(ret, os.Remove(hostcfg.SessionDir)) }()
	f, e := os.MkdirTemp("/tmp", "aag-kernel-")
	if e != nil {
		return e
	}
	complete := false
	defer func() {
		if complete {
			ret = errors.Join(ret, os.RemoveAll(f))
		} else {
			fmt.Println("fixture retained on failure; VM teardown only")
		}
	}()
	m := sandbox.Mapping{Root: 200000000, User: 200000001}
	if e = os.Chown(f, 0, int(m.Root)); e != nil {
		return e
	}
	if e = os.Chmod(f, 0710); e != nil {
		return e
	}
	workspace := filepath.Join(f, "workspace")
	docs := filepath.Join(f, "docs")
	if e = hostcfg.NewDir(workspace, 0750, int(m.User), int(m.Root)); e != nil {
		return e
	}
	if e = hostcfg.NewDir(docs, 0755, int(m.User), int(m.Root)); e != nil {
		return e
	}
	if e = os.WriteFile(filepath.Join(docs, "visible"), []byte("FIXTURE_APPROVED\n"), 0644); e != nil {
		return e
	}
	if e = os.WriteFile(filepath.Join(f, "private"), []byte("fixture only"), 0600); e != nil {
		return e
	}
	if e = os.Symlink(docs, filepath.Join(f, "symlink")); e != nil {
		return e
	}
	if fd, e := sandbox.OpenSource(filepath.Join(f, "symlink")); e == nil {
		unix.Close(fd)
		return errors.New("symlink accepted")
	}
	fmt.Println("PASS safe source symlink refused")
	nested := filepath.Join(docs, "nested")
	if e = os.Mkdir(nested, 0755); e != nil {
		return e
	}
	if e = unix.Mount("tmpfs", nested, "tmpfs", unix.MS_NOSUID|unix.MS_NODEV, "size=4096"); e != nil {
		return e
	}
	if fd, e := sandbox.OpenSource(docs); e == nil {
		unix.Close(fd)
		return errors.New("nested mount accepted")
	}
	if e = unix.Unmount(nested, 0); e != nil {
		return e
	}
	fmt.Println("PASS nested mount refused")
	mgr, e := cgroup.TestManager()
	if e != nil {
		return e
	}
	defer func() { ret = errors.Join(ret, mgr.CloseTest()) }()
	rid, _ := hub.RandomID()
	test := func(label string, grants []sandbox.Grant, args []string, hold bool, force bool) error {
		id, _ := hub.RandomID()
		g, e := mgr.Create(id, force)
		if e != nil {
			return e
		}
		complete := false
		defer func() {
			if !complete {
				ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
				_ = g.Kill(ctx)
				cancel()
			}
		}()
		run, e := sandbox.PrepareRun(id, m)
		if e != nil {
			return e
		}
		c := sandbox.Config{RunID: id, RunDir: run, Workspace: workspace, Mapping: m, GroupGuest: g.GuestPath(), Grants: grants, Args: args}
		cfg, e := sandbox.WriteConfig(c)
		if e != nil {
			return e
		}
		exe, e := os.Executable()
		if e != nil {
			return e
		}
		cmd := exec.Command(exe, "_runtime", cfg)
		cmd.Env = []string{"AAG_HOST_VM_TEST=1", "PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
		cmd.Stderr = os.Stderr
		stdout, e := cmd.StdoutPipe()
		if e != nil {
			return e
		}
		if e = g.Launch(cmd, true); e != nil {
			return e
		}
		ready := make(chan struct{})
		done := make(chan error, 1)
		go func() {
			sc := bufio.NewScanner(stdout)
			for sc.Scan() {
				line := sc.Text()
				fmt.Println(line)
				if line == "HOLDING" {
					close(ready)
				}
			}
			_, _ = io.Copy(io.Discard, stdout)
			done <- cmd.Wait()
		}()
		if hold {
			select {
			case <-ready:
			case e = <-done:
				return fmt.Errorf("guest exited before holding FD: %w", e)
			case <-time.After(15 * time.Second):
				return errors.New("hold readiness timeout")
			}
			killctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
			e = g.Kill(killctx)
			cancel()
			if e != nil {
				return e
			}
			select {
			case e = <-done:
				if e == nil {
					return errors.New("revocation unexpectedly returned clean workload exit")
				}
			case <-time.After(5 * time.Second):
				return errors.New("runtime still alive")
			}
		} else {
			select {
			case e = <-done:
				if e != nil {
					return e
				}
			case <-time.After(20 * time.Second):
				return errors.New("runtime test timeout")
			}
		}
		ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
		e = g.Kill(ctx)
		cancel()
		if e != nil {
			return e
		}
		if e = g.Empty(); e != nil {
			return e
		}
		if e = sandbox.Cleanup(c); e != nil {
			return e
		}
		if e = g.Close(); e != nil {
			return e
		}
		complete = true
		fmt.Println("PASS", label)
		return nil
	}
	sh := func(s string) []string { return []string{"/bin/sh", "-ceu", s} }
	proof := fmt.Sprintf(`test "$(id -u)" = 1000
grep -q '^CapEff:[[:space:]]*0000000000000000$' /proc/$$/status
grep -q '^NoNewPrivs:[[:space:]]*1$' /proc/$$/status
grep -q '^Seccomp:[[:space:]]*2$' /proc/$$/status
test ! -e %s
test ! -e /aag/grants/%s/visible
test ! -e /var/run/docker.sock
test "$(wc -l < /proc/net/route)" -eq 1
echo WORKSPACE_ONLY > /workspace/own`, filepath.Join(f, "private"), rid)
	if e = test("actual crun UID/caps/seccomp/private no grants", nil, sh(proof), false, false); e != nil {
		return e
	}
	if runtimeassets.ProbeEmbedded() {
		if e = test("direct OCI initial FD checker", nil, []string{"/bin/fdcheck"}, false, false); e != nil {
			return e
		}
	} else {
		fmt.Println("SKIP direct OCI FD checker: QA-only probe deliberately absent from private beta; prior QA binary has separate FD evidence")
	}
	target := "/aag/grants/" + rid
	ro := []sandbox.Grant{{ResourceID: rid, Path: docs, Mode: hub.ReadOnly}}
	rw := []sandbox.Grant{{ResourceID: rid, Path: docs, Mode: hub.ReadWrite}}
	if e = test("actual RO directory denies write", ro, sh(fmt.Sprintf("test \"$(cat %s/visible)\" = FIXTURE_APPROVED; if echo denied > %s/denied; then exit 5; fi", target, target)), false, false); e != nil {
		return e
	}
	if e = test("actual RW directory scoped write", rw, sh(fmt.Sprintf("echo exact > %s/written; test \"$(cat /workspace/own)\" = WORKSPACE_ONLY", target)), false, false); e != nil {
		return e
	}
	b, e := os.ReadFile(filepath.Join(docs, "written"))
	if e != nil || string(b) != "exact\n" {
		return errors.New("authorized RW did not modify fixture")
	}
	if _, e = os.Stat(filepath.Join(docs, "denied")); !os.IsNotExist(e) {
		return errors.New("RO changed host data")
	}
	// Kill old FD and its child while frozen on the actual older kernel.
	if e = test("actual OCI with open FD + child revoked via freezer/pidfd", ro, sh("exec 3<"+target+"/visible; echo HOLDING; while true; do sleep 1; done"), true, true); e != nil {
		return e
	}
	if e = test("fresh OCI after revoke preserves workspace, no old mount", nil, sh("test ! -e "+target+"/visible; test \"$(cat /workspace/own)\" = WORKSPACE_ONLY"), false, false); e != nil {
		return e
	}
	complete = true
	fmt.Println("ALL HOST KERNEL OCI TESTS PASSED")
	return nil
}
