"""Exercise the same NSIS macros the Windows installer runs, without installing Tether."""
import os
from pathlib import Path
import shutil
import subprocess
import sys

import pytest


@pytest.mark.skipif(sys.platform != "win32", reason="Windows installer")
def test_upgrade_moves_only_packaged_modules_and_restores_on_failure(tmp_path):
    cache = Path(os.environ["LOCALAPPDATA"]) / "electron-builder" / "Cache"
    compiler = shutil.which("makensis") or next(cache.glob("nsis-*/**/Bin/makensis.exe"), None)
    if not compiler:
        pytest.skip("NSIS compiler not installed")
    hook = Path(__file__).resolve().parents[1] / "desktop/packaging/nsis/upgrade-runtime.nsh"
    fixture = tmp_path / "app"
    resources = fixture / "resources"
    components = resources / "tether-runtime/components"
    modules = [components / name / "node_modules" / "index.js" for name in ("dsh", "meshcentral")]
    for file in modules:
        file.parent.mkdir(parents=True)
        file.write_bytes(b"unchanged")
    (resources / "app.asar").touch()
    (fixture / "Uninstall Tether.exe").touch()
    script = tmp_path / "probe.nsi"
    script.write_text(r'''
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "probe.exe"
!include LogicLib.nsh
!define isUpdated "1 == 1"
!define UNINSTALL_FILENAME "Uninstall Tether.exe"
Var installMode
!include "@HOOK@"
Section
  StrCpy $INSTDIR "$EXEDIR\app"
  StrCpy $installMode "CurrentUser"
  InitPluginsDir
  !insertmacro TetherStageLegacyRuntime
  StrCmp $TetherStagedModules "1" +3
  SetErrorLevel 9
  Quit
  IfFileExists "$PLUGINSDIR\tether-old-dsh\index.js" +3
  SetErrorLevel 8
  Quit
  IfFileExists "$PLUGINSDIR\tether-old-meshcentral\index.js" +3
  SetErrorLevel 7
  Quit
  IfFileExists "$EXEDIR\success" success
  StrCpy $R0 1
  Goto check
  success:
  Delete "$INSTDIR\resources\app.asar"
  StrCpy $R0 0
  check:
  ClearErrors
  !insertmacro TetherCheckLegacyRuntime
  SetErrorLevel 0
SectionEnd
'''.replace("@HOOK@", str(hook)), encoding="utf-8-sig")
    opts = dict(cwd=tmp_path, creationflags=subprocess.CREATE_NO_WINDOW, timeout=25)
    env = os.environ.copy()
    if Path(compiler).parent.name.lower() == "bin":
        env["NSISDIR"] = str(Path(compiler).parent.parent)
    subprocess.run([compiler, "/V2", script], check=True, env=env, **opts)
    probe = [tmp_path / "probe.exe", "/S"]
    assert subprocess.run(probe, **opts).returncode == 2
    assert all(path.read_bytes() == b"unchanged" for path in modules)
    (tmp_path / "success").touch()
    subprocess.run(probe, check=True, **opts)
    assert all(not path.exists() for path in modules)
