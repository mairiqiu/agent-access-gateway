//go:build linux

package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"golang.org/x/sys/unix"
	"golang.org/x/term"
)

const pairMaxWait = 30 * time.Minute
const pairDefaultWait = 10 * time.Minute
const pairPollEvery = 3 * time.Second
const pairProofTTLSeconds int64 = 600
const pairProofFutureSkewSeconds int64 = 60

type pendingPair struct {
	Origin string `json:"origin"`
	Device string `json:"device"`
	Proof  string `json:"proof"`
}
type pairResponse struct {
	ID         string `json:"id"`
	Device     string `json:"device"`
	State      string `json:"state"`
	Expires    int64  `json:"expires"`
	Credential string `json:"credential,omitempty"`
}

func pairID(origin, proof string) string {
	sum := sha256.Sum256([]byte("aag/device-pair/1\x00" + origin + "\x00" + proof))
	return hex.EncodeToString(sum[:])
}

// A proposal fingerprint remains unchanged, but a bounded issuance timestamp
// prevents a removed/evicted proposal from being reintroduced after tombstones
// have been cleaned up. The remaining 192 bits are independent random entropy.
func newPairProof(now int64) (string, error) {
	if now <= 0 {
		return "", errors.New("invalid local device clock")
	}
	var raw [32]byte
	binary.BigEndian.PutUint64(raw[:8], uint64(now))
	if _, e := rand.Read(raw[8:]); e != nil {
		return "", e
	}
	return base64.RawURLEncoding.EncodeToString(raw[:]), nil
}
func proofIssued(proof string) (int64, bool) {
	if !validCredential(proof) {
		return 0, false
	}
	raw, e := base64.RawURLEncoding.DecodeString(proof)
	if e != nil {
		return 0, false
	}
	issued := int64(binary.BigEndian.Uint64(raw[:8]))
	return issued, issued > 0
}
func validPairProof(proof string) bool { _, ok := proofIssued(proof); return ok }
func proofFreshForSubmission(proof string, now int64) bool {
	issued, ok := proofIssued(proof)
	return ok && now > 0 && issued >= now-pairProofTTLSeconds && issued <= now+pairProofFutureSkewSeconds
}
func pendingPath() string { return configPath() + ".pending" }
func pairOwner() uint32 {
	if isFixture {
		return uint32(os.Geteuid())
	}
	return 0
}
func checkPairDirectory() error {
	active := configPath()
	if e := checkConfigPath(active, true); e != nil {
		return e
	}
	if !isFixture {
		return nil
	}
	// A fixture changes only the path, not local integrity checks. Keep tests
	// in private temporary directories owned by the fixture's uid.
	if filepath.Clean(active) != active {
		return errors.New("invalid fixture config path")
	}
	s, e := os.Lstat(filepath.Dir(active))
	if e != nil {
		return e
	}
	st, ok := s.Sys().(*syscall.Stat_t)
	if !ok || !s.IsDir() || st.Uid != pairOwner() || s.Mode().Perm()&0022 != 0 {
		return errors.New("unsafe fixture configuration directory")
	}
	return nil
}
func privateFile(path string, flags int) (*os.File, error) {
	fd, e := unix.Open(path, flags|unix.O_NOFOLLOW|unix.O_CLOEXEC|unix.O_NONBLOCK, 0600)
	if e != nil {
		return nil, e
	}
	f := os.NewFile(uintptr(fd), path)
	s, e := f.Stat()
	if e != nil {
		f.Close()
		return nil, e
	}
	st, ok := s.Sys().(*syscall.Stat_t)
	if !ok || !s.Mode().IsRegular() || s.Mode().Perm() != 0600 || st.Uid != pairOwner() || st.Nlink != 1 {
		f.Close()
		return nil, errors.New("pairing state must be an owner-only 0600 regular file")
	}
	return f, nil
}

// Serialize only local state transitions. Multiple retrying clients can send
// the same proof concurrently, but a stale response cannot delete or replace a
// different pairing attempt. Network waits never hold this lock.
func withPairLock(fn func() error) error {
	if e := checkPairDirectory(); e != nil {
		return e
	}
	f, e := privateFile(configPath()+".lock", unix.O_RDWR|unix.O_CREAT)
	if e != nil {
		return e
	}
	defer f.Close()
	until := time.Now().Add(2 * time.Second)
	for {
		e = unix.Flock(int(f.Fd()), unix.LOCK_EX|unix.LOCK_NB)
		if e == nil {
			break
		}
		if (!errors.Is(e, unix.EAGAIN) && !errors.Is(e, unix.EINTR)) || time.Now().After(until) {
			return errors.New("another local enrollment transition is running; retry the same command")
		}
		time.Sleep(25 * time.Millisecond)
	}
	return fn()
}
func syncPairDir() error {
	d, e := os.Open(filepath.Dir(configPath()))
	if e != nil {
		return e
	}
	defer d.Close()
	return d.Sync()
}
func readPending() (pendingPair, error) {
	var p pendingPair
	f, e := privateFile(pendingPath(), unix.O_RDONLY)
	if e != nil {
		return p, e
	}
	defer f.Close()
	b, e := io.ReadAll(io.LimitReader(f, 4097))
	if e != nil || len(b) > 4096 {
		return p, errors.New("invalid pending pairing file")
	}
	if e = json.Unmarshal(b, &p); e != nil || !slug.MatchString(p.Device) || !validPairProof(p.Proof) {
		return pendingPair{}, errors.New("invalid pending pairing file")
	}
	o, e := normalized(p.Origin, isFixture)
	if e != nil || o != p.Origin {
		return pendingPair{}, errors.New("invalid pending pairing origin")
	}
	return p, nil
}
func writePending(p pendingPair) error {
	f, e := os.CreateTemp(filepath.Dir(configPath()), ".aag-pending-")
	if e != nil {
		return e
	}
	temp := f.Name()
	defer os.Remove(temp)
	defer f.Close()
	if e = f.Chmod(0600); e != nil {
		return e
	}
	if e = json.NewEncoder(f).Encode(p); e != nil {
		return e
	}
	if e = f.Sync(); e != nil {
		return e
	}
	if e = f.Close(); e != nil {
		return e
	}
	if e = renameExclusive(temp, pendingPath()); e != nil {
		return e
	}
	return syncPairDir()
}

// Must be called under the local transition lock; verify both scope and proof
// before deleting so late terminal responses never delete a newer attempt.
func removePendingIf(expected pendingPair) error {
	actual, e := readPending()
	if errors.Is(e, os.ErrNotExist) {
		return nil
	}
	if e != nil {
		return e
	}
	if actual != expected {
		return errors.New("pairing state changed; no file was removed")
	}
	if e = os.Remove(pendingPath()); e != nil {
		return e
	}
	return syncPairDir()
}
func activePairConfig() (cfg, bool, error) {
	var empty cfg
	s, e := os.Lstat(configPath())
	if errors.Is(e, os.ErrNotExist) {
		return empty, false, nil
	}
	if e != nil {
		return empty, false, e
	}
	st, ok := s.Sys().(*syscall.Stat_t)
	if !ok || !s.Mode().IsRegular() || st.Uid != pairOwner() || st.Nlink != 1 || s.Mode().Perm()&0027 != 0 {
		return empty, false, errors.New("unsafe active device configuration")
	}
	x, _, e := load()
	return x, e == nil, e
}
func preparePair(c client, device string) (p pendingPair, already bool, fresh bool, err error) {
	err = withPairLock(func() error {
		active, exists, e := activePairConfig()
		if e != nil {
			return e
		}
		if exists {
			if active.Origin != c.origin || active.Device != device {
				return errors.New("active credential belongs to another device/origin; refusing overwrite")
			}
			// A crash after the credential write but before proof cleanup is safe.
			old, e := readPending()
			if e == nil {
				if old.Origin != c.origin || old.Device != device {
					return errors.New("active configuration exists but pending pairing has a different scope; inspect locally")
				}
				if e = removePendingIf(old); e != nil {
					return e
				}
			} else if !errors.Is(e, os.ErrNotExist) {
				return e
			}
			already = true
			return nil
		}
		old, e := readPending()
		if e == nil {
			if old.Origin != c.origin || old.Device != device {
				return errors.New("pending pairing belongs to another device/origin; refusing overwrite")
			}
			p = old
			return nil
		}
		if !errors.Is(e, os.ErrNotExist) {
			return e
		}
		proof, e := newPairProof(time.Now().Unix())
		if e != nil {
			return e
		}
		p = pendingPair{Origin: c.origin, Device: device, Proof: proof}
		if e = writePending(p); e != nil {
			return e
		}
		fresh = true
		return nil
	})
	return
}

// Re-key only the exact stale proof after the authenticated server reported
// 404 (or before this invocation's first submission). Never resurrect its ID.
func rotateUnsubmittedPair(old pendingPair) (next pendingPair, err error) {
	err = withPairLock(func() error {
		if _, exists, e := activePairConfig(); e != nil {
			return e
		} else if exists {
			return errors.New("active device configuration exists; refusing to replace pending proof")
		}
		actual, e := readPending()
		if e != nil {
			return e
		}
		if actual != old {
			return errors.New("pairing state changed; rerun register")
		}
		proof, e := newPairProof(time.Now().Unix())
		if e != nil {
			return e
		}
		next = pendingPair{Origin: old.Origin, Device: old.Device, Proof: proof}
		if e = removePendingIf(old); e != nil {
			return e
		}
		return writePending(next)
	})
	return
}
func localCommitPair(p pendingPair, credential string) error {
	return withPairLock(func() error {
		active, exists, e := activePairConfig()
		if e != nil {
			return e
		}
		if exists {
			if active.Origin != p.Origin || active.Device != p.Device || active.Credential != credential {
				return errors.New("active credential changed; refusing replacement")
			}
			return removePendingIf(p)
		}
		current, e := readPending()
		if e != nil {
			return e
		}
		if current != p {
			return errors.New("pairing state changed; refusing replacement")
		}
		if !validCredential(credential) {
			return errors.New("invalid device credential")
		}
		if e = writeConfig(configPath(), cfg{Origin: p.Origin, Device: p.Device, Credential: credential}); e != nil {
			return e
		}
		return removePendingIf(p)
	})
}
func validatePair(p pendingPair, r pairResponse, poll bool, now int64) error {
	if r.ID != pairID(p.Origin, p.Proof) || r.Device != p.Device || r.Expires <= 0 {
		return errors.New("pairing response does not match this device, proof or expiry")
	}
	switch r.State {
	case "pending", "approved", "registered":
		if r.Expires <= now || r.Expires > now+900 {
			return errors.New("invalid or expired pairing response deadline")
		}
	case "denied", "revoked", "expired", "conflict":
	default:
		return errors.New("unsupported pairing response state")
	}
	if poll && r.State == "registered" {
		if !validCredential(r.Credential) || r.Credential == p.Proof {
			return errors.New("invalid registered device credential")
		}
	} else if r.Credential != "" {
		return errors.New("unexpected credential in pairing response")
	}
	return nil
}
func finishPairTerminal(p pendingPair, r pairResponse) (bool, error) {
	switch r.State {
	case "denied", "revoked", "expired", "conflict":
		if e := withPairLock(func() error { return removePendingIf(p) }); e != nil {
			return true, e
		}
		return true, fmt.Errorf("device pairing %s; rerun register explicitly to create a fresh request", r.State)
	default:
		return false, nil
	}
}

// Read only from a local terminal or the explicitly supplied standard input;
// never accept the reusable matching code via flags or persist it in pending state.
func readMatchingCode(in io.Reader, forceStdin bool) (string, error) {
	var data []byte
	var e error
	if in == nil {
		return "", errors.New("matching code required on stdin")
	}
	if f, ok := in.(*os.File); ok && term.IsTerminal(int(f.Fd())) && !forceStdin {
		fmt.Fprint(os.Stderr, "Matching code (hidden): ")
		data, e = term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(os.Stderr)
	} else {
		data, e = io.ReadAll(io.LimitReader(in, 259))
	}
	if e != nil || len(data) > 258 || !utf8.Valid(data) {
		return "", errors.New("invalid matching code input")
	}
	value := strings.TrimSuffix(strings.TrimSuffix(string(data), "\n"), "\r")
	chars := utf8.RuneCountInString(value)
	if chars < 16 || chars > 128 || len(value) > 256 || strings.ContainsAny(value, "\r\n\x00") {
		return "", errors.New("invalid matching code input (16-128 characters)")
	}
	return value, nil
}
func register(args []string, in io.Reader, out io.Writer) error {
	if !isFixture && os.Geteuid() != 0 {
		return errors.New("device registration requires local Linux administrator (no automatic elevation)")
	}
	if runtime.GOARCH != "amd64" && runtime.GOARCH != "arm64" {
		return errors.New("device registration supports Linux amd64/arm64")
	}
	f := flag.NewFlagSet("register", flag.ContinueOnError)
	o := f.String("origin", "", "authorization center HTTPS origin")
	d := f.String("device", "", "proposed device name")
	wait := f.Duration("wait", pairDefaultWait, "maximum approval polling time; 0 submits/checks once")
	codeStdin := f.Bool("code-stdin", false, "read matching code from stdin rather than hidden terminal prompt")
	cancelPending := f.Bool("cancel-pending", false, "remove only this matching local pending proof; no network action")
	if e := f.Parse(args); e != nil {
		return e
	}
	if f.NArg() != 0 || !slug.MatchString(*d) || *wait < 0 || *wait > pairMaxWait {
		return errors.New("invalid registration options; use register -h")
	}
	c, e := newClient(*o)
	if e != nil {
		return e
	}
	if *cancelPending {
		if *codeStdin {
			return errors.New("--cancel-pending does not accept matching-code input")
		}
		return withPairLock(func() error {
			_, exists, e := activePairConfig()
			if e != nil {
				return e
			}
			if exists {
				return errors.New("active device configuration exists; refusing to clear pending state")
			}
			p, e := readPending()
			if errors.Is(e, os.ErrNotExist) {
				fmt.Fprintln(out, "no local pending pairing")
				return nil
			}
			if e != nil {
				return e
			}
			if p.Device != *d || p.Origin != c.origin {
				return errors.New("pending scope differs; specify the original server and device to cancel")
			}
			if e = removePendingIf(p); e != nil {
				return e
			}
			fmt.Fprintf(out, "local pending pairing removed (SHA256:%s). No server request changed; owner must reject/revoke any outstanding proposal or let it expire.\n", pairID(p.Origin, p.Proof))
			return nil
		})
	}
	p, already, fresh, e := preparePair(c, *d)
	if e != nil {
		return e
	}
	if already {
		fmt.Fprintf(out, "device %s already registered at %s (configuration unchanged)\n", *d, c.origin)
		return nil
	}
	id := pairID(p.Origin, p.Proof)
	showFingerprint := func() { fmt.Fprintf(out, "server: %s\ndevice: %s\nfingerprint: SHA256:%s\n", p.Origin, p.Device, id) }
	showFingerprint()
	renewIfStale := func() error {
		if proofFreshForSubmission(p.Proof, time.Now().Unix()) {
			return nil
		}
		next, e := rotateUnsubmittedPair(p)
		if e != nil {
			return e
		}
		p = next
		id = pairID(p.Origin, p.Proof)
		fmt.Fprintln(out, "Unsubmitted pairing fingerprint expired; a new fingerprint was generated.")
		showFingerprint()
		return nil
	}
	timedOut := errors.New("pairing wait timed out; pending proof retained, rerun the same register command")
	// The user's interactive code-entry time does not subtract from the
	// polling budget. Waiting starts on the first network operation.
	deadline := time.Now().Add(*wait)
	call := func(endpoint string, body map[string]string, poll bool) (pairResponse, int, error) {
		var r pairResponse
		reqClient := c
		if *wait > 0 {
			remaining := time.Until(deadline)
			if remaining <= 0 {
				return r, 0, timedOut
			}
			copy := *c.http
			if remaining < copy.Timeout {
				copy.Timeout = remaining
			}
			reqClient.http = &copy
		}
		n, e := reqClient.post(endpoint, body, "", &r)
		if e != nil {
			return r, n, fmt.Errorf("%w; pending proof retained, rerun the same register command", e)
		}
		if n != 200 && n != 201 {
			return r, n, errors.New("unexpected pairing response; pending proof retained")
		}
		if e = validatePair(p, r, poll, time.Now().Unix()); e != nil {
			return r, n, e
		}
		return r, n, nil
	}
	submit := func() (pairResponse, error) {
		// The old fingerprint may be stale after a 404 recovery; re-key before
		// requesting the code. If interactive entry itself takes too long,
		// re-key once more before any new request leaves the device.
		if e := renewIfStale(); e != nil {
			return pairResponse{}, e
		}
		code, e := readMatchingCode(in, *codeStdin)
		if e != nil {
			return pairResponse{}, e
		}
		if e = renewIfStale(); e != nil {
			return pairResponse{}, e
		}
		// Do not send any code on polls or keep it in memory during approval wait.
		deadline = time.Now().Add(*wait)
		body := map[string]string{"device": p.Device, "proof": p.Proof, "os": "linux", "arch": runtime.GOARCH, "code": code}
		r, _, e := call("/api/pair/request", body, false)
		delete(body, "code")
		code = ""
		return r, e
	}
	poll := func() (pairResponse, int, error) {
		return call("/api/pair/poll", map[string]string{"id": id, "proof": p.Proof}, true)
	}
	var r pairResponse
	checkedPoll := false
	if fresh {
		r, e = submit()
	} else {
		var status int
		r, status, e = poll()
		checkedPoll = e == nil
		// Missing unsubmitted proof after network failure/crash is safe to resume:
		// the same private proof requires a new correct matching-code submission.
		if status == 404 {
			r, e = submit()
			checkedPoll = false
		}
	}
	if e != nil {
		return e
	}
	fmt.Fprintln(out, "Approve this fingerprint in the authorization center. Pending does not grant access.")
	for {
		if done, e := finishPairTerminal(p, r); done {
			return e
		}
		if r.State == "registered" && checkedPoll {
			if e = localCommitPair(p, r.Credential); e != nil {
				return e
			}
			fmt.Fprintf(out, "device registered: %s\n", p.Device)
			return nil
		}
		// Approved/registered request responses need one immediate poll to obtain
		// the credential; --wait=0 otherwise performs only a submit/check.
		immediate := !checkedPoll && (r.State == "approved" || r.State == "registered")
		if !immediate {
			if *wait == 0 {
				fmt.Fprintln(out, "awaiting owner approval; run the same register command again")
				return nil
			}
			left := time.Until(deadline)
			if left <= 0 {
				return timedOut
			}
			delay := pairPollEvery
			if left < delay {
				delay = left
			}
			time.Sleep(delay)
			if !time.Now().Before(deadline) {
				return timedOut
			}
		}
		r, _, e = poll()
		if e != nil {
			return e
		}
		checkedPoll = true
	}
}

// Legacy enrollment is intentionally retained, but do not combine two enrollment
// mechanisms using the same device.json. The lock protects the legacy write.
func legacyEnrollmentLock(fn func() error) error {
	return withPairLock(func() error {
		if _, e := readPending(); e == nil {
			return errors.New("pending device pairing exists; finish the same register command first")
		} else if !errors.Is(e, os.ErrNotExist) {
			return e
		}
		return fn()
	})
}
