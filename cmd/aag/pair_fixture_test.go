//go:build linux && aagfixture

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type pairFixture struct {
	mu                                             sync.Mutex
	origin, proof, device, state, code, credential string
	submits, polls                                 int
	rejectNetwork                                  bool
	malicious                                      bool
}

func (p *pairFixture) handler(w http.ResponseWriter, r *http.Request) {
	p.mu.Lock()
	defer p.mu.Unlock()
	var b map[string]string
	if e := json.NewDecoder(r.Body).Decode(&b); e != nil {
		w.WriteHeader(400)
		return
	}
	switch r.URL.Path {
	case "/api/pair/request":
		p.submits++
		if p.rejectNetwork {
			w.WriteHeader(503)
			return
		}
		if !validCredential(b["proof"]) || b["code"] != p.code || b["os"] != "linux" || b["arch"] == "" {
			w.WriteHeader(403)
			return
		}
		if p.proof != "" && (p.proof != b["proof"] || p.device != b["device"]) {
			w.WriteHeader(409)
			return
		}
		if p.proof == "" && !proofFreshForSubmission(b["proof"], time.Now().Unix()) {
			w.WriteHeader(403)
			return
		}
		p.proof = b["proof"]
		p.device = b["device"]
		if p.state == "" {
			p.state = "pending"
		}
	case "/api/pair/poll":
		p.polls++
		if _, ok := b["code"]; ok {
			w.WriteHeader(400)
			return
		}
		if p.proof == "" {
			w.WriteHeader(404)
			return
		}
		if b["proof"] != p.proof || b["id"] != pairID(p.origin, p.proof) {
			w.WriteHeader(403)
			return
		}
		if p.state == "approved" {
			p.state = "registered"
		}
	default:
		w.WriteHeader(404)
		return
	}
	result := pairResponse{ID: pairID(p.origin, p.proof), Device: p.device, State: p.state, Expires: time.Now().Unix() + 600}
	if r.URL.Path == "/api/pair/poll" && result.State == "registered" {
		result.Credential = p.credential
	}
	if p.malicious {
		result.ID = strings.Repeat("f", 64)
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(result)
}
func setupPairFixture(t *testing.T) (*pairFixture, *httptest.Server, []string) {
	t.Helper()
	p := &pairFixture{code: pairTestSecret(10), credential: pairTestSecret(20)}
	s := httptest.NewServer(http.HandlerFunc(p.handler))
	p.origin = s.URL
	t.Cleanup(s.Close)
	t.Setenv("AAG_FIXTURE_CONFIG", filepath.Join(t.TempDir(), "device.json"))
	return p, s, []string{"register", "--origin", s.URL, "--device", "demo", "--wait=0"}
}
func TestRegisterPairingReuseAndFinalize(t *testing.T) {
	p, _, args := setupPairFixture(t)
	var out bytes.Buffer
	if e := run(args, strings.NewReader(p.code+"\n"), &out); e != nil {
		t.Fatal(e)
	}
	saved, e := readPending()
	if e != nil {
		t.Fatal(e)
	}
	if saved.Proof != p.proof || !strings.Contains(out.String(), "SHA256:"+pairID(p.origin, p.proof)) {
		t.Fatal("missing stable fingerprint")
	}
	b, e := os.ReadFile(pendingPath())
	if e != nil {
		t.Fatal(e)
	}
	if bytes.Contains(b, []byte(p.code)) || strings.Contains(out.String(), p.proof) || strings.Contains(out.String(), p.code) {
		t.Fatal("secret disclosure")
	}
	st, e := os.Stat(pendingPath())
	if e != nil || st.Mode().Perm() != 0600 {
		t.Fatal("unsafe pending permissions")
	}
	if _, e = os.Stat(configPath()); !os.IsNotExist(e) {
		t.Fatal("active config before approval")
	}
	out.Reset()
	if e = run(args, nil, &out); e != nil {
		t.Fatal("existing proof must poll without new matching code", e)
	}
	if p.submits != 1 || p.polls != 1 {
		t.Fatal("unexpected resubmission")
	}
	p.mu.Lock()
	p.state = "approved"
	p.mu.Unlock()
	if e = run(args, nil, &out); e != nil {
		t.Fatal(e)
	}
	x, _, e := load()
	if e != nil || x.Credential != p.credential || x.Device != "demo" {
		t.Fatal("credential missing or wrong scope", e)
	}
	if _, e = os.Stat(pendingPath()); !os.IsNotExist(e) {
		t.Fatal("proof not removed after successful handoff")
	}
	if strings.Contains(out.String(), p.credential) {
		t.Fatal("credential leaked")
	}
	n := p.submits + p.polls
	if e = run(args, nil, &out); e != nil || p.submits+p.polls != n {
		t.Fatal("active registration was not idempotent", e)
	}
	mismatch := append([]string{}, args...)
	mismatch[4] = "other"
	if e = run(mismatch, nil, &out); e == nil {
		t.Fatal("active scope overwrite accepted")
	}
	if e = run(append(args, "--cancel-pending"), nil, &out); e == nil {
		t.Fatal("cancel accepted after registration")
	}
}
func TestRegisterRetryAfterFailedSubmissionAndTerminalCleanup(t *testing.T) {
	p, _, args := setupPairFixture(t)
	p.rejectNetwork = true
	if e := run(args, strings.NewReader(p.code), io.Discard); e == nil {
		t.Fatal("network failure accepted")
	}
	orig, e := readPending()
	if e != nil {
		t.Fatal(e)
	}
	p.mu.Lock()
	p.rejectNetwork = false
	p.mu.Unlock()
	if e = run(args, strings.NewReader(pairTestSecret(30)), io.Discard); e == nil {
		t.Fatal("wrong matching code accepted")
	}
	still, e := readPending()
	if e != nil || still != orig {
		t.Fatal("proof replaced after failure")
	}
	if e = run(args, strings.NewReader(p.code), io.Discard); e != nil {
		t.Fatal(e)
	}
	if p.proof != orig.Proof || p.polls < 2 {
		t.Fatal("retry did not preserve proof")
	}
	p.mu.Lock()
	p.state = "denied"
	p.mu.Unlock()
	if e = run(args, nil, io.Discard); e == nil {
		t.Fatal("denial not reported")
	}
	if _, e = readPending(); !os.IsNotExist(e) {
		t.Fatal("terminal pending proof retained")
	}
	if _, e = os.Stat(configPath()); !os.IsNotExist(e) {
		t.Fatal("active credential created on denial")
	}
}
func TestRegisterRejectsUntrustedResponseAndRetainsOnTimeout(t *testing.T) {
	p, _, args := setupPairFixture(t)
	p.malicious = true
	if e := run(args, strings.NewReader(p.code), io.Discard); e == nil {
		t.Fatal("mismatched fingerprint accepted")
	}
	proof, e := readPending()
	if e != nil {
		t.Fatal(e)
	}
	p.mu.Lock()
	p.malicious = false
	p.mu.Unlock()
	timeout := append([]string{}, args...)
	timeout[len(timeout)-1] = "--wait=20ms"
	if e = run(timeout, nil, io.Discard); e == nil {
		t.Fatal("bounded timeout not reported")
	}
	next, e := readPending()
	if e != nil || proof != next {
		t.Fatal("timeout lost proof")
	}
	if _, e = os.Stat(configPath()); !os.IsNotExist(e) {
		t.Fatal("invalid response created credential")
	}
}
func TestRegisterRefusesUnsafePendingAndLocalCancel(t *testing.T) {
	p, _, args := setupPairFixture(t)
	if e := run(args, strings.NewReader(p.code), io.Discard); e != nil {
		t.Fatal(e)
	}
	if e := os.Chmod(pendingPath(), 0644); e != nil {
		t.Fatal(e)
	}
	if e := run(args, nil, io.Discard); e == nil {
		t.Fatal("unsafe pending permission accepted")
	}
	if e := os.Chmod(pendingPath(), 0600); e != nil {
		t.Fatal(e)
	}
	// An extra name for the proof file is forbidden even at 0600.
	extra := pendingPath() + ".link"
	if e := os.Link(pendingPath(), extra); e != nil {
		t.Fatal(e)
	}
	if e := run(args, nil, io.Discard); e == nil {
		t.Fatal("hardlinked pending proof accepted")
	}
	if e := os.Remove(extra); e != nil {
		t.Fatal(e)
	}
	real := pendingPath() + ".backup"
	if e := os.Rename(pendingPath(), real); e != nil {
		t.Fatal(e)
	}
	if e := os.Symlink(real, pendingPath()); e != nil {
		t.Fatal(e)
	}
	if e := run(args, nil, io.Discard); e == nil {
		t.Fatal("symlink accepted")
	}
	if e := os.Remove(pendingPath()); e != nil {
		t.Fatal(e)
	}
	if e := os.Rename(real, pendingPath()); e != nil {
		t.Fatal(e)
	}
	mismatch := append([]string{}, args...)
	mismatch[4] = "different"
	if e := run(mismatch, nil, io.Discard); e == nil {
		t.Fatal("pending scope overwritten")
	}
	n := p.submits + p.polls
	if e := run(append(args, "--cancel-pending"), nil, io.Discard); e != nil {
		t.Fatal(e)
	}
	if p.submits+p.polls != n {
		t.Fatal("local cancellation contacted server")
	}
	if _, e := readPending(); !os.IsNotExist(e) {
		t.Fatal("cancel did not remove file")
	}
}
func TestConcurrentRegistrationReusesProof(t *testing.T) {
	p, _, args := setupPairFixture(t)
	result := make(chan error, 2)
	for i := 0; i < 2; i++ {
		go func() { result <- run(args, strings.NewReader(p.code), io.Discard) }()
	}
	for i := 0; i < 2; i++ {
		if e := <-result; e != nil {
			t.Fatal(fmt.Errorf("concurrent local retry: %w", e))
		}
	}
	saved, e := readPending()
	if e != nil || saved.Proof != p.proof || p.submits == 0 {
		t.Fatal("concurrent register failed to reuse stable proof")
	}
}

func TestRegisterRotatesStaleUnsubmittedProofAfter404(t *testing.T) {
	p, _, args := setupPairFixture(t)
	old, e := newPairProof(time.Now().Unix() - 601)
	if e != nil {
		t.Fatal(e)
	}
	if e = withPairLock(func() error { return writePending(pendingPair{Origin: p.origin, Device: "demo", Proof: old}) }); e != nil {
		t.Fatal(e)
	}
	var out bytes.Buffer
	if e = run(args, strings.NewReader(p.code), &out); e != nil {
		t.Fatal(e)
	}
	saved, e := readPending()
	if e != nil {
		t.Fatal(e)
	}
	if saved.Proof == old || saved.Proof != p.proof || !proofFreshForSubmission(saved.Proof, time.Now().Unix()) || p.submits != 1 || p.polls != 1 {
		t.Fatal("stale proof was not safely replaced after the not-found check")
	}
	if !strings.Contains(out.String(), "SHA256:"+pairID(p.origin, saved.Proof)) || strings.Contains(out.String(), saved.Proof) {
		t.Fatal("replacement fingerprint not presented safely")
	}
}
func TestRegisterExistingApprovedProofMayBeOlderThanSubmissionWindow(t *testing.T) {
	p, _, args := setupPairFixture(t)
	old, e := newPairProof(time.Now().Unix() - 601)
	if e != nil {
		t.Fatal(e)
	}
	if e = withPairLock(func() error { return writePending(pendingPair{Origin: p.origin, Device: "demo", Proof: old}) }); e != nil {
		t.Fatal(e)
	}
	p.mu.Lock()
	p.proof = old
	p.device = "demo"
	p.state = "approved"
	p.mu.Unlock()
	if e = run(args, nil, io.Discard); e != nil {
		t.Fatal("existing approved proof must poll independently of issue age", e)
	}
	x, _, e := load()
	if e != nil || x.Credential != p.credential || p.submits != 0 || p.polls != 1 {
		t.Fatal("existing approved proof incorrectly renewed or required code")
	}
}
