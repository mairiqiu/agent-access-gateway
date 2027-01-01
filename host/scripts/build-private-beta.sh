#!/usr/bin/env bash
# PRIVATE TEST BUILD ONLY. Distribution release gate is deliberately blocked.
# Run in a fresh authorized builder checkout; does not install or invoke the Host.
set -euo pipefail
cd "$(dirname "$0")/.."
test "$(uname -m)" = x86_64
[[ "$(go env GOVERSION)" == go1.24.10 ]] || { echo 'Go 1.24.10 required';exit 1; }
[[ ! -e aag && ! -L aag ]] || { echo 'Refusing existing output; use a fresh checkout';exit 1; }
[[ -d runtimeassets/generated && ! -L runtimeassets/generated ]] || exit 1
if find runtimeassets/generated -mindepth 1 -maxdepth 1 ! -name README.txt -print -quit | grep -q .; then
 echo 'Refusing existing generated assets; use a fresh checkout (no files deleted)';exit 1
fi
bash scripts/fetch-assets.sh --without-fd-probe
[[ ! -e runtimeassets/generated/fdcheck && ! -L runtimeassets/generated/fdcheck ]]
test "$(find runtimeassets/generated -mindepth 1 -maxdepth 1 -type f | wc -l)" -eq 4
export GOOS=linux GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0
go build -buildvcs=false -trimpath -ldflags='-s -w -buildid=' -o aag ./cmd/aag
file aag | grep 'statically linked'
sha256sum aag
go version -m aag
./aag doctor | tee assets/private-beta-doctor.txt
grep -q 'QA-only static C FD probe embedded: false' assets/private-beta-doctor.txt
printf '%s\n' 'PRIVATE BETA BUILT, NOT REDISTRIBUTION-CLEARED. No QA C executable embedded. Do not publish/upload this binary.'
