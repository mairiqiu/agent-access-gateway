#!/bin/bash
# AAG v0.1.0 — Debian/Ubuntu + OpenSSH + systemd. Do not source this script.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 077
here=$(cd -- "$(dirname -- "$0")" && pwd -P)
cfg=/etc/ssh/sshd_config
dropdir=/etc/ssh/sshd_config.d
drop=$dropdir/00-agent-access-gateway.conf
cfgdir=/etc/agent-access-gateway
bin=/usr/local/libexec/aag
state=/var/lib/agent-access-gateway-install
home=/var/empty/aag-agent
lookhome=/var/empty/aag-lookup
nologin=/usr/sbin/nologin
unit=ssh.service
mode=${1:-plan}; [[ $# -eq 0 ]] || shift
admin=; src=; expected=
fail(){ echo "AAG: $*" >&2; exit 1; }
usage(){ echo 'linux.sh plan | install --binary FILE --sha256 HEX --admin LOGIN | verify --admin LOGIN | uninstall --admin LOGIN'; }
while (($#)); do
 case "$1" in
  --binary) src=${2:?missing FILE};; --sha256) expected=${2:?missing HEX};; --admin) admin=${2:?missing LOGIN};; *) usage; exit 2;;
 esac
 shift 2
done
if [[ $mode == plan ]]; then
 cat <<'PLAN'
PLAN ONLY. No changes.
Debian/Ubuntu OpenSSH + active systemd ssh.service, standard /etc/ssh/sshd_config with sshd_config.d Include.
Refuses to adopt existing agent/aag-lookup identities; do not reuse a personal account.
Creates unprivileged agent and aag-lookup with root-owned empty homes; no sudo rules or service units.
Installs verified binary at /usr/local/libexec/aag and one Match User agent drop-in.
Validates sshd -t/-T for agent and compares admin effective configuration. Reloads (never restarts) SSH.
Only non-interactive, finite SSH 'status' is available. No connection is allowed until device enrollment and approval.
Keep console/second admin session open; do not apply on a NAS appliance without vendor support.
PLAN
 exit 0
fi
[[ $mode == install || $mode == verify || $mode == uninstall ]] || { usage; exit 2; }
[[ $EUID == 0 ]] || fail 'administrator must run this command locally; no privilege escalation in script'
[[ $admin =~ ^[a-zA-Z_][a-zA-Z_0-9-]{0,31}$ && $admin != agent && $admin != aag-lookup ]] && getent passwd "$admin" >/dev/null || fail 'specify a known recovery login via --admin'
[[ -f $cfg && -d $dropdir && -x $nologin && -x /usr/sbin/sshd ]] || fail 'unsupported host; stock Debian/Ubuntu layout required'
systemctl is-active --quiet "$unit" || fail 'stock ssh.service is not active; use console review / manual setup'
# The same lock covers concurrent install/verify/uninstall. /run must be a trusted directory.
[[ ! -L /run/agent-access-gateway-install.lock ]] || fail 'unexpected lock symlink'
exec 9>>/run/agent-access-gateway-install.lock; flock -n 9 || fail 'another AAG install operation is running'
sshdcheck(){ /usr/sbin/sshd -t -f "$cfg"; }
effective(){ /usr/sbin/sshd -T -f "$cfg" -C "user=$1,addr=${2:-127.0.0.1},host=localhost,laddr=127.0.0.1,lport=22"; }
hash(){ sha256sum -- "$1" | cut -d' ' -f1; }
# Avoid following symlinks/agent-writable path components for code, directories, and state files.
trusted(){ local p=$1 perm uid
 while [[ $p != / ]]; do
   [[ ! -L $p ]] || fail "refusing symlink: $p"
   if [[ -e $p ]]; then read -r uid perm < <(stat -c '%u %a' -- "$p")
     [[ $uid == 0 ]] && (( (8#$perm & 0022) == 0 )) || fail "root-owned, not group/world writable required: $p"
   fi
   p=$(dirname -- "$p")
 done
}
for path in "$cfg" "$drop" "$bin" "$state" "$cfgdir" "$home" "$lookhome"; do trusted "$path"; done
[[ ! -L /run/agent-access-gateway-install.lock ]] || fail 'unexpected lock symlink'
sshdcheck
checkeff(){
 local output key value rule addr
 for addr in 127.0.0.1 192.0.2.1 2001:db8::1; do
 output=$(effective agent "$addr")
 while read -r key value; do
   [[ -z $key ]] && continue
   grep -Fxq -- "$key $value" <<<"$output" || fail "effective configuration differs ($key), not enabling account"
 done <<'REQUIRED'
authorizedkeysfile none
authorizedkeyscommand /usr/local/libexec/aag lookup %u %t %k
authorizedkeyscommanduser aag-lookup
authenticationmethods publickey
pubkeyauthentication yes
pubkeyacceptedalgorithms ssh-ed25519
hostbasedauthentication no
passwordauthentication no
kbdinteractiveauthentication no
permitemptypasswords no
disableforwarding yes
allowtcpforwarding no
allowstreamlocalforwarding no
allowagentforwarding no
x11forwarding no
permittunnel no
permittty no
permituserrc no
maxsessions 1
strictmodes yes
permituserenvironment no
forcecommand /usr/local/libexec/aag read-status
REQUIRED
 # Never accept caller variables that could customize shell, dynamic linker, PATH or config.
 while IFS= read -r rule; do
   case "$rule" in 'acceptenv LANG'|'acceptenv LC_*'|'acceptenv COLORTERM'|'acceptenv TERM') ;; *) fail "review sshd environment policy: $rule";; esac
 done < <(grep -E '^(acceptenv|setenv) ' <<<"$output" || :)
 done
}
# sudo -l -U target asks whether ROOT can list that target's privileges; sudo
# 1.9.16p2 display_privs() returns success even for "User ... is not allowed".
# Check the entire C-locale denial, not simply the process status. Refuse any
# matching rule (even a future/negative rule), ambiguous output, or policy error.
# NSS external sudoers backends may be unavailable and cannot be proven by this check.
checksudopolicy(){
 local account listed rc sources
 command -v sudo >/dev/null || return 0
 command -v visudo >/dev/null || fail 'installed sudo lacks visudo; review locally'
 sources=$(awk -F: '/^[[:space:]]*sudoers[[:space:]]*:/ {print $2}' /etc/nsswitch.conf)
 [[ -z $sources || $sources =~ ^[[:space:]]*files[[:space:]]*$ ]] || fail 'external/complex sudoers NSS policy; review locally'
 visudo -c >/dev/null 2>&1 || fail 'sudoers validation failed; review locally'
 for account in agent aag-lookup; do
   rc=0
   listed=$(LC_ALL=C COLUMNS=4096 sudo -n -l -U "$account" 2>&1) || rc=$?
   if [[ ( $rc == 0 || $rc == 1 ) && $listed =~ ^User[[:space:]]$account[[:space:]]is[[:space:]]not[[:space:]]allowed[[:space:]]to[[:space:]]run[[:space:]]sudo[[:space:]]on[[:space:]][a-zA-Z0-9._:-]+\.$ && $listed != *$'\n'* ]]; then
     continue
   fi
   # Never print actual sudo policy (may include private infrastructure paths).
   fail "$account has a sudo rule or ambiguous sudo policy (listing status $rc); review sudo -l -U locally"
 done
}
admin_cfg(){ for addr in 127.0.0.1 192.0.2.1 2001:db8::1; do effective "$admin" "$addr"; done; }
record(){ [[ -f $state/installed && ! -L $state/installed ]] || fail 'no trusted install record'; trusted "$state/installed"; }
managed(){ record
 [[ -f $bin && $(hash "$bin") == "$(cat "$state/bin.sha256")" ]] || fail 'binary changed; inspect manually'
 [[ -f $drop && $(hash "$drop") == "$(cat "$state/drop.sha256")" ]] || fail 'drop-in changed; inspect manually'
 [[ $(id -u agent) == "$(cat "$state/agent.uid")" && $(id -u aag-lookup) == "$(cat "$state/lookup.uid")" ]] || fail 'managed uid changed'
 [[ $(id -Gn agent) == agent && $(id -Gn aag-lookup) == aag-lookup ]] || fail 'unexpected supplementary groups'
}
if [[ $mode == verify ]]; then managed; checksudopolicy; checkeff; echo 'Validated current configuration (not proof of server reload or host security).'; exit 0; fi
if [[ $mode == uninstall ]]; then
 managed; before=$(admin_cfg)
 # Never remove the restriction while a usable agent account still exists.
 usermod --expiredate 1970-01-02 -s "$nologin" agent
 if pgrep -u "$(id -u agent)" >/dev/null || pgrep -u "$(id -u aag-lookup)" >/dev/null; then
   fail 'active processes: new agent sessions disabled; end sessions manually, then retry'
 fi
 userdel agent
 rm -- "$drop"
 if ! sshdcheck || [[ $(admin_cfg) != "$before" ]] || ! systemctl reload "$unit"; then
   install -o root -g root -m 0644 "$state/drop.backup" "$drop"
   echo 'Reload/validation failed. Agent was removed; restrictive config restored. Inspect from console.' >&2; exit 1
 fi
 if [[ -e $cfgdir/device.json ]]; then trusted "$cfgdir/device.json"; chown root:root "$cfgdir/device.json"; chmod 0600 "$cfgdir/device.json"; fi
 chown root:root "$cfgdir"; chmod 0700 "$cfgdir"
 userdel aag-lookup
 rm -- "$bin" "$state/installed" "$state/agent.uid" "$state/lookup.uid" "$state/bin.sha256" "$state/drop.sha256" "$state/drop.backup"
 rmdir -- "$state"; rmdir -- "$home" "$lookhome" || :
 echo "Removed accounts and integration. Device credentials intentionally retained root-only in $cfgdir; revoke the device at the owner console."
 exit 0
fi
[[ -f $src && $expected =~ ^[0-9a-f]{64}$ ]] || fail 'require --binary FILE --sha256 lowercase-hex (trusted expected digest)'
[[ -r $here/agent-match.conf ]] || fail 'missing sibling agent-match.conf'
for account in agent aag-lookup; do
 if getent passwd "$account" >/dev/null || getent group "$account" >/dev/null; then fail "existing $account identity: will not reuse"; fi
done
for path in "$drop" "$bin" "$cfgdir" "$state" "$home" "$lookhome"; do [[ ! -e $path && ! -L $path ]] || fail "refusing existing $path"; done
before=$(admin_cfg)
# All tracked rollback targets below are new, unmapped, and checked for trusted ancestry above.
made_state=0; made_bin=0; made_cfg=0; made_home=0; made_lookhome=0; made_agent=0; made_lookup=0; made_drop=0; swapped=0
rollback(){ local rc=$?; trap - EXIT; (( rc != 0 )) || return; set +e
 echo 'AAG install failed, rolling back only resources created by this attempt.' >&2
 if (( made_agent )); then usermod --expiredate 1970-01-02 -s "$nologin" agent
   userdel agent || { echo 'Refused to remove matching restrictions while agent identity exists. Use console.' >&2; exit "$rc"; }; fi
 if (( made_drop )); then rm -f -- "$drop"; fi
 if (( swapped )); then sshdcheck && systemctl reload "$unit" || echo 'Review old sshd configuration at console.' >&2; fi
 if (( made_lookup )); then userdel aag-lookup; fi
 if (( made_bin )); then rm -f -- "$bin"; fi
 if (( made_state )); then rm -f -- "$state/candidate" "$state/installed" "$state/agent.uid" "$state/lookup.uid" "$state/bin.sha256" "$state/drop.sha256" "$state/drop.backup"; rmdir -- "$state"; fi
 if (( made_cfg )); then rmdir -- "$cfgdir"; fi
 if (( made_home )); then rmdir -- "$home"; fi
 if (( made_lookhome )); then rmdir -- "$lookhome"; fi
 exit "$rc"
}
trap rollback EXIT
install -d -o root -g root -m 0700 "$state"; made_state=1
install -o root -g root -m 0755 "$src" "$state/candidate"
[[ $(hash "$state/candidate") == "$expected" ]] || fail 'release digest mismatch'
[[ -d /usr/local/libexec ]] || install -d -m 0755 -o root -g root /usr/local/libexec
install -o root -g root -m 0755 "$state/candidate" "$bin"; made_bin=1; rm -- "$state/candidate"
[[ -d /var/empty ]] || install -d -m 0755 -o root -g root /var/empty
install -d -o root -g root -m 0755 "$home"; made_home=1
install -d -o root -g root -m 0755 "$lookhome"; made_lookhome=1
useradd --system --user-group --no-create-home --home-dir "$lookhome" --shell "$nologin" --password '*' aag-lookup; made_lookup=1
useradd --system --user-group --no-create-home --home-dir "$home" --expiredate 1970-01-02 --shell "$nologin" --password '*' agent; made_agent=1
install -d -o root -g aag-lookup -m 0750 "$cfgdir"; made_cfg=1
install -o root -g root -m 0600 "$here/agent-match.conf" "$state/drop.backup"
[[ $(hash "$state/drop.backup") == 941fd970d15450678366d77e22375e33b7f32b0d4c5040d215e99845cd8664ee ]] || fail 'unverified companion SSH drop-in; obtain the matching release'
install -o root -g root -m 0644 "$state/drop.backup" "$drop"; made_drop=1
[[ $(id -Gn agent) == agent && $(id -Gn aag-lookup) == aag-lookup ]] || fail 'unexpected supplementary groups'
checksudopolicy
sshdcheck; checkeff
[[ $(admin_cfg) == "$before" ]] || fail 'admin sshd configuration would change'
id -u agent > "$state/agent.uid"; id -u aag-lookup > "$state/lookup.uid"
hash "$drop" > "$state/drop.sha256"; hash "$bin" > "$state/bin.sha256"
swapped=1; systemctl reload "$unit"
usermod --expiredate '' -s /bin/sh agent
printf 'installed\n' > "$state/installed"
trap - EXIT
echo 'Installed. Do not close your recovery session: open a SECOND admin SSH session and confirm access. Enroll the device separately. No sudo access or running poller was enabled.'
