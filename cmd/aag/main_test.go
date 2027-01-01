package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

func TestScopeBinding(t *testing.T) {
	now := time.Now().Unix()
	origin := "https://approval.example"
	a, d, act, id := "dot", "test-vps", "login", "challenge-1"
	exp := now + 90
	m, _ := json.Marshal([]any{schema, origin, id, a, d, act, exp})
	if _, e := approvedMessage(origin, a, d, act, id, string(m), exp, now); e != nil {
		t.Fatal(e)
	}
	for _, f := range []struct {
		o, a, d, k, id string
		exp            int64
	}{{"https://other.example", a, d, act, id, exp}, {origin, "muse", d, act, id, exp}, {origin, a, "other", act, id, exp}, {origin, a, d, "root-status", id, exp}, {origin, a, d, act, "diff", exp}, {origin, a, d, act, id, now}, {origin, a, d, act, id, now + 3600}} {
		if _, e := approvedMessage(f.o, f.a, f.d, f.k, f.id, string(m), f.exp, now); e == nil {
			t.Fatal("unexpected accepted scope")
		}
	}
}
func TestOrigins(t *testing.T) {
	for _, s := range []string{"http://approval.example", "https://name@approval.example", "https://ok.example/x", "https://ok.example/?a=b", "https://ok.example/#x", "ftp://ok.example", "http://127.0.0.1"} {
		if _, e := normalized(s, false); e == nil {
			t.Errorf("accepted %q", s)
		}
	}
	for _, s := range []string{"http://example.org", "http://127.0.0.1.example.org", "http://localhost"} {
		if _, e := normalized(s, true); e == nil {
			t.Errorf("fixture accepted %q", s)
		}
	}
	for s, w := range map[string]string{"https://EXAMPLE.org:443/": "https://example.org", "https://[::1]:443": "https://[::1]", "https://[::1]:8443": "https://[::1]:8443"} {
		v, e := normalized(s, false)
		if e != nil || v != w {
			t.Fatalf("canonical origin: %s, %s %v", s, v, e)
		}
	}
}
func TestNoRedirectOrOversize(t *testing.T) {
	var leaked bool
	dest := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { leaked = true }))
	defer dest.Close()
	src := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/large" {
			io.WriteString(w, strings.Repeat("x", 16400))
			return
		}
		http.Redirect(w, r, dest.URL, http.StatusTemporaryRedirect)
	}))
	defer src.Close()
	c, _ := newClient("https://example.test")
	c.origin = src.URL
	var r struct{}
	for _, p := range []string{"/red", "/large"} {
		if _, e := c.post(p, struct{}{}, "not-a-secret", &r); e == nil {
			t.Fatal("unexpected success")
		}
	}
	if leaked {
		t.Fatal("redirect followed")
	}
}
func keyFixture(t *testing.T) (string, ed25519.PublicKey) {
	t.Helper()
	pub, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	p, e := ssh.MarshalPrivateKey(priv, "ephemeral-test")
	if e != nil {
		t.Fatal(e)
	}
	name := filepath.Join(t.TempDir(), "key")
	if e = os.WriteFile(name, pem.EncodeToMemory(p), 0600); e != nil {
		t.Fatal(e)
	}
	return name, pub
}
func TestOpenSSHKeySignInterop(t *testing.T) {
	name, pub := keyFixture(t)
	m := []byte("test-message")
	s, e := makeSignature(name, m)
	if e != nil || !ed25519.Verify(pub, m, s) {
		t.Fatal("signature/public identity mismatch", e)
	}
}
func TestOnlyFixedReadStatus(t *testing.T) {
	for _, cmd := range []string{"sh", "sudo -i", "echo x", "", "status"} {
		t.Setenv("SSH_ORIGINAL_COMMAND", cmd)
		var out bytes.Buffer
		e := readStatus(nil, &out)
		if cmd != "" && cmd != "status" {
			if e == nil || out.Len() != 0 {
				t.Fatalf("unsafe command accepted: %q", cmd)
			}
		} else if e != nil || !strings.Contains(out.String(), "read-only") {
			t.Errorf("status failed %q", cmd)
		}
	}
}
func TestLookupRejectsMalformedBeforeNetwork(t *testing.T) {
	for _, a := range [][]string{{}, {"other", keyType, "junk"}, {"agent", "ssh-rsa", "junk"}, {"agent", keyType, "junk"}, {"agent", keyType, strings.Repeat("A", 68) + "\ninject"}} {
		var out bytes.Buffer
		if e := lookup(a, &out); e == nil || out.Len() != 0 {
			t.Fatal("malformed lookup emitted authorization")
		}
	}
}
func TestRejectRootArgs(t *testing.T) {
	if e := executeOne([]string{"--", "/bin/sh"}, io.Discard); e == nil {
		t.Fatal("arbitrary args accepted")
	}
}
