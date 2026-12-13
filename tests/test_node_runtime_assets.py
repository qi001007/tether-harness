from __future__ import annotations

import io
import zipfile
from pathlib import Path

import pytest

from scripts import build_release
from scripts.check_frozen_node_assets import check_assets


@pytest.mark.parametrize(("prefix", "platform"), [("app", "windows"), ("node", None)])
def test_release_runtime_keeps_directory_flow_next_to_native_surface(tmp_path, monkeypatch, prefix, platform):
    relative = Path("tether/node")
    source = build_release.ROOT / relative
    node = tmp_path / relative
    node.mkdir(parents=True)
    for name in ("native_surface.py", "tether_dsh_directory_flow.js"):
        (node / name).write_bytes((source / name).read_bytes())
    (node / "unrelated.js").write_bytes(b"// not a runtime asset")
    monkeypatch.setattr(build_release, "ROOT", tmp_path)

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        build_release.add_tether_runtime(archive, prefix, target_platform=platform)
    with zipfile.ZipFile(buffer) as archive:
        root = f"{prefix}/{relative.as_posix()}"
        assert set(archive.namelist()) == {
            f"{root}/native_surface.py",
            f"{root}/tether_dsh_directory_flow.js",
        }
        assert archive.read(f"{root}/tether_dsh_directory_flow.js") == (
            source / "tether_dsh_directory_flow.js"
        ).read_bytes()


def test_frozen_node_check_reads_archive_and_rejects_missing_or_stale_data(tmp_path):
    writer = pytest.importorskip("PyInstaller.archive.writers").CArchiveWriter
    source_root = build_release.ROOT
    console = "tether/node/console.html"
    flow = "tether/node/tether_dsh_directory_flow.js"
    console_entry = (console, source_root / console, True, "x")
    archive = tmp_path / "frozen-node.pkg"

    writer(archive, [console_entry, (flow, source_root / flow, True, "x")], "python")
    check_assets(archive, source_root)

    writer(archive, [console_entry], "python")
    with pytest.raises(ValueError, match="missing tether/node/tether_dsh_directory_flow"):
        check_assets(archive, source_root)

    writer(archive, [console_entry, (flow, source_root / console, True, "x")], "python")
    with pytest.raises(ValueError, match="differs from source: tether/node/tether_dsh_directory_flow"):
        check_assets(archive, source_root)
