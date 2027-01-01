#!/usr/bin/env bash
# Exact historic versions from matched Launchpad buildinfo, not current libc.
# Candidate source packages only; final link/patch/relink obligations still gated.
set -euo pipefail
[[ $# == 2 && $1 == /* && $2 == /* && -f $1/buildinfo-audit.json && ! -e $2 ]] || exit 2
build="$1";out="$2";umask 077;mkdir "$out";work="$(mktemp -d)";trap 'rm -rf -- "$work"' EXIT
python3 - "$build/buildinfo-audit.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1]));assert r['buildinfo_matches_binary'];assert r['binary_sha256']=='944b2728f53ceb3916cec2c962873c9951e612408099601751db2a0a5d81e0ed';d=r['likely_static_build_input_versions'];assert d['libc6-dev']=='2.39-0ubuntu8.2' and d['libgcc-13-dev']=='13.2.0-23ubuntu4' and d['libcrypt-dev']=='1:4.4.36-4build1'
PY
printf '%s\n' 'PARTIAL SOURCE CANDIDATES from signed archive at exact recorded historic build date. Not legal clearance.' > "$out/INCOMPLETE.txt"
test -f /usr/share/keyrings/ubuntu-archive-keyring.gpg
# Try exact versions in today's authenticated release pocket first (old version
# may still be in noble). Only if unavailable use a separate signed historical
# snapshot. No newer package substitution, even if historical archive expired.
mkdir -p "$work/current/lists/partial" "$work/current/cache/archives/partial" "$work/old/lists/partial" "$work/old/cache/archives/partial"
for suite in noble noble-updates noble-security;do
 printf 'deb-src [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://archive.ubuntu.com/ubuntu %s main\n' "$suite"
done > "$work/current/src.list"
for suite in noble noble-updates noble-security;do
 printf 'deb-src [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg check-valid-until=no] https://snapshot.ubuntu.com/ubuntu/20240814T134315Z %s main\n' "$suite"
done > "$work/old/src.list"
makeopts(){ opts=(-o "Dir::Etc::sourcelist=$work/$1/src.list" -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$work/$1/lists" -o "Dir::Cache=$work/$1/cache" -o Debug::NoLocking=true -o APT::Get::List-Cleanup=false -o Acquire::Retries=1 -o Acquire::https::Timeout=35); }
current=0;old=0;old_attempt=0
makeopts current;if apt-get "${opts[@]}" update -qq;then current=1;fi
for item in 'glibc=2.39-0ubuntu8.2' 'gcc-13=13.2.0-23ubuntu4' 'libxcrypt=1:4.4.36-4build1';do
 name=${item%%=*};mkdir "$out/$name";done_ok=0
 if [[ $current == 1 ]];then
  makeopts current
  if (cd "$out/$name";apt-get "${opts[@]}" source --download-only "$item");then echo "STAGED exact current signed $item" | tee -a "$out/status.txt";done_ok=1;fi
 fi
 if [[ $done_ok == 0 ]];then
  if [[ $old_attempt == 0 ]];then old_attempt=1;makeopts old;if apt-get "${opts[@]}" update -qq;then old=1;fi;fi
  if [[ $old == 1 ]];then makeopts old;if (cd "$out/$name";apt-get "${opts[@]}" source --download-only "$item");then echo "STAGED exact historical signed $item" | tee -a "$out/status.txt";done_ok=1;fi;fi
 fi
 if [[ $done_ok == 0 ]];then echo "BLOCKED missing exact signed source $item (no substitution)" | tee -a "$out/status.txt";fi
done
(cd "$out";find . -type f ! -name SHA256SUMS -print0|sort -z|xargs -0 sha256sum > SHA256SUMS;sha256sum -c SHA256SUMS >/dev/null)
if grep -q '^BLOCKED' "$out/status.txt";then exit 1;fi
echo 'PARTIAL OK: identified historic glibc/GCC/libxcrypt exact source archives, still require static closure and review'
