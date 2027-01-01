# AAG 2.0 integrated candidate

This is the independently assembled **non-production** V2 source tree. The
legacy root Worker/CLI remain in repository history but are not built, started,
or used by this candidate's acceptance workflow. No old database compatibility
or data migration is implied. The exact independent component parents are in
the merge commit; Host, Hub and UI are compiled from this same checkout, not
mock API or cross-branch source substitution.

- `host/`: one static Linux/amd64 Go Host with verified sealed crun and BusyBox;
  installer, systemd-owned cgroup, locked transport account, real SSH proof,
  per-identity workspace, exact RO/RW scope and signed outcomes.
- `hub/v2/`: portable signed HTTPS approval API and independent D1/SQLite schema.
- `web/aag2/`, `shared/aag2-ui-static.mjs`: authored V2 pages over official
  Soybean Admin layout/theme and Naive UI, with shared static route/CSP responder.
- `test/aag2-unified/`: ephemeral loopback HTTPS using the actual Hub source,
  fresh D1 emulator, generated CA/owner fixture password, and real Chromium.
  Browser uses a private imported CA and does not bypass TLS. No production host,
  Worker secrets, owner password, or account credentials.

## Real integrated acceptance

The `AAG2 coherent source integration acceptance` workflow runs only on
`feature/aag2-integration` with read-only repo permissions. It verifies actual
Hub and Go signed protocol, builds the real UI (not synthetic fixture adapter),
then installs the actual static Host in a disposable GitHub VM, pairs it with a
local real Hub, registers two Ed25519 Agent identities, and performs real
OpenSSH login through the guarded transport account. Human-equivalent actual
browser clicks (desktop 1440 and mobile 390) approve/revoke devices, sessions,
directory grants and one typed privilege; the browser also observes Host-signed
physical mount/stop/command receipts. The fixture verifies no guest starts
before owner approval, unknown key and cross-identity session refusal,
per-identity workspaces, RO/RW scope (separate actual kernel job), no inherited
FDs, one-shot replay denial, old-FD termination, removal, TTL, Hub loss and
exact-owned uninstall. Initial resource/Agent/policy fixture setup uses the
same real Hub owner API; no fake transport response is substituted.

The independent offline QEMU job boots a verified Debian 5.10.0-32-amd64
kernel, tests actual `crun` and freezer+pidfd revocation without `cgroup.kill`.
Modern systemd+SSH+browser integration uses the separately provisioned Ubuntu
hosted runner. The combination does not certify every NAS kernel or OpenSSH/PAM
configuration. Check exact CI outcomes before presenting any test as passed.

The integrated builder verifies exact crun/BusyBox input digests and the signed Debian test kernel package, logs build provenance, and compares two candidate Host builds on the same disposable builder. The UI-only generated module is under its compressed size budget. The selected SVG logo/favicon are verified byte-for-byte by a real local Worker route. This does not yet claim reproducibility across different distribution toolchains.

No `wrangler deploy`, production D1 migration, release artifact, NAS/VPS access,
or main ref change is included. A real deployment, owner-configured authentication
secrets, notification providers, signed redistributable binary licensing,
account/SSH preflight on each actual machine, and staged live acceptance still
require separate review. The portable static route responder is shared with
local TLS acceptance; a final Cloudflare static asset binding/deploy configuration
must be explicitly validated before deployment.

Component source pins:

- Host: `cc9b862178ce1d2a9834fcb81b012641e4ea225e`
- Hub: `e154a34268dec06f20e20a3358757d883dfe1619` (including `worker/notifications.mjs`)
- UI: `359a3dc65dc34530dc900a5b616217db6171d0db` (UI d5ff9531 plus shared static responder/test harness)
