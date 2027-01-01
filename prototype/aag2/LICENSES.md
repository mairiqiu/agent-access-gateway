# Prototype dependency and distribution notes

This source-only experimental branch references the independently published
crun 1.32 static AMD64 release (the `disable-systemd` variant, because the
fixture uses a private cgroupfs subtree). Verified upstream keyring, detached
signature, full signing fingerprint and binary SHA-256 are pinned in
`scripts/fetch-assets.sh`; the runtime also checks the embedded crun digest.

- crun upstream: https://github.com/containers/crun/tree/1.32
- Source release: https://github.com/containers/crun/releases/tag/1.32
- Signed corresponding source archive:
  https://github.com/containers/crun/releases/download/1.32/crun-1.32.tar.gz
  (SHA-256 7ee9404fddd0def1ad6d2e9de9db0e0afb998a14919d9320447122611386b2bb)
- License texts: https://github.com/containers/crun/tree/1.32
  (GPL-2.0, LGPL-2.1, and bundled component licenses)
- BusyBox static shell: distribution-authenticated Ubuntu `busybox-static`
  package; the exact Debian package version and digests are logged in CI.
  BusyBox is GPLv2: https://busybox.net/downloads/copyright.txt .
  Ubuntu package source and packaging metadata: https://launchpad.net/ubuntu/+source/busybox .

The test runner builds the embedded binary **for its own disposable test use**,
does not upload that binary as an artifact, and no third-party executable is
committed. A general downloadable release must first bundle applicable license
texts, the exact corresponding source and build instructions for crun, BusyBox
and linked dependencies (including GPL/LGPL obligations), and reproducible
build provenance. This branch deliberately does not publish a release.

The fixture-only fdcheck probe is built from included scripts/fdcheck.c using the runner's static C library. No probe or composed executable is distributed by CI. Account for exact statically linked C library source and licenses before a downloadable release.
