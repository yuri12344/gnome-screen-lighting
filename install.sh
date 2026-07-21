#!/usr/bin/env bash
set -euo pipefail

UUID='gnome-screen-lighting@yuri12344.github.com'
LEGACY_UUID='screen-brightness@yuri'
REPOSITORY='yuri12344/gnome-screen-lighting'
ASSET='gnome-screen-lighting.shell-extension.zip'
RECOVERY=false
ENABLE=true

usage() {
  cat <<'EOF'
Usage: install.sh [--recovery] [--no-enable]

  --recovery   Re-enable user extensions after an abnormal GNOME Shell crash
  --no-enable  Install the extension without enabling it
EOF
}

while (($#)); do
  case "$1" in
    --recovery)
      RECOVERY=true
      ;;
    --no-enable)
      ENABLE=false
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

require() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "required command not found: $1" >&2
    exit 1
  }
}

require gnome-extensions
require gnome-shell
require gsettings
require python3

shell_major="$(gnome-shell --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')"
if [[ "$shell_major" != '46' ]]; then
  echo "GNOME Shell $shell_major is not supported by this release" >&2
  exit 1
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
archive="$tmp/$ASSET"
script_dir=''
if script_dir_candidate="$(dirname "${BASH_SOURCE[0]}")" &&
   cd "$script_dir_candidate" 2>/dev/null; then
  script_dir="$PWD"
fi

if [[ -f "$script_dir/extension/metadata.json" &&
      -f "$script_dir/scripts/build.py" ]]; then
  python3 "$script_dir/scripts/build.py" --output "$archive" >/dev/null
else
  require curl
  curl -fL \
    "https://github.com/$REPOSITORY/releases/latest/download/$ASSET" \
    -o "$archive"
fi

if gnome-extensions info "$LEGACY_UUID" >/dev/null 2>&1; then
  gnome-extensions disable "$LEGACY_UUID" >/dev/null 2>&1 || true
  gnome-extensions uninstall "$LEGACY_UUID" >/dev/null 2>&1 || \
    rm -rf "$HOME/.local/share/gnome-shell/extensions/$LEGACY_UUID"
fi

was_installed=false
if [[ -d "$HOME/.local/share/gnome-shell/extensions/$UUID" ]]; then
  was_installed=true
fi
if gnome-extensions info "$UUID" >/dev/null 2>&1; then
  gnome-extensions disable "$UUID" >/dev/null 2>&1 || true
fi

gnome-extensions install --force "$archive"

update_extension_lists() {
  local enabled disabled state
  local -a lists
  enabled="$(gsettings get org.gnome.shell enabled-extensions)"
  disabled="$(gsettings get org.gnome.shell disabled-extensions)"
  state="$1"

  mapfile -t lists < <(python3 - "$enabled" "$disabled" "$UUID" "$LEGACY_UUID" "$state" <<'PY'
import ast
import sys

def parse_string_array(value):
    if value.startswith("@as "):
        value = value[4:]
    return ast.literal_eval(value)


enabled = parse_string_array(sys.argv[1])
disabled = parse_string_array(sys.argv[2])
uuid = sys.argv[3]
legacy_uuid = sys.argv[4]
state = sys.argv[5] == "enabled"

enabled = [item for item in enabled if item not in {uuid, legacy_uuid}]
disabled = [item for item in disabled if item not in {uuid, legacy_uuid}]

if state:
    enabled.append(uuid)
else:
    disabled.append(uuid)

print(repr(enabled))
print(repr(disabled))
PY
  )

  gsettings set org.gnome.shell enabled-extensions "${lists[0]}"
  gsettings set org.gnome.shell disabled-extensions "${lists[1]}"
}

if [[ "$ENABLE" == true ]]; then
  gsettings set org.gnome.shell disable-user-extensions false
  update_extension_lists enabled
  if gnome-extensions info "$UUID" >/dev/null 2>&1; then
    gnome-extensions enable "$UUID" >/dev/null 2>&1 || true
  fi
else
  update_extension_lists disabled
fi

remove_legacy_recovery() {
  systemctl --user stop screen-brightness-extension.service >/dev/null 2>&1 || true
  rm -f \
    "$HOME/.local/bin/ensure-screen-brightness-extension" \
    "$HOME/.config/systemd/user/screen-brightness-extension.service" \
    "$HOME/.config/systemd/user/org.gnome.Shell@x11.service.d/screen-brightness.conf" \
    "$HOME/.config/systemd/user/org.gnome.Shell@wayland.service.d/screen-brightness.conf"
  systemctl --user daemon-reload
}

install_recovery() {
  local helper_dir="$HOME/.local/libexec/gnome-screen-lighting"
  local unit_dir="$HOME/.config/systemd/user"

  remove_legacy_recovery
  mkdir -p \
    "$helper_dir" \
    "$unit_dir/org.gnome.Shell@x11.service.d" \
    "$unit_dir/org.gnome.Shell@wayland.service.d"

  cat >"$helper_dir/ensure-enabled" <<EOF
#!/usr/bin/env bash
set -u

for _ in \$(seq 1 80); do
  if gnome-extensions info '$UUID' >/dev/null 2>&1; then
    gsettings set org.gnome.shell disable-user-extensions false
    gnome-extensions enable '$UUID' >/dev/null 2>&1 || true
    if gnome-extensions list --enabled 2>/dev/null | grep -Fxq '$UUID'; then
      exit 0
    fi
  fi
  sleep 0.25
done

exit 1
EOF
  chmod 0755 "$helper_dir/ensure-enabled"

  cat >"$unit_dir/gnome-screen-lighting-recovery.service" <<'EOF'
[Unit]
Description=Restore GNOME Screen Lighting after Shell startup
After=org.gnome.Shell-disable-extensions.service org.gnome.Shell@x11.service org.gnome.Shell@wayland.service

[Service]
Type=oneshot
ExecStart=%h/.local/libexec/gnome-screen-lighting/ensure-enabled
TimeoutStartSec=30
EOF

  for shell in x11 wayland; do
    cat >"$unit_dir/org.gnome.Shell@$shell.service.d/gnome-screen-lighting.conf" <<'EOF'
[Unit]
Wants=gnome-screen-lighting-recovery.service
EOF
  done

  systemctl --user daemon-reload
  systemctl --user reset-failed gnome-screen-lighting-recovery.service \
    >/dev/null 2>&1 || true
  if gnome-extensions info "$UUID" >/dev/null 2>&1; then
    systemctl --user start gnome-screen-lighting-recovery.service
  fi
}

remove_legacy_recovery

if [[ "$RECOVERY" == true ]]; then
  install_recovery
fi

echo "installed $UUID"
if [[ "$was_installed" == true ]] ||
   ! gnome-extensions info "$UUID" >/dev/null 2>&1; then
  echo "restart GNOME Shell to load the updated code"
fi
