//go:build linux

package main

import (
	"encoding/json"
	"errors"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
)

func lookupGID() (int, error) {
	g, e := user.LookupGroup("aag-lookup")
	if e != nil {
		return 0, errors.New("missing dedicated aag-lookup group; run the reviewed installation plan first")
	}
	return strconv.Atoi(g.Gid)
}
func checkConfigPath(path string, missing bool) error {
	if isFixture {
		if !filepath.IsAbs(path) {
			return errors.New("expected absolute fixture path")
		}
		return nil
	}
	if path != diskPath {
		return errors.New("unexpected configuration path")
	}
	gid, e := lookupGID()
	if e != nil {
		return e
	}
	for _, dir := range []string{"/etc", filepath.Dir(path)} {
		st, e := os.Lstat(dir)
		if e != nil {
			return e
		}
		sys, ok := st.Sys().(*syscall.Stat_t)
		if !ok || !st.IsDir() || sys.Uid != 0 || st.Mode().Perm()&0022 != 0 {
			return errors.New("unsafe configuration directory ownership or permissions")
		}
		if dir != "/etc" && (int(sys.Gid) != gid || st.Mode().Perm()&0007 != 0) {
			return errors.New("expected root:aag-lookup private directory")
		}
	}
	st, e := os.Lstat(path)
	if errors.Is(e, os.ErrNotExist) && missing {
		return nil
	}
	if e != nil {
		return e
	}
	sys, ok := st.Sys().(*syscall.Stat_t)
	if !ok || !st.Mode().IsRegular() || sys.Uid != 0 || int(sys.Gid) != gid || st.Mode().Perm() != 0640 || sys.Nlink != 1 {
		return errors.New("device config must be a root:aag-lookup 0640 regular file")
	}
	return nil
}

// Persist credential BEFORE contacting the server. A crash or network failure
// is safely retried with the same credential. Do not replace existing files.
func writeConfig(path string, x cfg) error {
	dir := filepath.Dir(path)
	f, e := os.CreateTemp(dir, ".aag-credential-")
	if e != nil {
		return e
	}
	temp := f.Name()
	defer os.Remove(temp)
	defer f.Close()
	if e = json.NewEncoder(f).Encode(x); e != nil {
		return e
	}
	if !isFixture {
		gid, e := lookupGID()
		if e != nil {
			return e
		}
		if e = f.Chown(0, gid); e != nil {
			return e
		}
		if e = f.Chmod(0640); e != nil {
			return e
		}
	}
	if e = f.Sync(); e != nil {
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	// renameat2 NOREPLACE avoids both overwrites and leaving an extra hard link.
	if e = renameExclusive(temp, path); e != nil {
		return e
	}
	d, e := os.Open(dir)
	if e != nil {
		return e
	}
	defer d.Close()
	return d.Sync()
}
