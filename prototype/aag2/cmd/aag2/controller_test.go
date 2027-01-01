package main

import (
	"bytes"
	"context"
	"example.org/aag2-prototype/internal/core"
	"testing"
	"time"
)

func TestFixtureTLSAndControl(t *testing.T) {
	c, e := newController()
	if e != nil {
		t.Fatal(e)
	}
	defer c.close()
	other, e := newController()
	if e != nil {
		t.Fatal(e)
	}
	defer other.close()
	if bytes.Equal(c.ca, other.ca) {
		t.Fatal("unexpected repeated fixture TLS certificate")
	}
	check, e := checker(sessionConfig{Origin: c.server.URL, PublicKey: c.pub, CA: c.ca})
	if e != nil {
		t.Fatal(e)
	}
	l, e := c.lease("alpha", "docs", core.ReadOnly, time.Minute, true)
	if e != nil {
		t.Fatal(e)
	}
	if e = check.Check(context.Background(), l); e != nil {
		t.Fatal(e)
	}
	wrongCA, e := checker(sessionConfig{Origin: c.server.URL, PublicKey: c.pub, CA: other.ca})
	if e != nil {
		t.Fatal(e)
	}
	if wrongCA.Check(context.Background(), l) == nil {
		t.Fatal("wrong TLS trust accepted")
	}
	changed := l
	changed.Mode = core.ReadWrite
	if check.Check(context.Background(), changed) == nil {
		t.Fatal("scope escalation")
	}
	c.store.revoke(l.ID)
	if check.Check(context.Background(), l) == nil {
		t.Fatal("revoked lease accepted")
	}
	id, _ := core.RandomID()
	o := core.Operation{ID: id, Agent: "alpha", Device: "fixture-device", Action: "fixture-stat", Resource: "host-private-marker", Expires: time.Now().Add(10 * time.Second).UnixMilli()}
	c.store.approveOperation(o)
	if e = check.Consume(context.Background(), o); e != nil {
		t.Fatal(e)
	}
	if check.Consume(context.Background(), o) == nil {
		t.Fatal("consumed operation replayed")
	}
}
