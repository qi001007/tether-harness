"""Minimal module dispatcher for the packaged headless Tether Python runtime."""

from __future__ import annotations

import os
import runpy
import sys


ALLOWED_MODULES = {"tether.node.agent", "tether.node.pair_cli", "tether.updates_cli"}


def main() -> int:
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")
    args = sys.argv[1:]
    if len(args) < 2 or args[0] != "-m" or args[1] not in ALLOWED_MODULES:
        print("This bundled runtime accepts only managed Tether Node, pairing, and updater commands.", file=sys.stderr)
        return 64
    module = args[1]
    sys.argv = [module, *args[2:]]
    runpy.run_module(module, run_name="__main__", alter_sys=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
