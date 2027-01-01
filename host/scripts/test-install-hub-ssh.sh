#!/usr/bin/env bash
# DESTRUCTIVE TO A BRAND-NEW AAG INSTALL ONLY, IN A DISPOSABLE GITHUB VM.
# No real user device, hostname, production credential or existing SSH account.
set -euo pipefail
cd "$(dirname "$0")/.."
test "${GITHUB_ACTIONS:-}" = true
test "$(id -u)" -ne 0
hub_repo="$(realpath "$1")"
browser_test="${AAG2_BROWSER_TEST:-0}"
if test "$browser_test" = 1;then
 test -f "$hub_repo/test/aag2-unified/serve.mjs"
 test -f "$hub_repo/test/aag2-unified/browser-owner.mjs"
 test -s "$hub_repo/.aag2-ui-build/ui.js"
fi
binary="$(realpath ./aag)"
tmp="$(mktemp -d)"
state="$tmp/hub-state"
installed=0
hub_pid=
sshd_pid=
cleanup(){
 rc=$?
 set +e
 if test "$rc" != 0;then
   echo "Fixture failed; bounded diagnostic stderr (no credentials):" >&2
   for f in wait.err rw.err hold.err ttl-request.err ttl.err session.err outage.err sshd.log;do
     if test -s "$tmp/$f";then printf -- '--- %s ---\n' "$f" >&2;tail -n 20 "$tmp/$f" >&2;fi
   done
   sudo journalctl -u aag-host.service -n 35 --no-pager >&2
 fi
 if test -n "$sshd_pid"; then sudo kill "$sshd_pid" 2>/dev/null; wait "$sshd_pid" 2>/dev/null; fi
 if test -n "$hub_pid"; then kill "$hub_pid" 2>/dev/null;wait "$hub_pid" 2>/dev/null;fi
 if test "$installed" = 1;then sudo "$binary" uninstall --apply --purge-data;fi
 sudo rm -rf --one-file-system -- "$tmp"
}
trap cleanup EXIT
# Setup sshd privilege separation only in the disposable runner. This is
# fixture infrastructure, not an action in the Host production installer.
sudo install -d -m 0755 /run/sshd
sudo /usr/sbin/sshd -t
for p in /var/lib/aag /etc/aag /usr/local/bin/aag /usr/local/libexec/aag /etc/ssh/sshd_config.d/70-aag-agent.conf /etc/systemd/system/aag-host.service; do test ! -e "$p";done
! getent passwd agent
! getent group agent
snapshot(){
 sudo sha256sum /etc/passwd /etc/group /etc/subuid /etc/subgid /etc/ssh/sshd_config
 sudo find /etc/ssh/sshd_config.d -maxdepth 1 -type f -print0 | sort -z | sudo xargs -0 -r sha256sum
}
snapshot > "$tmp/before"
"$binary" doctor
"$binary" install --dry-run
# Hosted CI images sometimes permit the runner group to write /usr/local/bin.
# Prove installation rejects that; then normalize only the disposable fixture
# parent to the root-owned appliance permissions required by production code.
# The installer never changes a pre-existing system parent itself.
if test "$(stat -c %u /usr/local/bin)" != 0 || (( (8#$(stat -c %a /usr/local/bin) & 8#022) != 0 )); then
 if sudo "$binary" install --apply > "$tmp/insecure-parent.log" 2>&1;then cat "$tmp/insecure-parent.log";exit 1;fi
 grep -q 'parent must be root-owned and not group/world writable: /usr/local/bin' "$tmp/insecure-parent.log"
 test ! -L /usr/local/bin && test -d /usr/local/bin
 sudo chown root:root /usr/local/bin
 sudo chmod 0755 /usr/local/bin
 echo 'PASS unsafe install parent rejected; normalized disposable fixture parent only'
fi
if sudo env AAG_HOST_VM_TEST=1 AAG_HOST_INSTALL_TEST_FAIL=before-service "$binary" install --apply > "$tmp/rollback-before.log" 2>&1; then
 echo 'FAIL rollback injection unexpectedly succeeded';exit 1
fi
cat "$tmp/rollback-before.log";grep -q 'injected disposable install rollback' "$tmp/rollback-before.log"
for p in /var/lib/aag /etc/aag /usr/local/bin/aag /usr/local/libexec/aag /etc/ssh/sshd_config.d/70-aag-agent.conf /etc/systemd/system/aag-host.service; do test ! -e "$p";done
! getent passwd agent; ! getent group agent
snapshot > "$tmp/after-rollback"; cmp "$tmp/before" "$tmp/after-rollback"
echo 'PASS actual installation transaction rollback; original account and SSH files unchanged'
if sudo env AAG_HOST_VM_TEST=1 AAG_HOST_INSTALL_TEST_FAIL=after-service "$binary" install --apply > "$tmp/rollback-after.log" 2>&1; then
 echo 'FAIL after-service rollback injection unexpectedly succeeded';exit 1
fi
cat "$tmp/rollback-after.log";grep -q 'injected post-service disposable rollback' "$tmp/rollback-after.log"
for p in /var/lib/aag /etc/aag /usr/local/bin/aag /usr/local/libexec/aag /etc/ssh/sshd_config.d/70-aag-agent.conf /etc/systemd/system/aag-host.service; do test ! -e "$p";done
! getent passwd agent; ! getent group agent
snapshot > "$tmp/after-service-rollback"; cmp "$tmp/before" "$tmp/after-service-rollback"
echo 'PASS real post-service rollback after daemon becomes ready' 

sudo "$binary" install --apply
installed=1
sudo "$binary" status
sudo "$binary" service status
sudo "$binary" uninstall --dry-run
sudo -u agent /usr/local/libexec/aag/aag-shell -c 'id' && { echo 'FAIL guarded shell escape';exit 1; } || true
# No actual password, admin key, existing account, or real device is used.
(
 cd "$hub_repo"
 if test "$browser_test" = 1;then
  exec node test/aag2-unified/serve.mjs --state "$state" --hub "$hub_repo"
 else
  exec node hub/v2/interop/serve.mjs --state "$state"
 fi
) > "$tmp/hub.log" 2>&1 &
hub_pid=$!
wait_file(){ for _ in $(seq 1 100); do test -s "$1" && return 0;sleep 0.2;done;return 1; }
wait_file "$state/ready.json"
owner(){ node "$hub_repo/hub/v2/interop/owner.mjs" --state "$state" "$@"; }
browser_owner(){
 local action="$1" id="$2" viewport=390
 case "$action" in device-approve|assert-privilege-completed)viewport=1440;; esac
 AAG2_BROWSER_WIDTH="$viewport" node "$hub_repo/test/aag2-unified/browser-owner.mjs" --state "$state" "$action" "$id"
}
owner_change(){
 local action="$1" id="$2" api="$3"
 if test "$browser_test" = 1;then browser_owner "$action" "$id";else owner POST "$api" '{}' >/dev/null;fi
}
origin="$(jq -r .origin "$state/ready.json")"
ca="$(jq -r .ca_file "$state/ready.json")"
pin="$(jq -r .hub_public_key "$state/ready.json")"
jq -r .pairing_code "$state/ready.json" | sudo "$binary" pair --hub "$origin" --name isolated-host-fixture --ca "$ca" --hub-key-pin "$pin"
dev="$(owner GET devices | jq -r '.items[0].id')"
test "${#dev}" = 32
owner_change device-approve "$dev" "devices/$dev/approve"
echo "PASS real Hub TLS pairing and owner's device approval"

ssh-keygen -q -t ed25519 -N '' -f "$tmp/client"
ssh-keygen -q -t ed25519 -N '' -f "$tmp/unknown"
agent="$(owner POST agents "$(jq -nc --arg key "$(cat "$tmp/client.pub")" '{name:"fixture-agent",public_key:$key}')" | jq -r .id)"
test "${#agent}" = 32
owner POST policies "$(jq -nc --arg d "$dev" --arg a "$agent" '{device_id:$d,agent_id:$a,kind:"session",resource_id:null,mode:"shell",effect:"ask",max_ttl_seconds:600}')" >/dev/null
# Only the fixture-created directory is deliberately owned by its mapped
# workload UID; the Host grant mechanism never changes source ownership.
mkdir "$tmp/export"
printf 'FIXTURE_EXPORT\n' > "$tmp/export/visible"
sudo chown 200000001:200000000 "$tmp/export"
sudo chmod 0755 "$tmp/export"
dir="$(owner POST resources "$(jq -nc --arg d "$dev" --arg p "$tmp/export" '{device_id:$d,name:"fixture export",kind:"directory",path:$p,max_mode:"rw",max_ttl_seconds:240}')" | jq -r .id)"
action="$(owner POST resources "$(jq -nc --arg d "$dev" '{device_id:$d,name:"fixed stat",kind:"command",action:"fixture-stat",max_mode:"once",max_ttl_seconds:100}')" | jq -r .id)"
owner POST policies "$(jq -nc --arg d "$dev" --arg a "$agent" --arg r "$dir" '{device_id:$d,agent_id:$a,kind:"directory",resource_id:$r,mode:"rw",effect:"ask",max_ttl_seconds:240}')" >/dev/null
owner POST policies "$(jq -nc --arg d "$dev" --arg a "$agent" --arg r "$action" '{device_id:$d,agent_id:$a,kind:"command",resource_id:$r,mode:"once",effect:"ask",max_ttl_seconds:100}')" >/dev/null
sudo "$binary" config allow-directory --id "$dir" --path "$tmp/export" --mode rw
sudo "$binary" config allow-action --id "$action" --action fixture-stat
sudo "$binary" service restart
for _ in $(seq 1 50); do test -S /run/aag/root.sock && break;sleep 0.2;done
sudo "$binary" status
# Real separate loopback OpenSSH daemon, uses the exact installed match rule.
sudo ssh-keygen -q -t ed25519 -N '' -f "$tmp/test_host"
port=45627
test "$(ss -H -lnt "sport = :$port" | wc -l)" = 0
printf '[127.0.0.1]:%s %s\n' "$port" "$(cat "$tmp/test_host.pub")" > "$tmp/known_hosts"
cat > "$tmp/sshd" <<CONF
Port $port
ListenAddress 127.0.0.1
HostKey $tmp/test_host
PidFile $tmp/sshd.pid
AuthorizedKeysFile none
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers agent
UsePAM yes
PermitUserEnvironment no
StrictModes yes
LogLevel ERROR
Include /etc/ssh/sshd_config.d/70-aag-agent.conf
CONF
sudo /usr/sbin/sshd -t -f "$tmp/sshd"
sudo /usr/sbin/sshd -D -e -f "$tmp/sshd" > "$tmp/sshd.log" 2>&1 &
sshd_pid=$!
for _ in $(seq 1 50);do ss -H -lnt "sport = :$port" | grep -q . && break;sleep .1;done
ssh_with(){ local key="$1";shift; timeout 95 ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/known_hosts" -o GlobalKnownHostsFile=/dev/null -o ClearAllForwardings=yes -T -i "$key" -p "$port" agent@127.0.0.1 "$@"; }
ssh_ok(){ ssh_with "$tmp/client" "$@"; }
if ssh_with "$tmp/unknown" 'echo SHOULD_NOT_RUN' > "$tmp/unknown.out" 2>&1;then echo 'FAIL unknown key accepted';exit 1;fi
test "$(owner GET sessions | jq '.items|length')" = 0
echo 'PASS unknown public key denied before session creation'
# A trusted key alone must not start a workload.
ssh_ok "test \"\$(id -u)\" = 1000; echo OWN > /workspace/own; test ! -e /aag/grants/$dir/visible; aag request directory $dir rw 180" > "$tmp/wait.out" 2> "$tmp/wait.err" &
sp=$!
sid=
for _ in $(seq 1 70);do sid="$(owner GET sessions | jq -r '.items[]|select(.status=="pending")|.id' | head -1)";test -n "$sid" && break;sleep .25;done
test "${#sid}" = 32
test ! -s "$tmp/wait.out"
control="$(sudo systemctl show -p ControlGroup --value aag-host.service)"
test -n "$control"
test "$(sudo find "/sys/fs/cgroup$control" -maxdepth 1 -type d -name 'session-*' | wc -l)" = 0
owner_change session-approve "$sid" "sessions/$sid/approve"
if ! wait "$sp";then cat "$tmp/wait.err";exit 1;fi
req="$(jq -r .request_id "$tmp/wait.out")";test "${#req}" = 32
echo 'PASS real standard SSH waited for owner, then entered isolated workspace and requested explicit directory'

owner_change directory-approve "$req" "requests/$req/approve"
target="/aag/grants/$dir"
ssh_ok "aag-resume $sid -- test \"\$(cat /workspace/own)\" = OWN; test \"\$(cat $target/visible)\" = FIXTURE_EXPORT; echo EXACT_RW > $target/written; aag request command $action once 90; sleep 2" > "$tmp/rw.out" 2> "$tmp/rw.err" || { cat "$tmp/rw.err";exit 1; }
test "$(sudo cat "$tmp/export/written")" = EXACT_RW
op="$(jq -r .request_id "$tmp/rw.out")";test "${#op}" = 32
watch_outcome(){ local id="$1" wanted="$2" collection="$3";for _ in $(seq 1 50);do
  result="$(owner GET "$collection" | jq -r --arg i "$id" '.items[]|select(.id==$i)|.host_outcome // ""' | head -1)"
  if test "$result" = "$wanted";then
   if test "$browser_test" = 1;then
    case "$collection:$wanted" in
      requests:mounted) browser_owner assert-directory-mounted "$id";;
      requests:removed) browser_owner assert-directory-removed "$id";;
      requests:completed) browser_owner assert-privilege-completed "$id";;
      sessions:stopped) browser_owner assert-session-stopped "$id";;
      *) echo 'unexpected browser receipt' >&2;return 1;;
    esac
   fi
   return 0
  fi
  sleep .5
 done;return 1; }
watch_outcome "$req" mounted requests
echo 'PASS approved exact RW mount and actual Host mounted acknowledgment'
owner_change privilege-approve "$op" "requests/$op/approve"
ssh_ok "aag-resume $sid -- aag consume $op $action; if aag consume $op $action; then exit 31; fi; echo REPLAY_DENIED; exec 3<$target/visible; echo HOLDING_FD; while true; do sleep 1; done" > "$tmp/hold.out" 2> "$tmp/hold.err" &
hp=$!
for _ in $(seq 1 80);do grep -q HOLDING_FD "$tmp/hold.out" && break;sleep .2;done
grep -q HOLDING_FD "$tmp/hold.out";grep -q REPLAY_DENIED "$tmp/hold.out";grep -q 'fixture-stat: root-owned marker mode 0600' "$tmp/hold.out"
watch_outcome "$op" completed requests
owner_change directory-revoke "$req" "requests/$req/revoke"
if wait "$hp";then echo 'FAIL revoked FD holder continued';exit 1;fi
grep -q 'directory grant changed' "$tmp/hold.err" || { cat "$tmp/hold.err";exit 1; }
watch_outcome "$req" removed requests
test "$(sudo find "/sys/fs/cgroup$control" -maxdepth 1 -type d -name 'session-*' | wc -l)" = 0
echo 'PASS exact root action one-shot, actual completed ACK, directory revoke killed all old FD holders and recorded removed'
# Second real Agent identity uses the same locked transport account, but cannot
# reuse the first key's logical session or mapped workspace. No secret/private
# key leaves this disposable runner.
ssh-keygen -q -t ed25519 -N '' -f "$tmp/client2"
agent2="$(owner POST agents "$(jq -nc --arg key "$(cat "$tmp/client2.pub")" '{name:"fixture-agent-2",public_key:$key}')" | jq -r .id)"
test "${#agent2}" = 32;test "$agent2" != "$agent"
owner POST policies "$(jq -nc --arg d "$dev" --arg a "$agent2" '{device_id:$d,agent_id:$a,kind:"session",resource_id:null,mode:"shell",effect:"ask",max_ttl_seconds:600}')" >/dev/null
if ssh_with "$tmp/client2" "aag-resume $sid -- cat /workspace/own" > "$tmp/cross.out" 2> "$tmp/cross.err";then echo 'FAIL cross-identity session resumed';exit 1;fi
ssh_with "$tmp/client2" 'test ! -e /workspace/own; echo SECOND > /workspace/own; echo SECOND_HOLD; while true; do sleep 1; done' > "$tmp/second.out" 2> "$tmp/second.err" &
second_pid=$!
sid2=
for _ in $(seq 1 70);do sid2="$(owner GET sessions | jq -r --arg a "$agent2" '.items[]|select(.agent_id==$a and .status=="pending")|.id' | head -1)";test -n "$sid2" && break;sleep .25;done
test "${#sid2}" = 32
owner_change session-approve "$sid2" "sessions/$sid2/approve"
for _ in $(seq 1 100);do grep -q SECOND_HOLD "$tmp/second.out" && break;sleep .2;done
grep -q SECOND_HOLD "$tmp/second.out" || { cat "$tmp/second.err";exit 1; }
owner_change session-revoke "$sid2" "sessions/$sid2/revoke"
if wait "$second_pid";then echo 'FAIL revoked second session continued';exit 1;fi
watch_outcome "$sid2" stopped sessions
ssh_ok "aag-resume $sid -- test \"\$(cat /workspace/own)\" = OWN" > "$tmp/original.out" 2> "$tmp/original.err" || { cat "$tmp/original.err";exit 1; }
echo 'PASS standard SSH keys in same dedicated transport account use disjoint workspaces; cross-identity resume denied'

# A naturally expiring directory grant must drain FD holders without treating
# the still-valid session as approved for that directory on a later connection.
ttl=20;test "$browser_test" != 1 || ttl=45
ssh_ok "aag-resume $sid -- aag request directory $dir rw $ttl" > "$tmp/ttl-request.out" 2> "$tmp/ttl-request.err" || { cat "$tmp/ttl-request.err";exit 1; }
ttlreq="$(jq -r .request_id "$tmp/ttl-request.out")";test "${#ttlreq}" = 32
owner_change directory-approve "$ttlreq" "requests/$ttlreq/approve"
ssh_ok "aag-resume $sid -- exec 3<$target/visible; echo TTL_HOLD; while true; do sleep 1; done" > "$tmp/ttl.out" 2> "$tmp/ttl.err" &
tp=$!
for _ in $(seq 1 45);do grep -q TTL_HOLD "$tmp/ttl.out" && break;sleep .2;done
grep -q TTL_HOLD "$tmp/ttl.out"
if wait "$tp";then echo 'FAIL expired directory FD holder continued';exit 1;fi
watch_outcome "$ttlreq" removed requests
test "$(sudo find "/sys/fs/cgroup$control" -maxdepth 1 -type d -name 'session-*' | wc -l)" = 0
echo 'PASS actual directory TTL expiry drained all old FD holders'

ssh_ok "aag-resume $sid -- test \"\$(cat /workspace/own)\" = OWN; test ! -e $target/visible; echo SESSION_HOLD; while true; do sleep 1; done" > "$tmp/session.out" 2> "$tmp/session.err" &
sp2=$!
for _ in $(seq 1 80);do grep -q SESSION_HOLD "$tmp/session.out" && break;sleep .2;done
grep -q SESSION_HOLD "$tmp/session.out" || { cat "$tmp/session.err";exit 1; }
owner_change session-revoke "$sid" "sessions/$sid/revoke"
if wait "$sp2";then echo 'FAIL revoked session continued';exit 1;fi
watch_outcome "$sid" stopped sessions
echo 'PASS owner session revocation, actual drained acknowledgment and no previous mount after reconnect'
sudo "$binary" sessions
sudo "$binary" status
# No arbitrary host user shell or SFTP bridges. This subsystem's original
# command is refused before any guest launch.
if timeout 15 ssh -s -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/known_hosts" -o GlobalKnownHostsFile=/dev/null -T -i "$tmp/client" -p "$port" agent@127.0.0.1 sftp >/dev/null 2>&1;then echo 'FAIL SFTP subsystem accepted';exit 1;fi
echo 'PASS subsystem refusal'
if timeout 12 ssh -F /dev/null -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$tmp/known_hosts" -o GlobalKnownHostsFile=/dev/null -i "$tmp/client" -p "$port" -W 127.0.0.1:$port agent@127.0.0.1 >/dev/null 2> "$tmp/forward.err";then echo 'FAIL TCP forwarding accepted';exit 1;fi
grep -Eiq 'administratively prohibited|stdio forwarding failed|open failed' "$tmp/forward.err"
echo 'PASS direct TCP forwarding denied by actual OpenSSH'

# Open a new owner-approved session and then take ONLY the disposable Hub
# offline. A previously valid lease is never extended to mask the outage.
ssh_ok 'echo HUB_HOLD; while true; do sleep 1; done' > "$tmp/outage.out" 2> "$tmp/outage.err" &
lossp=$!
losssid=
for _ in $(seq 1 70);do losssid="$(owner GET sessions | jq -r '.items[]|select(.status=="pending")|.id' | head -1)";test -n "$losssid" && break;sleep .25;done
test "${#losssid}" = 32
owner_change session-approve "$losssid" "sessions/$losssid/approve"
for _ in $(seq 1 80);do grep -q HUB_HOLD "$tmp/outage.out" && break;sleep .2;done
grep -q HUB_HOLD "$tmp/outage.out"
kill "$hub_pid"
wait "$hub_pid" 2>/dev/null || true
hub_pid=
start="$(date +%s)"
if wait "$lossp";then echo 'FAIL workload continued through controller outage';exit 1;fi
test "$(($(date +%s)-start))" -le 35
test "$(sudo find "/sys/fs/cgroup$control" -maxdepth 1 -type d -name 'session-*' | wc -l)" = 0
sudo "$binary" status | jq -e '.device_status=="Hub unreachable/refused" and .pending_actual_outcomes>=1' >/dev/null
echo 'PASS actual Hub loss terminated work within signed lease; stopped receipt remained local/unacknowledged'

# Tear down only the fixture sshd and owning AAG install. No global prune.
sudo kill "$sshd_pid" 2>/dev/null || true
wait "$sshd_pid" 2>/dev/null || true
sshd_pid=
sudo "$binary" uninstall --dry-run --purge-data
sudo "$binary" uninstall --apply --purge-data
installed=0
for p in /var/lib/aag /etc/aag /usr/local/bin/aag /usr/local/libexec/aag /etc/ssh/sshd_config.d/70-aag-agent.conf /etc/systemd/system/aag-host.service; do test ! -e "$p";done
! getent passwd agent; ! getent group agent
snapshot > "$tmp/after";cmp "$tmp/before" "$tmp/after"
sudo /usr/sbin/sshd -t
echo 'PASS actual uninstall and scope: original account/SSH files byte-for-byte unchanged'
echo 'ALL HOST SYSTEMD + REAL HUB + OPENSSH + CRUN TESTS PASSED'
if test "$browser_test" = 1;then echo 'ALL UNIFIED REAL BROWSER OWNER + HUB + SSH + CRUN TESTS PASSED';fi
