#!/usr/bin/env python3
import argparse
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
EXTENSION_DIR = ROOT / "extension"
FILES = ("extension.js", "metadata.json", "stylesheet.css")


def zip_timestamp() -> tuple[int, int, int, int, int, int]:
    epoch = max(int(os.environ.get("SOURCE_DATE_EPOCH", "315532800")), 315532800)
    return datetime.fromtimestamp(epoch, timezone.utc).timetuple()[:6]


def build(output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    timestamp = zip_timestamp()

    with ZipFile(output, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
        for name in FILES:
            source = EXTENSION_DIR / name
            info = ZipInfo(name, timestamp)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = ZIP_DEFLATED
            archive.writestr(info, source.read_bytes())


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()

    metadata = json.loads((EXTENSION_DIR / "metadata.json").read_text())
    version = metadata["version-name"]

    if args.output:
        build(args.output)
        print(args.output)
        return

    dist = ROOT / "dist"
    stable = dist / "gnome-screen-lighting.shell-extension.zip"
    versioned = dist / f"gnome-screen-lighting-{version}.shell-extension.zip"
    build(stable)
    versioned.write_bytes(stable.read_bytes())
    print(stable)
    print(versioned)


if __name__ == "__main__":
    main()
