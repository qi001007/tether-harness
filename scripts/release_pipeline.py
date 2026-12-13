#!/usr/bin/env python3
"""Entry point for the v1 release pipeline.

`status` and `plan` inspect the checkout and print what would be built.
`bump` rewrites the version sources; it is a dry run unless --write is
passed. `run` drives the whole chain in order — bump, build, test, gate,
publish, pin — by calling the entry points that already exist (the matrix
workflow, `scripts/release_gate.py`, the Hub pin route). It does not invent a
second release path.

Everything that leaves this machine is off by default. A bare `run` is a local
readiness report: it bumps in dry-run, runs the update test suites and the
release gate, and refuses `build`, `publish` and `pin` because a CI dispatch
burns minutes and creates a draft, a public release is visible to every device,
and a pin repoints the whole fleet. Name those stages in --approve to let them
act: `--approve build,test` style, comma separated.

Credentials come from the environment and are never printed:
GITHUB_PAT_TOKEN (repo scopes) and TETHER_HUB_OWNER_TOKEN (owner session).
Progress lands in `.scratch/release-run/<version>/state.json` so a watcher can
poll one file and only surface anomalies. See docs/RELEASE_PIPELINE.md.
"""

from __future__ import annotations

import argparse
import http.client
import json
import os
import re
import subprocess
import sys
import time
import tomllib
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

API = "https://api.github.com"
STAGES = ("bump", "build", "test", "gate", "publish", "pin")
NORMAL_STATUS = ("planned", "dry-run", "running", "existing", "success", "PUBLISH-OK", "already-public")
PLUGIN_PACKAGES = (
    "dsh-plugin-tether",
    "dsh-plugin-tether-client",
    "tether-dsh-native-ui",
    "tether-dsh-surface",
)
PLUGIN_VERSION_JSON = Path("packages/dsh-plugin-tether-client/version.json")
PLUGIN_CLIENT = Path("packages/dsh-plugin-tether-client/lib/client.js")
PLUGIN_VERSION_PATTERN = r"""(\bconst\s+PLUGIN_VERSION\s*=\s*)(['"])([^'"\r\n]*)\2"""
PACKAGE_VERSIONS = (
    Path("apps/tether-app/package.json"),
    *(Path("packages") / name / "package.json" for name in PLUGIN_PACKAGES),
    PLUGIN_VERSION_JSON,
)

# target -> (runner, electron, node_only, reason)
MATRIX = {
    "windows-x64": ("windows-latest", True, True, "P0"),
    "linux-x64": ("ubuntu-22.04", True, True, "P0"),
    "macos-x64": ("macos-15-intel", True, True, "P0"),
    "macos-arm64": ("macos-15", True, True, "P0"),
    "linux-arm64": ("ubuntu-22.04-arm", False, True, "P1 Node-only"),
    "windows-arm64": ("windows-11-arm", False, False, "blocked: codeg-server/herdr"),
}


def _version_rows(root: Path, overrides: dict[Path, str] | None = None) -> list[tuple[str, str | None]]:
    def read(relative: Path) -> str:
        path = root / relative
        if overrides is not None:
            return overrides[path]
        return path.read_text(encoding="utf-8")

    components = json.loads(read(Path("version.json"))).get("components")
    if not isinstance(components, dict) or set(components) != {"app", "node", "plugin"}:
        raise ValueError("version.json must define app, node, and plugin versions")
    lock = json.loads(read(Path("apps/tether-app/package-lock.json")))
    pyproject = tomllib.loads(read(Path("pyproject.toml")))
    client_version = re.search(PLUGIN_VERSION_PATTERN, read(PLUGIN_CLIENT))
    return [
        *((f"version.json {name}", components[name]) for name in ("app", "node", "plugin")),
        ("pyproject.toml", pyproject["project"]["version"]),
        *((path.as_posix(), json.loads(read(path)).get("version")) for path in PACKAGE_VERSIONS),
        ("package-lock.json", lock.get("version")),
        ("package-lock root packages", lock.get("packages", {}).get("", {}).get("version")),
        (PLUGIN_CLIENT.as_posix(), client_version.group(3) if client_version else None),
    ]


def _version_problems(rows: list[tuple[str, str | None]], expect: str | None = None) -> list[str]:
    app = rows[0][1]
    problems = []
    if not isinstance(app, str) or not re.fullmatch(r"\d+\.\d+\.\d+", app):
        problems.append(f"APP version is not X.Y.Z: {app!r}")
    problems.extend(f"{name} ({value}) differs from APP ({app})"
                    for name, value in rows[1:] if value != app)
    if expect and app != expect:
        problems.append(f"expected {expect}, found {app}")
    return problems


def validate_versions(root: Path = ROOT) -> dict[str, str]:
    rows = _version_rows(root)
    problems = _version_problems(rows)
    if problems:
        raise ValueError("; ".join(problems))
    return dict.fromkeys(("app", "node", "plugin"), str(rows[0][1]))


def _tag(version: str, channel: str) -> str:
    return f"v{version}" if channel == "stable" else f"v{version}-preview.1"


def status(expect: str | None) -> int:
    rows = _version_rows(ROOT)
    for name, value in rows:
        print(f"{name:32} {value}")
    problems = _version_problems(rows, expect)
    if problems:
        print("\nFAIL")
        for problem in problems:
            print(f"- {problem}")
        return 1
    print(f"\nOK: all version sources agree on {rows[0][1]}")
    return 0


def package_matrix(include_macos: bool = False) -> list[dict[str, str]]:
    return [
        {"target": target, "runner": runner, "platform": target.split("-")[0], "arch": target.split("-")[1]}
        for target, (runner, desktop, node, _) in MATRIX.items()
        if (desktop or node) and (include_macos or not target.startswith("macos-"))
    ]


def required_assets(version: str, channel: str, include_macos: bool = False) -> set[str]:
    feed = "latest" if channel == "stable" else channel
    installer = f"Tether-{version}-win-x64.exe"
    names = {
        "tether-update.json", f"{feed}.yml", f"{feed}-linux.yml", installer, installer + ".blockmap",
        f"Tether-{version}-linux-x86_64.AppImage", f"Tether-{version}-linux-amd64.deb",
        *(f"tether-{component}-{version}.zip" for component in ("app", "node", "plugin")),
        *(f"Tether-node-runtime-{version}-linux-{arch}.{ext}"
          for arch in ("x64", "arm64") for ext in ("tar.gz", "deb")),
    }
    if include_macos:
        names.add(f"{feed}-mac.yml")
        names.update(f"Tether-{version}-mac-{arch}.{ext}" for arch in ("x64", "arm64") for ext in ("dmg", "zip"))
    return names


def missing_assets(release: dict, version: str, channel: str, include_macos: bool) -> list[str]:
    # GitHub can leave a partial draft if a workflow stops during upload.
    uploaded = {item["name"] for item in release.get("assets", [])
                if item.get("state") == "uploaded" and item.get("size", 0) > 0}
    has_mac = any("-mac-" in name or name.endswith("-mac.yml") for name in uploaded)
    return sorted(required_assets(version, channel, include_macos or has_mac) - uploaded)


def plan(version: str, channel: str, include_macos: bool = False) -> int:
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        print(f"invalid version: {version}", file=sys.stderr)
        return 2
    tag = _tag(version, channel)
    print(f"tag      {tag}")
    print(f"channel  {channel}")
    print("\nmatrix")
    for row in package_matrix(include_macos):
        target = row["target"]
        runner, electron, node_only, note = MATRIX[target]
        kinds = "/".join(kind for kind, enabled in (("app", electron), ("node", node_only)) if enabled) or "-"
        print(f"  {target:14} {runner:16} {kinds:9} {note}")
    print("\nartifacts")
    for name in sorted(required_assets(version, channel, include_macos)):
        print(f"  {name}")
    print("\nrequired secrets: TETHER_RELEASE_PRIVATE_KEY")
    print("optional: Windows Authenticode cert" + (", Apple Developer ID + notary credentials" if include_macos else ""))
    return 0


def _replace_once(text: str, pattern: str, replacement: str, path: Path) -> str:
    updated, found = re.subn(pattern, replacement, text, count=1)
    if found != 1:
        raise SystemExit(f"{path}: expected exactly one match for {pattern!r}, found {found}")
    return updated


def _bump_plan(root: Path, version: str) -> list[tuple[Path, str, str]]:
    """Return (path, before, after) for every version source, without writing."""
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise SystemExit(f"invalid version: {version!r} (expected X.Y.Z)")
    plan: list[tuple[Path, str, str]] = []

    version_json = root / "version.json"
    text = version_json.read_bytes().decode("utf-8")
    components = json.loads(text).get("components")
    if not isinstance(components, dict) or set(components) != {"app", "node", "plugin"}:
        raise SystemExit(f"{version_json}: components.app, .node and .plugin are required")
    updated = text
    for key in ("app", "node", "plugin"):
        updated = _replace_once(updated, rf'("{key}"\s*:\s*")[^"]*(")', rf"\g<1>{version}\g<2>", version_json)
    plan.append((version_json, text, updated))

    for relative in PACKAGE_VERSIONS:
        package = root / relative
        text = package.read_bytes().decode("utf-8")
        updated = _replace_once(text, r'(?m)^([ \t]*"version"\s*:\s*")[^"]*(")', rf"\g<1>{version}\g<2>", package)
        plan.append((package, text, updated))

    client = root / PLUGIN_CLIENT
    text = client.read_bytes().decode("utf-8")
    updated = _replace_once(text, PLUGIN_VERSION_PATTERN, rf"\g<1>{json.dumps(version)}", client)
    plan.append((client, text, updated))

    lock = root / "apps" / "tether-app" / "package-lock.json"
    text = lock.read_bytes().decode("utf-8")
    updated = _replace_once(text, r'(?m)^(  "version": ")[^"]*(",\r?)$', rf"\g<1>{version}\g<2>", lock)
    anchor = re.search(r'\n    "": \{\r?\n', updated)
    if anchor is None:
        raise SystemExit(f"{lock}: the root packages entry is missing")
    start = anchor.end()
    match = re.search(r'(?m)^(      "version": ")[^"]*(",\r?)$', updated[start:])
    if match is None:
        raise SystemExit(f"{lock}: the root packages version is missing")
    updated = updated[:start] + match.group(1) + version + match.group(2) + updated[start + match.end():]
    plan.append((lock, text, updated))

    pyproject = root / "pyproject.toml"
    text = pyproject.read_bytes().decode("utf-8")
    updated = _replace_once(text, r'(?m)^(version = ")[^"]*("\r?)$', rf"\g<1>{version}\g<2>", pyproject)
    plan.append((pyproject, text, updated))
    rows = _version_rows(root, {path: after for path, _, after in plan})
    problems = _version_problems(rows, version)
    if problems:
        raise SystemExit("bump would not align: " + ", ".join(problems))
    return plan


def bump(root: Path, version: str, write: bool) -> int:
    plan = _bump_plan(root, version)
    current = str(json.loads(plan[0][1])["components"].get("app") or "?")
    print(f"bump {current} -> {version}")
    for path, _, _ in plan:
        print(f"  {path.relative_to(root).as_posix()} -> {version}")
    if not write:
        print("\ndry run: nothing written; pass --write to update the version sources")
        return 0
    for path, _, after in plan:
        path.write_bytes(after.encode("utf-8"))
        print(f"wrote {path.relative_to(root).as_posix()}")
    print("\nrun `python scripts/release_pipeline.py status` to confirm alignment")
    return 0


def _github(method: str, path: str, body: dict | None = None) -> tuple[int, object]:
    """One GitHub REST call. The token comes from the environment and is never printed."""
    token = os.environ.get("GITHUB_PAT_TOKEN", "").strip()
    if not token:
        raise RuntimeError("GITHUB_PAT_TOKEN is not set; this script will not fall back to gh.")
    request = urllib.request.Request(
        f"{API}{path}",
        data=(json.dumps(body).encode() if body is not None else None),
        method=method,
        headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                 "X-GitHub-Api-Version": "2022-11-28",
                 "User-Agent": "Tether-Release-Pipeline"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as exc:
        return exc.code, str(exc.read()[:400], "utf-8", "replace")


def confirm_draft_target(repo: str, release_id: int, tag: str, commit: str, *, notes: str | None = None) -> None:
    """Rebuilt drafts can retain their previous commit or release notes."""
    if not re.fullmatch(r"[a-f0-9]{40}", commit) or release_id <= 0:
        raise RuntimeError("Invalid draft target")
    path = f"/repos/{repo}/releases/{release_id}"
    status, release = _github("GET", path)
    if status != 200 or release.get("draft") is not True or release.get("tag_name") != tag:
        raise RuntimeError("Expected the uploaded draft for this tag")
    expected = {"tag_name": tag, "draft": True, "target_commitish": commit}
    if notes is not None:
        if not notes.strip():
            raise RuntimeError("Missing signed release notes")
        expected["body"] = notes.strip()

    def matches(row):
        return (row.get("target_commitish") == commit and
                (notes is None or (row.get("body") or "").replace("\r\n", "\n").strip() == expected["body"]))

    if not matches(release):
        if _github("GET", f"/repos/{repo}/git/ref/tags/{tag}")[0] != 404:
            raise RuntimeError("Cannot retarget an existing or unverified Git tag")
        # GitHub can replace the tag name with an untagged-* placeholder when omitted.
        status, _ = _github("PATCH", path, expected)
        if status != 200:
            raise RuntimeError("Could not correct draft target")
        status, release = _github("GET", path)
        if (status != 200 or release.get("draft") is not True or release.get("tag_name") != tag
                or not matches(release)):
            raise RuntimeError("GitHub did not confirm the corrected draft target")


def _find_release_by_tag(repo: str, tag: str) -> tuple[int, object]:
    # The tag endpoint excludes drafts. Authenticated release listings include both.
    path = f"/repos/{repo}/releases?per_page=100"
    page = 1
    while True:
        status, releases = _github("GET", path if page == 1 else f"{path}&page={page}")
        if status != 200:
            return status, releases
        if not isinstance(releases, list) or any(not isinstance(release, dict) for release in releases):
            return 502, "invalid GitHub releases response"
        matches = [release for release in releases if release.get("tag_name") == tag]
        if len(matches) > 1:
            return 409, f"multiple releases found for {tag}"
        if matches:
            return 200, matches[0]
        if len(releases) < 100:
            return 200, None
        page += 1


def _hub(method: str, path: str, body: dict | None = None) -> tuple[int, object]:
    base = os.environ.get("TETHER_HUB_URL", "").strip().rstrip("/")
    token = os.environ.get("TETHER_HUB_OWNER_TOKEN", "").strip()
    if not base or not token:
        raise RuntimeError("TETHER_HUB_URL and TETHER_HUB_OWNER_TOKEN are required to pin.")
    request = urllib.request.Request(
        f"{base}{path}",
        data=(json.dumps(body).encode() if body is not None else None),
        method=method,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=600 if path.endswith("/prepare") else 60) as response:
            raw = response.read()
            return response.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as exc:
        raw = exc.read(4096)
        try:
            return exc.code, json.loads(raw)
        except ValueError:
            return exc.code, raw.decode("utf-8", "replace")[:400]


def _repo() -> str:
    raw = subprocess.run(["git", "-C", str(ROOT), "remote", "get-url", "origin"],
                         capture_output=True, text=True, check=True).stdout.strip()
    match = re.search(r"github\.com[:/]([^/]+)/([^/.]+)", raw)
    if not match:
        raise RuntimeError(f"origin is not a GitHub repository: {raw}")
    return f"{match.group(1)}/{match.group(2)}"


def _state_file(version: str) -> Path:
    path = ROOT / ".scratch" / "release-run" / version
    path.mkdir(parents=True, exist_ok=True)
    return path / "state.json"


def _record(version: str, stage: str, status: str, **extra) -> None:
    """Append one stage result so a watcher polls a single file for anomalies."""
    path = _state_file(version)
    state = {"version": version, "stages": {}}
    if path.is_file():
        try:
            state = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            pass
    state.setdefault("stages", {})[stage] = {"status": status, "at": int(time.time()), **extra}
    state["current"] = stage
    state["anomaly"] = status not in NORMAL_STATUS
    path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
    print(f"[{stage}] {status} " + " ".join(f"{key}={value}" for key, value in extra.items()))


def stage_build(version: str, channel: str, ref: str, sign: bool, poll: float, timeout: float,
                approve: bool = True, include_macos: bool = False, reuse_run_id: str = "") -> int:
    """Reuse an existing release, or dispatch the matrix workflow when asked."""
    tag = _tag(version, channel)
    # A dispatch burns CI minutes and creates a draft release, so a bare `run`
    # does not do it. The unattended chain is a local readiness report.
    if not approve:
        _record(version, "build", "refused", tag=tag, ref=ref,
                reason="pass --approve build; this dispatches CI and creates a draft")
        return 2
    repo = _repo()
    status, release = _find_release_by_tag(repo, tag)
    if status != 200:
        _record(version, "build", "failed", http=status, tag=tag, detail=str(release)[:200])
        return 1
    if release is not None:
        missing = missing_assets(release, version, channel, include_macos)
        if not missing:
            _record(version, "build", "existing", tag=tag, url=release.get("html_url", ""))
            return 0
        if release.get("draft") is not True or not reuse_run_id:
            _record(version, "build", "failed", tag=tag, missing=missing)
            print("发布文件不完整，无法复用：" + ", ".join(missing), file=sys.stderr)
            return 1
    _record(version, "build", "running", workflow="release-matrix.yml", tag=tag)
    status, payload = _github("POST", f"/repos/{repo}/actions/workflows/release-matrix.yml/dispatches",
                              {"ref": ref, "return_run_details": True,
                               "inputs": {"version": version, "channel": channel,
                                          "sign": str(sign).lower(), "include_macos": str(include_macos).lower(),
                                          "reuse_run_id": reuse_run_id}})
    if status not in (200, 204):
        _record(version, "build", "failed", http=status, detail=str(payload)[:200])
        return 1
    run_id = payload.get("workflow_run_id") if isinstance(payload, dict) else None
    if type(run_id) is not int or run_id <= 0:
        _record(version, "build", "unverified", http=status, tag=tag,
                reason="Dispatch accepted without a run ID. Inspect Actions before retrying.")
        return 1
    _record(version, "build", "running", run_id=run_id, tag=tag)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        time.sleep(poll)
        try:
            status, run = _github("GET", f"/repos/{repo}/actions/runs/{run_id}")
        except (OSError, http.client.IncompleteRead) as exc:
            # Repeat only the read. The dispatch has already succeeded.
            print(f"  run {run_id} poll interrupted ({type(exc).__name__}); retrying")
            continue
        if status != 200 or not isinstance(run, dict) or run.get("id") != run_id:
            continue
        print(f"  run {run['id']} status={run.get('status')} "
              f"https://github.com/{repo}/actions/runs/{run['id']}")
        if run.get("status") == "completed":
            conclusion = str(run.get("conclusion"))
            if conclusion == "success":
                status, release = _find_release_by_tag(repo, tag)
                if status != 200 or not release or release.get("draft") is not True:
                    _record(version, "build", "unverified", run_id=run_id, tag=tag, http=status)
                    return 1
                if missing := missing_assets(release, version, channel, include_macos):
                    _record(version, "build", "failed", run_id=run_id, tag=tag, missing=missing)
                    return 1
            _record(version, "build", conclusion, run_id=run["id"], url=run.get("html_url"))
            return 0 if conclusion == "success" else 1
    _record(version, "build", "timeout", run_id=run_id)
    return 1


def stage_test(version: str, commit: str) -> int:
    """Exercise the installed-version lookup and Node transaction recovery before the gates."""
    result = subprocess.run([sys.executable, "-m", "pytest", "-q",
                             "tests/test_node_update_protocol.py::test_frozen_windows_desktop_node_reads_installed_version",
                             "tests/test_updates.py::test_node_transaction_rolls_back_after_manager_recreation",
                             "tests/test_updates.py::test_node_rollback_failure_keeps_recovery_transaction"],
                            cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace")
    tail = result.stdout.strip().splitlines()[-1] if result.stdout.strip() else ""
    _record(version, "test", "success" if result.returncode == 0 else "failed", summary=tail[:160])
    return 0 if result.returncode == 0 else 1


def stage_gate(version: str, commit: str) -> int:
    result = subprocess.run([sys.executable, "scripts/release_gate.py", "run",
                             "--version", version, "--commit", commit],
                            cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", errors="replace")
    verdict = "PUBLISH-OK" if result.returncode == 0 else "PUBLISH-BLOCKED"
    _record(version, "gate", verdict, exit=result.returncode)
    print("\n".join(line for line in result.stdout.splitlines() if line.strip())[-4000:])
    return 0 if result.returncode == 0 else 1


def stage_publish(version: str, channel: str, approve: bool, *, commit: str = "",
                  include_macos: bool = False) -> int:
    tag = _tag(version, channel)
    # Refuse before the first request: an unapproved run must not even look at
    # GitHub, and a missing tag must not be reported as a failed publish.
    if not approve:
        _record(version, "publish", "refused", tag=tag,
                reason="pass --approve publish; a public release is visible to every device")
        return 2
    repo = _repo()
    status, release = _find_release_by_tag(repo, tag)
    if status != 200:
        _record(version, "publish", "failed", http=status, tag=tag, detail=str(release)[:200])
        return 1
    if release is None:
        _record(version, "publish", "failed", tag=tag, reason="release not found")
        return 1
    if release.get("draft") is False:
        if commit and release.get("target_commitish") != commit:
            _record(version, "publish", "failed", tag=tag, reason="public release targets another commit")
            return 1
        _record(version, "publish", "already-public", tag=tag)
        return 0
    release_id = release.get("id")
    target = release.get("target_commitish")
    if release.get("draft") is not True or type(release_id) is not int or release_id <= 0:
        _record(version, "publish", "failed", tag=tag, reason="draft has an invalid release id")
        return 1
    if not commit or target != commit:
        _record(version, "publish", "failed", tag=tag, release_id=release_id,
                reason="draft target_commitish does not match the gated commit",
                target_commitish=target, expected_commit=commit)
        return 1
    if missing := missing_assets(release, version, channel, include_macos):
        _record(version, "publish", "failed", tag=tag, missing=missing)
        print("发布文件不完整，保留草稿：" + ", ".join(missing), file=sys.stderr)
        return 1
    publication = {"draft": False, "tag_name": tag, "target_commitish": commit,
                   "make_latest": "true" if channel == "stable" else "false"}
    status, payload = _github("PATCH", f"/repos/{repo}/releases/{release_id}", publication)
    ok = (status == 200 and isinstance(payload, dict) and payload.get("draft") is False
          and payload.get("tag_name") == tag and payload.get("target_commitish") == commit)
    _record(version, "publish", "success" if ok else "failed", tag=tag, http=status,
            url=payload.get("html_url") if ok else None)
    return 0 if ok else 1


def check_public_feed(version: str, channel: str) -> None:
    """Read both public endpoints without the owner's credentials."""
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))
    from tether.release import verify_signature

    base = os.environ["TETHER_HUB_URL"].strip().rstrip("/")
    with urllib.request.urlopen(base + "/releases/manifest", timeout=30) as response:
        if (response.headers.get("X-Tether-Manifest-Pinned") != version
                or response.headers.get("X-Tether-Manifest-Stale") == "1"):
            raise ValueError("Unexpected distribution")
        manifest = json.load(response)
    verify_signature(manifest)
    components = manifest.get("components") or {}
    if (manifest.get("channel") != channel
            or any(not isinstance(components.get(name), dict)
                   or components[name].get("version") != version
                   for name in ("app", "node", "plugin"))):
        raise ValueError("Unexpected component versions or channel")
    with urllib.request.urlopen(base + "/api/client/bootstrap", timeout=30) as response:
        bootstrap = json.load(response)
    meta = bootstrap.get("release_meta") or {}
    if (meta.get("component", "app") != "app" or meta.get("latest_version") != version
            or meta.get("channel") != channel):
        raise ValueError("Unexpected client version")
    if (not (str(meta.get("release_notes") or "").strip()
             or any(str(item).strip() for item in (meta.get("highlights") or [])))
            or (bootstrap.get("flags") or {}).get("update_notes_modal_enabled") is False):
        raise ValueError("Missing update notification")


def stage_pin(version: str, channel: str, approve: bool, *, commit: str = "") -> int:
    if not approve:
        _record(version, "pin", "refused", target=version,
                reason="pass --approve pin; this points every device feed at this version")
        return 2
    if not commit or not re.fullmatch(r"[a-f0-9]{40}", commit):
        _record(version, "pin", "failed", target=version, reason="missing gated commit")
        return 1
    status, release = _find_release_by_tag(_repo(), _tag(version, channel))
    if (status != 200 or not isinstance(release, dict) or release.get("draft") is not False
            or release.get("target_commitish") != commit):
        _record(version, "pin", "failed", target=version,
                reason="target must be an already-public release for the gated commit")
        return 1
    body = {"version": version}

    def reason(payload):
        detail = payload.get("detail", payload) if isinstance(payload, dict) else {}
        return detail.get("code") if isinstance(detail, dict) else None

    status, payload = _hub("POST", "/api/releases/pin", body)
    if status in (404, 409) and reason(payload) in {"manifest_not_found", "version_not_cached"}:
        # GitHub's latest redirect can lag behind a newly published tag.
        for delay in (0, 5, 10, 20, 30, 45, 60, 60, 60):
            if delay:
                time.sleep(delay)
            status, payload = _hub("POST", "/api/releases/refresh", {})
            if status != 200:
                break
            if (payload.get("upstream_latest_version") == version
                    or version in payload.get("cached_versions", [])):
                status, payload = _hub("POST", "/api/releases/pin", body)
                break
        else:
            _record(version, "pin", "failed", reason="Target version not yet visible on the Hub")
            return 1
    if status == 409 and reason(payload) == "version_artifacts_not_cached":
        status, payload = _hub("POST", "/api/releases/prepare", body)
        if status == 200:
            status, payload = _hub("POST", "/api/releases/pin", body)
    if status != 200:
        _record(version, "pin", "failed", http=status, reason=reason(payload))
        return 1
    try:
        check_public_feed(version, channel)
    except Exception as exc:
        _record(version, "pin", "failed", http=status, reason="Pin accepted but public feed not verified",
                error=type(exc).__name__)
        return 1
    _record(version, "pin", "success", http=status, public_feed_verified=True)
    return 0


def run_chain(version: str, channel: str, until: str, approve: set[str], ref: str,
              sign: bool, write: bool, include_macos: bool = False, reuse_run_id: str = "") -> int:
    if version not in STAGES and not re.fullmatch(r"\d+\.\d+\.\d+", version):
        print(f"invalid version: {version}", file=sys.stderr)
        return 2
    if until not in STAGES:
        print(f"--until must be one of {STAGES}", file=sys.stderr)
        return 2
    commit = subprocess.run(["git", "-C", str(ROOT), "rev-parse", "HEAD"],
                            capture_output=True, text=True).stdout.strip()
    order = STAGES[:STAGES.index(until) + 1]
    refused: list[str] = []
    print(f"release run {version} channel={channel} stages={'->'.join(order)} approve={sorted(approve)}")
    print(f"commit {commit[:9]} ref={ref} state={_state_file(version).relative_to(ROOT).as_posix()}")
    for stage in order:
        if stage == "bump":
            code = bump(ROOT, version, write)
            if code != 0:
                return code
            _record(version, "bump", "success" if write else "dry-run", write=write)
        elif stage == "build":
            code = stage_build(version, channel, ref, sign, 20.0, 3 * 3600.0,
                               approve="build" in approve, include_macos=include_macos, reuse_run_id=reuse_run_id)
        elif stage == "test":
            code = stage_test(version, commit)
        elif stage == "gate":
            code = stage_gate(version, commit)
            if code != 0:
                print("\nPUBLISH-BLOCKED：查看上方失败项和对应日志。")
        elif stage == "publish":
            code = stage_publish(version, channel, "publish" in approve, commit=commit,
                                 include_macos=include_macos)
        elif stage == "pin":
            code = stage_pin(version, channel, "pin" in approve, commit=commit)
            if code == 0 and "publish" in refused:
                # Pin-only backfill is valid after stage_pin confirms this exact
                # gated commit is already public; no publish action was skipped.
                refused.remove("publish")
        else:
            code = 0
        # A failure (1) stops the chain. A refusal (2) means "I did not do this
        # because you did not approve it", which is not an error: keep going so a
        # single run reports every approval that is still missing.
        if code == 1:
            return code
        if code == 2:
            refused.append(stage)
    if refused:
        print(f"\n未执行（缺批准）：{', '.join(refused)}。重跑并加 --approve {','.join(refused)}")
        return 2
    if until == "publish":
        print(f"已公开 {_tag(version, channel)}，尚未切换 Hub 更新源。")
    elif until != "pin" and "build" not in approve:
        print("\n本轮没有对外可见的动作。要发布/切 pin，重跑并加 --approve publish,pin。")
    return 0


def refuse(action: str, version: str, channel: str) -> int:
    print(f"`{action}` was the pre-automation stub and is retired; the chain is one command now.")
    print("Use:")
    print(f"  python scripts/release_pipeline.py run --version {version or '<version>'} "
          f"--channel {channel}")
    print("It stops after `gate` unless you pass --approve publish,pin.")
    return 2


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    status_parser = sub.add_parser("status", help="check version alignment")
    status_parser.add_argument("--expect")
    plan_parser = sub.add_parser("plan", help="print matrix and artifact names")
    plan_parser.add_argument("--version", required=True)
    plan_parser.add_argument("--channel", default="stable", choices=("preview", "stable"))
    bump_parser = sub.add_parser("bump", help="rewrite the version sources (dry run by default)")
    bump_parser.add_argument("--version", required=True)
    bump_parser.add_argument("--write", action="store_true", help="apply the rewrite")
    run_parser = sub.add_parser("run", help="bump -> build -> test -> gate -> publish -> pin")
    run_parser.add_argument("--version", required=True)
    run_parser.add_argument("--channel", default="stable", choices=("preview", "stable"))
    run_parser.add_argument("--until", default="gate", choices=STAGES,
                            help="last stage to attempt (default gate: nothing externally visible)")
    run_parser.add_argument("--approve", default="",
                            help="comma list of stages that may leave this machine: build,publish,pin")
    run_parser.add_argument("--ref", default=None, help="branch/tag the workflow dispatches on")
    for command in (plan_parser, run_parser):
        command.add_argument("--include-macos", action="store_true", help="also build both macOS desktop targets")
    run_parser.add_argument("--reuse-run-id", default="", help="resume with verified packages from a failed or cancelled run")
    run_parser.add_argument("--sign", action="store_true", help="ask CI to sign (needs certs)")
    run_parser.add_argument("--write", action="store_true", help="let the bump stage rewrite files")
    for name in ("build", "promote"):
        command = sub.add_parser(name, help="retired stub; prints the run command")
        command.add_argument("--version", default="")
        command.add_argument("--channel", default="stable", choices=("preview", "stable"))
    args = parser.parse_args(argv)
    if args.command == "status":
        return status(args.expect)
    if args.command == "plan":
        return plan(args.version, args.channel, args.include_macos)
    if args.command == "bump":
        return bump(ROOT, args.version, args.write)
    if args.command == "run":
        ref = args.ref or subprocess.run(["git", "-C", str(ROOT), "rev-parse", "--abbrev-ref", "HEAD"],
                                         capture_output=True, text=True).stdout.strip()
        return run_chain(args.version, args.channel, args.until,
                         {item.strip() for item in args.approve.split(",") if item.strip()},
                         ref, args.sign, args.write, args.include_macos, args.reuse_run_id)
    return refuse(args.command, args.version, args.channel)


if __name__ == "__main__":
    # Windows 控制台默认 GBK，中文提示会乱码；强制 UTF-8 输出。
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
