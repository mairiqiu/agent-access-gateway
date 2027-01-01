package core

import (
	"crypto/ed25519"
	"crypto/rand"
	"testing"
	"time"
)

func TestOperationScope(t *testing.T) {
	pub, priv, _ := ed25519.GenerateKey(rand.Reader)
	id, _ := RandomID()
	nonce, _ := RandomID()
	o := Operation{id, "alpha", "fixture-device", "fixture-stat", "host-private-marker", time.Now().Add(20 * time.Second).UnixMilli()}
	p := SignOperation(priv, o, nonce)
	if e := VerifyOperation(pub, p, o, nonce, time.Now()); e != nil {
		t.Fatal(e)
	}
	different := o
	different.Resource = "other"
	if VerifyOperation(pub, p, different, nonce, time.Now()) == nil {
		t.Fatal("resource escalation")
	}
	different = o
	different.Device = "another-device"
	if VerifyOperation(pub, p, different, nonce, time.Now()) == nil {
		t.Fatal("cross-device privileged permit")
	}
	different = o
	different.Action = "arbitrary-shell"
	if different.Validate(time.Now()) == nil {
		t.Fatal("arbitrary action accepted")
	}
	l := Lease{id, "alpha", "fixture-device", "alpha", "", NoDirectory, o.Expires}
	w := Sign(priv, l, nonce)
	p.Signature = w.Signature
	if VerifyOperation(pub, p, o, nonce, time.Now()) == nil {
		t.Fatal("workspace signature reused for root operation")
	}
}
