//go:build linux && amd64

package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"example.org/aag-host/internal/daemon"
	"example.org/aag-host/internal/hostcfg"
	"example.org/aag-host/internal/hub"
	"example.org/aag-host/internal/install"
	"example.org/aag-host/internal/sandbox"
	"example.org/aag-host/internal/wire"
	"example.org/aag-host/runtimeassets"
	"golang.org/x/sys/unix"
)

func main() {
	if filepath.Base(os.Args[0]) == "aag-shell" {
		code, e := guardedShell(os.Args[1:])
		if e != nil {
			fmt.Fprintln(os.Stderr, "AAG:", e)
		}
		os.Exit(code)
	}
	if e := entry(os.Args[1:]); e != nil {
		fmt.Fprintln(os.Stderr, "aag:", e)
		os.Exit(1)
	}
}
func flags(name string, args []string, setup func(*flag.FlagSet)) (*flag.FlagSet, error) {
	f := flag.NewFlagSet(name, flag.ContinueOnError)
	setup(f)
	e := f.Parse(args)
	if e == nil && f.NArg() != 0 {
		e = errors.New("unexpected arguments")
	}
	return f, e
}
func entry(a []string) error {
	if len(a) == 0 {
		return errors.New("commands: doctor, install --dry-run|--apply, pair, status, service, sessions, logs, config, uninstall --dry-run|--apply, version")
	}
	switch a[0] {
	case "version":
		fmt.Println("aag 2.0.0-host-candidate")
		return nil
	case "doctor":
		if len(a) != 1 {
			return errors.New("doctor takes no arguments")
		}
		return doctor()
	case "install":
		var dry, apply bool
		var start, count uint
		_, e := flags("install", a[1:], func(f *flag.FlagSet) {
			f.BoolVar(&dry, "dry-run", false, "show exact install plan")
			f.BoolVar(&apply, "apply", false, "perform host installation")
			f.UintVar(&start, "uid-start", hostcfg.DefaultUIDStart, "reserved subordinate UID/GID range start")
			f.UintVar(&count, "uid-count", hostcfg.DefaultUIDCount, "reserved UID/GID count")
		})
		if e != nil {
			return e
		}
		if dry && apply || start > 4294967294 || count > 65536 {
			return errors.New("invalid install options")
		}
		if !apply {
			fmt.Println(install.Plan())
			return nil
		}
		if e = install.Install(uint32(start), uint32(count)); e != nil {
			return e
		}
		fmt.Println("AAG Host installed. Pair with your HTTPS Hub, then approve this device.")
		return nil
	case "uninstall":
		var dry, apply, purge bool
		_, e := flags("uninstall", a[1:], func(f *flag.FlagSet) {
			f.BoolVar(&dry, "dry-run", false, "show exact ownership plan")
			f.BoolVar(&apply, "apply", false, "perform uninstall")
			f.BoolVar(&purge, "purge-data", false, "explicitly delete AAG-owned workspace/configuration data")
		})
		if e != nil {
			return e
		}
		if dry && apply {
			return errors.New("choose dry-run or apply")
		}
		plan, e := install.UninstallPlan(purge)
		if e != nil {
			return e
		}
		fmt.Println(plan)
		if !apply {
			return nil
		}
		return install.Uninstall(purge)
	case "pair":
		return pair(a[1:])
	case "daemon":
		if len(a) != 1 {
			return errors.New("daemon has no user-controlled parameters; systemd service only")
		}
		return daemon.Serve()
	case "_runtime":
		if len(a) != 2 {
			return errors.New("internal runtime config required")
		}
		return sandbox.Helper(a[1])
	case "lookup":
		if len(a) != 4 || os.Geteuid() != 0 {
			return errors.New("root SSH key lookup only")
		}
		r, e := admin(wire.AdminRequest{Kind: "lookup", User: a[1], Type: a[2], Key: a[3]})
		if e != nil {
			return e
		}
		fmt.Println(r)
		return nil
	case "status", "sessions":
		if len(a) != 1 {
			return errors.New("unexpected arguments")
		}
		r, e := admin(wire.AdminRequest{Kind: a[0]})
		if e != nil {
			return e
		}
		fmt.Println(r)
		return nil
	case "service":
		if e := hostcfg.Root(); e != nil {
			return e
		}
		if len(a) != 2 {
			return errors.New("service start|stop|restart|status")
		}
		switch a[1] {
		case "start", "stop", "restart", "status":
			return fixedCommand("systemctl", a[1], hostcfg.UnitName, "--no-pager")
		default:
			return errors.New("unsupported service action")
		}
	case "logs":
		if e := hostcfg.Root(); e != nil {
			return e
		}
		var n int
		_, e := flags("logs", a[1:], func(f *flag.FlagSet) { f.IntVar(&n, "lines", 50, "max 200") })
		if e != nil {
			return e
		}
		if n < 1 || n > 200 {
			return errors.New("invalid log count")
		}
		return fixedCommand("journalctl", "-u", hostcfg.UnitName, "-n", strconv.Itoa(n), "--no-pager")
	case "config":
		return config(a[1:])
	case "_selftest_private":
		return privateSelftest()
	case "selftest-kernel":
		if len(a) != 1 {
			return errors.New("unexpected selftest arguments")
		}
		return selftestKernel()
	default:
		return errors.New("unsupported host command")
	}
}
func fixedCommand(name string, args ...string) error {
	var p string
	for _, d := range []string{"/usr/sbin", "/usr/bin", "/sbin", "/bin"} {
		q := filepath.Join(d, name)
		if st, e := os.Stat(q); e == nil && st.Mode().IsRegular() && st.Mode().Perm()&0111 != 0 {
			p = q
			break
		}
	}
	if p == "" {
		return fmt.Errorf("missing system tool: %s", name)
	}
	c := exec.Command(p, args...)
	c.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LANG=C"}
	c.Stdout = os.Stdout
	c.Stderr = os.Stderr
	return c.Run()
}
func admin(req wire.AdminRequest) (string, error) {
	if e := hostcfg.Root(); e != nil {
		return "", e
	}
	c, e := net.DialTimeout("unix", hostcfg.RootSocket, 2*time.Second)
	if e != nil {
		return "", fmt.Errorf("local host daemon unavailable: %w", e)
	}
	defer c.Close()
	_ = c.SetDeadline(time.Now().Add(12 * time.Second))
	if e = wire.WriteJSON(c, req); e != nil {
		return "", e
	}
	var r wire.Reply
	if e = wire.ReadJSON(c, &r, 32768); e != nil {
		return "", e
	}
	if !r.OK {
		return "", errors.New(r.Text)
	}
	return r.Text, nil
}
func pair(a []string) error {
	if e := hostcfg.Root(); e != nil {
		return e
	}
	if _, e := install.LoadManifest(); e != nil {
		return fmt.Errorf("install before pairing: %w", e)
	}
	if _, e := os.Lstat(hostcfg.DeviceFile); e == nil || !os.IsNotExist(e) {
		return errors.New("device identity already present; refuse silent replacement")
	}
	var origin, name, caPath, pinText string
	_, e := flags("pair", a, func(f *flag.FlagSet) {
		f.StringVar(&origin, "hub", "", "HTTPS origin")
		f.StringVar(&name, "name", "", "device display name")
		f.StringVar(&caPath, "ca", "", "optional explicit CA PEM (e.g. local test)")
		f.StringVar(&pinText, "hub-key-pin", "", "optional owner-provided raw Ed25519 public key, base64")
	})
	if e != nil {
		return e
	}
	if origin == "" || name == "" {
		return errors.New("pair requires --hub HTTPS_ORIGIN --name DISPLAY; matching code on stdin, not argv")
	}
	var ca, pin []byte
	if caPath != "" {
		f, e := os.Open(caPath)
		if e != nil {
			return e
		}
		ca, e = io.ReadAll(io.LimitReader(f, (1<<20)+1))
		f.Close()
		if e != nil || len(ca) > 1<<20 {
			return errors.New("invalid explicit CA file")
		}
	}
	if pinText != "" {
		pin, e = base64.StdEncoding.DecodeString(pinText)
		if e != nil || len(pin) != 32 || base64.StdEncoding.EncodeToString(pin) != pinText {
			return errors.New("invalid Hub key pin")
		}
	}
	fmt.Fprintln(os.Stderr, "Enter pairing code on stdin (will not be logged):")
	line, e := bufio.NewReader(io.LimitReader(os.Stdin, 1024)).ReadString('\n')
	if e != nil && e != io.EOF {
		return e
	}
	code := strings.TrimSpace(line)
	httpc, e := hostcfg.HTTP(ca)
	if e != nil {
		return e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	id, e := hub.Pair(ctx, httpc, origin, name, code, pin)
	if e != nil {
		return e
	}
	if e = hostcfg.AtomicJSON(hostcfg.DeviceFile, hostcfg.Device{Identity: id, CA: ca}, false); e != nil {
		return e
	}
	fmt.Println("Device pending:", id.DeviceID)
	fmt.Println("Approve the matching device in your Hub. Pinned Hub public key:", base64.StdEncoding.EncodeToString(id.HubPublicKey))
	return nil
}
func config(a []string) error {
	if e := hostcfg.Root(); e != nil {
		return e
	}
	if len(a) == 0 {
		return errors.New("config allow-directory|allow-action|show")
	}
	c, e := hostcfg.Load()
	if e != nil {
		return e
	}
	switch a[0] {
	case "show":
		b, _ := json.MarshalIndent(c, "", "  ")
		fmt.Println(string(b))
		return nil
	case "allow-directory":
		var id, p, mode string
		_, e = flags("allow-directory", a[1:], func(f *flag.FlagSet) {
			f.StringVar(&id, "id", "", "Hub resource ID")
			f.StringVar(&p, "path", "", "exact canonical host directory")
			f.StringVar(&mode, "mode", "ro", "maximum permitted ro|rw")
		})
		if e != nil {
			return e
		}
		if !hub.ValidID(id) || !hub.ValidPath(p) || (mode != "ro" && mode != "rw") {
			return errors.New("invalid exact allowlist entry")
		}
		fd, e := sandbox.OpenSource(p)
		if e != nil {
			return e
		}
		_ = unix.Close(fd)
		if c.Directories == nil {
			c.Directories = map[string]sandbox.AllowedDirectory{}
		}
		if old, ok := c.Directories[id]; ok && old.Path != p {
			return errors.New("resource path immutable; create new Hub resource")
		}
		c.Directories[id] = sandbox.AllowedDirectory{Path: p, MaxMode: hub.Mode(mode)}
	case "allow-action":
		var id, action string
		_, e = flags("allow-action", a[1:], func(f *flag.FlagSet) {
			f.StringVar(&id, "id", "", "Hub resource ID")
			f.StringVar(&action, "action", "", "typed action: fixture-stat only")
		})
		if e != nil {
			return e
		}
		if !hub.ValidID(id) || action != "fixture-stat" {
			return errors.New("only fixed fixture-stat is implemented")
		}
		if c.Actions == nil {
			c.Actions = map[string]string{}
		}
		c.Actions[id] = action
	default:
		return errors.New("unsupported root config operation")
	}
	if e = c.Validate(); e != nil {
		return e
	}
	if e = hostcfg.AtomicJSON(hostcfg.ConfigFile, c, true); e != nil {
		return e
	}
	fmt.Println("Local allowlist saved. Restart AAG service to apply; active workloads will terminate. No source ownership changed.")
	return nil
}
func guardedShell(args []string) (int, error) {
	uid, gid, e := hostcfg.IDs()
	if e != nil || os.Geteuid() != uid || os.Getegid() != gid {
		return 1, errors.New("guarded shell is only for the dedicated low-privilege account")
	}
	if len(args) != 2 || args[0] != "-c" || !strings.HasPrefix(args[1], "aag-session ") {
		return 1, errors.New("direct host shell forbidden")
	}
	token := strings.TrimPrefix(args[1], "aag-session ")
	if !hub.ValidID(token) {
		return 1, errors.New("invalid forced-command nonce")
	}
	c, e := net.DialTimeout("unix", hostcfg.EntrySocket, 2*time.Second)
	if e != nil {
		return 1, e
	}
	defer c.Close()
	w := &wire.Writer{W: c}
	if e = w.JSON('Q', wire.EntryRequest{Token: token, Command: os.Getenv("SSH_ORIGINAL_COMMAND")}); e != nil {
		return 1, e
	}
	go func() {
		b := make([]byte, 4096)
		for {
			n, e := os.Stdin.Read(b)
			if n > 0 {
				if w.Send('I', b[:n]) != nil {
					return
				}
			}
			if e != nil {
				_ = w.Send('E', nil)
				return
			}
		}
	}()
	for {
		f, e := wire.ReadFrame(c)
		if e != nil {
			return 1, e
		}
		switch f.Kind {
		case 'O':
			_, e = os.Stdout.Write(f.Data)
			if e != nil {
				return 1, e
			}
		case 'R':
			_, e = os.Stderr.Write(f.Data)
			if e != nil {
				return 1, e
			}
		case 'X':
			var n int
			if json.Unmarshal(f.Data, &n) != nil || n < 0 || n > 255 {
				return 1, errors.New("invalid workload status")
			}
			return n, nil
		default:
			return 1, errors.New("invalid daemon stream")
		}
	}
}
func doctor() error {
	b, e := os.ReadFile("/proc/sys/kernel/osrelease")
	if e != nil {
		return e
	}
	fmt.Printf("kernel: %s", b)
	_, r := runtimeassets.Crun()
	_, bb := runtimeassets.Busybox()
	_, guest := runtimeassets.Guest()
	fmt.Printf("embedded verified crun 1.32: %v; BusyBox: %v; guest client: %v\n", r == nil, bb == nil, guest == nil)
	fmt.Printf("QA-only static C FD probe embedded: %t\n", runtimeassets.ProbeEmbedded())
	var fs unix.Statfs_t
	e = unix.Statfs("/sys/fs/cgroup", &fs)
	fmt.Printf("cgroup v2: %t\n", e == nil && fs.Type == unix.CGROUP2_SUPER_MAGIC)
	fd, e := unix.PidfdOpen(os.Getpid(), 0)
	fmt.Printf("pidfd_open: %t\n", e == nil)
	if e == nil {
		defer unix.Close(fd)
	}
	f, e := sandbox.OpenSource("/tmp")
	fmt.Printf("safe openat2 for /tmp (nested mounts may deny): %t\n", e == nil)
	if e == nil {
		_ = unix.Close(f)
	}
	if b, e := os.ReadFile("/proc/1/comm"); e == nil {
		fmt.Printf("init: %s", b)
	}
	if _, e := exec.LookPath("sshd"); e == nil {
		fmt.Println("OpenSSH server available")
	}
	fmt.Println("Actual delegated cgroup freeze/kill, UID namespace, mount + SSH tests required before production use. No changes made.")
	return nil
}
