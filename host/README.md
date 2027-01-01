# AAG Host 2.0 isolated candidate

**Pre-release security candidate; not a production installer.** This branch is independent of the old 0.x protocol and production Cloudflare/D1. Build/test on a fresh disposable Linux VM only. Do not install on an existing NAS/VPS without an explicit reviewed acceptance and appropriate source/license release.

## Design

```text
Owner browser --> Hub approval API (HTTPS, D1 adapter in candidate)
                      ^          ^
                      |          | signed device/session leases and outcomes
                      |          |
Agent's standard SSH ---> OpenSSH ---> locked agent transport account
                          | root key check / unique forced-command nonce
                          v
              root daemon (systemd-owned cgroup v2 boundary)
                           | verified static crun + per-agent UID mapping
                           v
                   small non-root OCI workspace
                   /workspace (own persistent files)
                   /aag/grants/<resource-id> (only approved directories)
                   /aag/control.sock (narrow requests/typed actions)
```

SSH data travels **directly** to the Host; Hub only handles policy, approvals,
leases, and audit. Standard SSH uses a public-key challenge; the Host's root-only
key lookup verifies the fingerprint with the Hub and supplies a per-attempt
forced-command nonce. Only after OpenSSH proves possession can the locked
transport executable submit it. No personal account `authorized_keys` entry,
agent password, root shell, general sudo, SFTP, forwarding or direct raw ADB.
The Hub device pairing code permits a **pending** registration, not trust; the
operator approves device and Agent, then session and specific grants separately.

The runtime is a single Linux/amd64 Go executable with embedded, pinned signed
crun 1.32, a distribution-authenticated static BusyBox, and small static guest
client. crun's upstream sealed-memory-file protection is preserved; the source
binary is verified at build time and its embedded digest checked before use.
The host never remounts an existing `noexec` filesystem. User/PID/mount/network/
IPC/UTS/cgroup namespaces, empty caps, no-new-privileges, and seccomp apply;
AF_UNIX is the only guest socket family. The minimal guest is deliberately not
a full distribution or network-connected development container. No Docker or
separately installed OCI runtime required. This security-sensitive candidate is
not equivalent to a VM against an unknown kernel vulnerability.

## Test and inspect

CI is pinned to the **feature branch only**; no deployment credentials, no
production mutations. `aag doctor` and `aag install --dry-run` do not change the
machine. The integrated runner verifies exact pinned BusyBox package and
embedded binary SHA-256, crun signature/digest and repeat-build equality on
the same builder; toolchain versions are logged. The disposable installer requires x86-64 Linux, systemd PID 1,
cgroup v2 with memory/pids, user namespaces, clone3 with atomic cgroup placement,
pidfds, openat2, and standard OpenSSH with a compatible existing configuration
and PAM policy. Root-owned non-writable system parents and executable
`/var/lib` are required. There is no fallback to an unconstrained workload.

```sh
# In a fresh throwaway VM ONLY:
cd host
bash scripts/fetch-assets.sh
GOOS=linux GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 go build -buildvcs=false -trimpath -ldflags='-s -w -buildid=' -o aag ./cmd/aag
./aag doctor
./aag install --dry-run
sudo ./aag install --apply
sudo aag status
sudo aag service status
sudo aag logs --lines 50
sudo aag sessions
sudo aag uninstall --dry-run
# Preserve AAG configuration/workspace by default:
# sudo aag uninstall --apply
# Explicitly erase only AAG-owned data after reviewing the dry-run:
# sudo aag uninstall --dry-run --purge-data && sudo aag uninstall --apply --purge-data
```

`install --apply` adds its own locked `agent` user/group, reserved subordinate
UID/GID range, exact SSH match drop-in, service, executable and manifest. It
refuses existing conflicting files/accounts or unsafe parent modes; does not
modify personal SSH keys, enable a root shell, or relax existing SSH policies.
It validates syntax/effective SSH settings and reloads an already-active SSH
unit only. The owner can inspect the exact installation plan and rollback
journal. Tampered owned files or ambiguous ownership are preserved/rejected,
not silently overwritten or removed. An existing conflicting SSH Match/CA,
account, subordinate range or PAM/access policy must be reviewed before install.
The candidate has no live host upgrade/reconfigure workflow yet.

## Pair and approve

Run `sudo aag pair --hub https://YOUR-HUB --name TEST-HOST` and supply the
matching code via stdin; `--hub-key-pin` and `--ca` allow explicit trust pinning
(the real TLS fixture generates an ephemeral CA). The local root-private
Ed25519 device identity is independent of SSH Agent keys. Obtain device, Agent
and resource IDs through the Hub owner UI / API. In the fresh fixture, owner
approves the pending device, registers the Agent's Ed25519 SSH public key,
and creates explicit ask policies for the device+Agent. No password is passed
on the SSH client or put in this source.

```sh
# Host root owner: resource ID and path must match its Hub counterpart exactly.
# Configure only a dedicated disposable fixture export, never arbitrary NAS data.
sudo aag config allow-directory --id RESOURCE_ID --path /absolute/test/export --mode rw
sudo aag config allow-action --id ACTION_ID --action fixture-stat
sudo aag service restart

# Agent: the normal SSH client, with a properly verified host key.
ssh -T -i ~/.ssh/test-key agent@TEST-HOST 'id; aag resources'
# The first session waits for real owner approval; no guest exists before it.
ssh -T -i ~/.ssh/test-key agent@TEST-HOST 'aag-resume SESSION_ID -- aag request directory RESOURCE_ID rw 180'
# Approve the request through the owner UI, then reconnect explicitly:
ssh -T -i ~/.ssh/test-key agent@TEST-HOST 'aag-resume SESSION_ID -- ls /aag/grants/RESOURCE_ID'
```

No directory is implicitly mapped. Host and Hub must independently allow the
same exact resource+canonical absolute path+mode. The source is opened with
openat2 without symlink/magic-link traversal, pinned by descriptor, rejects
nested mounts, and uses non-recursive bind mounts. Grants are no-suid/no-dev/
noexec; RO cannot write. No arbitrary source chmod/chown is performed: a
filesystem's normal permissions/ACLs must already permit the assigned mapped
UID. Exposing an existing directory must be an informed host owner action.
Workspace identities use disjoint subordinate UIDs, not the shared transport
UID. Grant addition/removal never mutates a running guest mount namespace in
place: stop the complete workload cgroup and reconnect for a fresh namespace.
This deliberately does not preserve open file descriptors or silently replay
commands. Hub signed leases are short and renewed with bounded heartbeat;
offline/refused/expired grants stop the workload. Modern cgroup.kill or a
frozen-cgroup/pidfd termination path verifies `populated=0`; if cleanup cannot
be confirmed, new work is blocked rather than weakening isolation.

`fixture-stat` only reports fixed root-private marker metadata, never contents.
It requires a specific atomic one-shot consume from Hub, receives no arbitrary
argv/path/environment, and cannot be replayed. This demonstrates authorization
mechanics; **not general sudo** or production privileged actions. Actual mounted,
removed, completed/failed, and stopped observations are signed to the Hub
separately from its desired/approval state. Locally queued receipts are bounded;
failed/unreachable receipts are not advertised as successful. Host takes the
more conservative path if a lease cannot be renewed.

## Acceptance checkpoints

- `host-modern`: actual cgroup lifecycle + actual isolated crun, UID/caps/seccomp,
  no host FD inheritance, no grant, RO/RW, revoke old FD/child and fresh guest.
- `kernel-510`: boots a signed Debian Bullseye **5.10.0-32-amd64** kernel offline
  in QEMU, repeats actual cgroup and crun tests. Signed package version
  5.10.223-1. This does **not** establish compatibility with every NAS build.
- `host-systemd`: real VM installation rollback, locked account, real loopback
  HTTPS Hub/D1 emulator from a pinned Hub commit, standard OpenSSH login, actual
  pending approval, directory and typed action, revoke and exact-owned uninstall.

See the GitHub workflow run linked from the branch for actual per-job results.
A failed test remains a blocker, not a feature claim. A successful VM is not
proof that the real NAS is ready; perform a separately authorized read-only
`doctor` and staged acceptance before any actual install. No production deploy
or release artifact from this branch. See [LICENSES.md](LICENSES.md).
