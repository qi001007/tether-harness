#!/usr/bin/env python3
"""Read the frozen Node archive and verify its bundled runtime assets."""

import argparse
from pathlib import Path


NODE_ASSETS = ("console.html", "tether_dsh_directory_flow.js")
ROOT = Path(__file__).resolve().parents[1]


def check_assets(executable: Path, source_root: Path = ROOT) -> None:
    from PyInstaller.archive.readers import CArchiveReader

    archive = CArchiveReader(executable)
    members = {name.replace("\\", "/"): name for name in archive.toc}
    for name in NODE_ASSETS:
        relative = f"tether/node/{name}"
        if relative not in members:
            raise ValueError(f"Frozen Node archive is missing {relative}")
        if archive.extract(members[relative]) != (source_root / relative).read_bytes():
            raise ValueError(f"Frozen Node asset differs from source: {relative}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    args = parser.parse_args()
    check_assets(args.executable)
    print("Frozen Node archive contains the current console and DSH directory flow.")


if __name__ == "__main__":
    main()
