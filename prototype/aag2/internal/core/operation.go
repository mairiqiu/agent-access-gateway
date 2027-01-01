package core

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"
)

// A separate, typed, one-shot action. The prototype supports exactly one
// fixture operation; no arbitrary argv, command string, sudo, or host shell.
type Operation struct {
	ID       string `json:"id"`
	Agent    string `json:"agent"`
	Device   string `json:"device"`
	Action   string `json:"action"`
	Resource string `json:"resource"`
	Expires  int64  `json:"expiresUnixMillis"`
}

func (o Operation) Validate(now time.Time) error {
	if !ValidID(o.ID) || !ValidName(o.Agent) || !ValidName(o.Device) || o.Action != "fixture-stat" || o.Resource != "host-private-marker" {
		return errors.New("unsupported exact privileged operation")
	}
	if o.Expires <= now.UnixMilli() || o.Expires > now.Add(30*time.Second).UnixMilli() {
		return errors.New("invalid operation expiry")
	}
	return nil
}

type OperationStore interface {
	// Take must atomically consume a current operation; no replay after success
	// or loss of the response, and the action does not run on a failed claim.
	Take(context.Context, string) (Operation, bool, error)
}
type SignedOperation struct {
	Operation Operation `json:"operation"`
	Nonce     string    `json:"nonce"`
	Signature string    `json:"signature"`
}

func operationBytes(o Operation, nonce string) []byte {
	b, _ := json.Marshal(struct {
		Schema    string    `json:"schema"`
		Operation Operation `json:"operation"`
		Nonce     string    `json:"nonce"`
	}{"aag2/fixture/operation/v1", o, nonce})
	return b
}
func SignOperation(key ed25519.PrivateKey, o Operation, nonce string) SignedOperation {
	return SignedOperation{o, nonce, base64.StdEncoding.EncodeToString(ed25519.Sign(key, operationBytes(o, nonce)))}
}
func VerifyOperation(key ed25519.PublicKey, p SignedOperation, want Operation, nonce string, now time.Time) error {
	if len(key) != ed25519.PublicKeySize || p.Operation != want || p.Nonce != nonce || !ValidID(nonce) {
		return errors.New("operation scope or nonce mismatch")
	}
	if e := p.Operation.Validate(now); e != nil {
		return e
	}
	sig, e := base64.StdEncoding.DecodeString(p.Signature)
	if e != nil || !ed25519.Verify(key, operationBytes(p.Operation, p.Nonce), sig) {
		return errors.New("operation signature invalid")
	}
	return nil
}
func (c HTTPChecker) Consume(ctx context.Context, o Operation) error {
	if e := o.Validate(time.Now()); e != nil {
		return e
	}
	nonce, e := RandomID()
	if e != nil {
		return e
	}
	var p SignedOperation
	if e = c.post(ctx, "/v2/fixture/consume", Challenge{o.ID, nonce}, &p); e != nil {
		return e
	}
	return VerifyOperation(c.PublicKey, p, o, nonce, time.Now())
}
