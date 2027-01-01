#!/usr/bin/env bash
# Collect authenticated primary/source evidence in a FRESH directory. This is
# intentionally source-only, incomplete until static-link closure is verified.
set -euo pipefail
cd "$(dirname "$0")/../.."
repo="$PWD"
[[ $# == 1 && $1 == /* && $1 != / && ! -e $1 && ! -L $1 ]] || { echo 'absolute fresh output required';exit 2; }
out="$1"
umask 077
mkdir -m700 "$out"
mkdir -m700 "$out/crun" "$out/busybox" "$out/go" "$out/notices"
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
fetch(){ curl --proto '=https' --tlsv1.2 -fLsS --retry 2 --max-time 120 "$1" -o "$2"; }
check(){ printf '%s  %s\n' "$1" "$2" | sha256sum -c -; }
cat > "$out/INCOMPLETE-NOT-FOR-DISTRIBUTION.txt" <<'MARK'
PRIMARY SOURCE EVIDENCE ONLY. NOT A COMPLETE CORRESPONDING-SOURCE BUNDLE.
No AAG or third-party compiled runtime executable is staged by this script.
Even success does not establish complete static-link closure or legal clearance.
MARK
cp host/release/STATUS.json "$out/STATUS.json"
cp LICENSE "$out/notices/AAG-MIT.txt"
git rev-parse HEAD > "$out/AAG-source-commit.txt"
git archive --format=tar.gz --prefix=aag-host-source/ HEAD host LICENSE > "$out/aag-host-source.tar.gz"
# Exact crun source and detached signature. Independently check full key
# fingerprint, not a short ID, and exact tarball version Git commit header.
base=https://github.com/containers/crun/releases/download/1.32
fetch "$base/crun-1.32.tar.gz" "$out/crun/crun-1.32.tar.gz"
fetch "$base/crun-1.32.tar.gz.asc" "$out/crun/crun-1.32.tar.gz.asc"
fetch https://raw.githubusercontent.com/containers/crun/1.32/crun.keyring "$out/crun/crun.keyring"
check 7ee9404fddd0def1ad6d2e9de9db0e0afb998a14919d9320447122611386b2bb "$out/crun/crun-1.32.tar.gz"
check b6f3751d1197bcdcecce3f80ce7a01a56b1528bb42bb62d308b6f41167601874 "$out/crun/crun-1.32.tar.gz.asc"
check eae6f68ccf622ef51aaf4295de2f606554db40964109d13d6555055e65475c67 "$out/crun/crun.keyring"
mkdir -m700 "$work/gnupg"
gpg --batch --homedir "$work/gnupg" --import "$out/crun/crun.keyring" || true
gpg --batch --no-autostart --homedir "$work/gnupg" --status-fd 1 --verify "$out/crun/crun-1.32.tar.gz.asc" "$out/crun/crun-1.32.tar.gz" > "$out/crun/source-gpg-status.txt"
grep -q '^\[GNUPG:\] VALIDSIG C2428CD75720FACDCF76B6EA17DE5ECB75A1100E ' "$out/crun/source-gpg-status.txt"
tar -xOzf "$out/crun/crun-1.32.tar.gz" crun-1.32/.tarball-git-version.h > "$out/crun/version.h"
grep -Fq c5854df6fcc308c181a2381db570f953935132c3 "$out/crun/version.h"
tar -xOzf "$out/crun/crun-1.32.tar.gz" crun-1.32/COPYING > "$out/notices/crun-GPL.txt"
tar -xOzf "$out/crun/crun-1.32.tar.gz" crun-1.32/COPYING.libcrun > "$out/notices/libcrun-LGPL.txt"
tar -xOzf "$out/crun/crun-1.32.tar.gz" crun-1.32/libocispec/COPYING > "$out/notices/libocispec-COPYING.txt"
tar -xOzf "$out/crun/crun-1.32.tar.gz" crun-1.32/libocispec/runtime-spec/LICENSE > "$out/notices/OCI-runtime-spec-LICENSE.txt"
tar -xOzf "$out/crun/crun-1.32.tar.gz" crun-1.32/libocispec/image-spec/LICENSE > "$out/notices/OCI-image-spec-LICENSE.txt"
# Signed dist tar does not include the upstream Nix build recipe. Exact public
# upstream tagged checkout and submodules; no credentials or local Git config.
GIT_TERMINAL_PROMPT=0 git clone --no-tags --depth=1 --branch 1.32 --recurse-submodules --shallow-submodules https://github.com/containers/crun.git "$work/crun-git"
test "$(git -C "$work/crun-git" rev-parse HEAD)" = c5854df6fcc308c181a2381db570f953935132c3
git -C "$work/crun-git" submodule status --recursive > "$out/crun/git-submodules.txt"
! grep -Eq '^[-+U]' "$out/crun/git-submodules.txt"
python3 - "$work/crun-git/flake.lock" <<'PY'
import json,sys
l=json.load(open(sys.argv[1]))['nodes']['nixpkgs']['locked']
assert l['rev']=='1d060086d60cb76a40cf37109f979d88a5bd6396'
assert l['narHash']=='sha256-jQp1wKvbwWdLBASTXkSi/VYmDJ5AbBi1WvcMt9HWJC8='
PY
# Entire upstream checkout, including submodule data, no .git metadata.
tar --exclude='.git' --exclude='*/.git' --sort=name -C "$work" -czf "$out/crun/crun-git-with-submodules.tar.gz" crun-git
cp "$work/crun-git/flake.lock" "$out/crun/flake.lock"
# Go toolchain/runtime source and exact authenticated module source ZIPs.
fetch https://go.dev/dl/go1.24.10.src.tar.gz "$out/go/go1.24.10.src.tar.gz"
check 34000dcc47a517b78fcf2657ee7d033328a57079fe60c4ed8b7b84260d1d19d3 "$out/go/go1.24.10.src.tar.gz"
tar -xOzf "$out/go/go1.24.10.src.tar.gz" go/LICENSE > "$out/notices/Go-LICENSE.txt"
tar -xOzf "$out/go/go1.24.10.src.tar.gz" go/PATENTS > "$out/notices/Go-PATENTS.txt"
(
 cd "$repo/host"
 test "$(go env GOVERSION)" = go1.24.10
 export GOPROXY=https://proxy.golang.org GOSUMDB=sum.golang.org
 go mod download -json > "$work/go-mod-download.jsonl"
 go mod verify
 python3 - "$out/go" "$out/notices" "$work/go-mod-download.jsonl" <<'PY'
import json,pathlib,shutil,sys,zipfile
out,notices,manifest=map(pathlib.Path,sys.argv[1:])
# JSON objects emitted consecutively by go mod download; compare actual sums
# against the source checkout's go.sum (which is itself in the source archive).
raw=manifest.read_text(); decoder=json.JSONDecoder(); sums={}
for line in pathlib.Path('go.sum').read_text().splitlines():
 p,v,h=line.split();sums[(p,v)]=h
items=[]
while raw.strip():
 r,n=decoder.raw_decode(raw.lstrip());raw=raw.lstrip()[n:]
 if 'Error' in r:raise SystemExit('module download incomplete')
 path,v=r['Path'],r['Version']; name=path.replace('/','_')+'@'+v
 assert sums[(path,v)]==r['Sum'] and sums[(path,v+'/go.mod')]==r['GoModSum']
 for k,suffix in [('Zip','.zip'),('GoMod','.mod'),('Info','.info')]:shutil.copyfile(r[k],out/(name+suffix))
 with zipfile.ZipFile(r['Zip']) as z:
  prefix=path+'@'+v+'/'
  for lic in ('LICENSE','PATENTS'):
   if prefix+lic in z.namelist():(notices/(name+'-'+lic+'.txt')).write_bytes(z.read(prefix+lic))
 items.append({'module':path,'version':v,'sum':r['Sum'],'goModSum':r['GoModSum']})
(out/'module-sums.json').write_text(json.dumps(items,indent=2)+'\n')
assert {i['module'] for i in items}>={'golang.org/x/sys','golang.org/x/crypto'}
PY
)
# Ubuntu exact source archive from an isolated signed deb-src index. Do not
# edit system APT configuration; require the distribution archive keyring.
test -f /usr/share/keyrings/ubuntu-archive-keyring.gpg
mkdir -p "$work/apt/lists/partial" "$work/apt/cache/archives/partial"
cat > "$work/apt/sources.list" <<'APT'
deb-src [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble main
deb-src [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu noble-updates main
deb-src [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://security.ubuntu.com/ubuntu noble-security main
APT
opts=(-o "Dir::Etc::sourcelist=$work/apt/sources.list" -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$work/apt/lists" -o "Dir::Cache=$work/apt/cache" -o Debug::NoLocking=true -o APT::Get::List-Cleanup=false)
apt-get "${opts[@]}" update -qq
apt-cache "${opts[@]}" showsrc busybox > "$out/busybox/authenticated-Sources-records.txt"
(
 cd "$out/busybox"
 apt-get "${opts[@]}" source --download-only busybox=1:1.36.1-6ubuntu3.1
)
# dpkg-source checks source archive hashes against .dsc metadata; source index
# apt signature verification above supplies archive authenticity.
# Explicitly verify all dsc SHA256 file digests before extraction. The archive
# index was signature-verified by APT, including its dsc/input hashes.
python3 - "$out/busybox" <<'PY'
import hashlib,pathlib,sys,re
p=pathlib.Path(sys.argv[1]); s=(p/'busybox_1.36.1-6ubuntu3.1.dsc').read_text(); m=re.search(r'^Checksums-Sha256:\n((?: [0-9a-f]{64} [0-9]+ [^\n]+\n)+)',s,re.M); assert m
for ln in m.group(1).splitlines():
 h,n,f=ln.split(); assert pathlib.Path(f).name==f; a=(p/f).read_bytes();assert len(a)==int(n) and hashlib.sha256(a).hexdigest()==h
PY
# --no-check avoids requiring the individual maintainer key; we already verified
# the signed Ubuntu index and the dsc checksums explicitly.
dpkg-source --no-check -x "$out/busybox/busybox_1.36.1-6ubuntu3.1.dsc" "$work/busybox-source"
cp "$work/busybox-source/debian/copyright" "$out/notices/Ubuntu-busybox-copyright.txt"
cp "$work/busybox-source/LICENSE" "$out/notices/busybox-LICENSE.txt"
cp "$work/busybox-source/debian/rules" "$out/busybox/debian-rules.txt"
# Primary evidence is not complete. A separate buildinfo/runtime source audit
# must bind the binary SHA to its actual static linked library versions.
cp /usr/share/common-licenses/GPL-2 "$out/notices/GPL-2.txt"
cp /usr/share/common-licenses/LGPL-2.1 "$out/notices/LGPL-2.1.txt"
(
 cd "$out"; find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS; sha256sum -c SHA256SUMS >/dev/null
)
echo 'PASS primary authenticated source evidence staged; DISTRIBUTION BLOCKED pending complete dependency closure and review'
