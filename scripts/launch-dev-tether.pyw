"""Silent zero-console launcher for the Tether Dev APP + Source Node.

Double-clicking the desktop shortcut 'Tether 开发版.lnk' runs this script via
pythonw.exe (GUI subsystem -> never flashes a black console window).
- If the local source Node (127.0.0.1:consolePort) is already running, reuses it.
- If not running (e.g. after reboot), silently boots the worktree source Node first.
- Launches the worktree Electron APP directly against the shared %APPDATA%\\Tether\\data
  session (account, OIDC session, hub.json, DSH partitions).
"""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import http.client
import json
import os
import socket
import subprocess
import sys
import time
import traceback
from pathlib import Path
from urllib.parse import quote

SOURCE_FILE = Path(__file__).resolve()
if SOURCE_FILE.parent.name == "scripts":
    WORKTREE = SOURCE_FILE.parents[1]
    DEV_RUNTIME = WORKTREE.parents[1] / ".runtime" / "本机运行"
else:
    DEV_RUNTIME = SOURCE_FILE.parent
    WORKTREE = DEV_RUNTIME.parents[1] / ".worktrees" / "tether-0510-node-compat"
APP_DIR = WORKTREE / "apps" / "tether-app"
ELECTRON_EXE = APP_DIR / "node_modules" / "electron" / "dist" / "electron.exe"
VENV_SCRIPTS = DEV_RUNTIME / "Tether" / "node-0.5.2-r11" / ".venv" / "Scripts"
VENV_PYTHONW = VENV_SCRIPTS / "pythonw.exe"
VENV_PYTHON = VENV_SCRIPTS / "python.exe"
APP_RESOURCES = DEV_RUNTIME / "Apps" / "Tether" / "resources"
RUNTIME_ROOT = APP_RESOURCES / "tether-runtime"
PACKAGED_SOURCE = APP_RESOURCES / "tether-source"
DATA_DIR = Path(os.environ.get("APPDATA", "")) / "Tether" / "data"
HUB_JSON = DATA_DIR / "hub.json"
DEFAULT_OIDC_ISSUER = "https://auth.8-220-198-26.sslip.io"
ERR_LOG = DEV_RUNTIME / "dev-launcher.err.log"
NODE_LIFECYCLE_LOG = DATA_DIR / "logs" / "source-node-lifecycle.log"

NO_WINDOW_FLAGS = (
    getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    | getattr(subprocess, "DETACHED_PROCESS", 0x00000008)
    | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200)
)


def _port_open(port: int, timeout: float = 0.35) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def _detect_windows_proxy() -> str:
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Internet Settings") as k:
            enabled, _ = winreg.QueryValueEx(k, "ProxyEnable")
            if int(enabled) != 1:
                return ""
            raw, _ = winreg.QueryValueEx(k, "ProxyServer")
        text = str(raw or "").strip()
        if not text:
            return ""
        if "=" in text:
            mapping = dict(part.split("=", 1) for part in text.split(";") if "=" in part)
            text = (mapping.get("https") or mapping.get("http") or "").strip()
        if not text:
            return ""
        url = text if "://" in text else f"http://{text}"
        host_port = url.split("://", 1)[1].split("/", 1)[0]
        if ":" in host_port:
            host, p_str = host_port.rsplit(":", 1)
            with socket.create_connection((host or "127.0.0.1", int(p_str)), timeout=0.15):
                return url
    except Exception:
        return ""
    return ""


def _node_event(event: str, code: int | None = None) -> None:
    NODE_LIFECYCLE_LOG.parent.mkdir(parents=True, exist_ok=True)
    with NODE_LIFECYCLE_LOG.open("a", encoding="utf-8") as log:
        log.write(time.strftime("%Y-%m-%dT%H:%M:%S%z") + " " + event
                  + (f" {code}" if code is not None else "") + "\n")


def _node_config(cfg: dict) -> tuple[dict, str, int, str]:
    managed = cfg.get("managedNode") if isinstance(cfg.get("managedNode"), dict) else {}
    external = cfg.get("externalNode") if isinstance(cfg.get("externalNode"), dict) else {}
    return (managed, str(cfg.get("device") or "DESKTOP-LOCAL"),
            int(managed.get("consolePort") or external.get("consolePort") or cfg.get("consolePort") or 18894),
            str(managed.get("localApiToken") or external.get("localApiToken") or ""))


def _read_config() -> dict:
    return json.loads(HUB_JSON.read_text(encoding="utf-8-sig")) if HUB_JSON.is_file() else {}


def _node_request(cfg: dict, port: int, operation: str | None = None) -> tuple[int, dict]:
    _, device, expected_port, token = _node_config(cfg)
    if port != expected_port or not token or any(ch.isspace() for ch in token):
        return 0, {}
    target = "/api/devices/" + quote(device, safe="")
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=10 if operation else 0.5)
    headers = {"Authorization": "Bearer " + token, "Content-Type": "application/json"}
    try:
        if operation:
            connection.request("POST", target + "/fs/" + operation, b"{}", headers)
        else:
            connection.request("GET", target + "/policy", headers=headers)
        response = connection.getresponse()
        if response.status != 200:
            return response.status, {}
        payload = json.loads(response.read(65537))
        if not isinstance(payload, dict) or payload.get("device_id") != device:
            return 403, {}
        return response.status, payload
    except (OSError, http.client.HTTPException, ValueError):
        return 0, {}
    finally:
        connection.close()


def _ensure_source_node(cfg: dict, port: int, proxy_url: str = "") -> bool:
    if _node_request(cfg, port)[0] == 200:
        return True
    _, device, expected_port, token = _node_config(cfg)
    if port != expected_port or len(token) < 32 or _port_open(port):
        return False
    env = os.environ.copy()
    if proxy_url:
        env["TETHER_DEV_RECOVERY_PROXY"] = proxy_url
    helper = subprocess.Popen(
        [str(VENV_PYTHONW if VENV_PYTHONW.is_file() else VENV_PYTHON),
         str(Path(__file__).resolve()), "--run-node", str(port), device],
        cwd=str(WORKTREE), env=env, stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=NO_WINDOW_FLAGS,
    )
    deadline = time.monotonic() + 15.0
    while time.monotonic() < deadline:
        if _node_request(cfg, port)[0] == 200:
            return True
        if helper.poll() not in (None, 0):
            return False
        time.sleep(0.25)
    return False


def _source_node_child(cfg: dict, port: int, proxy_url: str = "") -> subprocess.Popen:
    managed, device, _, local_token = _node_config(cfg)
    env = os.environ.copy()
    env["PYTHONPATH"] = str(WORKTREE)
    env["PYTHONIOENCODING"] = "utf-8"
    if proxy_url:
        env.setdefault("HTTPS_PROXY", proxy_url)
        env.setdefault("HTTP_PROXY", proxy_url)
    if VENV_PYTHON.is_file():
        env["TETHER_PYTHON"] = str(VENV_PYTHON)
    env["TETHER_NODE_UPDATE_OWNER"] = "source"
    if RUNTIME_ROOT.is_dir():
        env["TETHER_RUNTIME_ROOT"] = str(RUNTIME_ROOT)
        comp = RUNTIME_ROOT / "components"
        mapping = {
            "TETHER_DSH_RUNTIME_DIR": comp / "dsh",
            "TETHER_SFTPGO_COMPONENT_DIR": comp / "sftpgo",
            "TETHER_CADDY": comp / "caddy" / "caddy.exe",
            "TETHER_RCLONE": comp / "rclone" / "rclone-v1.76.0-windows-amd64" / "rclone.exe",
            "TETHER_EASYTIER_CORE": comp / "easytier" / "easytier-windows-x86_64" / "easytier-core.exe",
            "TETHER_EASYTIER_CLI": comp / "easytier" / "easytier-windows-x86_64" / "easytier-cli.exe",
            "TETHER_NODEJS_EXE": comp / "nodejs" / "node.exe",
            "TETHER_MESHCENTRAL_ROOT": comp / "meshcentral",
            "TETHER_MESHAGENT_EXE": comp / "meshagent" / "windows-x64" / "MeshService64.exe",
            "TETHER_SOFFICE_EXE": comp / "libreoffice" / "program" / "soffice.com",
            "TETHER_HERDR_RUNTIME_DIR": comp / "herdr",
        }
        for key, path in mapping.items():
            if path.exists():
                env[key] = str(path)

    # The development checkout may omit hydrated binaries after a cleanup.
    if not (WORKTREE / "tether/node/bin/herdr.exe").is_file() and not env.get("TETHER_HERDR_RUNTIME_DIR"):
        installed_bin = PACKAGED_SOURCE / "tether/node/bin"
        if (installed_bin / "herdr.exe").is_file():
            env["TETHER_HERDR_RUNTIME_DIR"] = str(installed_bin)

    agents_bin = WORKTREE / "tether" / "node" / "bin" / "agents-runtime"
    if (agents_bin / "codeg-server.exe").is_file():
        env["TETHER_AGENTS_RUNTIME_DIR"] = str(agents_bin)

    node_token = str(cfg.get("nodeToken") or "")
    if node_token:
        env["TETHER_NODE_TOKEN"] = node_token
    if local_token:
        env["TETHER_LOCAL_API_TOKEN"] = local_token
    env["TETHER_CONSOLE_PORT"] = str(port)
    if isinstance(managed.get("environment"), dict):
        for k, v in managed["environment"].items():
            if v is not None:
                env[str(k)] = str(v)

    base_url = str(cfg.get("url") or "https://8-220-198-26.sslip.io").rstrip("/")
    if base_url.startswith("https://"):
        ws_url = "wss://" + base_url[8:] + "/ws/node"
    elif base_url.startswith("http://"):
        ws_url = "ws://" + base_url[7:] + "/ws/node"
    else:
        ws_url = base_url

    workspace = str(managed.get("workspace") or r"D:\Tether\work")
    db_path = str(managed.get("database") or r"D:\Tether\node-0.5.2-r11\.runtime\node-local.db")

    cmd = [
        str(VENV_PYTHONW if VENV_PYTHONW.is_file() else VENV_PYTHON),
        "-m", "tether.node.agent",
        "--workspace", workspace,
        "--agent", "dsh",
        "--device", device,
        "--controller", ws_url,
        "--console-port", str(port),
        "--db", db_path,
    ]
    return subprocess.Popen(
        cmd,
        cwd=str(WORKTREE),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=NO_WINDOW_FLAGS,
    )


def _run_source_node(cfg: dict, port: int) -> int:
    # Hold the lock for the owned process lifetime, across App windows and repeated
    # launch attempts. A listener without authenticated identity is never replaced.
    kernel = ctypes.windll.kernel32
    kernel.CreateMutexW.argtypes = (ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR)
    kernel.CreateMutexW.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.ReleaseMutex.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    lock = kernel.CreateMutexW(None, False, f"Local\\TetherDevSourceNode-{port}")
    if not lock:
        return 1
    try:
        if kernel.WaitForSingleObject(lock, 0) not in (0, 0x80):
            return 0
        try:
            if _port_open(port) or _source_node_starting(cfg, port):
                return 0
            child = _source_node_child(cfg, port, os.environ.get("TETHER_DEV_RECOVERY_PROXY") or _detect_windows_proxy())
            _node_event("started")
            code = child.wait()
            _node_event("exited", code)
            return 0 if code == 0 else 1
        finally:
            kernel.ReleaseMutex(lock)
    finally:
        kernel.CloseHandle(lock)


def _source_node_starting(cfg: dict, port: int) -> bool:
    import psutil
    managed, _, _, _ = _node_config(cfg)
    database = Path(managed.get("database") or r"D:\Tether\node-0.5.2-r11\.runtime\node-local.db").resolve()
    for process in psutil.process_iter(["cmdline"]):
        args = process.info["cmdline"] or []
        try:
            if ("tether.node.agent" in args and args[args.index("--console-port") + 1] == str(port)
                    and Path(args[args.index("--db") + 1]).resolve() == database):
                return True
        except (IndexError, ValueError, OSError):
            continue
    return False


def main() -> None:
    if not ELECTRON_EXE.is_file():
        raise FileNotFoundError(f"Electron executable missing: {ELECTRON_EXE}")
    if not APP_DIR.is_dir():
        raise FileNotFoundError(f"Worktree APP directory missing: {APP_DIR}")

    cfg = _read_config()
    _, device, port, token = _node_config(cfg)
    proxy_url = _detect_windows_proxy()

    _ensure_source_node(cfg, port, proxy_url=proxy_url)

    env = os.environ.copy()
    env["TETHER_APP_DATA_DIR"] = str(DATA_DIR)
    env["TETHER_APP_BINDING"] = "0"
    env["TETHER_NODE_MODE"] = "external"
    env["TETHER_NODE_UPDATE_OWNER"] = "source"
    env["TETHER_DEV_NODE_LAUNCHER"] = str(Path(__file__).resolve())
    env["TETHER_DEV_NODE_PYTHON"] = str(VENV_PYTHONW if VENV_PYTHONW.is_file() else VENV_PYTHON)
    env["TETHER_CONSOLE_PORT"] = str(port)
    if proxy_url:
        env["TETHER_USE_SYSTEM_PROXY"] = "1"
        env.setdefault("HTTPS_PROXY", proxy_url)
        env.setdefault("HTTP_PROXY", proxy_url)
    if token:
        env["TETHER_LOCAL_API_TOKEN"] = token
    if cfg.get("url"):
        env["TETHER_CONTROLLER_URL"] = str(cfg["url"])
    if cfg.get("device"):
        env["TETHER_DEVICE"] = str(cfg["device"])
    if cfg.get("nodeToken"):
        env["TETHER_NODE_TOKEN"] = str(cfg["nodeToken"])
    env.setdefault("TETHER_OIDC_ISSUER", DEFAULT_OIDC_ISSUER)

    subprocess.Popen(
        [str(ELECTRON_EXE), str(APP_DIR)],
        cwd=str(APP_DIR),
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "DETACHED_PROCESS", 0x00000008),
    )


if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] in ("--ensure-node", "--run-node"):
        try:
            cfg = _read_config()
            _, device, port, token = _node_config(cfg)
            if sys.argv[2] != str(port) or sys.argv[3] != device or len(token) < 32:
                raise SystemExit(2)
            if sys.argv[1] == "--run-node":
                raise SystemExit(_run_source_node(cfg, port))
            if not _ensure_source_node(cfg, port, _detect_windows_proxy()):
                _node_event("not-ready")
                raise SystemExit(1)
            status, runtime = _node_request(cfg, port, "agents_runtime_status")
            if status == 200 and runtime.get("device_id") == device and not runtime.get("running"):
                status, runtime = _node_request(cfg, port, "agents_runtime_start")
                if status != 200 or not runtime.get("running"):
                    _node_event("codeg-not-ready")
            raise SystemExit(0)
        except Exception:
            _node_event("helper-failed")
            raise SystemExit(1) from None
    try:
        main()
    except Exception as exc:  # noqa: BLE001
        ERR_LOG.write_text(traceback.format_exc(), encoding="utf-8")
        try:
            ctypes.windll.user32.MessageBoxW(
                0,
                f"Tether 开发版启动失败：\n{exc}\n\n详见：{ERR_LOG}",
                "Tether 开发版",
                0x10,
            )
        except Exception:
            pass
        raise
