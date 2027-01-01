#!/usr/bin/env bash
# Runs only in a disposable CI runner; boot a fresh offline QEMU guest.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp"/{lists/partial,cache/archives/partial,packages,root/bin,root/proc,root/sys,root/dev,root/run,root/tmp,root/etc}
# Use Debian's archived, signed Bullseye package metadata in an isolated apt
# config. Never add Debian repositories to the host's system apt configuration.
test -e /usr/share/keyrings/debian-archive-keyring.gpg
printf 'deb [signed-by=/usr/share/keyrings/debian-archive-keyring.gpg] https://deb.debian.org/debian bullseye main\n' > "$tmp/sources.list"
apt_opts=(-o "Dir::Etc::sourcelist=$tmp/sources.list" -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$tmp/lists" -o "Dir::Cache=$tmp/cache" -o Debug::NoLocking=true -o APT::Get::List-Cleanup=false)
apt-get "${apt_opts[@]}" update -qq
(
 cd "$tmp/packages"
 apt-get "${apt_opts[@]}" download linux-image-5.10.0-32-amd64=5.10.223-1
 apt-get download busybox-static=1:1.36.1-6ubuntu3.1
)
kernel_pkg=( "$tmp"/packages/linux-image-5.10.0-32-amd64_*.deb )
bb_pkg=( "$tmp"/packages/busybox-static_*.deb )
test "${#kernel_pkg[@]}" -eq 1 && test "${#bb_pkg[@]}" -eq 1
sha256sum "${kernel_pkg[0]}" "${bb_pkg[0]}"
test "$(sha256sum "${kernel_pkg[0]}"|cut -d' ' -f1)" = 86a6792f3a03ab15a643f385830cdaa921f15e3e9c8bf63aa55a9243c62fc797
test "$(sha256sum "${bb_pkg[0]}"|cut -d' ' -f1)" = 944b2728f53ceb3916cec2c962873c9951e612408099601751db2a0a5d81e0ed
dpkg-deb -f "${kernel_pkg[0]}" Package Version Architecture
dpkg-deb -x "${kernel_pkg[0]}" "$tmp/kernel"
dpkg-deb -x "${bb_pkg[0]}" "$tmp/busybox"
if [[ -f "$tmp/busybox/usr/bin/busybox" ]]; then bb="$tmp/busybox/usr/bin/busybox";else bb="$tmp/busybox/bin/busybox";fi
file "$bb" | grep -q 'statically linked'
install -m 0755 "$bb" "$tmp/root/bin/busybox"
ln -s busybox "$tmp/root/bin/sh"
CGO_ENABLED=0 go test -c -o "$tmp/root/cgroup.test" ./internal/cgroup
test -x ./aag
install -m 0755 ./aag "$tmp/root/aag"
chmod 1777 "$tmp/root/tmp"
cat > "$tmp/root/init" <<'INIT'
#!/bin/sh
set -eu
/bin/busybox --install -s /bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs devtmpfs /dev
# Pivot_root cannot use the special initramfs rootfs itself. Switch to an
# ordinary tmpfs root before running real OCI guest namespaces.
mkdir /newroot
mount -t tmpfs tmpfs /newroot -o mode=0755,size=536870912
mkdir -p /newroot/bin /newroot/proc /newroot/sys /newroot/dev /newroot/run /newroot/tmp /newroot/etc /newroot/var/lib
cp /bin/busybox /newroot/bin/busybox
ln -s busybox /newroot/bin/sh
cp /aag /cgroup.test /init2 /newroot/
chmod 1777 /newroot/tmp
mount --move /proc /newroot/proc
mount --move /sys /newroot/sys
mount --move /dev /newroot/dev
exec switch_root /newroot /init2
INIT
cat > "$tmp/root/init2" <<'INIT2'
#!/bin/sh
set -eu
/bin/busybox --install -s /bin
mkdir -p /sys/fs/cgroup
mount -t cgroup2 none /sys/fs/cgroup
echo +memory +pids > /sys/fs/cgroup/cgroup.subtree_control
echo "AAG_KERNEL=$(uname -r)"
case "$(uname -r)" in 5.10.*) ;; *) echo WRONG_KERNEL; poweroff -f;; esac
mkdir /sys/fs/cgroup/probe
if test -f /sys/fs/cgroup/probe/cgroup.kill; then echo CGROUP_KILL_PRESENT; else echo CGROUP_KILL_ABSENT; fi
rmdir /sys/fs/cgroup/probe
if AAG_HOST_VM_TEST=1 /cgroup.test -test.v -test.run='^TestRealRevocation$'; then
 echo AAG_510_CGROUP_PASS
else
 echo AAG_510_FAIL
 poweroff -f
fi
if AAG_HOST_VM_TEST=1 /aag selftest-kernel; then
 echo AAG_510_OCI_PASS
else
 echo AAG_510_FAIL
fi
poweroff -f
INIT2
chmod 0755 "$tmp/root/init2"
chmod 0755 "$tmp/root/init"
(
 cd "$tmp/root"
 find . -print0 | cpio --null -o -H newc --owner=0:0 --quiet | gzip -1 > "$tmp/initramfs.gz"
)
kernel="$tmp/kernel/boot/vmlinuz-5.10.0-32-amd64"
test -f "$kernel"
timeout 240 qemu-system-x86_64 -machine accel=tcg -cpu max -smp 2 -m 768 -display none -serial stdio -monitor none -net none -no-reboot -kernel "$kernel" -initrd "$tmp/initramfs.gz" -append 'console=ttyS0 quiet panic=-1 cgroup_no_v1=all cgroup_enable=memory rdinit=/init' | tee "$tmp/guest.log"
grep -q 'AAG_KERNEL=5.10.' "$tmp/guest.log"
grep -q 'AAG_510_CGROUP_PASS' "$tmp/guest.log"
grep -q 'AAG_510_OCI_PASS' "$tmp/guest.log"
! grep -q 'AAG_510_FAIL' "$tmp/guest.log"
