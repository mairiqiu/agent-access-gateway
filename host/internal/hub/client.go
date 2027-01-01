// Package hub is the signed HTTPS device-side control-plane adapter.
// No dependency on Cloudflare, D1, the Hub's implementation or storage.
package hub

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

const Prefix = "/api/v2"
const MaxLease = 30 * time.Second
const MaxSession = 24 * time.Hour

var idPattern = regexp.MustCompile(`^[0-9a-f]{32}$`)
var fpPattern = regexp.MustCompile(`^SHA256:[A-Za-z0-9+/]{43}$`)

func ValidID(s string) bool { return idPattern.MatchString(s) }
func ValidFingerprint(s string) bool {
	if !fpPattern.MatchString(s) {
		return false
	}
	b, e := base64.RawStdEncoding.DecodeString(strings.TrimPrefix(s, "SHA256:"))
	return e == nil && len(b) == 32 && base64.RawStdEncoding.EncodeToString(b) == strings.TrimPrefix(s, "SHA256:")
}
func ValidPath(s string) bool {
	return len(s) > 1 && len(s) <= 1024 && path.IsAbs(s) && path.Clean(s) == s && !strings.ContainsAny(s, "\x00\r\n\\")
}
func RandomID() (string, error) {
	var b [16]byte
	_, e := rand.Read(b[:])
	return hex.EncodeToString(b[:]), e
}

type Mode string

const (
	ReadOnly  Mode = "ro"
	ReadWrite Mode = "rw"
)

type Identity struct {
	Origin       string `json:"origin"`
	DeviceID     string `json:"device_id"`
	PrivateKey   []byte `json:"device_private_key"`
	HubPublicKey []byte `json:"hub_public_key"`
}

func (i Identity) Validate() error {
	if !ValidID(i.DeviceID) || len(i.PrivateKey) != ed25519.PrivateKeySize || len(i.HubPublicKey) != ed25519.PublicKeySize {
		return errors.New("invalid pinned device identity")
	}
	reconstructed := ed25519.NewKeyFromSeed(i.PrivateKey[:ed25519.SeedSize])
	if !bytes.Equal(reconstructed, i.PrivateKey) {
		return errors.New("invalid device keypair")
	}
	_, e := normalizeOrigin(i.Origin)
	return e
}
func normalizeOrigin(s string) (string, error) {
	u, e := url.Parse(s)
	if e != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.Opaque != "" {
		return "", errors.New("strict HTTPS Hub origin required")
	}
	return u.Scheme + "://" + u.Host, nil
}

type Envelope struct {
	Payload   string `json:"payload"`
	Signature string `json:"signature"`
}
type Base struct {
	DeviceID string `json:"device_id"`
	Nonce    string `json:"nonce"`
	Status   string `json:"status"`
}
type Session struct {
	Base
	SessionID   string `json:"session_id"`
	AgentID     string `json:"agent_id"`
	Fingerprint string `json:"fingerprint"`
	Workspace   string `json:"workspace"`
	ExpiresAt   int64  `json:"expires_at"`
}
type Grant struct {
	RequestID  string `json:"request_id"`
	ResourceID string `json:"resource_id"`
	Path       string `json:"path"`
	MountPath  string `json:"mount_path"`
	Mode       Mode   `json:"mode"`
	ExpiresAt  int64  `json:"expires_at"`
}
type Lease struct {
	Session
	LeaseUntil int64   `json:"lease_until,omitempty"`
	Grants     []Grant `json:"grants,omitempty"`
}
type KeyCheck struct {
	Base
	AgentID     string `json:"agent_id"`
	Fingerprint string `json:"fingerprint"`
}
type RequestResult struct {
	Base
	SessionID string `json:"session_id"`
	RequestID string `json:"request_id"`
	ExpiresAt int64  `json:"expires_at"`
}
type Consumed struct {
	Base
	SessionID   string `json:"session_id"`
	AgentID     string `json:"agent_id"`
	Fingerprint string `json:"fingerprint"`
	RequestID   string `json:"request_id"`
	ResourceID  string `json:"resource_id"`
	Action      string `json:"action"`
	ExpiresAt   int64  `json:"expires_at"`
}
type PairReply struct {
	DeviceID     string `json:"device_id"`
	Status       string `json:"status"`
	HubPublicKey string `json:"hub_public_key"`
}
type HTTPError struct {
	Method string
	Status int
}

func (e *HTTPError) Error() string { return fmt.Sprintf("Hub %s refused HTTP %d", e.Method, e.Status) }

type Client struct {
	Identity Identity
	HTTP     *http.Client
	// Time override is used only by unit tests; production always uses system UTC.
	Now func() time.Time
}

func (c Client) now() time.Time {
	if c.Now != nil {
		return c.Now()
	}
	return time.Now()
}
func httpClient(n *http.Client) *http.Client {
	if n == nil {
		n = &http.Client{Timeout: 8 * time.Second}
	}
	x := *n
	if x.Timeout <= 0 || x.Timeout > 10*time.Second {
		x.Timeout = 8 * time.Second
	}
	x.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &x
}
func decodeStrict(b []byte, out any) error {
	d := json.NewDecoder(bytes.NewReader(b))
	d.DisallowUnknownFields()
	if e := d.Decode(out); e != nil {
		return e
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		return errors.New("trailing JSON")
	}
	return nil
}
func post(ctx context.Context, httpc *http.Client, origin, pathname string, body any) (int, []byte, error) {
	b, e := json.Marshal(body)
	if e != nil {
		return 0, nil, e
	}
	if len(b) > 16384 {
		return 0, nil, errors.New("request too large")
	}
	req, e := http.NewRequestWithContext(ctx, http.MethodPost, origin+pathname, bytes.NewReader(b))
	if e != nil {
		return 0, nil, e
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	r, e := httpClient(httpc).Do(req)
	if e != nil {
		return 0, nil, fmt.Errorf("Hub HTTPS request failed: %w", e)
	}
	defer r.Body.Close()
	raw, e := io.ReadAll(io.LimitReader(r.Body, 65537))
	if e != nil || len(raw) > 65536 {
		return 0, nil, errors.New("invalid Hub response length")
	}
	return r.StatusCode, raw, nil
}
func Pair(ctx context.Context, httpc *http.Client, origin, name, code string, pin []byte) (Identity, error) {
	origin, e := normalizeOrigin(origin)
	if e != nil {
		return Identity{}, e
	}
	if len(name) < 1 || len(name) > 100 || strings.ContainsAny(name, "\x00\r\n") || len(code) < 8 || len(code) > 512 {
		return Identity{}, errors.New("invalid pair parameters")
	}
	pub, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		return Identity{}, e
	}
	status, raw, e := post(ctx, httpc, origin, Prefix+"/pair", map[string]string{"name": name, "public_key": base64.StdEncoding.EncodeToString(pub), "matching_code": code})
	if e != nil {
		return Identity{}, e
	}
	if status != 202 {
		return Identity{}, fmt.Errorf("Hub pair refused HTTP %d", status)
	}
	var reply PairReply
	if e = decodeStrict(raw, &reply); e != nil {
		return Identity{}, fmt.Errorf("invalid pair response: %w", e)
	}
	key, e := base64.StdEncoding.DecodeString(reply.HubPublicKey)
	if e != nil || base64.StdEncoding.EncodeToString(key) != reply.HubPublicKey || len(key) != ed25519.PublicKeySize || !ValidID(reply.DeviceID) || reply.Status != "pending" {
		return Identity{}, errors.New("invalid Hub pairing identity")
	}
	if len(pin) > 0 && !bytes.Equal(pin, key) {
		return Identity{}, errors.New("Hub public key pin mismatch")
	}
	i := Identity{origin, reply.DeviceID, priv, key}
	return i, i.Validate()
}
func Sign(private ed25519.PrivateKey, domain, pathname string, payload []byte) Envelope {
	p := base64.RawURLEncoding.EncodeToString(payload)
	s := ed25519.Sign(private, []byte(domain+"\n"+pathname+"\n"+p))
	return Envelope{p, base64.RawURLEncoding.EncodeToString(s)}
}
func Verify(public ed25519.PublicKey, domain, pathname string, env Envelope) ([]byte, error) {
	p, e := base64.RawURLEncoding.DecodeString(env.Payload)
	if e != nil || len(p) > 49152 || base64.RawURLEncoding.EncodeToString(p) != env.Payload {
		return nil, errors.New("invalid signed payload")
	}
	s, e := base64.RawURLEncoding.DecodeString(env.Signature)
	if e != nil || len(s) != ed25519.SignatureSize || base64.RawURLEncoding.EncodeToString(s) != env.Signature || len(public) != ed25519.PublicKeySize {
		return nil, errors.New("invalid signed response encoding")
	}
	if !ed25519.Verify(public, []byte(domain+"\n"+pathname+"\n"+env.Payload), s) {
		return nil, errors.New("Hub signature verification failed")
	}
	return p, nil
}

// Check the common signed scope before method-specific fields are interpreted.
// A non-2xx, unsigned, redirected, replayed or cross-device reply grants nothing.
func (c Client) call(ctx context.Context, method string, fields map[string]any, out any) error {
	if e := c.Identity.Validate(); e != nil {
		return e
	}
	origin, _ := normalizeOrigin(c.Identity.Origin)
	nonce, e := RandomID()
	if e != nil {
		return e
	}
	body := map[string]any{"device_id": c.Identity.DeviceID, "nonce": nonce, "issued_at": c.now().UnixMilli()}
	for k, v := range fields {
		if _, exists := body[k]; exists {
			return errors.New("caller overwrote signed header")
		}
		body[k] = v
	}
	payload, e := json.Marshal(body)
	if e != nil {
		return e
	}
	pathname := Prefix + "/host/" + method
	env := Sign(c.Identity.PrivateKey, "AAG2-HOST", pathname, payload)
	status, raw, e := post(ctx, c.HTTP, origin, pathname, env)
	if e != nil {
		return e
	}
	if status != 200 && status != 202 {
		return &HTTPError{Method: method, Status: status}
	}
	var signed Envelope
	if e = decodeStrict(raw, &signed); e != nil {
		return errors.New("invalid signed Hub envelope")
	}
	b, e := Verify(c.Identity.HubPublicKey, "AAG2-HUB", pathname, signed)
	if e != nil {
		return e
	}
	var base Base
	if e = json.Unmarshal(b, &base); e != nil {
		return e
	}
	if base.DeviceID != c.Identity.DeviceID || base.Nonce != nonce || base.Status == "" {
		return errors.New("Hub response device/nonce mismatch")
	}
	if e = decodeStrict(b, out); e != nil {
		return fmt.Errorf("invalid typed Hub reply %s: %w", method, e)
	}
	return nil
}
func (c Client) Status(ctx context.Context) (Base, error) {
	var r Base
	e := c.call(ctx, "status", nil, &r)
	return r, e
}
func (c Client) KeyCheck(ctx context.Context, fp string) (KeyCheck, error) {
	if !ValidFingerprint(fp) {
		return KeyCheck{}, errors.New("invalid SSH fingerprint")
	}
	var r KeyCheck
	e := c.call(ctx, "key-check", map[string]any{"fingerprint": fp}, &r)
	if e == nil && (r.Status != "trusted" || !ValidID(r.AgentID) || r.Fingerprint != fp) {
		e = errors.New("SSH identity not trusted")
	}
	return r, e
}
func validSession(s Session, fp, expectedAgent, expectedSession string, now time.Time) error {
	if !ValidID(s.SessionID) || !ValidID(s.AgentID) || s.Fingerprint != fp || s.AgentID != expectedAgent || s.Workspace != "a"+s.AgentID || (expectedSession != "" && s.SessionID != expectedSession) {
		return errors.New("session identity/scope mismatch")
	}
	if s.ExpiresAt <= now.UnixMilli() || s.ExpiresAt > now.Add(MaxSession).UnixMilli() {
		return errors.New("invalid session expiry")
	}
	if s.Status != "active" && s.Status != "pending" {
		return fmt.Errorf("session is %s", s.Status)
	}
	return nil
}
func (c Client) SessionOpen(ctx context.Context, fp, agent, resume string) (Session, error) {
	if !ValidFingerprint(fp) || !ValidID(agent) || (resume != "" && !ValidID(resume)) {
		return Session{}, errors.New("invalid proven SSH identity")
	}
	f := map[string]any{"fingerprint": fp}
	if resume != "" {
		f["resume_session_id"] = resume
	}
	var r Session
	e := c.call(ctx, "session-open", f, &r)
	if e == nil {
		e = validSession(r, fp, agent, resume, c.now())
	}
	return r, e
}
func (c Client) Lease(ctx context.Context, s Session) (Lease, error) {
	if !ValidID(s.SessionID) || !ValidID(s.AgentID) || !ValidFingerprint(s.Fingerprint) {
		return Lease{}, errors.New("invalid prior session scope")
	}
	var r Lease
	e := c.call(ctx, "lease", map[string]any{"session_id": s.SessionID}, &r)
	if e != nil {
		return r, e
	}
	now := c.now()
	if e = validSession(r.Session, s.Fingerprint, s.AgentID, s.SessionID, now); e != nil {
		return r, e
	}
	if r.ExpiresAt > s.ExpiresAt {
		return r, errors.New("session expiry unexpectedly extended")
	}
	if r.Status == "pending" {
		if r.LeaseUntil != 0 || len(r.Grants) != 0 {
			return r, errors.New("pending session contains permissions")
		}
		return r, nil
	}
	if r.LeaseUntil <= now.UnixMilli() || r.LeaseUntil > now.Add(MaxLease).UnixMilli() || r.LeaseUntil > r.ExpiresAt {
		return r, errors.New("invalid live lease deadline")
	}
	ids := map[string]bool{}
	reqs := map[string]bool{}
	if len(r.Grants) > 32 {
		return r, errors.New("too many directory grants")
	}
	for _, g := range r.Grants {
		if !ValidID(g.RequestID) || !ValidID(g.ResourceID) || !ValidPath(g.Path) || g.MountPath != "/aag/grants/"+g.ResourceID || (g.Mode != ReadOnly && g.Mode != ReadWrite) || g.ExpiresAt <= now.UnixMilli() || g.ExpiresAt > r.ExpiresAt || r.LeaseUntil > g.ExpiresAt || ids[g.ResourceID] || reqs[g.RequestID] {
			return r, errors.New("invalid directory grant scope")
		}
		ids[g.ResourceID] = true
		reqs[g.RequestID] = true
	}
	return r, nil
}
func (c Client) Request(ctx context.Context, s Session, kind, res, mode string, ttl int) (RequestResult, error) {
	if !ValidID(s.SessionID) || !ValidID(res) || ttl < 1 || (kind == "directory" && ttl > 86400 || kind == "command" && ttl > 300) || ((kind != "directory" || mode != "ro" && mode != "rw") && (kind != "command" || mode != "once")) {
		return RequestResult{}, errors.New("invalid request scope")
	}
	var r RequestResult
	e := c.call(ctx, "request", map[string]any{"session_id": s.SessionID, "kind": kind, "resource_id": res, "mode": mode, "ttl_seconds": ttl}, &r)
	if e == nil && (!ValidID(r.RequestID) || r.SessionID != s.SessionID || r.ExpiresAt <= c.now().UnixMilli() || r.ExpiresAt > s.ExpiresAt || (r.Status != "pending" && r.Status != "approved")) {
		e = errors.New("invalid request result")
	}
	return r, e
}
func (c Client) Consume(ctx context.Context, s Session, id, resource, action string) (Consumed, error) {
	if !ValidID(id) || !ValidID(resource) || action == "" {
		return Consumed{}, errors.New("invalid command approval scope")
	}
	var r Consumed
	e := c.call(ctx, "consume", map[string]any{"session_id": s.SessionID, "request_id": id}, &r)
	if e == nil && (r.Status != "consumed" || r.SessionID != s.SessionID || r.AgentID != s.AgentID || r.Fingerprint != s.Fingerprint || r.RequestID != id || r.ResourceID != resource || r.Action != action || r.ExpiresAt <= c.now().UnixMilli() || r.ExpiresAt > s.ExpiresAt) {
		e = errors.New("invalid consumed command scope")
	}
	return r, e
}
