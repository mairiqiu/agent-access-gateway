# AAG Host beta redistribution-readiness audit (BLOCKED)

**No executable is published from this branch.** The earlier validated Host
source candidate remains `7c68ac3cd34f75bbce1639fcf7664c1aeca688b0`.
A private isolated regression build is not a legally cleared distribution.
The scripts collect real source/provenance and intentionally leave the
[distribution gate](STATUS.json) blocked until independently reviewed exact
corresponding-source, dependency notices and relinking obligations are met.
Do not upload the locally built runtime to GitHub Releases, send it to another
recipient, or deploy it to NAS/VPS through these readiness jobs. This is an
engineering evidence record, not a legal determination.

For the completed audit, exact test hashes, source-only evidence receipts,
and next controlled-build proposal, see [RESULT.md](RESULT.md). The actual
locked crun rebuild differed from the tested signed binary; no binary
redistribution is cleared.

## Single executable design

The target remains a single static Linux/amd64 `aag` executable. Host executes
separate, signed/pinned crun and BusyBox programs from verified embedded bytes;
it does not link to libcrun as a Go/C library. It includes AAG's own Go guest
helper, Go runtime and Go libraries. The earlier QA-only static C fdcheck probe
is deliberately absent from the private beta binary: it is compiled only in
separate correctness tests, not needed on an installed target. The actual
probe source remains in `host/scripts/fdcheck.c` under the repository MIT
license. The validated 7c68ac3 run logged QA probe SHA256
`a4d41370e7e1d1fdb03a6ce6aeb0597a48d41de308732053e214b265625f126c`, GCC
`13.3.0-6ubuntu2~24.04.1`, glibc development package `2.39-0ubuntu8.12`;
that historical QA binary is not being distributed. Absence of this probe
is explicitly indicated by `doctor` and by the beta 5.10 test (only the direct
FD checker is skipped, earlier 7c68ac3 QA evidence retained).

On a fresh authorized **disposable private builder** with Ubuntu signed index
and Go 1.24.10 (no existing generated assets), the source-only test recipe is:

```sh
cd host
bash scripts/build-private-beta.sh
```

The resulting local `aag` is for the isolated builder's private tests only, not
redistribution. It verifies exact pinned crun/BusyBox artifacts, checks no C
probe is embedded, builds a static executable and prints SHA256 and Go module
metadata. No target-side Docker/crun install is needed when the actual release
is later cleared. The separate CI exercises actual systemd/SSH/Hub and real
Debian 5.10 private beta behavior; no compiled binary is uploaded.

## Source/provenance inventory and remaining evidence

| Component | Exact pin and evidence | Outstanding |
|---|---|---|
| crun | 1.32, commit `c5854df6fcc308c181a2381db570f953935132c3`; tested signed binary SHA256 `647c77b65c8b2c43eb463eebda3959d9efc24e2aac3a8ac440dd2c75b12ec811`; source tar `7ee9404fddd0def1ad6d2e9de9db0e0afb998a14919d9320447122611386b2bb`; source asc `b6f3751d1197bcdcecce3f80ce7a01a56b1528bb42bb62d308b6f41167601874`; pinned upstream signature fingerprint `C2428CD75720FACDCF76B6EA17DE5ECB75A1100E` | Signed dist tar is not all static library source. Exact upstream Git submodules and locked Nix recipe, source closure, actual linked object map and relink/rebuild proof still require review. |
| crun dependencies | upstream 1.32 `flake.lock` pins nixpkgs `1d060086d60cb76a40cf37109f979d88a5bd6396`, NAR `sha256-jQp1wKvbwWdLBASTXkSi/VYmDJ5AbBi1WvcMt9HWJC8=`. `nix/derivation.nix`, `flake.nix`, `build-aux/release.sh` describe static glibc, libcap, libseccomp, json-c, libcriu (amd64 CRIU enabled), compiler/runtime and potential protobuf-c/libnl/libnet dependencies; this named list is not a proof of every linked object. | Evaluate exact derivation, bounded rebuild comparison, inventory source patches and linked closure. If any source is unavailable or link map missing, do not mark cleared. |
| BusyBox | Ubuntu `busybox-static=1:1.36.1-6ubuntu3.1`, signed archive package SHA256 `944b2728f53ceb3916cec2c962873c9951e612408099601751db2a0a5d81e0ed`, embedded binary SHA `dbac288c29ba568459550a2da9e7ae0ded6b1fc728ee9fad3044c44e62d6ac14`. Official [Launchpad build 28868119](https://launchpad.net/~ubuntu-security-proposed/+archive/ubuntu/ppa/+build/28868119) `.buildinfo` contains exact tested .deb SHA; build date 2024-08-14. | Exact authenticated source package with packaging patches and config; historical runtime sources below; review compiler runtime. |
| BusyBox static libs | Official matched `.buildinfo`: glibc `2.39-0ubuntu8.2`, GCC/libgcc-13-dev `13.2.0-23ubuntu4`, libcrypt-dev `1:4.4.36-4build1` installed. Public exact build log includes `-static -static-libgcc`, final optional library `resolv` (glibc); libcrypt was among tried libraries, not final list. | Verify archived **exact** source, not current builder libc or inferred version. Buildinfo hash association is corroborated by signed archive binary; individual buildinfo signature not verified. Complete source/patch/link/relink review remains. |
| Go runtime/libs | Official Go `1.24.10.src.tar.gz` SHA `34000dcc47a517b78fcf2657ee7d033328a57079fe60c4ed8b7b84260d1d19d3`; host/go.sum module ZIPs authenticated by Go checksum verification (`x/sys v0.38.0`, `x/crypto v0.45.0`, `x/term v0.37.0` where present). AAG source exact Git revision with MIT and build scripts. | Include license/copyright/patent notices and exact module zip/checksums; don't remove originating MIT notice. |

Upstream primary references: [crun release/source/signatures](https://github.com/containers/crun/releases/tag/1.32), [exact crun build recipes](https://github.com/containers/crun/tree/1.32), [Ubuntu busybox source](https://packages.ubuntu.com/source/noble/busybox), [Ubuntu signed archive verification](https://documentation.ubuntu.com/security/software-integrity/archive-verification/), [Ubuntu snapshot service](https://snapshot.ubuntu.com/), [Go release checksums](https://go.dev/dl/), [GPLv2](https://www.gnu.org/licenses/old-licenses/gpl-2.0.html), [LGPLv2.1](https://www.gnu.org/licenses/old-licenses/lgpl-2.1.html). License texts are taken from signed upstream source/official packages, not reconstructed from web excerpts.

## Audit artifacts, not beta distributions

The dedicated feature-branch workflow has five isolated jobs:

1. Build the private no-C-probe single ELF and real modern Host/SSH/Hub
   regression in fresh runner. No binary upload.
2. Build the private beta and actual offline Debian 5.10 QEMU (C probe-specific
   assertion explicitly skipped for this variant, previous QA build retained).
3. **Primary source evidence only**: signed crun source archive/key/signature,
   exact upstream Git incl submodules and Nix recipes, authenticated Ubuntu
   BusyBox source and patches from signed APT source index, Go full source and
   checksum-verified module ZIPs, MIT/GPL/LGPL/OCI/Go/package notices, exact AAG
   source archive and a SHA256 manifest.
4. **Historical BusyBox dependency candidates**: official exact buildinfo and
   static link excerpt, matched package digest, then exact recorded glibc/GCC/
   libxcrypt source versions from current signed release pocket or specific
   historical signed snapshot. Historical snapshot availability is not
   permanent; a missing version is a blocker, never use an unrelated newer one.
5. **Nix source provenance only**: separate disposable source audit evaluates
   exact upstream pinned Nix graph, archives matching locked Nixpkgs source and
   recognized candidate input sources/patches where available, makes a bounded
   upstream binary rebuild comparison, records hashes/failures. A matching
   rebuild still does not prove complete linked-object correspondence by
   itself. The Nix container is used only on disposable build runner, never
   the installed Host machine.

Every evidence archive is labelled INCOMPLETE. Public CI artifacts contain only
source/provenance/selected public upstream build metadata, not AAG or pinned
third-party runtime executables, real keys, passwords, or private device logs.
The `check-distribution.py` gate has no override or publishing action. It
must refuse until a separately reviewed source correspondence manifest and
license/relinking obligations are satisfied. An incomplete signed source
closure is not fixed by simply linking to third-party sites or keeping an
unpinned download recipe.

## Release gate requirements (before any distribution)

- Match complete exact source and patches to each distributed executable's
  actual static linked-object set (including GNU C/GCC runtime and all other
  linked libraries). Include build/installation control scripts, headers or
  interface sources as required, and verified rebuild/relink material. Neither
  stripping nor embedding the separate programs removes their license terms.
- Keep applicable full license/copyright/notices, any exceptions, and supply
  complete corresponding source alongside the matching binary or equivalent
  access under the applicable licenses. Independent reviewer should determine
  aggregate vs combined work treatment and LGPL relinking/replacement
  requirements for the self-contained packaging. Originating MIT license is
  retained; do not change repository license automatically.
- Produce a versioned source bundle, binary checksum(s), build provenance and
  a repeatable build from those actual sources; review the exact pair before
  any publication. Missing source or uncertain rights blocks distribution.
- Never publish the QA C probe as part of the installable beta. No release tag,
  production Worker/D1 deployment, NAS/VPS install, existing account or SSH
  modification is authorized by this branch.
