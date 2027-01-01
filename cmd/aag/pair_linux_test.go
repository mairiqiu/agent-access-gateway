//go:build linux

package main

import (
	"bytes"
	"encoding/base64"
	"strings"
	"testing"
	"time"
)

func pairTestSecret(x byte) string {
	return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{x}, 32))
}
func TestPairResponseBinding(t *testing.T) {
	p := pendingPair{"https://fixture.example", "demo", pairTestSecret(1)}
	now := time.Now().Unix()
	good := pairResponse{ID: pairID(p.Origin, p.Proof), Device: p.Device, State: "registered", Expires: now + 600, Credential: pairTestSecret(2)}
	if e := validatePair(p, good, true, now); e != nil {
		t.Fatal(e)
	}
	for _, change := range []func(*pairResponse){
		func(r *pairResponse) { r.ID = pairID("https://other.example", p.Proof) },
		func(r *pairResponse) { r.Device = "other" },
		func(r *pairResponse) { r.Expires = now - 1 },
		func(r *pairResponse) { r.Expires = now + 7200 },
		func(r *pairResponse) { r.Credential = "malformed" },
		func(r *pairResponse) { r.Credential = p.Proof },
		func(r *pairResponse) { r.State = "pending" },
		func(r *pairResponse) { r.State = "approved" },
		func(r *pairResponse) { r.State = "invalid" },
	} {
		bad := good
		change(&bad)
		if e := validatePair(p, bad, true, now); e == nil {
			t.Fatal("accepted mismatched response")
		}
	}
	if e := validatePair(p, good, false, now); e == nil {
		t.Fatal("accepted credential on request endpoint")
	}
	good.State = "expired"
	good.Credential = ""
	good.Expires = now - 1
	if e := validatePair(p, good, true, now); e != nil {
		t.Fatal(e)
	}
}
func TestReadMatchingCode(t *testing.T) {
	valid := pairTestSecret(3)
	v, e := readMatchingCode(strings.NewReader(valid+"\r\n"), true)
	if e != nil || v != valid {
		t.Fatal("correct input rejected", e)
	}
	long := strings.Repeat("a", 127) + "🙂"
	if v, e := readMatchingCode(strings.NewReader(long), true); e != nil || v != long {
		t.Fatal("128 Unicode characters within the byte limit rejected", e)
	}
	for _, bad := range []string{"short", "\n" + valid, valid + "\n\n", strings.Repeat("x", 129), strings.Repeat("🙂", 8), strings.Repeat("界", 90), valid + "\x00"} {
		if _, e := readMatchingCode(strings.NewReader(bad), true); e == nil {
			t.Fatal("invalid code accepted")
		}
	}
}

func TestProofIssuanceWindow(t *testing.T) {
	now := time.Now().Unix()
	p, e := newPairProof(now)
	if e != nil {
		t.Fatal(e)
	}
	if at, ok := proofIssued(p); !ok || at != now {
		t.Fatal("incorrect big-endian proof timestamp")
	}
	q, e := newPairProof(now)
	if e != nil || q == p {
		t.Fatal("proof entropy missing")
	}
	for _, delta := range []int64{-601, -600, 0, 60, 61} {
		value, e := newPairProof(now + delta)
		if e != nil {
			t.Fatal(e)
		}
		want := delta >= -600 && delta <= 60
		if proofFreshForSubmission(value, now) != want {
			t.Fatalf("unexpected freshness at %d", delta)
		}
	}
	if validPairProof(pairTestSecret(0)) {
		t.Fatal("zero timestamp accepted")
	}
}
