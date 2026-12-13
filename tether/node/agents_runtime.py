"""Run the pruned Agents runtime on this node and publish it through the app gateway."""

from __future__ import annotations

import json
import hashlib
import os
import platform
import secrets
import shutil
import socket
import sqlite3
import subprocess
import tarfile
import tempfile
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlsplit
from urllib.request import ProxyHandler, Request, build_opener, urlopen

from .agent_installation import cli_launch_environment, install_bin_dirs
from .agent_registry import AgentRegistry
from .codeg_folder_merge import merge_duplicate_codeg_folders
from .codex_accounts import CodexCliMissing, codex_command_override, resolve_codex_command
from .delegation_wakeup import DelegationWakeupWatcher
from .extensions_inventory import extensions_overview
from .magpie_gateway import magpie_status
from .terminal import (
    HERDR_CODEG_CLI_ENV,
    HERDR_CODEG_DATA_ENV,
    HERDR_CODEG_PROJECT_ENV,
    HERDR_WORK_MODE_AGENTS,
    herdr_work_mode_command,
    runtime_agent_command_path,
    runtime_agent_environment,
)

NO_WINDOW = 0x08000000
BASE_PORT = 4200
PORT_SPAN = 100
NAME = "Agents"
ACTIVITY_TIMEOUT = 0.75
ACTIVITY_QUERY_BUDGET = 3.0
MAX_ACTIVITY_CONNECTIONS = 128
CONNECTION_STATUSES = {"connecting", "connected", "prompting", "disconnected", "error"}
LINUX_SERVER_URL = "https://github.com/xintaofei/codeg/releases/download/v0.42.0/codeg-server-linux-x64.tar.gz"
LINUX_SERVER_SHA256 = "35928d4b93b5fc65bfc4d330f4d653c738af0b033307cf9d59173539d49bf679"
LINUX_SERVER_ARCHIVE_SIZE = 77466977
LINUX_RUNTIME_MEMBERS = {
    "codeg-server-linux-x64/codeg-server": ("codeg-server", 95337352),
    "codeg-server-linux-x64/codeg-mcp": ("codeg-mcp", 10819192),
    "codeg-server-linux-x64/codeg-computer-helper": ("codeg-computer-helper", 9780696),
}
DEEPSEEK_ACP_VERSION = "0.11.0"
DEEPSEEK_ACP_PATCH_REV = "tether-work-mode-v1"
_ACP_WORKSPACE_SECTION = "        workspaceSection(agentCtx, cwd);"
_ACP_MODE_SECTION = """
        const instructions = globalThis[Symbol.for('tether.sessionInstructions')];
        if (instructions) agentCtx.systemPrompt.section({
            name: 'tether-work-mode', order: 80, text: instructions, interpolate: false,
        });"""
_ACP_CREATE_END = "setup: setupSession(cwd, mcpServers, readDelegate),\n                });"
_ACP_FLUSH_DRAFT = """
                if (persistence !== undefined) {
                    try {
                        await sessions.flush(handle.agent.session);
                    } catch (error) {
                        await handle.dispose();
                        throw error;
                    }
                }"""
DEEPSEEK_ANTHROPIC_BASE_URL = "https://api.deepseek.com/anthropic"
HERDR_INTERACTIVE_AGENTS = ("codex", "claude_code", "gemini", "kimi_code", "open_code", "cursor", "qoder")
_HERDR_PROVIDER_ENV = {
    "codex": ("OPENAI_BASE_URL", "OPENAI_API_KEY", "OPENAI_MODEL"),
    "claude_code": ("ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL"),
    "gemini": ("GOOGLE_GEMINI_BASE_URL", "GEMINI_API_KEY", "GEMINI_MODEL"),
    "kimi_code": ("KIMI_MODEL_BASE_URL", "KIMI_MODEL_API_KEY", "KIMI_MODEL_NAME"),
    "cursor": ("CURSOR_API_BASE_URL", "CURSOR_API_KEY", "CURSOR_MODEL"),
    "qoder": ("QODER_BASE_URL", "QODER_PERSONAL_ACCESS_TOKEN", "QODER_MODEL"),
}
_CLAUDE_PROVIDER_MODELS = {
    "main": "ANTHROPIC_MODEL",
    "reasoning": "ANTHROPIC_REASONING_MODEL",
    "haiku": "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "sonnet": "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "opus": "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "fable": "ANTHROPIC_DEFAULT_FABLE_MODEL",
    "customOption": "ANTHROPIC_CUSTOM_MODEL_OPTION",
    "customOptionName": "ANTHROPIC_CUSTOM_MODEL_OPTION_NAME",
    "customOptionDescription": "ANTHROPIC_CUSTOM_MODEL_OPTION_DESCRIPTION",
}
_CLAUDE_PICKER_ENV = "CODEG_LAUNCH_CLAUDE_MODEL_PICKER"


class HerdrUpgradeRequired(ValueError):
    pass


class HerdrAgentCliUnavailable(ValueError):
    pass


def _provider_model_json(model: str) -> Any:
    try:
        return json.loads(model)
    except ValueError:
        return None


def _apply_herdr_provider_env(agent_type: str, provider: dict[str, Any],
                             env: dict[str, str]) -> Any:
    url_key, api_key, model_key = _HERDR_PROVIDER_ENV[agent_type]
    for key, value in ((url_key, provider["api_url"]), (api_key, provider["api_key"])):
        if value.strip():
            env[key] = value

    model = (provider["model"] or "").strip()
    if agent_type == "claude_code":
        selected = _provider_model_json(model)
        selected = selected if isinstance(selected, dict) else {}
        for field, key in _CLAUDE_PROVIDER_MODELS.items():
            value = selected.get(field)
            if isinstance(value, str) and value.strip():
                env[key] = value.strip()
            else:
                env.pop(key, None)
        return selected.get("pickerModels")
    if agent_type == "codex":
        selected = _provider_model_json(model)
        if isinstance(selected, dict):
            model = selected.get("default")
            customs = selected.get("customs", selected.get("models"))
            if not model and isinstance(customs, list):
                model = next((entry["slug"] for entry in customs
                              if isinstance(entry, dict) and isinstance(entry.get("slug"), str)
                              and entry["slug"].strip()), None)
        elif isinstance(selected, str):
            model = selected
    if isinstance(model, str) and model.strip():
        env[model_key] = model.strip()
    else:
        env.pop(model_key, None)
    return None


def _runtime_dir() -> Path:
    override = os.environ.get("TETHER_AGENTS_RUNTIME_DIR")
    if override:
        return Path(override).resolve()
    return (Path(__file__).with_name("bin") / "agents-runtime").resolve()


def _refresh_codeg_https_proxy(env: dict[str, str]) -> None:
    if os.name != "nt" or env.get("TETHER_USE_SYSTEM_PROXY") != "1":
        return
    inherited = env.get("HTTPS_PROXY")
    if not inherited:
        return

    from urllib.request import getproxies_registry

    current = getproxies_registry().get("https")
    if current == inherited:
        return

    # A long-lived Node can inherit a local proxy port that Windows has since
    # replaced or turned off. Keep live overrides and renew or drop only stale
    # loopback endpoints; reachable endpoints, the parent process env, and the
    # system registry are never touched.
    try:
        proxy = urlsplit(inherited if "://" in inherited else "http://" + inherited)
        host = proxy.hostname
        port = proxy.port or (443 if proxy.scheme == "https" else 80)
    except ValueError:
        return
    if host not in ("localhost", "127.0.0.1", "::1"):
        return
    try:
        with socket.create_connection((host, port), timeout=0.5):
            pass
    except OSError:
        if current:
            env["HTTPS_PROXY"] = current
        else:
            env.pop("HTTPS_PROXY", None)


class AgentsRuntime:
    def __init__(self, data_dir: Path, workspace: Path) -> None:
        self.data_dir = (Path(data_dir) / "agents-runtime").resolve()
        self.workspace = Path(workspace).resolve()
        self.root = _runtime_dir()
        self.process: subprocess.Popen[bytes] | None = None
        self.external_pid = 0
        self._codex_at_start = ""
        self.port = 0
        self.token = ""
        self.lock = threading.RLock()
        self.install_thread: threading.Thread | None = None
        self.installing = False
        self.install_error = ""
        self._wakeup_watcher: DelegationWakeupWatcher | None = None

    def _ensure_wakeup_watcher(self) -> None:
        flag = (os.environ.get("TETHER_DELEGATION_AUTO_WAKEUP") or "1").strip().lower()
        if flag in {"0", "false", "off", "no"}:
            return
        if not (getattr(self, "port", 0) and getattr(self, "token", "")):
            return
        watcher = getattr(self, "_wakeup_watcher", None)
        if watcher is None:
            def _post_loopback(cmd: str, args: dict[str, Any], timeout: float) -> Any:
                port = getattr(self, "port", 0)
                token = getattr(self, "token", "")
                if not port or not token:
                    return None
                return self._api_post(cmd, args, port, token, timeout)

            def _is_active() -> bool:
                return bool(
                    self._is_running()
                    and getattr(self, "port", 0)
                    and getattr(self, "token", "")
                )

            watcher = DelegationWakeupWatcher(_post_loopback, _is_active)
            self._wakeup_watcher = watcher
        watcher.start()

    def _binary(self) -> str:
        system = platform.system().lower()
        machine = platform.machine().lower()
        architecture = {"amd64": "x86_64", "arm64": "aarch64"}.get(machine, machine)
        supported = {
            "windows": {"x86_64"},
            "linux": {"x86_64", "aarch64"},
            "darwin": {"x86_64", "aarch64"},
        }
        if architecture not in supported.get(system, set()):
            return ""
        name = "codeg-server.exe" if system == "windows" else "codeg-server"
        path = self.root / name
        if path.is_file():
            return str(path)
        if system == "linux" and architecture == "x86_64":
            installed = self.data_dir.parent / "agents-runtime-linux" / "bin" / "codeg-server"
            return str(installed) if installed.is_file() else ""
        return ""

    def _install_linux_binary(self, archive_path: Path | None = None) -> str:
        if platform.system().lower() != "linux" or platform.machine().lower() not in {"x86_64", "amd64"}:
            raise ValueError("the pinned Agents runtime binary is available for Linux x86_64 only")
        runtime_root = self.data_dir.parent / "agents-runtime-linux"
        target = runtime_root / "bin" / "codeg-server"
        if all((runtime_root / "bin" / executable).is_file()
               for executable, _size in LINUX_RUNTIME_MEMBERS.values()):
            return str(target)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix="agents-runtime-", dir=self.data_dir) as staging:
            stage = Path(staging)
            downloaded = archive_path
            downloaded_by_us = downloaded is None
            if downloaded is None:
                downloaded = runtime_root / "download" / "codeg-server-linux-x64.tar.gz"
                if not downloaded.is_file():
                    downloaded.parent.mkdir(parents=True, exist_ok=True)
                    partial = downloaded.with_suffix(".part")
                    request = Request(LINUX_SERVER_URL, headers={"User-Agent": "Tether-Node"})
                    try:
                        with urlopen(request, timeout=300) as response, partial.open("wb") as output:
                            written = 0
                            while True:
                                block = response.read(min(1024 * 1024, LINUX_SERVER_ARCHIVE_SIZE + 1 - written))
                                if not block:
                                    break
                                written += len(block)
                                if written > LINUX_SERVER_ARCHIVE_SIZE:
                                    raise ValueError("pinned Agents runtime archive exceeds its expected size")
                                output.write(block)
                        os.replace(partial, downloaded)
                    except (OSError, ValueError) as exc:
                        try:
                            partial.unlink()
                        except OSError:
                            pass
                        if isinstance(exc, ValueError):
                            raise
                        raise ValueError("could not download the pinned Agents runtime") from exc
            if downloaded.stat().st_size != LINUX_SERVER_ARCHIVE_SIZE:
                if downloaded_by_us:
                    downloaded.unlink(missing_ok=True)
                raise ValueError("pinned Agents runtime archive has an unexpected size")
            digest = hashlib.sha256()
            with downloaded.open("rb") as source:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
            if digest.hexdigest() != LINUX_SERVER_SHA256:
                if downloaded_by_us:
                    downloaded.unlink(missing_ok=True)
                raise ValueError("pinned Agents runtime archive failed SHA-256 verification")
            staged_root = stage / "runtime"
            staged_bin = staged_root / "bin"
            staged_bin.mkdir(parents=True)
            try:
                with tarfile.open(downloaded, mode="r:gz") as archive:
                    members = {member.name: member for member in archive.getmembers()}
                    for member_name, (executable, expected_size) in LINUX_RUNTIME_MEMBERS.items():
                        member = members.get(member_name)
                        if member is None or not member.isfile() or member.size != expected_size:
                            raise ValueError("pinned Agents runtime archive is missing a required executable")
                        source = archive.extractfile(member)
                        if source is None:
                            raise ValueError("pinned Agents runtime executable is unreadable")
                        staged_binary = staged_bin / executable
                        with source, staged_binary.open("wb") as output:
                            shutil.copyfileobj(source, output)
                        if staged_binary.stat().st_size != expected_size:
                            raise ValueError("pinned Agents runtime executable is incomplete")
                        staged_binary.chmod(0o755)
            except (tarfile.TarError, OSError) as exc:
                raise ValueError("pinned Agents runtime archive is invalid") from exc
            runtime_root.parent.mkdir(parents=True, exist_ok=True)
            replacement = runtime_root.with_name(runtime_root.name + ".new")
            if replacement.exists():
                shutil.rmtree(replacement)
            os.replace(staged_root, replacement)
            backup = runtime_root.with_name(runtime_root.name + ".previous")
            if backup.exists():
                shutil.rmtree(backup)
            try:
                if runtime_root.exists():
                    os.replace(runtime_root, backup)
                os.replace(replacement, runtime_root)
            except OSError:
                if backup.exists() and not runtime_root.exists():
                    os.replace(backup, runtime_root)
                raise
            if backup.exists():
                shutil.rmtree(backup)
            if downloaded_by_us:
                try:
                    downloaded.unlink()
                    downloaded.parent.rmdir()
                except OSError:
                    pass
        return str(target)

    def _web_dir(self) -> str:
        path = self.root / "web"
        return str(path) if (path / "index.html").is_file() else ""

    def _state_path(self) -> Path:
        return self.data_dir / "runtime.json"

    def _log_path(self) -> Path:
        return self.data_dir / "server.log"

    def _append_log(self, message: str) -> None:
        try:
            self.data_dir.mkdir(parents=True, exist_ok=True)
            with open(self._log_path(), "ab") as handle:
                handle.write(("[%s] %s\n" % (time.strftime("%Y-%m-%dT%H:%M:%S"), message)).encode("utf-8"))
        except OSError:
            pass

    @staticmethod
    def _parse_version(text: str) -> tuple[int, ...]:
        try:
            head = str(text or "").strip().splitlines()[0].strip()
            return tuple(int(part) for part in head.split(".")[:3])
        except (ValueError, IndexError):
            return ()

    @staticmethod
    def _deepseek_acp_binary(home: Path) -> Path | None:
        for name in ("deepseek-acp.cmd", "deepseek-acp"):
            direct = home / name
            if direct.exists():
                return direct
            nested = home / "node_modules" / ".bin" / name
            if nested.exists():
                return nested
        return None

    @staticmethod
    def _deepseek_acp_present(home: Path) -> bool:
        return AgentsRuntime._deepseek_acp_binary(home) is not None

    @staticmethod
    def _deepseek_acp_package_dir(home: Path) -> Path | None:
        for candidate in (home / "node_modules" / "deepseek-acp",
                          home / "lib" / "node_modules" / "deepseek-acp"):
            if (candidate / "package.json").is_file() and (candidate / "lib" / "mcp" / "spec.js").is_file():
                return candidate
        return None

    @staticmethod
    def _deepseek_acp_patch_status(home: Path) -> tuple[bool, str]:
        pkg = AgentsRuntime._deepseek_acp_package_dir(home)
        if pkg is None:
            return False, "missing"
        try:
            text = (pkg / "lib" / "mcp" / "spec.js").read_text(encoding="utf-8")
        except OSError:
            return False, "missing"
        if "function toMountSpec(" not in text or "class UnsupportedMcpServer" not in text:
            return False, "unpatched"
        if "failOnStartupError: true" in text or text.count("failOnStartupError: false") < 2:
            return False, "unpatched"
        try:
            marker = json.loads((pkg / ".tether-patch.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return False, "unpatched"
        port = pkg / "lib" / "port" / "in-process.js"
        if (marker.get("revision") != DEEPSEEK_ACP_PATCH_REV or not port.is_file()
                or _ACP_CREATE_END + _ACP_FLUSH_DRAFT not in port.read_text(encoding="utf-8")):
            return False, "unpatched"
        return True, DEEPSEEK_ACP_PATCH_REV

    @staticmethod
    def _atomic_write_text(path: Path, text: str) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        handle, staged = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
        try:
            with os.fdopen(handle, "w", encoding="utf-8", newline="\n") as stream:
                stream.write(text)
            os.replace(staged, path)
        except BaseException:
            try:
                os.unlink(staged)
            except OSError:
                pass
            raise

    def _patch_deepseek_acp(self, home: Path) -> bool:
        pkg = AgentsRuntime._deepseek_acp_package_dir(home)
        if pkg is None:
            self._append_log("deepseek-acp patch skipped: package not found")
            return False
        spec = pkg / "lib" / "mcp" / "spec.js"
        try:
            original = spec.read_text(encoding="utf-8")
        except OSError as exc:
            self._append_log("deepseek-acp patch failed: %s" % exc)
            return False
        if "function toMountSpec(" not in original or "class UnsupportedMcpServer" not in original:
            self._append_log("deepseek-acp patch skipped: unexpected spec.js layout")
            return False
        true_count = original.count("failOnStartupError: true")
        false_count = original.count("failOnStartupError: false")
        if true_count == 2:
            patched = original.replace("failOnStartupError: true", "failOnStartupError: false")
        elif true_count == 0 and false_count >= 2:
            patched = original
        else:
            self._append_log("deepseek-acp patch skipped: unexpected failOnStartupError counts "
                             "(true=%d, false=%d)" % (true_count, false_count))
            return False
        patched_files: list[str] = []
        port = pkg / "lib" / "port" / "in-process.js"
        try:
            port_source = port.read_text(encoding="utf-8")
            if port_source.count(_ACP_CREATE_END) != 1:
                self._append_log("deepseek-acp patch skipped: unexpected session creation code")
                return False
            original_port = port_source
            if _ACP_CREATE_END + _ACP_FLUSH_DRAFT not in port_source:
                port_source = port_source.replace(_ACP_CREATE_END, _ACP_CREATE_END + _ACP_FLUSH_DRAFT)
            if _ACP_MODE_SECTION not in port_source:
                if port_source.count(_ACP_WORKSPACE_SECTION) != 1:
                    self._append_log("deepseek-acp work-mode section unavailable")
                    return False
                port_source = port_source.replace(_ACP_WORKSPACE_SECTION, _ACP_WORKSPACE_SECTION + _ACP_MODE_SECTION)
            if original_port != port_source:
                self._atomic_write_text(port, port_source)
                patched_files.append("lib/port/in-process.js")
        except OSError:
            self._append_log("deepseek-acp draft checkpoint could not be installed")
            return False
        if patched != original:
            try:
                AgentsRuntime._atomic_write_text(spec, patched)
            except OSError as exc:
                self._append_log("deepseek-acp patch failed writing spec.js: %s" % exc)
                return False
            patched_files.append("lib/mcp/spec.js")
        spec_ts = pkg / "src" / "mcp" / "spec.ts"
        if spec_ts.is_file():
            try:
                ts_text = spec_ts.read_text(encoding="utf-8")
            except OSError:
                ts_text = None
            if ts_text is not None:
                ts_new = ts_text.replace("readonly failOnStartupError: true",
                                         "readonly failOnStartupError: boolean")
                ts_new = ts_new.replace("failOnStartupError: true", "failOnStartupError: false")
                if ts_new != ts_text:
                    try:
                        AgentsRuntime._atomic_write_text(spec_ts, ts_new)
                    except OSError as exc:
                        self._append_log("deepseek-acp patch failed writing spec.ts: %s" % exc)
                        return False
                    patched_files.append("src/mcp/spec.ts")
        for relative in ("lib/mcp/spec.d.ts", "lib/types/mcp/spec.d.ts"):
            types = pkg / relative
            if not types.is_file():
                continue
            try:
                types_text = types.read_text(encoding="utf-8")
            except OSError:
                continue
            types_new = types_text.replace("readonly failOnStartupError: true;",
                                           "readonly failOnStartupError: boolean;")
            if types_new != types_text:
                try:
                    AgentsRuntime._atomic_write_text(types, types_new)
                except OSError as exc:
                    self._append_log("deepseek-acp patch failed writing %s: %s" % (relative, exc))
                    return False
                patched_files.append(relative)
        marker = {"version": DEEPSEEK_ACP_VERSION, "revision": DEEPSEEK_ACP_PATCH_REV,
                  "patched_files": patched_files}
        if not patched_files:
            try:
                existing = json.loads((pkg / ".tether-patch.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                existing = {}
            if (existing.get("revision") == DEEPSEEK_ACP_PATCH_REV
                    and isinstance(existing.get("patched_files"), list)):
                marker["patched_files"] = list(existing["patched_files"])
        try:
            AgentsRuntime._atomic_write_text(pkg / ".tether-patch.json", json.dumps(marker) + "\n")
        except OSError as exc:
            self._append_log("deepseek-acp patch failed writing marker: %s" % exc)
            return False
        self._append_log("deepseek-acp patched (%s): %s" % (
            DEEPSEEK_ACP_PATCH_REV, ", ".join(patched_files) or "already patched"))
        return True

    def _deepseek_acp_version_ok(self, home: Path) -> bool:
        binary = self._deepseek_acp_binary(home)
        if binary is None:
            return False
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if platform.system() == "Windows" else 0
        command = [str(binary), "--version"]
        if platform.system() == "Windows" and binary.suffix.lower() == ".cmd":
            command = [os.environ.get("COMSPEC", "cmd.exe"), "/c", str(binary), "--version"]
        try:
            result = subprocess.run(command, capture_output=True, text=True, timeout=30,
                                    stdin=subprocess.DEVNULL, creationflags=creationflags)
            return self._parse_version(result.stdout or result.stderr) >= (0, 11, 0)
        except (OSError, subprocess.SubprocessError):
            return False

    def _deepseek_acp_current(self, home: Path) -> bool:
        return self._deepseek_acp_version_ok(home) and self._deepseek_acp_patch_status(home)[0]

    def _log_deepseek_acp_ready(self, home: Path) -> None:
        binary = AgentsRuntime._deepseek_acp_binary(home)
        ok, revision = self._deepseek_acp_patch_status(home)
        if binary and binary.is_file() and ok:
            self._append_log("deepseek-acp ready: %s (revision %s)" % (binary, revision))

    @staticmethod
    def _acquire_install_lock(lock: Path) -> bool:
        try:
            lock.parent.mkdir(parents=True, exist_ok=True)
            os.close(os.open(str(lock), os.O_CREAT | os.O_EXCL | os.O_WRONLY))
            return True
        except FileExistsError:
            return False
        except OSError:
            raise

    def _ensure_deepseek_acp(self, home: Path) -> None:
        if self._deepseek_acp_current(home):
            self._log_deepseek_acp_ready(home)
            return
        if self._deepseek_acp_version_ok(home):
            # Version is already installed, only the optional-MCP patch is missing.
            lock = home / ".deepseek-acp-install.lock"
            try:
                acquired = AgentsRuntime._acquire_install_lock(lock)
            except OSError as exc:
                self._append_log("deepseek-acp patch skipped: %s" % exc)
                return
            if not acquired:
                return
            try:
                if self._patch_deepseek_acp(home):
                    self._log_deepseek_acp_ready(home)
            finally:
                try:
                    lock.unlink()
                except OSError:
                    pass
            return
        npm = shutil.which("npm.cmd") or shutil.which("npm")
        if not npm:
            self._append_log("deepseek-acp missing and npm unavailable")
            return
        lock = home / ".deepseek-acp-install.lock"
        try:
            acquired = AgentsRuntime._acquire_install_lock(lock)
        except OSError as exc:
            self._append_log("deepseek-acp install skipped: %s" % exc)
            return
        if not acquired:
            return
        cache = home / "cache"
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if platform.system() == "Windows" else 0
        try:
            self._append_log("installing deepseek-acp runtime")
            subprocess.run([npm, "install", "-g", "--prefix", str(home), "--cache", str(cache),
                            "--force", "--no-audit", "--no-fund", "deepseek-acp@%s" % DEEPSEEK_ACP_VERSION],
                           timeout=300, check=False, stdin=subprocess.DEVNULL,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           creationflags=creationflags)
        except (OSError, subprocess.SubprocessError) as exc:
            self._append_log("deepseek-acp install failed: %s" % exc)
        finally:
            try:
                lock.unlink()
            except OSError:
                pass
            shutil.rmtree(cache, ignore_errors=True)
        if self._patch_deepseek_acp(home):
            self._log_deepseek_acp_ready(home)

    def _read_state(self) -> dict[str, Any]:
        try:
            return json.loads(self._state_path().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {}

    def _write_state(self) -> None:
        try:
            self._atomic_write_text(self._state_path(), json.dumps({
                "pid": self.process.pid if self.process else self.external_pid,
                "port": self.port, "token": self.token, "codex_cli": self._codex_at_start,
            }) + "\n")
        except OSError:
            pass

    def _clear_state(self) -> None:
        try:
            self._state_path().unlink()
        except OSError:
            pass

    def _pid_matches(self, pid: int) -> bool:
        try:
            import psutil
        except Exception:
            return True
        try:
            return "codeg-server" in (psutil.Process(pid).name() or "").lower()
        except Exception:
            return False

    def _port_open(self, port: int) -> bool:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.4):
                return True
        except OSError:
            return False

    def _authenticated_ready(self, port: int, token: str) -> bool:
        request = Request(
            "http://127.0.0.1:%d/api/health" % port, data=b"{}",
            headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"},
            method="POST")
        try:
            opener = build_opener(ProxyHandler({}))
            with opener.open(request, timeout=0.8) as response:
                payload = json.loads(response.read(512).decode("utf-8"))
                return response.status == 200 and isinstance(payload, dict) and payload.get("status") == "ok"
        except Exception:
            return False

    def _is_running(self) -> bool:
        if self.process is not None and self.process.poll() is None:
            return True
        return bool(self.external_pid) and self._pid_matches(self.external_pid)

    def _adopt(self) -> None:
        if self.process is not None and self.process.poll() is None:
            return
        state = self._read_state()
        pid = int(state.get("pid") or 0)
        port = int(state.get("port") or 0)
        token = str(state.get("token") or "")
        # A busy server can miss a TCP probe while still owning the database.
        # Keep process ownership separate from authenticated route readiness.
        if pid and port and token and self._pid_matches(pid):
            self.external_pid, self.port, self.token = pid, port, token
            self._codex_at_start = str(state.get("codex_cli") or "")
            return
        self.external_pid = 0
        if pid or port:
            if port and self._entry_port() == port:
                self._unregister()
            self._clear_state()
        self.process = None
        self.port = 0
        self.token = ""

    def _free_port(self) -> int:
        for port in range(BASE_PORT, BASE_PORT + PORT_SPAN):
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                try:
                    probe.bind(("127.0.0.1", port))
                except OSError:
                    continue
                return port
        raise ValueError("no free port for the Agents runtime")

    def _wait_port(self, port: int, timeout: float = 30.0) -> bool:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.process is not None and self.process.poll() is not None:
                return False
            if self._port_open(port):
                return True
            time.sleep(0.25)
        return False

    def _apps_path(self) -> Path:
        return self.data_dir.parent / "apps.json"

    def _read_apps(self) -> dict[str, Any]:
        try:
            data = json.loads(self._apps_path().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            data = {}
        if not isinstance(data, dict):
            data = {}
        if not isinstance(data.get("apps"), list):
            data["apps"] = []
        return data

    def _write_apps(self, data: dict[str, Any]) -> None:
        self._apps_path().parent.mkdir(parents=True, exist_ok=True)
        temp = self._apps_path().with_suffix(".tmp")
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(temp, self._apps_path())

    def _register(self, port: int) -> None:
        data = self._read_apps()
        data["apps"] = [item for item in data["apps"]
                        if not (isinstance(item, dict) and str(item.get("name")) == NAME)]
        data["apps"].append({"name": NAME, "port": port, "path": "/"})
        self._write_apps(data)

    def _unregister(self) -> None:
        data = self._read_apps()
        remaining = [item for item in data["apps"]
                     if not (isinstance(item, dict) and str(item.get("name")) == NAME)]
        if len(remaining) != len(data["apps"]):
            data["apps"] = remaining
            self._write_apps(data)

    def _has_entry(self) -> bool:
        return any(isinstance(item, dict) and str(item.get("name")) == NAME
                   for item in self._read_apps()["apps"])

    def _entry_port(self) -> int:
        for item in self._read_apps()["apps"]:
            if isinstance(item, dict) and str(item.get("name")) == NAME:
                try:
                    return int(item.get("port") or 0)
                except (TypeError, ValueError):
                    return 0
        return 0

    def status(self, *, connection_only: bool = False) -> dict[str, Any]:
        with self.lock:
            self._adopt()
            alive = self._is_running()
            running = alive and self._authenticated_ready(self.port, self.token)
            if running and self._entry_port() != self.port:
                self._register(self.port)
            elif alive and not running and self._entry_port() == self.port:
                self._unregister()
            if not alive:
                if self._entry_port() == self.port:
                    self._unregister()
                self.process = None
                self.external_pid = 0
                self.port = 0
                self.token = ""
                self._clear_state()
            elif running:
                self._ensure_wakeup_watcher()
            installed = bool(self._binary()) and bool(self._web_dir())
            result = {
                "engine": "agents", "available": installed, "installed": installed,
                "installing": getattr(self, "installing", False),
                "install_error": getattr(self, "install_error", ""),
                "running": running, "port": self.port if running else 0,
                "token": self.token if running else "",
                "url": "http://127.0.0.1:%d/" % self.port if running else "",
            }
        # Opening a workbench only needs a healthy route. Optional settings
        # probes must not hold the runtime lock while a gateway times out.
        if not connection_only:
            for key, probe in (("magpie", magpie_status), ("extensions_overview", extensions_overview)):
                try:
                    value = probe()
                except Exception:
                    continue
                if value is not None:
                    result[key] = value
        return result

    def _api_post(self, command: str, args: dict[str, Any], port: int, token: str,
                  timeout: float) -> Any:
        request = Request(
            "http://127.0.0.1:%d/api/%s" % (port, command),
            data=json.dumps(args).encode("utf-8"),
            headers={"Authorization": "Bearer " + token,
                     "Content-Type": "application/json",
                     "X-Requested-With": "XMLHttpRequest"}, method="POST")
        opener = build_opener(ProxyHandler({}))
        with opener.open(request, timeout=timeout) as response:
            payload = response.read(4 * 1024 * 1024 + 1)
        if len(payload) > 4 * 1024 * 1024:
            raise ValueError("Codeg activity response is too large")
        return json.loads(payload.decode("utf-8"))

    def agent_record(self, agent_type: str) -> dict[str, Any]:
        """Read one enabled Codeg agent record for typed terminal launches."""
        with self.lock:
            self._adopt()
            if not self._is_running() or not self.port or not self.token:
                raise ValueError("Agents Runtime must be running to start an agent in Herdr")
            record = self._catalog_agent_record(agent_type)
            return {"agent_type": agent_type, "env": dict(record["env"])}

    def terminal_preferences(self) -> dict[str, Any]:
        with self.lock:
            self._adopt()
            if not self._is_running() or not self.port or not self.token:
                raise ValueError("Agents Runtime is unavailable")
            result = self._api_post("get_system_terminal_settings", {}, self.port, self.token, 3)
        if (not isinstance(result, dict) or "default_shell" not in result
                or type(result.get("colorize_command_output")) is not bool):
            raise ValueError("Agents Runtime returned invalid terminal preferences")
        shell = result.get("default_shell")
        if shell is not None and (not isinstance(shell, str) or len(shell) > 4096 or "\0" in shell):
            raise ValueError("Agents Runtime returned an invalid default shell")
        return {"default_shell": shell, "colorize_command_output": result["colorize_command_output"]}

    def _catalog_agent_record(self, agent_type: str) -> dict[str, Any]:
        try:
            records = self._api_post("acp_list_agents", {}, self.port, self.token, 3.0)
        except Exception:
            raise ValueError("Agents Runtime agent catalog is unavailable") from None
        if isinstance(records, dict) and isinstance(records.get("agents"), list):
            records = records["agents"]
        if not isinstance(records, list) or len(records) > 256:
            raise ValueError("Agents Runtime returned an invalid agent catalog")
        matches = [record for record in records
                   if isinstance(record, dict) and record.get("agent_type") == agent_type]
        if len(matches) != 1:
            raise ValueError("The selected agent is not uniquely registered in Agents Runtime")
        record = matches[0]
        env = record.get("env")
        if (record.get("enabled") is not True or record.get("available") is not True
                or not isinstance(env, dict)
                or any(not isinstance(key, str) or not isinstance(value, str)
                       for key, value in env.items())):
            raise ValueError("The selected agent is disabled or unavailable in Agents Runtime")
        return record

    def herdr_agent(self, agent_type: str) -> dict[str, Any]:
        """Keep the Herdr caller on the shared authenticated catalog."""
        return self.agent_record(agent_type)

    def prepare_herdr_launch(self, agent_type: str, cwd: Path, node_env: dict[str, str],
                             catalog_records: list[dict[str, Any]] | None = None,
                             *, work_mode: str | None = None) -> dict[str, Any]:
        if agent_type not in HERDR_INTERACTIVE_AGENTS:
            raise ValueError("The selected agent does not support an interactive Herdr launch.")
        if work_mode is not None and agent_type not in HERDR_WORK_MODE_AGENTS:
            raise ValueError("The selected agent cannot apply system work-mode rules in Herdr.")
        with self.lock:
            self._adopt()
            if not self._is_running() or not self.port or not self.token:
                raise ValueError("Open CodeG on the target node before starting Herdr.")
            record = self._catalog_agent_record(agent_type)
            configured = {key: value for key, value in record["env"].items()
                          if key.upper() != "CODEG_TOKEN"}
            # Check local CLI availability before reading provider credentials.
            records = catalog_records or []
            env = runtime_agent_environment(agent_type, configured, node_env, records)
            command = runtime_agent_command_path(agent_type, env, records) if env is not None else ""
            if agent_type == "qoder":
                selection = (node_env.get("TETHER_CODEG_QODER_CLI")
                             or os.environ.get("TETHER_CODEG_QODER_CLI", "")).strip()
                if selection:
                    selected = shutil.which(selection, path=(env or node_env).get("PATH"))
                    if not selected:
                        raise ValueError("The configured CodeG Qoder CLI is not available on this node.")
                    command = str(Path(selected).absolute())
                    if env is None:
                        env = runtime_agent_environment(
                            agent_type, configured, node_env, [*records, {"command": command}]
                        )
            if not command:
                raise HerdrAgentCliUnavailable("The selected agent CLI is not installed on this node.")
            if env is None:
                raise HerdrAgentCliUnavailable("The selected agent CLI is not supported on this node.")
            if agent_type == "qoder" and selection and "PATH" not in configured:
                env.update(cli_launch_environment(command, env, {}))

            picker = record.get("claude_model_picker")
            provider_id = record.get("model_provider_id")
            if provider_id is not None and agent_type != "open_code":
                provider = self._herdr_model_provider(provider_id)
                picker = _apply_herdr_provider_env(agent_type, provider, env)
            if agent_type == "claude_code":
                env.pop(_CLAUDE_PICKER_ENV, None)
                if env.get("ANTHROPIC_BASE_URL", "").strip() and isinstance(picker, list):
                    ids = dict.fromkeys(item.strip() for item in picker if isinstance(item, str) and item.strip())
                    if ids:
                        env[_CLAUDE_PICKER_ENV] = json.dumps(list(ids), ensure_ascii=False, separators=(",", ":"))
            try:
                proxy = self._api_post("get_system_proxy_settings", {}, self.port, self.token, 2.0)
            except (OSError, ValueError):
                proxy = None
            if isinstance(proxy, dict) and proxy.get("enabled") is True:
                url, no_proxy = proxy.get("proxy_url"), proxy.get("no_proxy")
                if isinstance(url, str) and url.strip() and (no_proxy is None or isinstance(no_proxy, str)):
                    bypass = dict.fromkeys(["localhost", "127.0.0.1", "::1", "[::1]"]
                                           + [host.strip() for host in (no_proxy or "").split(",") if host.strip()])
                    present = {key.upper() for key in env}
                    proxy_env = dict.fromkeys(("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"), url.strip())
                    proxy_env["NO_PROXY"] = "*" if "*" in bypass else ",".join(bypass)
                    env.update({key: value for key, value in proxy_env.items() if key not in present})
            launch = {"cwd": str(cwd), "command": command, "env": env}
            if work_mode is not None:
                for key in (HERDR_CODEG_CLI_ENV, HERDR_CODEG_DATA_ENV, HERDR_CODEG_PROJECT_ENV):
                    env.pop(key, None)
                codeg_cli = self._herdr_codeg_cli()
                if codeg_cli:
                    env.update({
                        HERDR_CODEG_CLI_ENV: codeg_cli,
                        HERDR_CODEG_DATA_ENV: str(self.data_dir),
                        HERDR_CODEG_PROJECT_ENV: str(cwd),
                    })
                launch["argv"] = herdr_work_mode_command(agent_type, command, env, work_mode, cwd=cwd)
            return launch

    def _herdr_codeg_cli(self) -> str:
        runtime_binary = self._binary()
        pid = self.process.pid if self.process is not None and self.process.poll() is None else self.external_pid
        if not (runtime_binary and pid):
            return ""
        cli = Path(runtime_binary).with_name("codeg-cli.exe" if os.name == "nt" else "codeg-cli").resolve()
        if not cli.is_file():
            return ""
        try:
            check = subprocess.run(
                [str(cli), "--data-dir", str(self.data_dir), "--runtime", "server", "status", "--json"],
                stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=2.0, check=True, creationflags=NO_WINDOW if os.name == "nt" else 0,
            )
            report = json.loads(check.stdout)
        except (OSError, ValueError, subprocess.SubprocessError):
            return ""
        candidates = report.get("candidates") if isinstance(report, dict) else None
        if not isinstance(candidates, list):
            return ""
        chosen = [row for row in candidates if isinstance(row, dict) and row.get("chosen") is True]
        if len(chosen) != 1:
            return ""
        selected = chosen[0]
        capabilities = selected.get("capabilities")
        if (selected.get("pid") != pid or selected.get("state") != "ready"
                or selected.get("runtime") != "server" or not isinstance(capabilities, list)
                or any(item not in capabilities for item in ("run", "run_lookup"))):
            return ""
        return str(cli)

    def _herdr_model_provider(self, provider_id: int) -> dict[str, Any]:
        try:
            providers = self._api_post("list_model_providers", {}, self.port, self.token, 3.0)
        except (OSError, ValueError):
            raise ValueError("CodeG's bound model provider could not be read.") from None
        if type(provider_id) is not int or not isinstance(providers, list):
            raise ValueError("CodeG returned an unexpected schema for the bound model provider.")
        matches = [row for row in providers if isinstance(row, dict)
                   and type(row.get("id")) is int and row["id"] == provider_id]
        if len(matches) != 1:
            raise ValueError("CodeG's bound model provider could not be uniquely resolved.")
        provider = matches[0]
        if (not isinstance(provider.get("api_url"), str) or not isinstance(provider.get("api_key"), str)
                or "model" not in provider or not isinstance(provider["model"], (str, type(None)))):
            raise ValueError("CodeG returned an unexpected schema for the bound model provider.")
        return provider

    def activity(self) -> dict[str, Any]:
        """Return a fail-closed snapshot of active Codeg work without starting it."""
        with self.lock:
            try:
                saved_state = self._read_state()
                self._adopt()
                process = self.process
                if process is not None and process.poll() is None:
                    alive, port, token = True, self.port, self.token
                elif self.external_pid and self._pid_matches(self.external_pid):
                    alive, port, token = True, self.port, self.token
                else:
                    saved_pid = int(saved_state.get("pid") or 0)
                    if saved_pid and self._pid_matches(saved_pid):
                        alive = True
                        port = int(saved_state.get("port") or 0)
                        token = str(saved_state.get("token") or "")
                    else:
                        return {"ok": True, "busy": False, "reason": ""}
            except Exception:
                return {"ok": True, "busy": True, "reason": "activity_unknown"}

            if not alive or not port or not token:
                return {"ok": True, "busy": True, "reason": "activity_unknown"}

            deadline = time.monotonic() + ACTIVITY_QUERY_BUDGET
            try:
                connections = self._api_post(
                    "acp_list_connections", {}, port, token, ACTIVITY_TIMEOUT)
                if not isinstance(connections, list) or len(connections) > MAX_ACTIVITY_CONNECTIONS:
                    raise ValueError("invalid Codeg connection list")
                for connection in connections:
                    if (not isinstance(connection, dict)
                            or not isinstance(connection.get("id"), str)
                            or not connection["id"]
                            or not isinstance(connection.get("agent_type"), str)
                            or connection.get("status") not in CONNECTION_STATUSES):
                        raise ValueError("invalid Codeg connection entry")
                    if connection["status"] == "prompting":
                        return {"ok": True, "busy": True, "reason": "agent_turn_active"}

                    timeout = min(ACTIVITY_TIMEOUT, deadline - time.monotonic())
                    if timeout <= 0:
                        raise TimeoutError("Codeg activity query deadline exceeded")
                    snapshot = self._api_post(
                        "acp_get_session_snapshot", {"connectionId": connection["id"]},
                        port, token, timeout)
                    if (not isinstance(snapshot, dict)
                            or snapshot.get("status") not in CONNECTION_STATUSES
                            or not isinstance(snapshot.get("pending_permission"), (dict, type(None)))):
                        raise ValueError("invalid Codeg session snapshot")
                    if snapshot["status"] == "prompting":
                        return {"ok": True, "busy": True, "reason": "agent_turn_active"}

                    for field in ("pending_question", "pending_plan_approval", "pending_user_message"):
                        if field in snapshot and snapshot[field] is not None:
                            if not isinstance(snapshot[field], dict):
                                raise ValueError("invalid Codeg pending interaction")
                            return {"ok": True, "busy": True,
                                    "reason": "agent_interaction_pending"}
                    if snapshot["pending_permission"] is not None:
                        return {"ok": True, "busy": True,
                                "reason": "agent_interaction_pending"}

                    delegations = snapshot.get("active_delegations", [])
                    if not isinstance(delegations, list):
                        raise ValueError("invalid Codeg delegation snapshot")
                    if delegations:
                        for item in delegations:
                            if (not isinstance(item, dict)
                                    or not isinstance(item.get("parent_tool_use_id"), str)
                                    or not isinstance(item.get("child_connection_id"), str)
                                    or not isinstance(item.get("child_conversation_id"), int)
                                    or not isinstance(item.get("agent_type"), str)):
                                raise ValueError("invalid Codeg delegation entry")
                        return {"ok": True, "busy": True,
                                "reason": "agent_delegation_active"}

                    async_tasks = snapshot.get("async_tasks", [])
                    if not isinstance(async_tasks, list):
                        raise ValueError("invalid Codeg async-task snapshot")
                    for task in async_tasks:
                        if not isinstance(task, dict) or not isinstance(task.get("state"), str):
                            raise ValueError("invalid Codeg async-task entry")
                        if task["state"] not in {"completed", "failed", "stopped"}:
                            return {"ok": True, "busy": True,
                                    "reason": "agent_background_task_active"}

                    outstanding = snapshot.get("background_outstanding", 0)
                    if not isinstance(outstanding, int) or isinstance(outstanding, bool) or outstanding < 0:
                        raise ValueError("invalid Codeg background task count")
                    if outstanding > 0:
                        return {"ok": True, "busy": True,
                                "reason": "agent_background_task_active"}
            except Exception:
                return {"ok": True, "busy": True, "reason": "activity_unknown"}
            return {"ok": True, "busy": False, "reason": ""}

    def _seed_workspace(self, agent: str = "codex") -> None:
        import urllib.request
        try:
            body = json.dumps({"path": str(self.workspace)}).encode()
            request = urllib.request.Request(
                "http://127.0.0.1:%d/api/open_folder" % self.port, data=body,
                headers={"Authorization": "Bearer " + self.token,
                         "Content-Type": "application/json"}, method="POST")
            with urllib.request.urlopen(request, timeout=10) as response:
                folder = json.loads(response.read().decode("utf-8"))
            folder_id = int(folder.get("id") or 0)
            if folder_id:
                body = json.dumps({"folderId": folder_id, "defaultAgentType": agent or "codex"}).encode()
                request = urllib.request.Request(
                    "http://127.0.0.1:%d/api/update_folder_default_agent" % self.port, data=body,
                    headers={"Authorization": "Bearer " + self.token,
                             "Content-Type": "application/json"}, method="POST")
                try:
                    urllib.request.urlopen(request, timeout=10).read()
                except Exception:
                    pass
        except Exception:
            pass

    def _bootstrap_new_runtime_delegation(self, is_new_state: bool) -> None:
        marker = self.data_dir / "delegation-bootstrap.json"
        if marker.exists():
            return
        pending = self.data_dir / "delegation-bootstrap-pending.json"
        pending_new = False
        try:
            pending_new = json.loads(pending.read_text(encoding="utf-8")).get("new_state") is True
        except (OSError, ValueError, AttributeError):
            pass
        enable_for_new_state = is_new_state or pending_new
        if is_new_state and not pending.exists():
            pending.parent.mkdir(parents=True, exist_ok=True)
            pending.write_text(json.dumps({"new_state": True}) + "\n", encoding="utf-8")
        import urllib.request

        headers = {"Authorization": "Bearer " + self.token,
                   "Content-Type": "application/json"}
        try:
            request = urllib.request.Request(
                "http://127.0.0.1:%d/api/get_delegation_settings" % self.port,
                data=b"{}", headers=headers, method="POST")
            with urllib.request.urlopen(request, timeout=10) as response:
                settings = json.loads(response.read().decode("utf-8"))
            if not isinstance(settings, dict):
                return
            if enable_for_new_state and settings.get("enabled") is False:
                updated = dict(settings)
                updated["enabled"] = True
                body = json.dumps({"settings": updated}).encode("utf-8")
                request = urllib.request.Request(
                    "http://127.0.0.1:%d/api/set_delegation_settings" % self.port,
                    data=body, headers=headers, method="POST")
                with urllib.request.urlopen(request, timeout=10) as response:
                    json.loads(response.read().decode("utf-8"))
            marker.parent.mkdir(parents=True, exist_ok=True)
            marker.write_text(json.dumps({"checked": True}) + "\n", encoding="utf-8")
            pending.unlink(missing_ok=True)
        except Exception:
            # Keep the marker absent so the next start can retry the authenticated bootstrap.
            return

    def _queue_linux_install(self, agent: str, is_new_state: bool) -> dict[str, Any]:
        if self.installing:
            return self.status()
        self.installing = True
        self.install_error = ""

        def install() -> None:
            try:
                self._install_linux_binary()
                result = self.start(agent, _is_new_state=is_new_state, _install_completed=True)
                if not result.get("running"):
                    raise ValueError("Agents runtime did not become ready after installation")
                with self.lock:
                    self.installing = False
            except Exception as exc:
                with self.lock:
                    self.installing = False
                    self.install_error = str(exc)[:500]

        self.install_thread = threading.Thread(target=install, name="agents-runtime-install", daemon=True)
        self.install_thread.start()
        return {"engine": "agents", "available": bool(self._web_dir()), "installed": False,
                "installing": True, "install_error": "", "running": False,
                "port": 0, "token": "", "url": ""}

    def surface_url(self, base: str) -> str:
        if not self.port or not self.token:
            return ""
        root = str(base or "").rstrip("/")
        if not root:
            return ""
        return root + "/token.html?token=" + quote(self.token, safe="")

    def _normalize_deepseek_base_url(self) -> None:
        """Migrate bare `https://api.deepseek.com` to `/anthropic` via Codeg API.

        `deepseek-acp` 0.11.0 (`@deepseek-ai/dsh-llm-deepseek`) speaks Anthropic
        Messages (`${messagesApiRoot(baseURL)}/messages`), so a bare
        `https://api.deepseek.com` hits `/v1/messages` -> 404 Not Found while
        `/models` still returns 200. Only rewrites the bare official root.
        """
        if not self.port or not self.token:
            return
        try:
            records = self._api_post("acp_list_agents", {}, self.port, self.token, 5.0)
        except Exception:
            return
        if isinstance(records, dict) and isinstance(records.get("agents"), list):
            records = records["agents"]
        if not isinstance(records, list):
            return
        for record in records:
            if not isinstance(record, dict) or record.get("agent_type") != "deepseek":
                continue
            env = record.get("env")
            if not isinstance(env, dict):
                continue
            raw_url = str(env.get("DEEPSEEK_BASE_URL") or "").strip().rstrip("/")
            if raw_url.lower() != "https://api.deepseek.com":
                continue
            next_env = dict(env)
            next_env["DEEPSEEK_BASE_URL"] = DEEPSEEK_ANTHROPIC_BASE_URL
            try:
                self._api_post(
                    "acp_update_agent_env",
                    {
                        "agentType": "deepseek",
                        "enabled": bool(record.get("enabled", True)),
                        "env": next_env,
                        "modelProviderId": record.get("model_provider_id"),
                    },
                    self.port,
                    self.token,
                    5.0,
                )
                self._append_log("normalized bare DEEPSEEK_BASE_URL to %s" % DEEPSEEK_ANTHROPIC_BASE_URL)
            except Exception:
                pass
            return

    def _configure_codex_cli(self, env: dict[str, str]) -> None:
        if env.get("CODEX_PATH"):
            return
        record = AgentRegistry(self.data_dir.parent).get("codex") or {}
        try:
            command, = resolve_codex_command(codex_command_override(record))
        except CodexCliMissing:
            return
        env["CODEX_PATH"] = command
        env.update(cli_launch_environment(command, env, {}))

    def sync_codex_cli(self, command: str) -> bool:
        """Refresh future ACP launches without disconnecting open conversations."""
        with self.lock:
            self._adopt()
            if not command or not self._is_running():
                return False
            marker = self.data_dir / "managed-codex-path.txt"
            try:
                managed = marker.read_text(encoding="utf-8")
            except FileNotFoundError:
                managed = ""
            if command == self._codex_at_start and not managed:
                return False
            record = self._catalog_agent_record("codex")
            env = dict(record["env"])
            override = env.get("CODEX_PATH")
            if override == command or (override and override != managed):
                return False  # Already current or explicitly set in CodeG.
            if command == self._codex_at_start:
                env.pop("CODEX_PATH", None)
            else:
                env["CODEX_PATH"] = command
            if env == record["env"]:
                return False
            self._api_post("acp_update_agent_env", {
                "agentType": "codex", "enabled": record["enabled"], "env": env,
                "modelProviderId": record.get("model_provider_id"),
            }, self.port, self.token, 5.0)
            self._atomic_write_text(marker, env.get("CODEX_PATH", ""))
            return True

    def _configure_qoder_cli(self, env: dict[str, str]) -> None:
        selection = env.get("TETHER_CODEG_QODER_CLI", "").strip()
        if not selection:
            return
        search_path = env.get("PATH", "")
        resolved = shutil.which(selection, path=search_path)
        # CodeG resolves the command name "qoder". Scope the alias to its child environment.
        shim = self.data_dir / "qoder-launch" / ("qoder.cmd" if os.name == "nt" else "qoder")
        if not resolved or Path(resolved).resolve() == shim.resolve():
            self._append_log("Configured CodeG Qoder CLI could not be resolved")
            return
        if os.name == "nt":
            launch = '@echo off\r\n"%TETHER_CODEG_QODER_CLI%" %*\r\n'
        else:
            launch = '#!/bin/sh\nexec "$TETHER_CODEG_QODER_CLI" "$@"\n'
        self._atomic_write_text(shim, launch)
        if os.name != "nt":
            shim.chmod(0o700)
        selected = str(Path(resolved).absolute())
        env["TETHER_CODEG_QODER_CLI"] = selected
        env.update(cli_launch_environment(selected, env, {}))
        env["PATH"] = os.pathsep.join(filter(None, (str(shim.parent), env.get("PATH"))))

    def qoder_login_context(self, *, launch: bool = False) -> tuple[dict[str, Any], Path | None, dict[str, str]]:
        with self.lock:
            self._adopt()
            if not self._is_running() or not self.port or not self.token:
                raise ValueError("Open CodeG on the target before signing in to Qoder")
            port, token = self.port, self.token
        result = self._api_post("acp_qoder_auth_status", {}, port, token, 5.0)
        if not isinstance(result, dict):
            raise ValueError("Invalid Qoder status")
        raw_path = result.get("binary_path")
        program = Path(raw_path) if isinstance(raw_path, str) and raw_path else None
        env = dict(os.environ)
        if program and program.parent == self.data_dir / "qoder-launch":
            selection = env.get("TETHER_CODEG_QODER_CLI", "")
            selected = shutil.which(selection) if selection else None
            program = Path(selected).resolve() if selected else None
        if program and (not program.is_absolute() or not program.is_file()):
            program = None
        region = "cn" if program and program.stem.lower() in {"qodercn", "qoderclicn", "qoder-cn"} else "international"
        status = {"installed": result.get("installed") is True, "logged_in": result.get("logged_in") is True,
                  "region": region}
        version = result.get("version")
        if isinstance(version, str) and version and len(version) <= 40:
            status["version"] = version
        if result.get("error"):
            status["error"] = "probe_failed"
        if launch and program and not status["logged_in"] and not status.get("error"):
            records = self._api_post("acp_list_agents", {}, port, token, 3.0)
            if isinstance(records, dict):
                records = records.get("agents")
            records = records if isinstance(records, list) else []
            qoder = next((row for row in records if isinstance(row, dict) and row.get("agent_type") == "qoder"), {})
            configured = qoder.get("env")
            configured = configured if isinstance(configured, dict) else {}
            for name in ("QODER_CONFIG_DIR", "QODERCN_CONFIG_DIR", "QODER_CLI_HOME", "QODERCN_CLI_HOME"):
                if isinstance(configured.get(name), str) and configured[name]:
                    env[name] = configured[name]
            _refresh_codeg_https_proxy(env)
        return status, program, env

    def start(self, agent: str = "", *, _is_new_state: bool | None = None,
              _install_completed: bool = False, connection_only: bool = False) -> dict[str, Any]:
        with self.lock:
            self._adopt()
            if getattr(self, "installing", False) and not _install_completed:
                return self.status(connection_only=connection_only)
            if self._is_running():
                if not self._authenticated_ready(self.port, self.token):
                    if self._entry_port() == self.port:
                        self._unregister()
                    raise ValueError("Agents runtime is running but failed authenticated readiness")
                self._normalize_deepseek_base_url()
                if agent:
                    self._seed_workspace(agent)
                self._ensure_wakeup_watcher()
                return self.status(connection_only=connection_only)
            is_new_state = (_is_new_state if _is_new_state is not None else
                            not self.data_dir.exists() or not any(self.data_dir.iterdir()))
            binary = self._binary()
            static = self._web_dir()
            if not static:
                raise ValueError("Agents runtime web assets are not installed on this node")
            if not binary and platform.system().lower() == "linux" and not _install_completed:
                return self._queue_linux_install(agent, is_new_state)
            if not binary:
                raise ValueError("Agents runtime is not installed on this node")
            port = self._free_port()
            token = secrets.token_urlsafe(32)
            self.data_dir.mkdir(parents=True, exist_ok=True)
            try:
                merge_duplicate_codeg_folders(self.data_dir / "codeg.db")
            except (OSError, sqlite3.Error) as exc:
                self._append_log("CodeG folder merge deferred: %s" % type(exc).__name__)
            home = None
            extra_paths: list[str] = []
            try:
                from .agent_registry import agent_home
                home = agent_home()
                extra_paths = [str(candidate) for candidate in
                               (home, home / "bin", home / "node_modules" / ".bin")]
            except Exception:
                extra_paths = []
            env = {
                **os.environ,
                "CODEG_HOST": "127.0.0.1",
                "CODEG_PORT": str(port),
                "CODEG_TOKEN": token,
                "CODEG_DATA_DIR": str(self.data_dir),
                "CODEG_STATIC_DIR": static,
                "TETHER_DSH_NATIVE_DESCRIPTOR": str(self.data_dir / ".native-dsh-node.json"),
                "CODEG_BRIDGE_PORTS": "4311-4320",
                "NO_COLOR": "1",
            }
            # Codeg's DeepSeek parser scans $DSH_HOME/sessions; default to the
            # user's native home the same way the preview/update services do.
            env.setdefault("DSH_HOME", str(Path(
                os.environ.get("TETHER_NATIVE_DSH_HOME") or (Path.home() / ".dsh")).expanduser()))
            mode_preload = self.root / "work-mode.cjs"
            if mode_preload.is_file():
                preload = '--require "' + mode_preload.as_posix() + '"'
                env["NODE_OPTIONS"] = (env.get("NODE_OPTIONS", "") + " " + preload).strip()
            if extra_paths:
                env["PATH"] = os.pathsep.join(extra_paths + [str(env.get("PATH") or "")])
            if os.name != "nt":
                # Finder and desktop services may start CodeG outside the user's shell.
                inherited = env.get("PATH", os.defpath).split(os.pathsep)
                discovered = [str(path) for path in install_bin_dirs() if path.is_dir()]
                env["PATH"] = os.pathsep.join(dict.fromkeys(filter(None, inherited + discovered)))
            self._configure_codex_cli(env)
            self._codex_at_start = env.get("CODEX_PATH", "")
            self._configure_qoder_cli(env)
            _refresh_codeg_https_proxy(env)
            kwargs: dict[str, Any] = {
                "cwd": str(self.workspace), "stdin": subprocess.DEVNULL,
                "stdout": open(self._log_path(), "ab"), "stderr": subprocess.STDOUT,
                "env": env,
            }
            if os.name == "nt":
                kwargs["creationflags"] = NO_WINDOW
            process = subprocess.Popen([binary], **kwargs)
            self.process, self.port, self.token = process, port, token
            deadline = time.monotonic() + 30.0
            ready = False
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    break
                if self._authenticated_ready(port, token):
                    ready = True
                    break
                time.sleep(0.25)
            if not ready:
                try:
                    process.terminate()
                except OSError:
                    pass
                self.process, self.port, self.token = None, 0, ""
                raise ValueError("Agents runtime did not start")
            self._write_state()
            self._register(port)
            self._bootstrap_new_runtime_delegation(is_new_state)
            self._normalize_deepseek_base_url()
            self._ensure_wakeup_watcher()
            self._seed_workspace(agent or "codex")
            status = self.status(connection_only=connection_only)
        if home is not None:
            threading.Thread(target=self._ensure_deepseek_acp, args=(home,),
                             name="deepseek-acp-install", daemon=True).start()
        return status

    def stop(self) -> dict[str, Any]:
        with self.lock:
            watcher = getattr(self, "_wakeup_watcher", None)
            if watcher is not None:
                try:
                    watcher.stop(timeout=1.0)
                except Exception:
                    pass
            self._adopt()
            if self.process is not None:
                try:
                    self.process.terminate()
                    self.process.wait(timeout=5)
                except (OSError, subprocess.TimeoutExpired):
                    try:
                        self.process.kill()
                    except OSError:
                        pass
            elif self.external_pid:
                try:
                    import psutil
                    proc = psutil.Process(self.external_pid)
                    proc.terminate()
                    proc.wait(timeout=5)
                except Exception:
                    pass
            if self.port and self._entry_port() == self.port:
                self._unregister()
            self.process, self.external_pid, self.port, self.token = None, 0, 0, ""
            self._clear_state()
            return self.status()
