#!/bin/bash
# DO NOT run on the host. An ephemeral test image with the harness marker is required.
set -Eeuo pipefail
[[ $EUID == 0 && -f /.dockerenv && -r /AAG_DISPOSABLE_TEST_IMAGE && $(cat /AAG_DISPOSABLE_TEST_IMAGE) == ephemeral-aag-test && -e /test/aag ]] || { echo 'Not the disposable test container.' >&2; exit 2; }
umask 077
stage=bootstrap
trap 'echo "FAIL at stage=$stage line=$LINENO status=$?" >&2; if [[ -f /run/aag-fixture/sshd.log ]]; then tail -30 /run/aag-fixture/sshd.log >&2; fi' ERR
step(){ stage=$1; echo "TEST: $stage"; }
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
w=/run/aag-fixture; install -d "$w" /run/sshd /etc/ssh/sshd_config.d
getent passwd agent >/dev/null && { echo 'unexpected preexisting identity'; exit 1; }
# Docker --network none may omit the container's hostname from /etc/hosts.
# sudo requires a resolvable local hostname; pin only this synthetic container
# to loopback. Do NOT loosen the production installer's error-handling.
step local-fixture-hostname
[[ $(hostname) == aag-sshd-fixture ]]
printf '\n127.0.0.1 aag-sshd-fixture\n' >> /etc/hosts
getent hosts aag-sshd-fixture
step sudo-list-fixture-preflight
# Expose exact output/status from a wholly synthetic unprivileged identity before
# testing installer rollback. Preserve stdout versus stderr to reveal warnings.
useradd --system --user-group --no-create-home --home-dir /var/empty/aag-probe --expiredate 1970-01-02 --shell /usr/sbin/nologin --password '*' fixture-sudo-probe
sudo_rc=0
LC_ALL=C COLUMNS=4096 sudo -n -l -U fixture-sudo-probe >"$w/sudo.stdout" 2>"$w/sudo.stderr" || sudo_rc=$?
python3 - "$sudo_rc" "$w" <<'SUDODIAG'
import pathlib, sys
w = pathlib.Path(sys.argv[2])
out = (w/'sudo.stdout').read_bytes()
err = (w/'sudo.stderr').read_bytes()
print("synthetic sudo listing status:", sys.argv[1])
print("synthetic sudo stdout:", repr(out))
print("synthetic sudo stderr:", repr(err))
SUDODIAG
userdel fixture-sudo-probe
[[ $sudo_rc == 0 || $sudo_rc == 1 ]]
[[ ! -s $w/sudo.stderr ]]
[[ $(cat "$w/sudo.stdout") == 'User fixture-sudo-probe is not allowed to run sudo on aag-sshd-fixture.' ]]

# The only service-manager substitute (container lacks PID 1 systemd).
# Reload is a real HUP sent to the disposable sshd, not a mock success.
cat >/usr/sbin/systemctl <<'SYSTEMCTL'
#!/bin/sh
case "$*" in
 'is-active --quiet ssh.service') kill -0 "$(cat /run/aag-fixture/sshd.pid)";;
 'reload ssh.service') kill -HUP "$(cat /run/aag-fixture/sshd.pid)"; sleep 0.2;;
 *) exit 2;;
esac
SYSTEMCTL
chmod 0755 /usr/sbin/systemctl
for key in host owner allowed wrong; do ssh-keygen -q -t ed25519 -N '' -f "$w/$key"; done
useradd -m --shell /bin/sh --password '*' fixture-owner
ownerhome=$(getent passwd fixture-owner | cut -d: -f6)
install -d -o fixture-owner -g fixture-owner -m 0700 "$ownerhome/.ssh"
install -o fixture-owner -g fixture-owner -m 0600 "$w/owner.pub" "$ownerhome/.ssh/authorized_keys"
cat >/etc/ssh/sshd_config <<CFG
ListenAddress 127.0.0.1
Port 2222
PidFile $w/sshd.pid
HostKey $w/host
UsePAM no
PermitRootLogin no
LogLevel VERBOSE
CFG
/usr/sbin/sshd -E "$w/sshd.log"
awk '{print "[127.0.0.1]:2222 " $1" "$2}' "$w/host.pub" > "$w/known_hosts"
SSH=(ssh -F /dev/null -p 2222 -o BatchMode=yes -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no -o IdentitiesOnly=yes -o ControlMaster=no -o ControlPath=none -o ConnectionAttempts=1 -o ConnectTimeout=4 -o StrictHostKeyChecking=yes -o "UserKnownHostsFile=$w/known_hosts")
# Keep independent source IPs for recovery login and deliberately rejected
# probes. OpenSSH 10 default source penalties must remain active; repeated
# deliberate failures on one fixture client must not mask later assertions.
owner(){ "${SSH[@]}" -b 127.0.0.2 -i "$w/owner" fixture-owner@127.0.0.1 'printf owner'; }
deny(){ if "$@" >"$w/denied.out" 2>&1; then echo 'Expected denial.' >&2; exit 1; fi; }
step original-owner-login
[[ $(owner) == owner ]]
sha=$(sha256sum /test/aag | cut -d' ' -f1)
INSTALL=(bash /test/install/linux.sh install --binary /test/aag --sha256 "$sha" --admin fixture-owner)
# No Include => installer must fail effective-config validation AND roll back resources.
step rollback-missing-ssh-include
deny "${INSTALL[@]}"
grep -Fq "effective configuration differs" "$w/denied.out" || { cat "$w/denied.out" >&2; exit 1; }
deny getent passwd agent
deny getent passwd aag-lookup
[[ ! -e /etc/ssh/sshd_config.d/00-agent-access-gateway.conf && ! -e /usr/local/libexec/aag ]]
[[ $(owner) == owner ]]
printf 'Include /etc/ssh/sshd_config.d/*.conf\n' >>/etc/ssh/sshd_config
# Even an explicitly named privilege (or a catch-all privilege) must block install.
for principal in agent aag-lookup; do
 step "rollback-existing-sudo-rule-$principal"
 printf '%s ALL=(root) NOPASSWD: /usr/bin/id\n' "$principal" >/etc/sudoers.d/aag-fixture-rule
 chmod 0440 /etc/sudoers.d/aag-fixture-rule
 visudo -c >/dev/null
 deny "${INSTALL[@]}"
 grep -Fq "$principal has a sudo rule" "$w/denied.out" || { cat "$w/denied.out" >&2; exit 1; }
 deny getent passwd agent
 deny getent passwd aag-lookup
 [[ ! -e /etc/ssh/sshd_config.d/00-agent-access-gateway.conf && ! -e /usr/local/libexec/aag ]]
 rm -- /etc/sudoers.d/aag-fixture-rule
done
step install-and-verify
"${INSTALL[@]}"
bash /test/install/linux.sh verify --admin fixture-owner
deny "${INSTALL[@]}"   # Never silently adopt the account created on first install.
[[ $(owner) == owner && $(id -Gn agent) == agent ]]
for principal in agent aag-lookup; do
 # sudo's full listing may exit 0 with no privileges. Assert semantic denial
 # and independently check harmless specific-command policy (never run as root).
 listed=$(LC_ALL=C sudo -n -l -U "$principal" 2>&1) || :
 printf '%s\n' "$listed" | grep -Fxq "User $principal is not allowed to run sudo on $(hostname -s)."
 deny sudo -n -l -U "$principal" /usr/bin/id -u
done
# Fresh approved/not-approved device-oracle fixture only. The rest is the *actual*
# production binary, trusted HTTPS client, sshd, prod Match rules and separate UIDs.
step trusted-tls-oracle
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=isolated sshd fixture' -addext 'subjectAltName=IP:127.0.0.1' \
 -addext 'basicConstraints=critical,CA:TRUE' -keyout "$w/tls.key" -out "$w/tls.crt" >/dev/null 2>&1
install -m 0644 "$w/tls.crt" /usr/local/share/ca-certificates/aag-fixture.crt
update-ca-certificates >/dev/null
python3 - "$w" <<'PY'
import base64, json, pathlib, secrets, sys
w=pathlib.Path(sys.argv[1]); tok=secrets.token_urlsafe(32)
(w/'token').write_text(tok)
pathlib.Path('/etc/agent-access-gateway/device.json').write_text(json.dumps({'origin':'https://127.0.0.1:19443','device':'test-vps','credential':tok}))
PY
chown root:aag-lookup /etc/agent-access-gateway/device.json; chmod 0640 /etc/agent-access-gateway/device.json
deny runuser -u agent -- cat /etc/agent-access-gateway/device.json
cat >"$w/lookup.py" <<'PY'
from http.server import BaseHTTPRequestHandler, HTTPServer
import json, pathlib, ssl, sys
w=pathlib.Path(sys.argv[1]); k=(w/'allowed.pub').read_text().split()[1]
class Handler(BaseHTTPRequestHandler):
    def log_message(self,*_): pass
    def do_POST(self):
        data=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        auth=self.path=='/api/lookup' and self.headers.get('Authorization')=='Bearer '+(w/'token').read_text() and data.get('device')=='test-vps'
        ok=auth and (w/'approved').exists() and data.get('key')==k
        b=json.dumps({'allowed':ok}).encode(); self.send_response(200 if auth else 403); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b)
s=HTTPServer(('127.0.0.1',19443),Handler); c=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); c.load_cert_chain(w/'tls.crt',w/'tls.key'); s.socket=c.wrap_socket(s.socket,server_side=True); (w/'ready').touch(); s.serve_forever()
PY
python3 "$w/lookup.py" "$w" & oracle=$!
for i in {1..60}; do [[ ! -e $w/ready ]] || break; sleep .05; done
[[ -e $w/ready ]]
# A preexisting static key file may not bypass the online gate.
install -d -m 0755 /var/empty/aag-agent/.ssh
install -m 0644 "$w/wrong.pub" /var/empty/aag-agent/.ssh/authorized_keys
next_probe=2
connect(){ next_probe=$((next_probe+1)); "${SSH[@]}" -b "127.0.0.$next_probe" -i "$w/$1" agent@127.0.0.1 "${2:-status}"; }
step login-denied-before-approval
deny connect allowed status
touch "$w/approved"
step wrong-key-still-denied
deny connect wrong status
step approved-real-ssh-session
connect allowed status >/dev/null || { tail -40 "$w/sshd.log" >&2; exit 1; }
step disallowed-command
deny connect allowed unsupported
step revoke-and-regrant
rm -- "$w/approved"; deny connect allowed status
touch "$w/approved"; connect allowed status >/dev/null
step device-offline-denial
kill "$oracle"; wait "$oracle" || :
deny connect allowed status
[[ $(owner) == owner ]]
step uninstall-owner-still-works
rm -f /var/empty/aag-agent/.ssh/authorized_keys; rmdir /var/empty/aag-agent/.ssh
bash /test/install/linux.sh uninstall --admin fixture-owner
[[ $(owner) == owner && ! -e /usr/local/libexec/aag && $(stat -c '%U:%G:%a' /etc/agent-access-gateway/device.json) == root:root:600 ]]
deny getent passwd agent
deny getent passwd aag-lookup
echo 'PASS: installer rollback, unchanged admin login, valid/invalid key, grant/revoke, unsupported command, offline rejection, scoped uninstall; real isolated OpenSSH.'
