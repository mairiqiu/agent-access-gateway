# Combined AAG2 browser / Hub / Host acceptance driver

**Test-only loopback infrastructure. Do not deploy this server, install the fixture CA globally, use a real owner password, or point it at a NAS/VPS/public hostname.** No Host installer is run by the browser driver. A separate disposable privileged CI runner owns the real systemd, OpenSSH and crun tests.

## Setup

Use a coherent candidate checkout containing `web/aag2` and the actual `hub/v2` contract `aag-hub/2.0-candidate.2` (verified Hub pin `e154a34268dec06f20e20a3358757d883dfe1619`; UI base `d5ff95310b3cccba105f5102097737a966a7a313`). Alternatively pass an explicit local pinned Hub checkout for the smoke test. From the candidate checkout on an ordinary user in a disposable Linux runner:

```bash
# On the disposable runner only:
sudo apt-get install -y libnss3-tools openssl
npm ci
npx --no-install playwright-core install --with-deps chromium
node scripts/build-aag2-ui.mjs
# Generated: .aag2-ui-build/{index.html,ui.js,ui.css}.
# Do NOT use --fixture in combined acceptance.
```

The existing brand SVG and favicon are loaded from `web/assets`. The portable
`shared/aag2-ui-static.mjs` responder is used by the test server: scoped
management assets, fresh CSP nonce, no logo on the anonymous root. It has no
Node or database dependency. The real deployment must embed/serve the built UI
and enforce its own origin/TLS/auth handling on the integrated Hub; the test
listener is **not** a production Worker or native HTTP host.

## Start the same-origin listener

```bash
repo="$(pwd)"
tmp="$(mktemp -d)"
state="$tmp/hub-state"  # must not already exist; parent must be private
node "$repo/test/aag2-unified/serve.mjs" --state "$state" --hub "$repo" &
hub_pid=$!
# Host harness may wait for "$state/ready.json" before continuing.
```

The listener creates fresh workerd/D1, generates a one-day root CA and
separate IP-SAN server leaf, and uses real pinned Hub code. It binds only
127.0.0.1 on an ephemeral TLS port and blocks all external notification sends.
The original Hub interop `ready.json` and `owner.json` are intentionally
compatible: only the fixture operator reads them. `browser-owner.json` adds the
locally generated ephemeral administrator password and CA digest, mode 0600.
No credentials or CA private keys belong in artifacts or logs.

Existing Host fixture setup can use the actual owner CLI for initial resource,
Agent, and policy declarations:

```bash
node "$repo/hub/v2/interop/owner.mjs" --state "$state" GET devices
```

## Browser-only approval and receipt assertions

Each invocation opens a fresh real Chromium context. A new private temporary
HOME/NSS DB imports **only this fixture CA** using certutil; no system or user
browser CA setting is changed. The HTTPS leaf is verified by Node and Chromium
(`rejectUnauthorized: true`, `ignoreHTTPSErrors: false`), including a negative
untrusted-browser check in the smoke test. The driver signs in by submitting the
actual configured administrator password through the visible login form, uses
the mobile left menu at 390px, opens the exact record detail, reads the scope,
checks that the confirmation button is initially disabled, checks the visible
scope checkbox and clicks the real confirmation button. Every approval must
result in exactly one matching UI-originated admin POST; each receipt assertion
must produce zero admin mutations. No direct approval API call or injected
cookie/CSRF is used by the browser driver.

```bash
browser_owner(){ node "$repo/test/aag2-unified/browser-owner.mjs" --state "$state" "$@"; }
browser_owner device-approve "$device_id"
browser_owner session-approve "$session_id"
browser_owner directory-approve "$directory_request_id"
# The real Host executes this step and signs its actual outcome:
browser_owner assert-directory-mounted "$directory_request_id"
browser_owner privilege-approve "$command_request_id"
browser_owner assert-privilege-completed "$command_request_id"
browser_owner directory-revoke "$directory_request_id"
browser_owner assert-directory-removed "$directory_request_id"
browser_owner session-revoke "$session_id"
browser_owner assert-session-stopped "$session_id"
```

Each exact ID is the 32-hex server-issued identifier. Optional actions:
`privilege-revoke`, `assert-privilege-failed`. The helper polls authenticated
read-only page refreshes for a delayed signed Host report (up to 45 seconds),
never automatically approves a request discovered by name or guessed ID.
"Revoked" or "consumed" alone does not prove the actual runtime is stopped or
the operation completed. The assertion requires the actual UI acknowledgment
state plus recorded report timestamp.

Set `AAG2_BROWSER_WIDTH=320|390|1440` (default 390) for mobile/desktop; optionally
`AAG_BROWSER=/absolute/path/to/chromium`. If requested,
`AAG2_BROWSER_CAPTURES=/absolute/disposable-output-dir` stores checked real
browser screenshots **only after login** of synthetic fixture records. The
fixture CA trust database is removed after each invocation.

The Host integration runner controls the actual SSH/crun workloads and checks
their stdout, file effects and drained cgroups independently. It stops the
listener with SIGTERM and deletes only its own disposable state (including the
temporary CA/owner credentials), after exporting safe screenshots/logs.

## Browser-driver smoke (not an actual Host proof)

```bash
# From this branch with the real UI built and Hub checked out locally:
AAG2_HUB_CHECKOUT=/absolute/path/to/pinned-hub \
  node --test test/aag2-unified/smoke.mjs
```

The smoke test proves the real UI, server, pinned TLS trust (including negative
untrusted browser), actual Hub/D1 approval state machine, exact command-per-action
driver and signed outcome display. Its peer is intentionally synthetic. It
cannot prove real OpenSSH authorization, directory mounting, protected file
access, privilege execution or process termination; those claims require the
separate combined Host installation/SSH/crun run.
