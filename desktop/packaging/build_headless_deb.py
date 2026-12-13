from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path, PurePosixPath

from prepare_runtime import headless_archive_name, headless_deb_arch, headless_deb_name

ROOT = Path(__file__).resolve().parents[2]
VERSION = json.loads((ROOT / "version.json").read_text(encoding="utf-8"))["components"]["node"]
TARGET = os.environ.get("TETHER_HEADLESS_TARGET", "linux-x64")
ARCHITECTURE = headless_deb_arch(TARGET)
OUTPUT_DIR = ROOT / ".scratch" / "tether-desktop-candidates" / VERSION / "headless" / TARGET
ARCHIVE = OUTPUT_DIR / headless_archive_name(VERSION, TARGET)
DEB_NAME = headless_deb_name(VERSION, TARGET)
PACKAGE_ROOT = f"tether-node-runtime-{VERSION}"
NFPM_SHA256 = "6d7f9a28b2f397934403950fcbba83f598b08d02edbe79a0815b3b4897341750"


def _extract_runtime(temporary: Path, archive_path: Path) -> Path:
    if not archive_path.is_file():
        raise ValueError(f"headless runtime tarball is missing: {archive_path}")
    destination = temporary / "unpacked"
    destination.mkdir()
    deferred_links = []
    member_names = set()
    with tarfile.open(archive_path, "r:gz") as archive:
        for member in archive.getmembers():
            name = member.name.rstrip("/")
            parts = PurePosixPath(name).parts
            if (not parts or parts[0] != PACKAGE_ROOT or name.startswith("/")
                    or "\\" in name or any(part in ("", ".", "..") for part in parts)):
                raise ValueError(f"unsafe runtime archive path: {member.name}")
            if name in member_names:
                raise ValueError(f"duplicate runtime archive path: {member.name}")
            member_names.add(name)
            if not (member.isdir() or member.isfile() or member.issym()):
                raise ValueError(f"unsupported runtime archive entry: {member.name}")
            target = destination.joinpath(*parts)
            if member.issym():
                link = PurePosixPath(member.linkname)
                if (not member.linkname or link.is_absolute() or "\\" in member.linkname
                        or ":" in (link.parts[0] if link.parts else "")):
                    raise ValueError(f"unsafe runtime archive link: {member.name}")
                resolved_parts = list(parts[:-1])
                for part in link.parts:
                    if part in ("", "."):
                        continue
                    if part == "..":
                        if len(resolved_parts) <= 1:
                            raise ValueError(f"runtime archive link escapes package root: {member.name}")
                        resolved_parts.pop()
                    else:
                        resolved_parts.append(part)
                if not resolved_parts or resolved_parts[0] != PACKAGE_ROOT:
                    raise ValueError(f"runtime archive link escapes package root: {member.name}")
                deferred_links.append((target, member.linkname, PurePosixPath(*resolved_parts), name))
                continue
            if member.isdir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                source = archive.extractfile(member)
                if source is None:
                    raise ValueError(f"unreadable runtime archive entry: {member.name}")
                with source, target.open("wb") as output:
                    shutil.copyfileobj(source, output)
                target.chmod(0o755 if member.mode & 0o111 else 0o644)
    symlink_names = {name for _, _, _, name in deferred_links}
    for target, _, _, name in deferred_links:
        if any("/".join(PurePosixPath(name).parts[:index]) in symlink_names
               for index in range(1, len(PurePosixPath(name).parts))):
            raise ValueError(f"runtime archive link has a symlink parent: {name}")
        if target.exists() or target.is_symlink():
            raise ValueError(f"runtime archive link collides with an existing entry: {name}")
    package = destination / PACKAGE_ROOT
    for target, link, _, _name in deferred_links:
        target.parent.mkdir(parents=True, exist_ok=True)
        target.symlink_to(link)
    for target, _, _, name in deferred_links:
        try:
            target.resolve(strict=True).relative_to(package.resolve())
        except (OSError, ValueError) as error:
            raise ValueError(f"runtime archive link is dangling or escapes package root: {name}") from error
    manifest = json.loads((package / "runtime-manifest.json").read_text(encoding="utf-8"))
    if (manifest.get("schema") != 1 or manifest.get("version") != VERSION
            or manifest.get("platform") != TARGET):
        raise ValueError("headless runtime manifest does not match the Debian package")
    required = [
        "bin/tether-node", "resources/tether-runtime/tether-python",
        "laptop/tether-node-pair",
        "tether-source/tether/node/agent.py", "tether-source/tether/node/pair_cli.py",
        "tether-source/tether/node/console.html",
        "tether-source/tether/node/tether_dsh_directory_flow.js",
        "tether-source/tether/node/_tomli/LICENSE",
        "tether-source/tether/node/bin/agents-runtime/codeg-server",
    ]
    if TARGET == "linux-x64":
        required.extend(("resources/tether-runtime/components/nodejs/bin/node",
                         "resources/tether-runtime/components/meshcentral/meshcentral.js"))
    for path in required:
        if not (package / path).is_file():
            raise ValueError(f"runtime package is missing {path}")
    return package


def _nfpm_config(build: Path, payload: Path) -> Path:
    packaging = ROOT / "desktop" / "packaging" / "headless-deb"
    depends = []
    if TARGET == "linux-x64":
        office_dependencies_path = payload / "resources/tether-runtime/components/libreoffice/linux-dependencies.json"
        office_dependencies = json.loads(office_dependencies_path.read_text(encoding="utf-8"))
        depends = office_dependencies.get("depends")
        if (not isinstance(depends, list) or not all(isinstance(item, str) and item for item in depends)
                or office_dependencies.get("source_sha256") != "8290c8f46cb33d6df8f681cb796e0697461ea070f86ec55b63c94d7eb9d9a476"):
            raise ValueError("Debian runtime is missing verified LibreOffice system dependency metadata")
    depends = list(dict.fromkeys([*depends, "passwd", "util-linux"]))
    readme = _write_versioned_file(
        build, "README.Debian", Path("headless-deb") / "README.Debian", "@TETHER_VERSION@"
    )
    config = {
        "name": "tether-node",
        "arch": ARCHITECTURE,
        "platform": "linux",
        "version": VERSION,
        "maintainer": "Tether maintainers",
        "description": "Tether headless Node runtime",
        "license": "MIT",
        "depends": depends,
        "contents": [
            {"src": str(payload) + "/", "dst": f"/opt/tether-node/releases/{VERSION}", "type": "tree"},
            {"src": f"/opt/tether-node/releases/{VERSION}", "dst": "/opt/tether-node/current", "type": "symlink"},
            {"src": str(packaging / "tether-node.service"), "dst": "/usr/lib/systemd/system/tether-node.service", "file_info": {"mode": 0o644}},
            {"src": str(readme), "dst": "/usr/share/doc/tether-node/README.Debian", "file_info": {"mode": 0o644}},
            {"src": str(payload / "laptop" / "tether-node-pair"), "dst": "/usr/bin/tether-node-pair", "file_info": {"mode": 0o755}},
        ],
        "scripts": {
            "preinstall": str(packaging / "preinst"),
            "postinstall": str(_write_postinstall(build)),
            "preremove": str(packaging / "prerm"),
            "postremove": str(packaging / "postrm"),
        },
        "deb": {"arch": ARCHITECTURE},
    }
    path = build / "nfpm.yaml"
    # JSON is a valid YAML subset and safely quotes local absolute paths.
    path.write_text(json.dumps(config, indent=2) + "\n", encoding="utf-8")
    return path


def _write_postinstall(build: Path) -> Path:
    return _write_versioned_file(build, "postinst", Path("headless-deb") / "postinst", "@TETHER_VERSION@")


def _write_versioned_file(build: Path, name: str, source: Path, marker: str) -> Path:
    template = (ROOT / "desktop" / "packaging" / source).read_text(encoding="utf-8")
    path = build / name
    path.write_text(template.replace(marker, VERSION).replace("@TETHER_ARCH@", ARCHITECTURE).replace("@TETHER_TARGET@", TARGET), encoding="utf-8")
    return path


def main() -> int:
    import argparse

    parser = argparse.ArgumentParser()
    parser.add_argument("--nfpm", required=True, type=Path)
    parser.add_argument("--nfpm-archive", required=True, type=Path)
    parser.add_argument("--nfpm-sha256", default=NFPM_SHA256)
    parser.add_argument("--asset-dir", type=Path, default=OUTPUT_DIR)
    args = parser.parse_args()
    if not args.nfpm.is_file() or not args.nfpm_archive.is_file():
        raise ValueError(f"nFPM executable is missing: {args.nfpm}")
    archive_digest = hashlib.sha256(args.nfpm_archive.read_bytes()).hexdigest()
    if archive_digest.lower() != args.nfpm_sha256.lower():
        raise ValueError("nFPM release archive SHA-256 does not match the pinned release")
    with tarfile.open(args.nfpm_archive, "r:gz") as archive:
        member = next((item for item in archive.getmembers() if item.name == "nfpm" and item.isfile()), None)
        if member is None:
            raise ValueError("pinned nFPM archive has no regular nfpm executable")
        source = archive.extractfile(member)
        if source is None:
            raise ValueError("pinned nFPM executable cannot be read from its archive")
        extracted_digest = hashlib.sha256(source.read()).hexdigest()
    digest = hashlib.sha256(args.nfpm.read_bytes()).hexdigest()
    if digest != extracted_digest:
        raise ValueError("nFPM executable does not match the pinned release archive")
    archive_path = args.asset_dir / ARCHIVE.name
    if not archive_path.is_file():
        raise ValueError("build the headless runtime tarball before packaging the Debian asset")
    target = args.asset_dir / DEB_NAME
    if target.exists():
        raise ValueError(f"refusing to replace existing Debian artifact: {target}")
    with tempfile.TemporaryDirectory(prefix="tether-deb-build-", dir=args.asset_dir) as temp:
        build = Path(temp)
        package = _extract_runtime(build, archive_path)
        config = _nfpm_config(build, package)
        command = [str(args.nfpm), "package", "--packager", "deb", "--config", str(config), "--target", str(target)]
        subprocess.run(command, cwd=ROOT, check=True)
    digest = hashlib.sha256()
    with target.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    hexdigest = digest.hexdigest()
    (args.asset_dir / (DEB_NAME + ".sha256")).write_text(f"{hexdigest}  {DEB_NAME}\n", encoding="ascii")
    metadata = {
        "format": "deb", "package": "tether-node", "architecture": ARCHITECTURE,
        "version": VERSION, "filename": DEB_NAME,
        "size": target.stat().st_size, "sha256": hexdigest,
    }
    (args.asset_dir / (DEB_NAME + ".manifest-fragment.json")).write_text(
        json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
    print(f"Created {target} ({target.stat().st_size} bytes, SHA-256 {hexdigest})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
