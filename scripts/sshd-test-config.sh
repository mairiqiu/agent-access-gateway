#!/bin/bash
# Unprivileged, offline regression test: uses the real OpenSSH parser, no listener.
set -Eeuo pipefail
root=$(cd -- "$(dirname -- "$0")/.." && pwd)
sshd=${SSHD_BIN:-/usr/sbin/sshd}
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
ssh-keygen -q -t ed25519 -N '' -f "$tmp/host"
printf 'Port 2222\nHostKey %s\n' "$tmp/host" > "$tmp/before"
cp -- "$tmp/before" "$tmp/after"
printf 'Include "%s/install/agent-match.conf"\nUsePAM no\n' "$root" >> "$tmp/after"
printf 'UsePAM no\n' >> "$tmp/before"
"$sshd" -t -f "$tmp/after"
for ip in 127.0.0.1 192.0.2.1 2001:db8::1; do
  ctx="addr=$ip,host=localhost,laddr=127.0.0.1,lport=2222"
  "$sshd" -T -f "$tmp/before" -C "user=owner,$ctx" > "$tmp/admin-before"
  "$sshd" -T -f "$tmp/after" -C "user=owner,$ctx" > "$tmp/admin-after"
  cmp "$tmp/admin-before" "$tmp/admin-after"
  "$sshd" -T -f "$tmp/after" -C "user=agent,$ctx" > "$tmp/agent"
  while IFS= read -r line; do grep -Fxq "$line" "$tmp/agent" || { echo "Missing $line" >&2; exit 1; }; done <<'RULES'
authorizedkeysfile none
authorizedkeyscommand /usr/local/libexec/aag lookup %u %t %k
authorizedkeyscommanduser aag-lookup
pubkeyacceptedalgorithms ssh-ed25519
authenticationmethods publickey
passwordauthentication no
kbdinteractiveauthentication no
permittty no
permituserrc no
disableforwarding yes
permittunnel no
forcecommand /usr/local/libexec/aag read-status
RULES
done
bash -n "$root/install/linux.sh"
bash "$root/install/linux.sh" plan | grep -Fq 'PLAN ONLY.'
echo 'PASS: real sshd syntax and effective agent/admin policy for IPv4 loopback, test IPv4 and IPv6; zero service changes.'
