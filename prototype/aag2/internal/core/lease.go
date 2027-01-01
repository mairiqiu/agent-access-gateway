package core

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"
	"time"
)

type Mode string

const (
	NoDirectory Mode = "none"
	ReadOnly    Mode = "ro"
	ReadWrite   Mode = "rw"
)

var name = regexp.MustCompile(`^[a-z][a-z0-9-]{0,47}$`)
var token = regexp.MustCompile(`^[0-9a-f]{32}$`)

type Lease struct {
	ID        string `json:"id"`
	Agent     string `json:"agent"`
	Device    string `json:"device"`
	Workspace string `json:"workspace"`
	Directory string `json:"directory,omitempty"`
	Mode      Mode   `json:"mode"`
	Expires   int64  `json:"expiresUnixMillis"`
}

func RandomID() (string, error) {
	var b [16]byte
	_, e := rand.Read(b[:])
	if e != nil {
		return "", e
	}
	return hex.EncodeToString(b[:]), nil
}
func ValidName(s string) bool { return name.MatchString(s) }
func ValidID(s string) bool   { return token.MatchString(s) }
func ValidRelative(s string) bool {
	if s == "" || len(s) > 1024 || path.IsAbs(s) || path.Clean(s) != s || strings.ContainsAny(s, "\x00\\\r\n") {
		return false
	}
	for _, p := range strings.Split(s, "/") {
		if p == "" || p == "." || p == ".." {
			return false
		}
	}
	return true
}
func (l Lease) Validate(now time.Time) error {
	if !ValidID(l.ID) || !ValidName(l.Agent) || !ValidName(l.Device) || !ValidName(l.Workspace) || l.Agent != l.Workspace {
		return errors.New("invalid identity/workspace scope")
	}
	if l.Expires <= now.UnixMilli() || l.Expires > now.Add(2*time.Minute).UnixMilli() {
		return errors.New("expired or excessive lease")
	}
	if (l.Mode == NoDirectory && l.Directory != "") || (l.Mode != NoDirectory && ((l.Mode != ReadOnly && l.Mode != ReadWrite) || !ValidRelative(l.Directory))) {
		return errors.New("invalid directory scope")
	}
	return nil
}

// Checker is the only control-plane dependency of the local execution layer.
type Checker interface {
	Check(context.Context, Lease) error
}

// LeaseStore deliberately has no D1 or Workers dependency.
type LeaseStore interface {
	Get(context.Context, string) (Lease, bool, error)
}
type Challenge struct {
	ID    string `json:"id"`
	Nonce string `json:"nonce"`
}
type SignedPermit struct {
	Lease     Lease  `json:"lease"`
	Nonce     string `json:"nonce"`
	Signature string `json:"signature"`
}

func signedBytes(l Lease, nonce string) []byte {
	b, _ := json.Marshal(struct {
		Schema string `json:"schema"`
		Lease  Lease  `json:"lease"`
		Nonce  string `json:"nonce"`
	}{"aag2/fixture/v1", l, nonce})
	return b
}
func Sign(k ed25519.PrivateKey, l Lease, nonce string) SignedPermit {
	return SignedPermit{l, nonce, base64.StdEncoding.EncodeToString(ed25519.Sign(k, signedBytes(l, nonce)))}
}
func Verify(k ed25519.PublicKey, p SignedPermit, want Lease, nonce string, now time.Time) error {
	if len(k) != ed25519.PublicKeySize || p.Lease != want || p.Nonce != nonce || !ValidID(nonce) {
		return errors.New("permit scope or nonce mismatch")
	}
	if e := p.Lease.Validate(now); e != nil {
		return e
	}
	s, e := base64.StdEncoding.DecodeString(p.Signature)
	if e != nil || !ed25519.Verify(k, signedBytes(p.Lease, p.Nonce), s) {
		return errors.New("permit signature invalid")
	}
	return nil
}

type HTTPChecker struct {
	Origin    string
	Client    *http.Client
	PublicKey ed25519.PublicKey
}

func (c HTTPChecker) Check(ctx context.Context, l Lease) error {
	if e := l.Validate(time.Now()); e != nil {
		return e
	}
	nonce, e := RandomID()
	if e != nil {
		return e
	}
	var p SignedPermit
	if e = c.post(ctx, "/v2/fixture/check", Challenge{l.ID, nonce}, &p); e != nil {
		return e
	}
	return Verify(c.PublicKey, p, l, nonce, time.Now())
}
func (c HTTPChecker) post(ctx context.Context, endpoint string, ch Challenge, result any) error {
	u, e := url.Parse(c.Origin)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || c.Client == nil {
		return errors.New("invalid HTTPS control endpoint")
	}
	data, _ := json.Marshal(ch)
	req, e := http.NewRequestWithContext(ctx, http.MethodPost, c.Origin+endpoint, bytes.NewReader(data))
	if e != nil {
		return e
	}
	req.Header.Set("Content-Type", "application/json")
	client := *c.Client
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, e := client.Do(req)
	if e != nil {
		return fmt.Errorf("controller unreachable: %w", e)
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return fmt.Errorf("controller denied: HTTP %d", resp.StatusCode)
	}
	b, e := io.ReadAll(io.LimitReader(resp.Body, 16385))
	if e != nil || len(b) > 16384 {
		return errors.New("invalid permit length")
	}
	if e = json.Unmarshal(b, result); e != nil {
		return errors.New("invalid permit body")
	}
	return nil
}
