//go:build aagfixture && linux

package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// These tests call the CLI command entry points, not real system configuration.
func TestFixtureCLI(t *testing.T) {
	ident, pub := keyFixture(t)
	k, e := ssh.NewPublicKey(pub)
	if e != nil {
		t.Fatal(e)
	}
	wire := base64.StdEncoding.EncodeToString(k.Marshal())
	var origin, credential, intent string
	allow := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		var data map[string]any
		if e := json.NewDecoder(r.Body).Decode(&data); e != nil {
			t.Error(e)
			w.WriteHeader(400)
			return
		}
		switch r.URL.Path {
		case "/api/enroll":
			v, _ := data["credential"].(string)
			if data["device"] != "test-vps" || data["token"] != "one-time-demo" || !validCredential(v) || (credential != "" && credential != v) {
				w.WriteHeader(403)
				return
			}
			credential = v
			fmt.Fprint(w, `{"ok":true}`)
		case "/api/challenge":
			exp := time.Now().Unix() + 90
			s, _ := json.Marshal([]any{schema, origin, "ch-1", data["agent"], data["device"], data["action"], exp})
			intent = string(s)
			json.NewEncoder(w).Encode(map[string]any{"id": "ch-1", "exp": exp, "message": intent})
		case "/api/request":
			sig, _ := base64.StdEncoding.DecodeString(data["signature"].(string))
			if data["id"] != "ch-1" || !ed25519.Verify(pub, []byte(intent), sig) {
				w.WriteHeader(403)
				return
			}
			fmt.Fprint(w, `{"id":"grant-1","state":"pending"}`)
		case "/api/lookup":
			if r.Header.Get("Authorization") != "Bearer "+credential || data["key"] != wire {
				w.WriteHeader(403)
				return
			}
			json.NewEncoder(w).Encode(map[string]bool{"allowed": allow})
		default:
			w.WriteHeader(404)
		}
	}))
	defer server.Close()
	origin = server.URL
	t.Setenv("AAG_FIXTURE_CONFIG", filepath.Join(t.TempDir(), "device.json"))
	var out bytes.Buffer
	for i := 0; i < 2; i++ {
		if e = run([]string{"enroll", "--origin", origin, "--device", "test-vps"}, strings.NewReader("one-time-demo\n"), &out); e != nil {
			t.Fatal(e)
		}
	}
	if credential == "" || strings.Contains(out.String(), credential) {
		t.Fatal("missing or disclosed device credential")
	}
	if st, e := os.Stat(configPath()); e != nil || st.Mode().Perm()&0007 != 0 {
		t.Fatal("unsafe fixture file")
	}
	out.Reset()
	args := []string{"lookup", "agent", keyType, wire}
	if e := run(args, nil, &out); e == nil || out.Len() != 0 {
		t.Fatal("unapproved key accepted")
	}
	if e := run([]string{"request", "--origin", origin, "--agent", "dot", "--device", "test-vps", "--identity", ident}, nil, &out); e != nil {
		t.Fatal(e)
	}
	if !strings.Contains(out.String(), "pending") {
		t.Fatal("no pending grant")
	}
	allow = true
	out.Reset()
	if e = run(args, nil, &out); e != nil || out.String() != "restrict,command=\""+gate+"\" "+keyType+" "+wire+"\n" {
		t.Fatal("unexpected authorized key", out.String(), e)
	}
	allow = false
	out.Reset()
	if e = run(args, nil, &out); e == nil || out.Len() != 0 {
		t.Fatal("revoked key accepted")
	}
	server.Close()
	out.Reset()
	if e = run(args, nil, &out); e == nil || out.Len() != 0 {
		t.Fatal("disconnected center allowed")
	}
}
