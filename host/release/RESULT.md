# AAG Host private beta: source-readiness results and release blocker

**RED / NOT CLEARED FOR DISTRIBUTION.** This is an engineering record and a
controlled-build proposal, not a legal opinion. No beta executable was
uploaded, attached, published or deployed. Only source/provenance evidence
was uploaded by the explicitly isolated jobs below. There is no release tag.

## Reproducible acceptance record

- Previously unified, tested Host/Hub/Soybean UI baseline:
  [`7c68ac3cd34f75bbce1639fcf7664c1aeca688b0`](https://github.com/mairiqiu/agent-access-gateway/tree/7c68ac3cd34f75bbce1639fcf7664c1aeca688b0).
  [Unified CI run 53167713977](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53167713977)
  remains the untouched QA acceptance baseline.
- Private beta variant and source-audit implementation tested at
  [`07f660d07cd7753240090982fed9db2ea953b9ca`](https://github.com/mairiqiu/agent-access-gateway/tree/07f660d07cd7753240090982fed9db2ea953b9ca).
  [CI run 53170377097](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097)
  completed on 2027-01-01 UTC: **4 jobs passed, 1 failed**.
- Both independent fresh runners assembled the same static Linux/amd64 ELF
  from pinned inputs: SHA-256
  `749c06e3c19500676cbd1e755410cbad7a55258123e7cbc2125b9990f448eeb2`.
  This proves repeatable **assembly** from the verified pinned vendor bytes,
  not reproducibility of all upstream static dependency sources. Both jobs
  explicitly verified that the QA-only C fdcheck executable was absent.
  It is not part of the private beta; the original QA-only C source and
  previous test binary evidence remain available at the unified baseline.

| Job | Verified result |
|---|---|
| [Modern Host regression](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/job/164650908412) | PASS. Real disposable Linux systemd/OpenSSH/Hub TLS/D1, authenticated pending device/session approval, unknown key denial, exact RW mount, scoped one-shot fixture metadata command, signed execution acknowledgments, kill old FD holders on revoke/expiry, isolated identities, cross-identity resume denial, SFTP/forwarding denial, Hub outage fail-closed, exact uninstall and original account/SSH byte preservation. |
| [Actual Debian 5.10 kernel](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/job/164650908996) | PASS. QEMU Linux 5.10 with crun, absent cgroup.kill, freezer/pidfd revocation, nested mount/symlink rejection, non-root/private workspace, RO/RW, old FD/child revocation and fresh mount namespace. Only the deliberately omitted standalone QA C probe assertion is skipped; its previous 7c68ac3 evidence still stands. |
| [Primary source evidence](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/job/164650908689) | PASS. Pinned upstream crun source signature and exact Git/submodules/recipes, Go exact source/module checksums, authenticated Ubuntu BusyBox source and original notices, AAG exact source archive. |
| [BusyBox historic source evidence](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/job/164650908770) | PASS. Exact official publication/buildinfo matches the pinned .deb checksum, original static link invocation found, exact historic dependency source packages staged. |
| [crun locked Nix provenance](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/job/164650909065) | **FAIL / BLOCKED.** Upstream locked derivation evaluation and bounded private rebuild reached actual rebuilt bytes, but the rebuilt crun SHA-256 did **not** match the pinned signed crun. The later candidate-source collection exited 1, while a partial evidence archive uploaded successfully. Neither a complete static linked-source closure nor byte correspondence has been established. No new binary replaces the tested input. |

## Source-only evidence receipts (temporary CI retention)

All archives below are explicitly marked INCOMPLETE; their seven-day CI
retention is not an offer of durable corresponding-source access for a
published binary. They are evidence, not installation packages.

| Artifact | CI ZIP SHA-256 | Bytes |
|---|---|---:|
| [Primary source evidence 18413263777](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/artifacts/18413263777) | `1edc085508b8b1d368ddb15df5aef67df00fb85908a63c49ea80e045ddc09269` | 40033711 |
| [BusyBox buildinfo/historical sources 18413968358](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/artifacts/18413968358) | `66915164a30acaee1a771c67e433f6fb018b081f3b8f6545aacadc3fd9c58e70` | 114006233 |
| [Partial crun Nix source provenance 18413503208](https://github.com/mairiqiu/agent-access-gateway/actions/runs/53170377097/artifacts/18413503208) | `bd4a428dcff4a296b066ba03085b3ddc1b0490edc0713aa6bd9b529524392183` | 57664225 |

Each successful source collector includes its file-level checksum manifest.
The failed Nix collector is partial; its archived inputs and rebuild-status
files are evidence only, and the job must not be treated as successful just
because upload succeeded.

### Exact source provenance established

- **crun 1.32** source archive SHA-256
  `7ee9404fddd0def1ad6d2e9de9db0e0afb998a14919d9320447122611386b2bb`;
  detached signature SHA-256
  `b6f3751d1197bcdcecce3f80ce7a01a56b1528bb42bb62d308b6f41167601874`.
  Verified full signing-key fingerprint
  `C2428CD75720FACDCF76B6EA17DE5ECB75A1100E`; Git source exact
  `c5854df6fcc308c181a2381db570f953935132c3` plus pinned submodules/Nix recipes.
  Pinned vendor runtime SHA-256
  `647c77b65c8b2c43eb463eebda3959d9efc24e2aac3a8ac440dd2c75b12ec811`.
  Nixpkgs lock rev `1d060086d60cb76a40cf37109f979d88a5bd6396`,
  NAR `sha256-jQp1wKvbwWdLBASTXkSi/VYmDJ5AbBi1WvcMt9HWJC8=`.
  A signature verifies the sourced bytes; it does not alone establish
  corresponding source of every static library object in the release.
- **BusyBox** pinned Ubuntu `busybox-static=1:1.36.1-6ubuntu3.1`, signed
  package SHA-256
  `944b2728f53ceb3916cec2c962873c9951e612408099601751db2a0a5d81e0ed`;
  extracted executable SHA-256
  `dbac288c29ba568459550a2da9e7ae0ded6b1fc728ee9fad3044c44e62d6ac14`.
  Official [Launchpad build 28868119](https://launchpad.net/~ubuntu-security-proposed/+archive/ubuntu/ppa/+build/28868119)
  buildinfo contains the exact independently authenticated package hash.
  Its public build log corroborates `-static -static-libgcc`, final optional
  library `resolv` (glibc); libcrypt was tried but absent from that final
  optional library list. The individual buildinfo signature was not verified;
  association is from official HTTPS and independent signed archive checksum.
  Exact signed-source inputs staged: `glibc=2.39-0ubuntu8.2` from 2024-08-14
  snapshot; `gcc-13=13.2.0-23ubuntu4` and
  `libxcrypt=1:4.4.36-4build1` from signed release pocket. Original packaging
  patches/configuration captured. Exact linked member map, complete relevant
  notices/exceptions and rebuild/relink review still required.
- **Go 1.24.10** official source archive SHA-256
  `34000dcc47a517b78fcf2657ee7d033328a57079fe60c4ed8b7b84260d1d19d3`,
  module ZIPs validated against `go.sum`, exact AAG Git archive and originating
  MIT notices captured. C probe omitted from the beta; no claim that QA build
  libc version is the BusyBox historical libc version.

## Why the release gate stays closed

The exact signed crun source archive and pinned Nix expressions are a useful
start but do not identify and reproduce every source object statically linked
into the already tested vendor executable. The actual rebuild discrepancy is
a concrete unresolved evidence failure, not something to waive with an
upstream link or another digest. BusyBox exact historic input packages now
exist, but final linked-object/exception/notices/relink analysis is still
required. Full source and build/relink material, permissions and notices must
be reviewed for the particular packaging (separate executable programs
embedded into the same ELF). In particular, do not assume aggregation or
automatically change AAG's MIT license; obtain independent licensing review.
The single-executable convenience does not remove source/license obligations.
`check-distribution.py` continues to exit 3, and the [machine-readable status](STATUS.json)
remains false. No distribution workflow, tag, package, test binary attachment,
production Worker/D1 change or real NAS/VPS installation is authorized.

## Proposed next iteration: controlled source-origin builds (not executed)

Instead of making unbounded attempts to reverse-engineer a vendor static
release's linking provenance, produce a **new** separately versioned candidate
using controlled own builds of the exact signed source (or explicitly chosen
updated signed-source versions). Preserve the existing tested SHA and do not
silently replace its embedded programs. This requires a new isolated
acceptance pass before any integration or release.

1. Start an independent candidate from `7c68ac3`/the source-readiness branch.
   Lock the exact crun release source, submodules, verifiable Nix source and
   source archives, patches, compiler/toolchain, build image digest and build
   flags. Prefer a minimal supported configuration only after showing that
   omitted optional features are not required (e.g. unused checkpoint/restore
   support); never remove required seccomp, namespace, cgroup/revocation or
   permission controls. Keep x86_64/Linux scope explicit. Review library
   linkage choices rather than guessing or removing security dependencies to
   reduce the license list.
2. Build crun from that controlled source and capture final verbose compiler
   and linker invocation(s), link map, archive-member traces (such as
   linker map/trace/cref), configured headers, patches, license inventory
   and exact source digest for each member. Record glibc/compiler runtime
   and all actually linked library members, including transitive static
   dependencies; do not equate installed packages with linked objects.
   Repeat for BusyBox from a verified exact source and config. A source not
   found, ambiguous object provenance or unavailable link/relink material is
   a hard blocker. Retain the source/patch/recipe inventory alongside the
   output manifest, not just a future download URL.
3. Verify two independent fresh builds using that manifest. Pin new output
   hashes in a separate private candidate, sign our own provenance (not the
   upstream signature on different bytes), include the exact Go/source
   modules and preserve the no-QA-probe single-file build.
4. Re-run the **full** unified acceptance for the changed embedded bytes:
   modern real systemd/OpenSSH, actual Debian 5.10 kernel/QEMU, signed Hub
   leases/actions, actual browser approvals and receipts, device/key/session
   checks, mounts/RO/RW/revoke/TTL/open FD/descendants/Hub outage, installer
   rollback and uninstall. Review logical and physical-device limitations
   explicitly. No real hardware changes without separate authorization.
5. Assemble durable, versioned complete corresponding source, notices,
   build/install/control/replacement/relink instructions and any other
   required materials for one independently reviewed candidate. Supply
   matching binary/source digests and independently verify the exact pair,
   including GPL/LGPL obligations, exceptions and originating MIT notices.
   The eventual user executes one `aag` ELF (no target-side Docker or manual
   crun install); the corresponding-source package can be supplied alongside
   it as a separate download. Do not rely on short-lived CI artifacts for
   final source access. Publication remains a separate reviewed and authorized
   action; no automatic gate change merely because tests pass.

No additional heavy CI run was initiated for this proposal. The evidence and
tested source remain unchanged, and nothing was installed on actual devices.
