#!/usr/bin/env bash
# Live SFTP tests against a throwaway sshd on 127.0.0.1:2222.
#
# This creates two local users (pptest, ppsftp), so run it only as root in a
# disposable VM or container, never on your own machine. Every key, user and
# address here is made up for the test.
set -euo pipefail

if [[ $EUID -ne 0 || "${PATCHPAD_THROWAWAY_BOX:-}" != "1" ]]; then
  echo "Run as root in a throwaway VM/container with PATCHPAD_THROWAWAY_BOX=1." >&2
  exit 1
fi

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d /tmp/patchpad-sftp.XXXXXX)"
chmod 755 "$T"

for u in pptest ppsftp; do
  id "$u" >/dev/null 2>&1 || useradd -m -s /bin/bash "$u"
  usermod -p '*' "$u"   # unlock for key login, no password
done
ssh-keygen -q -t ed25519 -N '' -C patchpad-test -f "$T/id_test"
ssh-keygen -q -t ed25519 -N 'made-up-passphrase' -C locked-test -f "$T/id_locked"
ssh-keygen -q -t ed25519 -N '' -f "$T/ssh_host_ed25519_key"
for u in pptest ppsftp; do
  install -d -m 700 -o "$u" -g "$u" "/home/$u/.ssh"
  cat "$T/id_test.pub" "$T/id_locked.pub" > "/home/$u/.ssh/authorized_keys"
  chown "$u:$u" "/home/$u/.ssh/authorized_keys"; chmod 600 "/home/$u/.ssh/authorized_keys"
done
cat > "$T/sshd_config" <<CFG
Port 2222
ListenAddress 127.0.0.1
HostKey $T/ssh_host_ed25519_key
PasswordAuthentication no
KbdInteractiveAuthentication no
UsePAM no
PidFile $T/sshd.pid
Subsystem sftp internal-sftp
Match User ppsftp
    ForceCommand internal-sftp
CFG
mkdir -p /run/sshd
/usr/sbin/sshd -f "$T/sshd_config" -E "$T/sshd.log"
trap 'kill "$(cat "$T/sshd.pid")" 2>/dev/null || true; kill "${SSH_AGENT_PID:-}" 2>/dev/null || true' EXIT
sleep 1

eval "$(ssh-agent -s)" >/dev/null
ssh-add -q "$T/id_test"

cd "$ROOT/src-tauri"
HOME="$T/home" PATCHPAD_SSH_TEST="$T" cargo test --test sftp_live -- --test-threads=1
