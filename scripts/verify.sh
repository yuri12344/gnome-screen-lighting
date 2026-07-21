#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

python3 -m json.tool extension/metadata.json >/dev/null
node --check extension/extension.js
bash -n install.sh uninstall.sh scripts/verify.sh

if command -v shellcheck >/dev/null 2>&1; then
  shellcheck install.sh uninstall.sh scripts/verify.sh
fi

python3 - <<'PY'
import json
from pathlib import Path

metadata = json.loads(Path("extension/metadata.json").read_text())
assert metadata["uuid"] == "gnome-screen-lighting@yuri12344.github.com"
assert metadata["shell-version"] == ["46"]
assert metadata["version"] > 0
assert metadata["version-name"]
PY

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
python3 scripts/build.py --output "$tmp/extension.zip" >/dev/null
python3 - "$tmp/extension.zip" <<'PY'
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1]) as archive:
    assert sorted(archive.namelist()) == [
        "extension.js",
        "metadata.json",
        "stylesheet.css",
    ]
    assert archive.testzip() is None
PY

if grep -RInE \
  '(/home/[^$]|@gmail\.com|ssh[[:space:]]+laptop|192\.168\.|yuuri\.caetano)' \
  --exclude-dir=.git --exclude='verify.sh' .; then
  echo "public-source check failed" >&2
  exit 1
fi

git diff --check
