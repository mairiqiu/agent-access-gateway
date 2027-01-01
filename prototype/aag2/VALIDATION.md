# Real fixture validation

The source-only prototype branch is not a production release.

A full working baseline was verified in an isolated GitHub-hosted Ubuntu
24.04 VM on 2027-01-01 (commit `29eb489`, Linux `7.0.0-1020-azure`, AMD64):
https://github.com/mairiqiu/agent-access-gateway/actions/runs/53159407340 .
The runtime artifact was static crun 1.32, verified against the upstream
detached signature and pinned SHA-256. The composed stripped static ELF
was 12 MB as displayed by `ls -lh`.

Observed output (not simulated):

```
PASS symlink source denied via openat2
PASS nested mount and cross-mount source denied
PASS exact privileged fixture action denied before approval, consumed once, replay denied
PASS unsigned/unapproved session denied
PASS no directory grant / isolated root and workspace
PASS direct OCI initial process FD check
PASS different agent workspace
RO_WRITE_DENIED
PASS approved RO directory
RW_SCOPED
PASS approved RW directory
PASS approved identity cannot select symlink
PASS revoke while descriptor and child are open
PASS after revoke a fresh workspace has no grant
PASS lease expiry kills session
PASS controller loss terminates session
ALL REAL OCI FIXTURE CASES PASSED
PASS standard SSH forced bridge: trusted key without operation approval refused
PASS standard SSH forced bridge: approved Agent entered its isolated OCI workspace
ALL REAL SSH FIXTURE CASES PASSED
```

A subsequent revision adds explicit device identity to signed workspace and
privileged permits, a negative cross-target grant test, and actual
effective-capability/no-new-privileges/seccomp checks. Check the latest
prototype-branch workflow for those additional assertions.

## Limits

No real NAS, VPS, Windows device, Cloudflare Worker, D1 database, production
credential, main-branch workflow, or system SSH account was touched.
The SSH fixture uses a separate loopback daemon, private mount namespace
and temporary `/run` tmpfs, temporary host/client keys and an existing
ordinary disposable VM account. No system sshd restart or persistent
account/configuration change.

Linux 5.10 compatibility is **not established**: this implementation
requires cgroup v2 and `cgroup.kill`, which older kernels may lack.
The fixture maps synthetic UIDs and owns its own host data; production
grants must respect the real host owner's DAC and require explicit,
reviewed UID/ACL strategy without silently changing ownership of user files.
The production device enrollment, robust per-key/session identity proof,
controller adapter, policy/UI, durable daemon/recovery, general typed
privileged executor, and systemd install/uninstall remain to be implemented
and reviewed.
