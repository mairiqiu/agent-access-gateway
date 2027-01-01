# Host ↔ Hub local acceptance fixture

From this candidate repo root on **a disposable Linux test runner**, use Node 24, openssl, npm ci. This listener refuses non-loopback addresses and outbound notification delivery, never reads production credentials, generates its own owner secret, signing key and one-day CA, and creates a **new, nonexistent** mode-0700 state directory. Only its owner should read that directory. Do not point it at a NAS, public hostname, or live DB.

```sh
node hub/v2/interop/serve.mjs --state /tmp/aag-hub-new
# From another terminal, after ready.json exists:
node hub/v2/interop/owner.mjs --state /tmp/aag-hub-new GET devices
node hub/v2/interop/owner.mjs --state /tmp/aag-hub-new POST devices/DEVICE_ID/approve '{}'
```

Read `ready.json` **inside the test runner**: `origin` is ephemeral localhost HTTPS, `ca_file` pins TLS, `pairing_code` is an ephemeral matching code, `hub_public_key` is raw Ed25519 in standard base64. Do not print secret fixture files into CI logs. The Owner CLI accepts the authenticated admin route suffix (see contract) and an optional JSON body, or `-` to read that body from stdin. It never accepts an arbitrary origin. Examples of suffixes: `agents`, `resources`, `policies`, `sessions/<id>/approve`, `requests/<id>/approve`, `requests/<id>/revoke`. See `hub.test.mjs` for request bodies. Retain Host-local allowlist independently. Stop with SIGTERM; remove only the known disposable directory after the test, including temporary CA/owner cookie. Separate OS users must receive only the TLS CA and runtime inputs they need, **never** the owner cookie or TLS private key.

Cross-language wire test (separate trusted Host checkout, Go + Node, no privileges): `sh hub/v2/interop/go-host-smoke.sh /absolute/host/internal/hub`. This copies only the Host client/outcome sources to a disposable directory, exercises the real Go decoder against the TLS fixture and discards all ephemeral keys. It performs no remote shell, mount or privileged operation.
