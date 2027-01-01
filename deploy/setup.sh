#!/bin/bash
# One-time setup. Runs ON THE BOARD'S COMPUTER (Debian) as your normal user; asks for the sudo password.
#   ssh -t you@<address> bash planeboard/app/deploy/setup.sh
# It takes the computer over: renames it, boots it straight to the board, and hands its network to NetworkManager.
set -euo pipefail
[ "$(id -u)" != 0 ] || { echo "Run as your user, not root." >&2; exit 1; }
[ "$(uname -s)" = Linux ] || { echo "This runs on the board's computer, which needs Debian Linux." >&2; exit 1; }
if [ "$(hostname)" != planeboard ]; then
  read -r -p "This turns '$(hostname)' into a plane board and nothing else. Type its name to go on: " answer
  [ "$answer" = "$(hostname)" ] || { echo "Stopping. Nothing was changed." >&2; exit 1; }
fi
APP="$HOME/planeboard/app"
sudo -v

echo "== Packages"
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  nodejs chromium openbox xinit xserver-xorg xserver-xorg-legacy x11-xserver-utils \
  network-manager wpasupplicant dnsmasq-base polkitd qrencode avahi-daemon pciutils rsync \
  firmware-iwlwifi firmware-realtek systemd-timesyncd unattended-upgrades

echo "== Hostname"
sudo hostnamectl set-hostname planeboard
if grep -q '^127\.0\.1\.1' /etc/hosts; then sudo sed -i -E 's/^127\.0\.1\.1\s.*/127.0.1.1\tplaneboard/' /etc/hosts
else echo '127.0.1.1	planeboard' | sudo tee -a /etc/hosts >/dev/null; fi

echo "== Let the board manage Wi-Fi and use port 80"
sudo tee /etc/polkit-1/rules.d/50-planeboard.rules >/dev/null <<R
polkit.addRule(function(action, subject) {
  if (action.id.indexOf("org.freedesktop.NetworkManager.") == 0 && subject.user == "$USER") return polkit.Result.YES;
});
R
echo 'net.ipv4.ip_unprivileged_port_start=80' | sudo tee /etc/sysctl.d/50-planeboard.conf >/dev/null
sudo sysctl -q -p /etc/sysctl.d/50-planeboard.conf
sudo mkdir -p /etc/NetworkManager/dnsmasq-shared.d
echo 'address=/#/10.42.0.1' | sudo tee /etc/NetworkManager/dnsmasq-shared.d/planeboard.conf >/dev/null

echo "== Boot straight to the board"
sudo systemctl set-default multi-user.target
sudo mkdir -p /etc/systemd/system/getty@tty1.service.d
printf '[Service]\nExecStart=\nExecStart=-/sbin/agetty --autologin %s --noclear %%I $TERM\n' "$USER" \
  | sudo tee /etc/systemd/system/getty@tty1.service.d/autologin.conf >/dev/null
cp "$APP/deploy/xinitrc" "$HOME/.xinitrc"
grep -q planeboard-kiosk "$HOME/.profile" 2>/dev/null || cat >> "$HOME/.profile" <<'P'

# planeboard-kiosk
if [ "$(tty)" = /dev/tty1 ] && [ -z "${DISPLAY:-}" ]; then exec startx -- -nocursor; fi
P
sudo loginctl enable-linger "$USER"
mkdir -p "$HOME/.config/systemd/user"
cp "$APP/deploy/planeboard.service" "$HOME/.config/systemd/user/"
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user daemon-reload
systemctl --user enable planeboard

echo "== Hand the network over to NetworkManager (takes effect at the reboot)"
[ -e /etc/network/interfaces.before-planeboard ] || sudo cp -p /etc/network/interfaces /etc/network/interfaces.before-planeboard
printf 'source /etc/network/interfaces.d/*\n\nauto lo\niface lo inet loopback\n' | sudo tee /etc/network/interfaces >/dev/null

echo
echo "Setup finished. Now restart this computer: sudo reboot"
