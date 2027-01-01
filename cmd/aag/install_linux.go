//go:build linux

package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"syscall"

	embedded "example.org/agent-access-gateway/install"
)

func installerBash(args []string, input io.Reader, out io.Writer) error {
	c := exec.Command("/bin/bash", args...)
	c.Dir = "/"
	c.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "HOME=/", "LC_ALL=C", "LANG=C"}
	c.Stdin = input
	c.Stdout = out
	c.Stderr = os.Stderr
	return c.Run()
}
func installCLI(args []string, out io.Writer) error {
	f := flag.NewFlagSet("install", flag.ContinueOnError)
	apply := f.Bool("apply", false, "apply on a local Linux test host (default: plan only)")
	hash := f.String("sha256", "", "trusted lowercase release SHA-256 of the running binary")
	admin := f.String("admin", "", "name of your independent SSH recovery account")
	if e := f.Parse(args); e != nil {
		return e
	}
	if f.NArg() != 0 {
		return errors.New("unexpected positional argument")
	}
	script, e := embedded.Assets.ReadFile("linux.sh")
	if e != nil {
		return e
	}
	if !*apply {
		if *hash != "" || *admin != "" {
			return errors.New("--sha256 and --admin are only for --apply; run aag install to see the plan")
		}
		return installerBash([]string{"-s", "--", "plan"}, bytes.NewReader(script), out)
	}
	if isFixture {
		return errors.New("test fixture executable may never install device integration")
	}
	if os.Geteuid() != 0 {
		return errors.New("--apply requires a local Linux administrator (no automatic elevation)")
	}
	if !regexp.MustCompile("^[0-9a-f]{64}$").MatchString(*hash) || !regexp.MustCompile("^[A-Za-z_][A-Za-z_0-9-]{0,31}$").MatchString(*admin) || *admin == "agent" || *admin == "aag-lookup" {
		return errors.New("--apply requires --sha256 <trusted-sha256> --admin <independent-account>")
	}
	// Stage under a fixed, root-owned non-writable parent rather than TMPDIR or cwd.
	s, e := os.Lstat("/run")
	if e != nil {
		return e
	}
	sys, ok := s.Sys().(*syscall.Stat_t)
	if !ok || !s.IsDir() || sys.Uid != 0 || s.Mode().Perm()&0022 != 0 {
		return errors.New("unsafe /run; refusing installation")
	}
	dir, e := os.MkdirTemp("/run", ".aag-install-")
	if e != nil {
		return e
	}
	defer os.RemoveAll(dir)
	bin := filepath.Join(dir, "aag")
	self, e := os.Open("/proc/self/exe")
	if e != nil {
		return errors.New("Linux procfs required to identify the running binary")
	}
	defer self.Close()
	// A verified private copy also prevents swapping the original download between checksum and install.
	candidate, e := os.OpenFile(bin, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	h := sha256.New()
	_, copyErr := io.Copy(io.MultiWriter(candidate, h), self)
	closeErr := candidate.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if hex.EncodeToString(h.Sum(nil)) != *hash {
		return errors.New("trusted SHA-256 does not match this executable; no host configuration was changed")
	}
	cfg, e := embedded.Assets.ReadFile("agent-match.conf")
	if e != nil {
		return e
	}
	scriptPath := filepath.Join(dir, "linux.sh")
	if e = os.WriteFile(scriptPath, script, 0600); e != nil {
		return e
	}
	if e = os.WriteFile(filepath.Join(dir, "agent-match.conf"), cfg, 0600); e != nil {
		return e
	}
	fmt.Fprintln(out, "Validated release digest; invoking the bundled local installer.")
	return installerBash([]string{scriptPath, "install", "--binary", bin, "--sha256", *hash, "--admin", *admin}, nil, out)
}
