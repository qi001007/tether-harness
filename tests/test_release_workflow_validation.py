from __future__ import annotations

import json
from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[1]


def test_legacy_release_workflow_checks_versions_only() -> None:
    workflow = yaml.safe_load((ROOT / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8"))
    triggers = workflow.get("on", workflow.get(True))
    assert list(triggers) == ["workflow_dispatch"]
    assert set(triggers["workflow_dispatch"]["inputs"]) == {"version"}
    assert workflow["permissions"] == {"contents": "read"}
    assert set(workflow["jobs"]) == {"validate"}
    job = workflow["jobs"]["validate"]
    assert "permissions" not in job
    assert [step["run"] for step in job["steps"] if "run" in step] == [
        'python scripts/release_pipeline.py status --expect "$VERSION"'
    ]


def test_all_frozen_node_runtimes_include_the_dsh_directory_bridge() -> None:
    for name in ("tether-desktop-candidate.yml", "release-matrix.yml"):
        workflow = yaml.safe_load((ROOT / ".github/workflows" / name).read_text(encoding="utf-8"))
        steps = workflow["jobs"]["package"]["steps"]
        runtime = next(s["run"] for s in steps if "python -m PyInstaller " in s.get("run", ""))
        assert "for asset in console.html tether_dsh_directory_flow.js" in runtime
        assert 'test -s "tether/node/$asset"' in runtime
        assert '"${DATA_ARGS[@]}"' in runtime
        assert runtime.index('python scripts/check_frozen_node_assets.py "$frozen_node"') > runtime.index(
            "desktop/packaging/python_dispatch.py"
        )


def test_desktop_preview_workflow_uploads_ci_artifacts_without_writing_a_release() -> None:
    raw = (ROOT / ".github" / "workflows" / "tether-desktop-candidate.yml").read_text(encoding="utf-8")
    workflow = yaml.safe_load(raw)
    triggers = workflow.get("on", workflow.get(True))
    assert list(triggers) == ["workflow_dispatch"]
    assert set(triggers["workflow_dispatch"]["inputs"]) == {"version", "posix_only"}
    assert workflow["permissions"] == {"contents": "read"}
    assert workflow["env"]["TETHER_RELEASE_CHANNEL"] == "preview"

    jobs = workflow["jobs"]
    assert set(jobs) == {"build-codeg-web", "test", "package"}
    assert all("permissions" not in job for job in jobs.values())
    assert jobs["package"]["needs"] == ["build-codeg-web", "test"]
    assert jobs["test"]["name"] == "test-${{ matrix.os }}"
    assert "fail-fast: false" in raw
    assert "python -m pytest -q" in raw
    assert "node --test --test-force-exit tests/test_*.mjs" in raw
    assert "node --test --test-force-exit tests/test_*.cjs" in raw

    steps = jobs["package"]["steps"]
    validate = next(step for step in steps if step.get("name") == "Check APP, Node and plugin version alignment")
    assert validate["run"] == 'python scripts/release_pipeline.py status --expect "$CANDIDATE_VERSION"'
    upload = next(step for step in steps if step.get("name") == "Upload preview package artifacts")
    assert upload["with"]["name"] == "tether-${{ matrix.target }}-${{ env.CANDIDATE_VERSION }}-preview"
    assert "tether-node-runtime-linux-x64-${{ env.CANDIDATE_VERSION }}-preview" in raw
    assert "0.2.93" not in raw and "action-gh-release" not in raw


def test_release_matrix_workflow_is_manual_draft_only_and_tests_every_platform() -> None:
    raw = (ROOT / ".github" / "workflows" / "release-matrix.yml").read_text(encoding="utf-8")
    workflow = yaml.safe_load(raw)
    triggers = workflow.get("on", workflow.get(True))
    assert list(triggers) == ["workflow_dispatch"]
    inputs = triggers["workflow_dispatch"]["inputs"]
    assert set(inputs) == {"version", "channel", "sign", "reuse_run_id", "include_macos"}
    assert inputs["include_macos"]["default"] is False
    assert inputs["reuse_run_id"]["required"] is False
    assert inputs["sign"]["default"] is False
    assert inputs["channel"]["default"] == "stable"
    assert workflow["env"]["TETHER_RELEASE_CHANNEL"] == "${{ inputs.channel }}"

    assert "concurrency:\n  group: release-matrix-${{ inputs.version }}\n  cancel-in-progress: false" in raw
    from scripts.release_pipeline import package_matrix

    assert workflow["jobs"]["package"]["strategy"]["matrix"]["include"] == "${{ fromJSON(needs.preflight.outputs.targets) }}"
    assert {row["target"] for row in package_matrix()} == {"windows-x64", "linux-x64", "linux-arm64"}
    assert "run['conclusion'] not in ('failure', 'cancelled')" in raw
    assert "package_matrix(os.environ['INCLUDE_MACOS'] == '1')" in raw
    assert "${{ inputs.include_macos && '--include-macos' || '' }}" in raw
    assert {row["target"]: row["runner"] for row in package_matrix(True)} == {
        "windows-x64": "windows-latest",
        "linux-x64": "ubuntu-22.04",
        "linux-arm64": "ubuntu-22.04-arm",
        "macos-arm64": "macos-15",
        "macos-x64": "macos-15-intel",
    }
    jobs = workflow["jobs"]
    assert jobs["package"]["needs"] == ["preflight", "build-codeg-web"]
    names = [step.get("name") for step in jobs["package"]["steps"]]
    assert "Run Python and JavaScript regressions" in names
    assert names.index("Run Python and JavaScript regressions") < names.index("Package installer")
    assert "Record signing status and SHA256SUMS" in names
    assert "Verify Windows Authenticode signatures" in names
    assert "${{ inputs.sign && secrets.WINDOWS_CERT_PFX_BASE64 || '' }}" in raw
    assert "SIGN=1 needs WINDOWS_CERT_PFX_BASE64" in raw

    assemble = jobs["assemble-draft"]
    assert assemble["needs"] == ["preflight", "build-codeg-web", "package"]
    assert "needs.preflight.result == 'success'" in assemble["if"]
    assert "needs.package.result == 'success'" in assemble["if"]
    downloads = [s["with"] for s in assemble["steps"] if "download-artifact@" in s.get("uses", "")]
    assert len(downloads) == 2 and all(d["run-id"] == "${{ inputs.reuse_run_id || github.run_id }}" for d in downloads)
    assert "import tether.updates, yaml" in raw
    assert assemble["permissions"] == {"actions": "read", "contents": "write"}
    release_action = next(step for step in assemble["steps"] if step.get("uses", "").startswith("softprops/action-gh-release@"))
    assert release_action["with"]["draft"] is True
    assert release_action["with"]["prerelease"] == "${{ inputs.channel == 'preview' }}"
    assert release_action["with"]["make_latest"] is False
    confirm = assemble["steps"][assemble["steps"].index(release_action) + 1]
    assert release_action["id"] == "draft"
    assert confirm["env"]["DRAFT_ID"] == "${{ steps.draft.outputs.id }}"
    assert "confirm_draft_target(" in confirm["run"] and "GITHUB_SHA" in confirm["run"]
    assert "TETHER_RELEASE_PRIVATE_KEY" in raw
    assert "scripts/assemble_release_manifest.py matrix" in raw
    build = next(step for step in assemble["steps"] if "scripts/build_release.py" in step.get("run", ""))
    ui = next(step for step in assemble["steps"] if "npm run build:web" in step.get("run", ""))
    assert assemble["steps"].index(ui) < assemble["steps"].index(build)
    assert "node packages/tether-ui/scripts/build.mjs --check" in ui["run"]
    assert 'scripts/build_release.py --channel "$CHANNEL" --release-tag "$TAG"' in build["run"]
    assert '--node-deb "$x64_deb" --codeg-web .release-codeg-web' in build["run"]
    assert "for component in app node plugin; do" in build["run"]
    assert 'mv "$RUNNER_TEMP/component-zips/tether-$component-$VERSION.zip" release-assets/' in build["run"]
    assert "0.2.93" not in raw and "--frozen-plugin" not in raw
    assert "TETHER_REQUIRE_SIGNED_RELEASE: '1'" in raw
    assert "gh release" not in raw and "hub-pin" not in raw


def test_headless_linux_builders_derive_artifact_paths_and_metadata_from_version_json(monkeypatch, tmp_path: Path) -> None:
    import importlib

    monkeypatch.syspath_prepend(str(ROOT / "desktop" / "packaging"))
    node_builder = importlib.import_module("build_headless_node")
    deb_builder = importlib.import_module("build_headless_deb")
    version = json.loads((ROOT / "version.json").read_text(encoding="utf-8"))["components"]["node"]

    assert node_builder.VERSION == deb_builder.VERSION == version
    assert node_builder.OUTPUT_DIR == ROOT / ".scratch" / "tether-desktop-candidates" / version / "headless" / "linux-x64"
    assert deb_builder.OUTPUT_DIR == node_builder.OUTPUT_DIR
    assert node_builder.ARCHIVE_NAME == f"Tether-node-runtime-{version}-linux-x64.tar.gz"
    assert deb_builder.ARCHIVE.name == node_builder.ARCHIVE_NAME
    assert deb_builder.DEB_NAME == f"Tether-node-runtime-{version}-linux-x64.deb"

    postinstall = deb_builder._write_postinstall(tmp_path)
    contents = postinstall.read_text(encoding="utf-8")
    assert f"VERSION={version}" in contents
    assert "@TETHER_VERSION@" not in contents

    readme = deb_builder._write_versioned_file(
        tmp_path, "README.Debian", Path("headless-deb") / "README.Debian", "@TETHER_VERSION@"
    )
    readme_contents = readme.read_text(encoding="utf-8")
    assert f"Tether-node-runtime-{version}-linux-x64.deb" in readme_contents
    assert "@TETHER_VERSION@" not in readme_contents
