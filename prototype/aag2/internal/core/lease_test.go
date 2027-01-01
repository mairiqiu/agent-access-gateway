package core

import (
	"crypto/ed25519"
	"crypto/rand"
	"testing"
	"time"
)

func TestPermitBound(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	id, _ := RandomID()
	nonce, _ := RandomID()
	l := Lease{id, "alpha", "fixture-device", "alpha", "docs", ReadOnly, time.Now().Add(time.Minute).UnixMilli()}
	p := Sign(priv, l, nonce)
	if e := Verify(pub, p, l, nonce, time.Now()); e != nil {
		t.Fatal(e)
	}
	changed := l
	changed.Mode = ReadWrite
	if Verify(pub, p, changed, nonce, time.Now()) == nil {
		t.Fatal("scope changed")
	}
	changed = l
	changed.Device = "another-device"
	if Verify(pub, p, changed, nonce, time.Now()) == nil {
		t.Fatal("cross-device permit accepted")
	}
	n2, _ := RandomID()
	if Verify(pub, p, l, n2, time.Now()) == nil {
		t.Fatal("replay accepted")
	}
	p.Signature = "abc"
	if Verify(pub, p, l, nonce, time.Now()) == nil {
		t.Fatal("bad signature accepted")
	}
	if Verify(pub, Sign(priv, l, nonce), l, nonce, time.UnixMilli(l.Expires)) == nil {
		t.Fatal("expired accepted")
	}
}
func TestRelative(t *testing.T) {
	for _, p := range []string{"", "/etc", "../secret", "a/../../secret", "a//b", "a/./b", "a/..", "a\\b", "./a"} {
		if ValidRelative(p) {
			t.Errorf("accepted %q", p)
		}
	}
	for _, p := range []string{"docs", "docs/child", "my dir/a"} {
		if !ValidRelative(p) {
			t.Errorf("rejected %q", p)
		}
	}
}
