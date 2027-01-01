#!/bin/bash
# Installs or updates Proton Mail Bridge on a Debian computer, as root: a user of its own that no agent is, a service
# that starts with the computer, and the command `proton-login`. It signs in to nothing.
# Usage: install.sh <the built bridge>
set -euo pipefail
built=$1
here=$(cd "$(dirname "$0")" && pwd)
home=/var/lib/proton-bridge

apt-get install -y -qq --no-install-recommends ca-certificates libfido2-1 libsecret-1-0 pass gnupg >/dev/null
id proton-bridge >/dev/null 2>&1 || useradd --system --user-group --home-dir "$home" --shell /usr/sbin/nologin proton-bridge
install -d -m 700 -o proton-bridge -g proton-bridge "$home"
install -D -m 755 "$here/proton-login" /usr/local/bin/proton-login
install -m 644 "$here/proton-bridge.service" /etc/systemd/system/proton-bridge.service

# Bridge encrypts what it keeps with a key from a password store. Nobody is there to type a password after a restart, so
# the store opens by itself, for this user only.
runuser -u proton-bridge -- env HOME="$home" bash -euc '
	cd; umask 077
	[ -d .password-store ] && exit
	gpg --batch --quiet --passphrase "" --quick-generate-key proton-bridge default default never 2>/dev/null
	pass init proton-bridge >/dev/null
	gpgconf --kill gpg-agent'

systemctl daemon-reload
systemctl stop proton-bridge 2>/dev/null || true
install -D -m 755 "$built" /usr/local/lib/proton-bridge/bridge
systemctl enable --quiet --now proton-bridge
echo "Proton Mail Bridge runs. Sign in with: sudo proton-login"
