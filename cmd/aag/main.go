// Command aag is the local enforcement point, not a network proxy.
package main

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"time"

	"golang.org/x/crypto/ssh"
	sshagent "golang.org/x/crypto/ssh/agent"
	"golang.org/x/term"
)

const schema = "aag/1"
const keyType = ssh.KeyAlgoED25519
const diskPath = "/etc/agent-access-gateway/device.json"
const gate = "/usr/local/libexec/aag read-status"

var slug = regexp.MustCompile("^[a-z][a-z0-9-]{0,47}$")

type cfg struct {
	Origin     string `json:"origin"`
	Device     string `json:"device"`
	Credential string `json:"credential"`
}
type client struct {
	origin string
	http   *http.Client
}

func normalized(raw string, fixture bool) (string, error) {
	u, e := url.Parse(raw)
	if e != nil || u.Opaque != "" || u.Host == "" || u.User != nil || u.ForceQuery || u.RawQuery != "" || u.Fragment != "" || (u.EscapedPath() != "" && u.EscapedPath() != "/") || strings.ContainsAny(u.Host, "\r\n\t ") {
		return "", errors.New("expected an HTTPS origin only (no path, credentials, query or fragment)")
	}
	host := strings.ToLower(u.Hostname())
	if u.Scheme != "https" && !(fixture && u.Scheme == "http" && net.ParseIP(host) != nil && net.ParseIP(host).IsLoopback()) {
		return "", errors.New("HTTPS required")
	}
	if host == "" || strings.Contains(host, "%") {
		return "", errors.New("invalid hostname")
	}
	port := u.Port()
	if u.Scheme == "https" && port == "443" || u.Scheme == "http" && port == "80" {
		port = ""
	}
	if port != "" {
		host = net.JoinHostPort(host, port)
	} else if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	return u.Scheme + "://" + host, nil
}
func newClient(origin string) (client, error) {
	o, e := normalized(origin, isFixture)
	if e != nil {
		return client{}, e
	}
	return client{o, &http.Client{Timeout: 6 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}
func (c client) post(path string, data any, token string, result any) (int, error) {
	body, e := json.Marshal(data)
	if e != nil {
		return 0, e
	}
	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	req, e := http.NewRequestWithContext(ctx, http.MethodPost, c.origin+path, bytes.NewReader(body))
	if e != nil {
		return 0, e
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	r, e := c.http.Do(req)
	if e != nil {
		return 0, errors.New("authorization center unreachable or TLS validation failed")
	}
	defer r.Body.Close()
	n := r.StatusCode
	if n != 200 && n != 201 && n != 204 {
		return n, fmt.Errorf("%s: HTTP %d", path, n)
	}
	if n == 204 || result == nil {
		return n, nil
	}
	b, e := io.ReadAll(io.LimitReader(r.Body, 16385))
	if e != nil || len(b) > 16384 {
		return n, errors.New("invalid response size")
	}
	if e = json.Unmarshal(b, result); e != nil {
		return n, errors.New("invalid response JSON")
	}
	return n, nil
}

// The client signs only its own reconstructed, typed intent. The origin is
// part of the signed message, not an origin supplied by the challenge issuer.
func approvedMessage(origin, agent, device, action, id, msg string, exp, now int64) ([]byte, error) {
	if !slug.MatchString(agent) || !slug.MatchString(device) || (action != "login" && action != "root-status") || len(id) < 1 || len(id) > 2048 || strings.ContainsAny(id, "\x00\r\n\t") || exp <= now || exp > now+300 {
		return nil, errors.New("invalid scope, request ID or expired challenge")
	}
	b, e := json.Marshal([]any{schema, origin, id, agent, device, action, exp})
	if e != nil {
		return nil, e
	}
	if msg != string(b) {
		return nil, errors.New("challenge does not match the requested origin/agent/device/action")
	}
	return b, nil
}
func readSmall(path string, max int64) ([]byte, error) {
	f, e := os.Open(path)
	if e != nil {
		return nil, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, max+1))
	if len(b) > int(max) {
		return nil, errors.New("file too large")
	}
	return b, e
}
func makeSignature(identity string, payload []byte) ([]byte, error) {
	b, e := readSmall(identity, 32768)
	if e != nil {
		return nil, e
	}
	if strings.HasSuffix(identity, ".pub") { // Agent-backed encrypted keys: no private key extraction.
		pub, _, opt, rest, e := ssh.ParseAuthorizedKey(b)
		if e != nil || pub.Type() != keyType || len(opt) != 0 || len(bytes.TrimSpace(rest)) != 0 {
			return nil, errors.New("expected one plain Ed25519 public key")
		}
		sock, e := net.DialTimeout("unix", os.Getenv("SSH_AUTH_SOCK"), 2*time.Second)
		if e != nil {
			return nil, errors.New("selected identity not available via SSH_AUTH_SOCK")
		}
		defer sock.Close()
		_ = sock.SetDeadline(time.Now().Add(15 * time.Second))
		s, e := sshagent.NewClient(sock).Sign(pub, payload)
		if e != nil || s.Format != keyType || len(s.Blob) != ed25519.SignatureSize || pub.Verify(payload, s) != nil {
			return nil, errors.New("SSH agent could not sign with the selected key")
		}
		return s.Blob, nil
	}
	st, e := os.Stat(identity)
	if e != nil {
		return nil, e
	}
	if !st.Mode().IsRegular() || runtime.GOOS != "windows" && st.Mode().Perm()&0077 != 0 {
		return nil, errors.New("private key must be an owner-only regular file")
	}
	key, e := ssh.ParseRawPrivateKey(b)
	if e != nil {
		return nil, errors.New("cannot read private key; for encrypted keys use ssh-add and --identity key.pub")
	}
	var k ed25519.PrivateKey
	switch x := key.(type) {
	case *ed25519.PrivateKey:
		k = *x
	case ed25519.PrivateKey:
		k = x
	default:
		return nil, errors.New("only Ed25519 keys are supported")
	}
	return ed25519.Sign(k, payload), nil
}
func request(args []string, out io.Writer) error {
	f := flag.NewFlagSet("request", flag.ContinueOnError)
	o := f.String("origin", "", "HTTPS origin")
	a := f.String("agent", "", "agent ID")
	d := f.String("device", "", "device ID")
	act := f.String("action", "login", "login or root-status")
	k := f.String("identity", "", "dedicated private key or .pub via ssh-agent")
	if e := f.Parse(args); e != nil {
		return e
	}
	if f.NArg() != 0 || !slug.MatchString(*d) || !slug.MatchString(*a) || *k == "" || (*act != "login" && *act != "root-status") {
		return errors.New("invalid request options; use request -h")
	}
	c, e := newClient(*o)
	if e != nil {
		return e
	}
	var ch struct {
		ID, Message string
		Exp         int64
	}
	if _, e = c.post("/api/challenge", map[string]string{"agent": *a, "device": *d, "action": *act}, "", &ch); e != nil {
		return e
	}
	m, e := approvedMessage(c.origin, *a, *d, *act, ch.ID, ch.Message, ch.Exp, time.Now().Unix())
	if e != nil {
		return e
	}
	sig, e := makeSignature(*k, m)
	if e != nil {
		return e
	}
	var r struct{ ID, State string }
	if _, e = c.post("/api/request", map[string]string{"id": ch.ID, "signature": base64.StdEncoding.EncodeToString(sig)}, "", &r); e != nil {
		return e
	}
	if !outputID(r.ID) || (r.State != "pending" && r.State != "allowed") {
		return errors.New("invalid approval response")
	}
	fmt.Fprintf(out, "request %s: %s\n", r.ID, r.State)
	return nil
}
func outputID(s string) bool {
	return len(s) > 0 && len(s) <= 256 && strings.IndexFunc(s, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' || r == '.')
	}) < 0
}
func validCredential(s string) bool {
	b, e := base64.RawURLEncoding.DecodeString(s)
	return e == nil && len(b) == 32 && base64.RawURLEncoding.EncodeToString(b) == s
}
func load() (cfg, client, error) {
	var x cfg
	if e := checkConfigPath(configPath(), false); e != nil {
		return x, client{}, e
	}
	b, e := readSmall(configPath(), 4096)
	if e != nil {
		return x, client{}, e
	}
	if e = json.Unmarshal(b, &x); e != nil || !slug.MatchString(x.Device) || !validCredential(x.Credential) {
		return x, client{}, errors.New("invalid device configuration")
	}
	c, e := newClient(x.Origin)
	return x, c, e
}
func lookup(args []string, out io.Writer) error {
	if len(args) != 3 || args[0] != "agent" || args[1] != keyType {
		return errors.New("unsupported login identity")
	}
	wire, e := base64.StdEncoding.DecodeString(args[2])
	if e != nil || len(wire) != 51 || base64.StdEncoding.EncodeToString(wire) != args[2] {
		return errors.New("invalid public key")
	}
	p, e := ssh.ParsePublicKey(wire)
	if e != nil || p.Type() != keyType || !bytes.Equal(p.Marshal(), wire) {
		return errors.New("invalid public key")
	}
	x, c, e := load()
	if e != nil {
		return e
	}
	var ans struct{ Allowed bool }
	n, e := c.post("/api/lookup", map[string]string{"device": x.Device, "key": args[2]}, x.Credential, &ans)
	if e != nil {
		return e
	}
	if n != 200 || !ans.Allowed {
		return errors.New("not approved")
	}
	fmt.Fprintf(out, "restrict,command=\"%s\" %s %s\n", gate, keyType, args[2])
	return nil
}
func readStatus(args []string, out io.Writer) error {
	// No shell, pipes, filenames, forwarding, dynamic subcommands or long sessions.
	s := os.Getenv("SSH_ORIGINAL_COMMAND")
	if len(args) != 0 || (s != "" && s != "status") {
		return errors.New("only 'status' is supported")
	}
	fmt.Fprintln(out, "agent-access-gateway: approved read-only status")
	fmt.Fprintf(out, "platform: %s/%s\n", runtime.GOOS, runtime.GOARCH)
	return nil
}
func executeOne(args []string, out io.Writer) error {
	if runtime.GOOS != "linux" || os.Geteuid() != 0 {
		return errors.New("execute-one requires a local Linux administrator")
	}
	if len(args) != 0 {
		return errors.New("execute-one accepts no command or arguments")
	}
	x, c, e := load()
	if e != nil {
		return e
	}
	var r struct{ ID string }
	n, e := c.post("/api/consume", map[string]string{"device": x.Device, "action": "root-status"}, x.Credential, &r)
	if e != nil {
		return e
	}
	if n == 204 {
		fmt.Fprintln(out, "no approved action")
		return nil
	}
	if n != 200 || !outputID(r.ID) {
		return errors.New("invalid grant ID")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "/usr/bin/id", "-u")
	cmd.Env = []string{"LANG=C"}
	cmd.Dir = "/"
	b, e := cmd.Output()
	ok := e == nil && string(b) == "0\n"
	var ack struct{ Ok bool }
	n, e = c.post("/api/result", map[string]any{"device": x.Device, "id": r.ID, "success": ok}, x.Credential, &ack)
	if e != nil {
		return errors.New("action consumed; result report failed (do not re-execute)")
	}
	if n != 200 || !ack.Ok {
		return errors.New("unexpected result response; action has already been consumed")
	}
	if !ok {
		return errors.New("fixed status check failed")
	}
	fmt.Fprintln(out, "approved root-status check completed")
	return nil
}
func enroll(args []string, in io.Reader, out io.Writer) error {
	if runtime.GOOS != "linux" || (!isFixture && os.Geteuid() != 0) {
		return errors.New("device enrollment is local Linux administration")
	}
	f := flag.NewFlagSet("enroll", flag.ContinueOnError)
	o := f.String("origin", "", "HTTPS origin")
	d := f.String("device", "", "device name")
	if e := f.Parse(args); e != nil {
		return e
	}
	if f.NArg() != 0 || !slug.MatchString(*d) {
		return errors.New("invalid enrollment options")
	}
	c, e := newClient(*o)
	if e != nil {
		return e
	}
	var data []byte
	if f, ok := in.(*os.File); ok && term.IsTerminal(int(f.Fd())) {
		fmt.Fprint(os.Stderr, "Enrollment code (hidden): ")
		data, e = term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(os.Stderr)
	} else {
		data, e = io.ReadAll(io.LimitReader(in, 1025))
	}
	if e != nil || len(data) > 1024 {
		return errors.New("invalid enrollment input")
	}
	token := strings.TrimSpace(string(data))
	if token == "" || strings.ContainsAny(token, "\r\n\x00 ") {
		return errors.New("provide one enrollment code on stdin")
	}
	return legacyEnrollmentLock(func() error {
		if e = checkConfigPath(configPath(), true); e != nil {
			return e
		}
		_, e = os.Lstat(configPath())
		if errors.Is(e, os.ErrNotExist) {
			raw := make([]byte, 32)
			if _, e = rand.Read(raw); e != nil {
				return e
			}
			candidate := cfg{c.origin, *d, base64.RawURLEncoding.EncodeToString(raw)}
			if e = writeConfig(configPath(), candidate); e != nil && !errors.Is(e, os.ErrExist) {
				return e
			}
		} else if e != nil {
			return e
		}
		x, _, e := load()
		if e != nil {
			return e
		}
		if x.Device != *d || x.Origin != c.origin {
			return errors.New("existing credential is bound to another device/origin; refusing overwrite")
		}
		var ack struct{ Ok bool }
		n, e := c.post("/api/enroll", map[string]string{"device": *d, "token": token, "credential": x.Credential}, "", &ack)
		if e != nil {
			return e
		}
		if (n != 200 && n != 201) || !ack.Ok {
			return errors.New("enrollment rejected")
		}
		fmt.Fprintln(out, "device enrolled")
		return nil
	})
}
func run(args []string, in io.Reader, out io.Writer) error {
	if len(args) == 0 {
		return errors.New("usage: aag request|install|register|enroll|lookup|read-status|execute-one|version")
	}
	switch args[0] {
	case "install":
		return installCLI(args[1:], out)
	case "request":
		return request(args[1:], out)
	case "lookup":
		return lookup(args[1:], out)
	case "register":
		return register(args[1:], in, out)
	case "enroll":
		return enroll(args[1:], in, out)
	case "execute-one":
		return executeOne(args[1:], out)
	case "read-status":
		return readStatus(args[1:], out)
	case "version":
		fmt.Fprintln(out, "aag 0.2.0")
		return nil
	}
	return errors.New("unknown command")
}
func main() {
	if e := run(os.Args[1:], os.Stdin, os.Stdout); e != nil {
		fmt.Fprintln(os.Stderr, "aag:", e)
		os.Exit(1)
	}
}
