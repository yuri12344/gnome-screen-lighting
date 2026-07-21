#!/usr/bin/env bash
set -euo pipefail

UUID='gnome-screen-lighting@yuri12344.github.com'
LEGACY_UUID='screen-brightness@yuri'
UNIT_DIR="$HOME/.config/systemd/user"

command -v python3 >/dev/null 2>&1 || {
  echo "required command not found: python3" >&2
  exit 1
}

for uuid in "$UUID" "$LEGACY_UUID"; do
  if gnome-extensions info "$uuid" >/dev/null 2>&1; then
    gnome-extensions disable "$uuid" >/dev/null 2>&1 || true
    gnome-extensions uninstall "$uuid" >/dev/null 2>&1 || \
      rm -rf "$HOME/.local/share/gnome-shell/extensions/$uuid"
  fi
done

mapfile -t lists < <(python3 - \
  "$(gsettings get org.gnome.shell enabled-extensions)" \
  "$(gsettings get org.gnome.shell disabled-extensions)" \
  "$UUID" "$LEGACY_UUID" <<'PY'
import ast
import sys

removed = {sys.argv[3], sys.argv[4]}

def parse_string_array(value):
    if value.startswith("@as "):
        value = value[4:]
    return ast.literal_eval(value)


enabled = [item for item in parse_string_array(sys.argv[1]) if item not in removed]
disabled = [item for item in parse_string_array(sys.argv[2]) if item not in removed]
print(repr(enabled))
print(repr(disabled))
PY
)
gsettings set org.gnome.shell enabled-extensions "${lists[0]}"
gsettings set org.gnome.shell disabled-extensions "${lists[1]}"

systemctl --user stop \
  gnome-screen-lighting-recovery.service \
  screen-brightness-extension.service >/dev/null 2>&1 || true

rm -rf "$HOME/.local/libexec/gnome-screen-lighting"
rm -f \
  "$HOME/.local/bin/ensure-screen-brightness-extension" \
  "$UNIT_DIR/gnome-screen-lighting-recovery.service" \
  "$UNIT_DIR/screen-brightness-extension.service" \
  "$UNIT_DIR/org.gnome.Shell@x11.service.d/gnome-screen-lighting.conf" \
  "$UNIT_DIR/org.gnome.Shell@x11.service.d/screen-brightness.conf" \
  "$UNIT_DIR/org.gnome.Shell@wayland.service.d/gnome-screen-lighting.conf" \
  "$UNIT_DIR/org.gnome.Shell@wayland.service.d/screen-brightness.conf"

systemctl --user daemon-reload
echo "uninstalled $UUID"
