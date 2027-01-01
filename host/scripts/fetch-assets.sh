#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
test "$(uname -m)" = x86_64
probe=1
if [[ $# -eq 1 && $1 == --without-fd-probe ]]; then
 probe=0
elif [[ $# -ne 0 ]]; then
 echo 'usage: fetch-assets.sh [--without-fd-probe]' >&2;exit 2
fi
if [[ $probe == 0 && ( -e runtimeassets/generated/fdcheck || -L runtimeassets/generated/fdcheck ) ]]; then
 echo 'QA probe already exists; use a fresh checkout for a private beta build (no files deleted)' >&2;exit 1
fi
mkdir -p assets runtimeassets/generated
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -m 700 "$tmp/gnupg"
release=https://github.com/containers/crun/releases/download/1.32
name=crun-1.32-linux-amd64-disable-systemd
curl -fLsS --retry 3 --max-time 150 "$release/$name" -o "$tmp/crun-amd64"
curl -fLsS --retry 3 --max-time 60 "$release/$name.asc" -o "$tmp/crun-amd64.asc"
curl -fLsS --retry 3 --max-time 60 https://raw.githubusercontent.com/containers/crun/1.32/crun.keyring -o "$tmp/crun.keyring"
(
 cd "$tmp"
 sha256sum -c - <<'HASH'
647c77b65c8b2c43eb463eebda3959d9efc24e2aac3a8ac440dd2c75b12ec811  crun-amd64
ce38f889f4a9dafa44de223eac5e453b816c7bd68f6a180fcdf8bd7745680b74  crun-amd64.asc
eae6f68ccf622ef51aaf4295de2f606554db40964109d13d6555055e65475c67  crun.keyring
HASH
 gpg --batch --homedir gnupg --import crun.keyring || echo 'Import reported an error; exact fingerprint and signature verification are still mandatory.'
 gpg --batch --no-autostart --homedir gnupg --status-fd 1 --verify crun-amd64.asc crun-amd64 > status
 grep -q '^\[GNUPG:\] VALIDSIG C2428CD75720FACDCF76B6EA17DE5ECB75A1100E ' status
 file crun-amd64 | grep -q 'statically linked'
)
install -m 0755 "$tmp/crun-amd64" runtimeassets/generated/crun-amd64
runtimeassets/generated/crun-amd64 --version
# Only in an ephemeral CI VM; obtain BusyBox from the already signed Ubuntu APT
# repository. apt-get download verifies the selected package against the
# authenticated index; no use of unsigned downloads or a host shell fallback.
(
 cd "$tmp"
 apt-get download busybox-static=1:1.36.1-6ubuntu3.1
 packages=( busybox-static_*.deb )
 test "${#packages[@]}" -eq 1
 test "$(sha256sum "${packages[0]}" | cut -d' ' -f1)" = 944b2728f53ceb3916cec2c962873c9951e612408099601751db2a0a5d81e0ed
 dpkg-deb -x "${packages[0]}" bb
 if [[ -f bb/usr/bin/busybox ]]; then bin=bb/usr/bin/busybox; else bin=bb/bin/busybox; fi
 file "$bin" | grep -q 'statically linked'
 test "$(sha256sum "$bin" | cut -d' ' -f1)" = dbac288c29ba568459550a2da9e7ae0ded6b1fc728ee9fad3044c44e62d6ac14
 dpkg-deb -f "${packages[0]}" Package Version Architecture
 sha256sum "${packages[0]}" "$bin"
 install -m 0755 "$bin" "$OLDPWD/runtimeassets/generated/busybox"
 if [[ -f bb/usr/share/doc/busybox-static/copyright ]]; then cp bb/usr/share/doc/busybox-static/copyright "$OLDPWD/assets/busybox-copyright"; fi
)
if [[ $probe == 1 ]];then
 cc -static -Os -s -fno-ident -Wl,--build-id=none -Wall -Wextra -Werror -o runtimeassets/generated/fdcheck scripts/fdcheck.c
 file runtimeassets/generated/fdcheck | grep -q 'statically linked'
fi
printf '%s\n' "crun upstream tag 1.32; pinned release digest; verified primary signing fingerprint C2428CD75720FACDCF76B6EA17DE5ECB75A1100E" > assets/build-manifest.txt
GOOS=linux GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0 go build -buildvcs=false -trimpath -ldflags="-s -w -buildid=" -o runtimeassets/generated/aag-guest ./cmd/aag-guest
file runtimeassets/generated/aag-guest | grep -q 'statically linked'
sha256sum runtimeassets/generated/crun-amd64 runtimeassets/generated/busybox runtimeassets/generated/aag-guest >> assets/build-manifest.txt
go version >> assets/build-manifest.txt
if [[ $probe == 1 ]];then
 sha256sum runtimeassets/generated/fdcheck >> assets/build-manifest.txt
 cc --version | sed -n '1p' >> assets/build-manifest.txt
 dpkg-query -W libc6-dev >> assets/build-manifest.txt
else
 printf '%s\n' 'QA-only C FD probe deliberately not built or embedded' >> assets/build-manifest.txt
fi
cat assets/build-manifest.txt
