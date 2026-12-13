#!/usr/bin/env python3
"""Build standalone plugin and APP archives (no repository clone needed)."""
from __future__ import annotations

import argparse
import base64
import json
import hashlib
import os
import re
import sys
import subprocess
import tempfile
import time
import zipfile
from collections.abc import Iterator
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from scripts.release_pipeline import PLUGIN_PACKAGES, validate_versions  # noqa: E402
from tether.release import canonical_bytes, verify_signature  # noqa: E402

OUT = ROOT / "release"
VERSION = json.loads((ROOT / "version.json").read_text(encoding="utf-8"))["components"]["app"]
MIN_UPDATER_VERSION = "0.2.1"
SKIP = {"node_modules", "data", "__pycache__", ".pytest_cache", ".venv", ".git", "release",
        ".aws", ".dsh", ".ssh", "credentials"}


def tree_files(src: Path) -> Iterator[tuple[Path, str]]:
    for path in sorted(src.rglob("*"), key=lambda entry: entry.as_posix()):
        parts = path.relative_to(ROOT)
        relative = parts.as_posix()
        if relative.startswith("packages/tether-dsh-surface/updater/"):
            continue
        if path.is_symlink() or any(part in SKIP or part.startswith(".env") or part == ".credentials.yaml"
                                    for part in parts.parts):
            continue
        if path.is_file():
            yield path, relative


def add_tree(archive: zipfile.ZipFile, src: Path, prefix: str) -> None:
    for path, relative in tree_files(src):
        archive.write(path, f"{prefix}/{relative}")


def add_file(archive: zipfile.ZipFile, rel: str, prefix: str) -> None:
    path = ROOT / rel
    if path.exists():
        if rel == "laptop/install-node.sh":
            payload = path.read_bytes().replace(b"\r\n", b"\n").replace(b"\r", b"\n")
            archive.writestr(f"{prefix}/{rel}", payload, compress_type=zipfile.ZIP_DEFLATED)
        else:
            archive.write(path, f"{prefix}/{rel}")


def add_tether_runtime(archive: zipfile.ZipFile, prefix: str, *, target_platform: str | None = None,
                      codeg_web: Path | None = None) -> None:
    """Add only the public client/Node runtime; Controller and web admin UI are private."""
    for rel in ("tether/__init__.py", "tether/updates.py", "tether/updates_cli.py",
                "tether/release.py", "tether/ed25519.py", "tether/mcp_server.py"):
        add_file(archive, rel, prefix)
    node = ROOT / "tether" / "node"
    directory_flow = node / "tether_dsh_directory_flow.js"
    if not directory_flow.is_file() or directory_flow.is_symlink():
        raise ValueError("Tether Node tether_dsh_directory_flow.js asset is missing")
    windows_excluded_runtime_files = {
        "bin/herdr-linux-x86_64",
        "bin/herdr-macos-x86_64",
        "bin/herdr-macos-aarch64",
        "bin/croc-linux-x64",
        "bin/croc-darwin-x64",
        "bin/croc-darwin-arm64",
    }
    for path in node.rglob("*"):
        if path.is_file() and not path.is_symlink() and (
                path.suffix in {".py", ".html"} or "bin" in path.relative_to(node).parts
                or path == directory_flow or path == node / "_tomli" / "LICENSE"):
            if codeg_web and path.is_relative_to(node / "bin/agents-runtime/web"):
                continue
            if target_platform == "windows" and path.relative_to(node).as_posix() in windows_excluded_runtime_files:
                continue
            rel = path.relative_to(ROOT).as_posix()
            if "__pycache__" not in path.parts:
                archive.write(path, f"{prefix}/{rel}")
    if codeg_web:
        for name in ("index.html", "workspace.html", "login.html", "token.html"):
            if not (codeg_web / name).is_file():
                raise ValueError(f"Codeg static export is missing {name}")
        for path in sorted(codeg_web.rglob("*")):
            if path.is_file() and not path.is_symlink():
                archive.write(path, f"{prefix}/tether/node/bin/agents-runtime/web/{path.relative_to(codeg_web).as_posix()}")


def add_windows_herdr_runtime(archive: zipfile.ZipFile, prefix: str, herdr_runtime: Path) -> None:
    from scripts.hydrate_herdr_runtime import verify_windows_runtime

    herdr_runtime = Path(herdr_runtime)
    relatives = verify_windows_runtime(herdr_runtime)
    targets = [f"{prefix}/tether/node/bin/{relative}" for relative in relatives]
    existing = {item.filename for item in archive.infolist()}
    duplicate = next((target for target in targets if target in existing), None)
    if duplicate is not None:
        raise ValueError(f"Node ZIP already contains Herdr runtime member: {duplicate}")
    for relative, target in zip(relatives, targets, strict=True):
        archive.write(herdr_runtime / relative, target)


def release_private_key():
    material = os.environ.get("TETHER_RELEASE_PRIVATE_KEY", "").strip()
    key_file = os.environ.get("TETHER_RELEASE_PRIVATE_KEY_FILE", "").strip()
    if not material and key_file:
        material = Path(key_file).read_text(encoding="ascii").strip()
    if not material:
        if os.environ.get("TETHER_REQUIRE_SIGNED_RELEASE", "") == "1":
            raise SystemExit("TETHER_RELEASE_PRIVATE_KEY is required for a signed release")
        return None
    try:
        seed = base64.b64decode(material.encode("ascii"), validate=True)
    except (ValueError, UnicodeError):
        raise SystemExit("TETHER_RELEASE_PRIVATE_KEY must be base64-encoded")
    if len(seed) != 32:
        raise SystemExit("TETHER_RELEASE_PRIVATE_KEY must contain a 32-byte Ed25519 seed")
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    return Ed25519PrivateKey.from_private_bytes(seed)


def rollout_config() -> dict:
    percent_text = os.environ.get("TETHER_ROLLOUT_PERCENT", "100").strip() or "100"
    try:
        percent = int(percent_text)
    except ValueError:
        raise SystemExit("TETHER_ROLLOUT_PERCENT must be an integer")
    if not 0 <= percent <= 100:
        raise SystemExit("TETHER_ROLLOUT_PERCENT must be between 0 and 100")
    include = [item.strip() for item in os.environ.get("TETHER_ROLLOUT_INCLUDE", "").split(",") if item.strip()]
    exclude = [item.strip() for item in os.environ.get("TETHER_ROLLOUT_EXCLUDE", "").split(",") if item.strip()]
    rollout = {"percent": percent, "include": include, "exclude": exclude}
    if os.environ.get("TETHER_ROLLOUT_HOLD", "") == "1":
        rollout["hold"] = True
    return rollout


def archive_compatibility(path: Path, component: str, *, max_archive_bytes: int,
                          max_file_bytes: int, max_files: int, max_compression_ratio: int,
                          allowed: tuple[str, ...]) -> dict:
    issues = []
    size = path.stat().st_size
    if size > max_archive_bytes:
        issues.append(f"archive exceeds {max_archive_bytes} byte limit ({size})")
    largest = (0, "")
    rejected = []
    with zipfile.ZipFile(path) as archive:
        files = [item for item in archive.infolist() if not item.is_dir()]
        if len(files) > max_files:
            issues.append(f"archive has {len(files)} files; limit is {max_files}")
        for item in files:
            relative = item.filename.split("/", 1)[-1]
            largest = max(largest, (item.file_size, relative))
            if item.file_size > max_file_bytes:
                issues.append(f"member exceeds {max_file_bytes} byte limit: {relative} ({item.file_size})")
            if item.file_size and (not item.compress_size or item.file_size / item.compress_size > max_compression_ratio):
                issues.append(f"member exceeds compression ratio {max_compression_ratio}: {relative}")
            if relative == "version.json" or relative in {"README-INSTALL.md", ".env.example"}:
                continue
            if component == "app":
                if relative == "pyproject.toml":
                    continue
                if relative.startswith("tether/") and relative not in allowed:
                    continue
                if relative.startswith("packages/tether-ui/"):
                    continue
            if component == "node" and relative.startswith("tether/") and Path(relative).name in {"description.md", "backlog.md"}:
                continue
            if not (any(relative.startswith(prefix) for prefix in allowed if prefix.endswith("/")) or relative in allowed):
                rejected.append(relative)
        if rejected:
            issues.append("files rejected by updater allowlist: " + ", ".join(rejected[:8]))
    return {"compatible": not issues, "issues": issues, "archive_bytes": size,
            "largest_member": {"path": largest[1], "bytes": largest[0]}}


def preflight_release_archives(archives: dict[str, Path]) -> dict[str, dict]:
    from tether.updates import (APP_ALLOWED, MAX_ARCHIVE_BYTES, MAX_ARCHIVE_FILES,
                                MAX_COMPRESSION_RATIO, MAX_FILE_BYTES, NODE_ALLOWED)

    legacy_limits = {"max_archive_bytes": 100 * 1024 * 1024,
                     "max_file_bytes": 32 * 1024 * 1024,
                     "max_files": 4096, "max_compression_ratio": 150}
    legacy_allowed = {
        "app": ("apps/tether-app/", "packages/tether-ui/src/", "packages/tether-ui/web/", "assets/",
                "tether/__init__.py", "tether/updates.py", "tether/updates_cli.py", "tether/release.py",
                "tether/ed25519.py", "desktop/install-app.ps1", "desktop/install-app.cmd", "version.json"),
        "node": ("tether/", "laptop/tether-node.ps1", "laptop/bootstrap-node.ps1", "laptop/install-node.sh",
                 "pyproject.toml", "version.json"),
    }
    current_allowed = {"app": APP_ALLOWED, "node": NODE_ALLOWED}
    current_limits = {"max_archive_bytes": MAX_ARCHIVE_BYTES, "max_file_bytes": MAX_FILE_BYTES,
                      "max_files": MAX_ARCHIVE_FILES, "max_compression_ratio": MAX_COMPRESSION_RATIO}
    reports = {}
    for component, path in archives.items():
        current = archive_compatibility(path, component, **current_limits, allowed=current_allowed[component])
        legacy = archive_compatibility(path, component, **legacy_limits, allowed=legacy_allowed[component])
        reports[component] = {"current": current, "legacy_0.3.6": legacy}
        print(f"{component} updater preflight: current={current}; legacy_0.3.6={legacy}")
        if not current["compatible"]:
            raise ValueError(f"{component} archive cannot be applied by the current updater: {'; '.join(current['issues'])}")
    return reports


def build_plugin_archive(output_dir: Path) -> Path:
    """Build the versioned plugin ZIP from the same sources used by desktop packaging."""
    version = validate_versions(ROOT)["plugin"]
    prefix = f"tether-plugin-{version}"
    output_dir.mkdir(parents=True, exist_ok=True)
    destination = output_dir / f"{prefix}.zip"
    sources = [(ROOT / rel, rel) for rel in (
        "desktop/install-plugin.ps1", "scripts/build-native-ui-bridge.mjs", "version.json",
    )]
    for package in PLUGIN_PACKAGES:
        sources.extend(tree_files(ROOT / "packages" / package))
    for rel in ("tether/__init__.py", "tether/updates.py", "tether/updates_cli.py",
                "tether/release.py", "tether/ed25519.py", "tether/node/__init__.py",
                "tether/node/dsh_sessions.py", "tether/node/dsh_restart.py"):
        sources.append((ROOT / rel, f"packages/tether-dsh-surface/updater/{rel}"))

    with tempfile.TemporaryDirectory(prefix=".build-plugin-", dir=output_dir) as staging:
        archive_path = Path(staging) / destination.name
        with zipfile.ZipFile(archive_path, "w", zipfile.ZIP_DEFLATED) as archive:
            def write_member(relative: str, payload: str | bytes) -> None:
                info = zipfile.ZipInfo(f"{prefix}/{relative}")
                info.create_system = 3
                archive.writestr(info, payload, zipfile.ZIP_DEFLATED)

            # Fixed ZIP metadata and checkout line endings keep the payload consistent across runners.
            text_suffixes = {".ps1", ".mjs", ".py", ".json", ".js", ".md", ".yml", ".yaml",
                             ".ts", ".txt", ".html", ".css", ".svg"}
            for source, relative in sources:
                payload = source.read_bytes()
                if source.suffix in text_suffixes:
                    payload = payload.replace(b"\r\n", b"\n")
                write_member(relative, payload)
            write_member("README-INSTALL.md", """# Tether DSH plugin (standalone)

1. Close DeepSeek Harness.
2. Run `desktop\\install-plugin.ps1` from this folder.
3. Start DeepSeek Harness and open Tether in the sidebar.

This archive contains only the DSH plugin. It does not install the APP or a Node.
Open Tether and use its connection page to configure the service address and credentials.
The plugin is a client: it can connect to a Hub and control devices that run a Node.
It does NOT make this machine a target by itself. To be controlled, also install the
Node ZIP (or the APP, whose supervisor can start a Node). This archive does not install
or start a server.
""")
        os.replace(archive_path, destination)
    return destination


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Build local Tether component release archives")
    parser.add_argument("--release-tag")
    parser.add_argument("--channel", choices=("stable", "preview"), default="stable")
    parser.add_argument("--node-deb", type=Path)
    parser.add_argument("--codeg-web", type=Path, help="built Codeg static export for both ZIPs")
    parser.add_argument("--herdr-runtime", type=Path,
                         help="directory containing the pinned, hydrated Windows Herdr/ConPTY files")
    parser.add_argument("--output-dir", type=Path)
    args = parser.parse_args(argv)
    if args.channel == "preview" and not args.node_deb:
        parser.error("preview requires the Node Debian asset")
    versions = validate_versions(ROOT)
    version = versions["app"]
    release_tag = args.release_tag or f"v{version}"
    if args.channel == "stable":
        if release_tag != f"v{version}":
            parser.error("stable release tag must match the APP/Node component version")
    elif not re.fullmatch(
        rf"v{re.escape(version)}-preview\.[1-9][0-9]*", release_tag
    ):
        parser.error("preview release tag must be v<APP/Node version>-preview.<positive integer>")
    node_deb = args.node_deb.resolve() if args.node_deb else None
    herdr_runtime = args.herdr_runtime.resolve() if args.herdr_runtime else None
    if node_deb is not None:
        if not node_deb.is_file():
            parser.error("--node-deb must name an existing Debian package")
        try:
            fields = [subprocess.run(
                ["dpkg-deb", "--field", str(node_deb), name],
                check=True, capture_output=True, text=True).stdout.strip()
                for name in ("Package", "Version", "Architecture")]
        except (OSError, subprocess.CalledProcessError):
            parser.error("--node-deb requires dpkg-deb to verify package metadata")
        if fields != ["tether-node", version, "amd64"]:
            parser.error("--node-deb must be Package=tether-node, matching version, Architecture=amd64")
    output_dir = args.output_dir.resolve() if args.output_dir else OUT
    output_dir.mkdir(parents=True, exist_ok=True)
    stage_dir = tempfile.TemporaryDirectory(prefix=".build-release-", dir=output_dir)
    stage = Path(stage_dir.name)
    app_prefix = f"tether-app-{version}"
    plugin = build_plugin_archive(stage)

    app = stage / f"tether-app-{version}.zip"
    with zipfile.ZipFile(app, "w", zipfile.ZIP_DEFLATED) as archive:
        add_tree(archive, ROOT / "apps" / "tether-app", app_prefix)
        add_tree(archive, ROOT / "packages" / "tether-ui", app_prefix)
        add_tether_runtime(archive, app_prefix, target_platform="windows", codeg_web=args.codeg_web)
        add_tree(archive, ROOT / "assets", app_prefix)
        for rel in ("pyproject.toml", ".env.example", "version.json", "desktop/install-app.ps1", "desktop/install-app.cmd"):
            add_file(archive, rel, app_prefix)
        archive.writestr(f"{app_prefix}/README-INSTALL.md", """# Tether APP (standalone)

Run `apps\\tether-app\\Tether-App.vbs` (or `desktop\\install-app.ps1` for a shortcut).
The launcher creates `.venv`, installs Python deps once, installs Electron once.

This archive contains only the APP. It does not install the DSH plugin or a Hub.
To use a Hub, create `apps\\tether-app\\data\\hub.json` with url/accessToken/nodeToken.
When `nodeToken` is present, the APP supervisor starts a local Node and this machine
can be controlled by other devices. The DeepSeek Harness desktop app must be installed
for native DSH sessions; the DSH plugin is optional.
Without a Hub, the APP starts a local private Controller and Node only when the private
tether-harness-server component is installed. Otherwise, configure a Hub or install that component.
""")

    node_prefix = f"tether-node-{version}"
    node = stage / f"tether-node-{version}.zip"
    with zipfile.ZipFile(node, "w", zipfile.ZIP_DEFLATED) as archive:
        add_tether_runtime(archive, node_prefix, codeg_web=args.codeg_web)
        if herdr_runtime is not None:
            add_windows_herdr_runtime(archive, node_prefix, herdr_runtime)
        with zipfile.ZipFile(plugin) as plugin_archive:
            for info in plugin_archive.infolist():
                relative = info.filename.split("/", 1)[1]
                if relative.startswith("packages/"):
                    archive.writestr(f"{node_prefix}/{relative}", plugin_archive.read(info))
        for rel in ("laptop/tether-node.ps1", "laptop/bootstrap-node.ps1",
                    "laptop/install-node.sh", "pyproject.toml", "version.json"):
            add_file(archive, rel, node_prefix)
        add_file(archive, "THIRD_PARTY_NOTICES.md", node_prefix)
        archive.writestr(f"{node_prefix}/README-INSTALL.md", """# Tether Node (standalone)

Install the Python dependencies listed in `pyproject.toml`, then run
`laptop\\bootstrap-node.ps1` with `-ControllerUrl` and `-Token`, or create a
local `.env` containing `TETHER_CONTROLLER` and `TETHER_NODE_TOKEN`. Configure
the Hub WebSocket URL to end in `/ws/node`. Existing `.env` files are kept;
missing configuration is reported without starting against placeholders.
On Linux or macOS run `bash laptop/install-node.sh --controller <ws-url> --token <token>`
(the script creates its own venv and launcher).
Device name defaults to this computer's hostname.

The Node is a headless target-device agent: it has no chat UI and is controlled
from an APP or DSH plugin on another device. It connects outbound to the Hub;
no inbound port or Tailscale/VPN is required. This archive contains the Node
backend and launch/bootstrap scripts; it does not install APP or modify a
DeepSeek Harness profile.
""")

    preflight_release_archives({"app": app, "node": node})
    rollout = rollout_config()
    manifest = {"schema": 1, "channel": args.channel,
                "released_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "components": {}}
    for component, archive in (("app", app), ("node", node), ("plugin", plugin)):
        payload = archive.read_bytes()
        manifest["components"][component] = {
            "version": version,
            "url": f"https://github.com/qi001007/tether-harness/releases/download/{release_tag}/{archive.name}",
            "sha256": hashlib.sha256(payload).hexdigest(),
            "size": len(payload),
            "protocol": 1,
            "min_protocol": 1,
            "min_updater": MIN_UPDATER_VERSION,
            "rollout": rollout,
        }
    if node_deb is not None:
        payload = node_deb.read_bytes()
        node_entry = manifest["components"]["node"]
        node_entry["debian"] = {"amd64": {
            "format": "deb", "package": "tether-node", "architecture": "amd64",
            "version": version,
            "url": f"https://github.com/qi001007/tether-harness/releases/download/{release_tag}/{node_deb.name}",
            "sha256": hashlib.sha256(payload).hexdigest(), "size": len(payload),
        }}
        node_deb_stage = stage / node_deb.name
        node_deb_stage.write_bytes(payload)
    else:
        node_deb_stage = None
    key = release_private_key()
    if args.channel == "preview" and key is None:
        raise SystemExit("TETHER_RELEASE_PRIVATE_KEY is required for a signed preview candidate")
    if key is not None:
        manifest["signature"] = base64.b64encode(key.sign(canonical_bytes(manifest))).decode("ascii")
        verify_signature(manifest)
    manifest_path = stage / "tether-update.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # The public one-command entry is `curl …/install.sh | bash`, and it fetches
    # install-node.sh from the same release. Both therefore have to be release
    # assets, or the served script has no upstream to pull from and the copy on
    # the Hub stays an unversioned artifact nobody owns.
    installer_stages = []
    for name in ("install.sh", "install-node.sh"):
        source = ROOT / "laptop" / name
        if not source.is_file():
            raise SystemExit(f"missing installer source: laptop/{name}")
        destination = stage / name
        destination.write_bytes(source.read_bytes().replace(b"\r\n", b"\n"))
        installer_stages.append(destination)

    staged_artifacts = (plugin, app, node) + ((node_deb_stage,) if node_deb_stage else ()) + tuple(installer_stages) + (manifest_path,)
    final_artifacts = []
    for archive in staged_artifacts:
        destination = output_dir / archive.name
        os.replace(archive, destination)
        final_artifacts.append(destination)
    stage_dir.cleanup()
    for archive in final_artifacts:
        print(archive.name, archive.stat().st_size)
    print("signed" if key is not None else "unsigned development manifest")


if __name__ == "__main__":
    main()
