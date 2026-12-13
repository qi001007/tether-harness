"""Per-agent account profiles: native login, switching and usage probes."""

from __future__ import annotations

import hashlib
import hmac
import http.client
import json
import os
import re
import shutil
import socket
import stat
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

from . import codex_accounts

MAX_FILE = 2 * 1024 * 1024
PROFILE_RE = re.compile(r"^[a-z0-9]{8,32}$")

GROUPS: dict[str, tuple[str, ...]] = {
    "codex": (".codex/auth.json", ".codex/config.toml"),
    "claude": (".claude/settings.json", ".claude/.credentials.json"),
    "gemini": (".gemini/settings.json", ".gemini/oauth_creds.json", ".gemini/google_accounts.json"),
    "opencode": (".local/share/opencode/auth.json", "AppData/Roaming/opencode/auth.json",
                 "AppData/Local/opencode/auth.json"),
    "qoder": (".qoder/config.json", ".qoder/settings.json"),
    "dsh": (".dsh/.credentials.yaml",),
}

LOGIN_COMMANDS = {
    "opencode": "opencode auth login",
    "qoder": "qoder",
    "gemini": "gemini",
    "claude": "claude",
}


def _sha(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while True:
            chunk = stream.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _secure_dir(path: Path) -> None:
    try:
        path.mkdir(parents=True, exist_ok=True)
        os.chmod(path, 0o700)
    except OSError:
        pass


def _secure_file(path: Path) -> None:
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _discard_login_home(home: Path) -> None:
    def remove_readonly(operation, name, _error):
        try:
            os.chmod(name, stat.S_IREAD | stat.S_IWRITE)
            operation(name)
        except OSError:
            pass

    # Codex's Git cache can contain read-only files on Windows.
    for delay in (0, 0.2, 0.5, 1):
        if delay:
            time.sleep(delay)
        if home.exists():
            shutil.rmtree(home, onerror=remove_readonly)
        if not home.exists():
            return


class CodexCallbackPortBusy(RuntimeError):
    pass


class AgentAccounts:
    def __init__(self, data_dir: Path, home: Path | None = None) -> None:
        self.root = Path(data_dir) / "agent-accounts"
        self.home = Path(home or Path.home())
        self.codex_home = Path(os.environ.get("CODEX_HOME") or self.home / ".codex") if home is None else self.home / ".codex"
        self.lock = threading.Lock()
        self.logins: dict[str, dict[str, Any]] = {}
        self.usages: dict[str, dict[str, Any]] = {}

    def supports(self, agent: str) -> bool:
        return agent in GROUPS

    def title(self, agent: str) -> str:
        return "ChatGPT (Codex OAuth)" if agent == "codex" else "账号"

    def login_command(self, agent: str) -> str:
        return LOGIN_COMMANDS.get(agent, "")

    def _files(self, agent: str) -> list[Path]:
        return [self.home / rel for rel in GROUPS.get(agent, ())]

    def _meta_path(self, agent: str) -> Path:
        return self.root / agent / "accounts.json"

    def _load(self, agent: str) -> dict[str, Any]:
        try:
            data = json.loads(self._meta_path(agent).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return {"profiles": []}
        if not isinstance(data.get("profiles"), list):
            data["profiles"] = []
        return data

    def _save(self, agent: str, data: dict[str, Any]) -> None:
        path = self._meta_path(agent)
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_suffix(".tmp")
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        _secure_file(temp)
        os.replace(temp, path)

    def _present(self, agent: str) -> list[tuple[str, Path]]:
        items = []
        for path in self._files(agent):
            try:
                if path.is_file() and path.stat().st_size <= MAX_FILE:
                    items.append((str(path.relative_to(self.home)).replace("\\", "/"), path))
            except OSError:
                continue
        return items

    def _fingerprint(self, agent: str) -> dict[str, str]:
        result = {}
        present = self._present(agent) if agent != "codex" else [
            (f".codex/{name}", self.codex_home / name) for name in ("auth.json", "config.toml")]
        for rel, path in present:
            try:
                result[rel] = _sha(path)
            except OSError:
                continue
        return result

    @staticmethod
    def _profile_home(root: Path, agent: str, profile_id: str) -> Path:
        return root / agent / profile_id / ("home" if agent == "codex" else "files")

    def _stored_map(self, item: dict[str, Any]) -> dict[str, str]:
        return {entry.get("rel"): entry.get("sha256") for entry in item.get("files") or []
                if isinstance(entry, dict)}

    def _make_profile(self, agent: str, label: str) -> tuple[str, Path]:
        profile_id = hashlib.sha256((label + str(time.time())).encode()).hexdigest()[:12]
        folder = self.root / agent / profile_id
        _secure_dir(folder)
        home = self._profile_home(self.root, agent, profile_id)
        _secure_dir(home)
        return profile_id, home

    def _entries_codex(self, home: Path) -> list[dict[str, Any]]:
        entries = []
        for name, rel in (("auth.json", ".codex/auth.json"), ("config.toml", ".codex/config.toml")):
            path = home / name
            try:
                if path.is_file() and path.stat().st_size <= MAX_FILE:
                    entries.append({"rel": rel, "sha256": _sha(path), "size": path.stat().st_size})
            except OSError:
                continue
        return entries

    def _copy_codex_live_to(self, target: Path) -> list[dict[str, Any]]:
        source = self.codex_home
        _secure_dir(target)
        entries = []
        for name, rel in (("auth.json", ".codex/auth.json"), ("config.toml", ".codex/config.toml")):
            src = source / name
            if not src.is_file() or src.stat().st_size > MAX_FILE:
                continue
            dst = target / name
            shutil.copy2(src, dst)
            _secure_file(dst)
            entries.append({"rel": rel, "sha256": _sha(dst), "size": dst.stat().st_size})
        if not (target / "config.toml").is_file() and (source / "config.toml").is_file():
            shutil.copy2(source / "config.toml", target / "config.toml")
        return entries

    def _copy_codex_profile_to_live(self, home: Path) -> None:
        target = self.codex_home
        _secure_dir(target)
        # Model and MCP settings belong to this node and may be newer than the profile.
        auth = home / "auth.json"
        if not auth.is_file() or auth.stat().st_size > MAX_FILE:
            raise ValueError("saved Codex sign-in is unavailable")
        with tempfile.NamedTemporaryFile(dir=target, delete=False) as staged:
            staged_path = Path(staged.name)
        try:
            shutil.copyfile(auth, staged_path)
            _secure_file(staged_path)
            os.replace(staged_path, target / "auth.json")
        finally:
            staged_path.unlink(missing_ok=True)

    def _import_live_codex(self, data: dict[str, Any]) -> None:
        if data["profiles"]:
            return
        if not (self.codex_home / "auth.json").is_file():
            return
        info = codex_accounts.identity(self.codex_home)
        label = info.get("email") or "默认账号"
        profile_id, home = self._make_profile("codex", label)
        entries = self._copy_codex_live_to(home)
        data["profiles"].append({
            "id": profile_id, "name": label, "email": info.get("email", ""),
            "plan": info.get("plan", ""), "created": time.time(), "updated": time.time(),
            "files": entries, "usage": {},
        })
        data["active"] = profile_id
        data["imported"] = True
        self._save("codex", data)

    def _import_live_generic(self, agent: str, data: dict[str, Any]) -> None:
        present = self._present(agent)
        if not present:
            return
        profile_id = hashlib.sha256((agent + str(time.time())).encode()).hexdigest()[:12]
        folder = self.root / agent / profile_id / "files"
        entries = []
        for rel, path in present:
            target = folder / rel
            _secure_dir(target.parent)
            shutil.copy2(path, target)
            _secure_file(target)
            entries.append({"rel": rel, "sha256": _sha(path), "size": path.stat().st_size})
        data["profiles"].append({"id": profile_id, "name": "默认账号",
                                 "created": time.time(), "files": entries})
        data["active"] = profile_id
        data["imported"] = True
        self._save(agent, data)

    def _probe_codex(self, home: Path) -> dict[str, Any]:
        key = str(home)
        cached = self.usages.get(key)
        if cached and time.time() - float(cached.get("checkedAt") or 0) < 90:
            return cached
        result = codex_accounts.probe(home)
        self.usages[key] = result
        return result

    def _profile_view(self, agent: str, item: dict[str, Any], index: int, probes: dict[int, dict[str, Any]],
                      live_fp: dict[str, str], live_info: dict[str, Any], active: str) -> dict[str, Any]:
        profile_id = str(item.get("id") or "")
        home = self._profile_home(self.root, agent, profile_id)
        stored = self._stored_map(item)
        email = str(item.get("email") or "")
        plan = str(item.get("plan") or "")
        usage = item.get("usage") if isinstance(item.get("usage"), dict) else {}
        info: dict[str, Any] = {}
        if agent == "codex":
            info = codex_accounts.identity(home) if home.is_dir() else {}
            email = info.get("email") or email
            plan = info.get("plan") or plan
            probe = probes.get(index)
            if probe:
                if probe.get("loggedIn"):
                    email = probe.get("email") or email
                    plan = probe.get("plan") or plan
                    usage = probe.get("usage") or usage
                elif probe.get("error") and not usage:
                    usage = {}
        current = False
        if agent == "codex" and live_info.get("account_id"):
            current = bool(info.get("account_id")) and info.get("account_id") == live_info.get("account_id")
            if not current and not info.get("account_id"):
                current = bool(email) and email == live_info.get("email")
        if agent == "codex":
            exact = bool(stored.get(".codex/auth.json")) and stored[".codex/auth.json"] == live_fp.get(".codex/auth.json")
            current = exact or (current and not item.get("pendingActivation"))
        elif stored and live_fp:
            current = all(live_fp.get(rel) == sha for rel, sha in stored.items())
        return {
            "id": profile_id, "name": item.get("name") or email or profile_id,
            "email": email, "plan": plan, "current": current,
            "created": item.get("created"), "updated": item.get("updated"),
            "files": len(stored), "usage": usage if agent == "codex" else {},
            "active": profile_id == active,
            "pendingActivation": bool(item.get("pendingActivation") and not current),
        }

    def list(self, agent: str, fresh: bool = False) -> dict[str, Any]:
        if agent not in GROUPS:
            raise ValueError("this agent has no account files")
        data = self._load(agent)
        if agent == "codex":
            self._import_live_codex(data)
            data = self._load(agent)
        elif not data["profiles"] and not data.get("imported"):
            self._import_live_generic(agent, data)
            data = self._load(agent)
        live_fp = self._fingerprint(agent)
        live_info = codex_accounts.identity(self.codex_home) if agent == "codex" else {}
        items = [item for item in data["profiles"] if isinstance(item, dict)]
        probes: dict[int, dict[str, Any]] = {}
        if agent == "codex":
            pending = []
            for index, item in enumerate(items):
                home = self._profile_home(self.root, agent, str(item.get("id") or ""))
                if not (home / "auth.json").is_file():
                    continue
                usage = item.get("usage") if isinstance(item.get("usage"), dict) else {}
                if usage.get("checkedAt") and time.time() - float(usage["checkedAt"]) < 90:
                    continue
                pending.append((index, home))
            if pending and fresh:
                with ThreadPoolExecutor(max_workers=3) as pool:
                    futures = {index: pool.submit(self._probe_codex, home) for index, home in pending}
                    for index, future in futures.items():
                        try:
                            probes[index] = future.result(timeout=15)
                        except Exception:
                            probes[index] = {}
        views = [self._profile_view(agent, item, index, probes, live_fp, live_info, str(data.get("active") or ""))
                 for index, item in enumerate(items)]
        current = [view for view in views if view["current"]]
        if len(current) > 1:
            preferred = next((view for view in current if view["id"] == str(data.get("active") or "")), None)
            chosen = preferred or max(current, key=lambda view: view.get("created") or 0)
            for view in views:
                view["current"] = view["id"] == chosen["id"]
        views.sort(key=lambda view: (not view["current"], -(view.get("created") or 0)))
        if agent == "codex":
            with self.lock:
                fresh = self._load(agent)
                for view in views:
                    for item in fresh["profiles"]:
                        if isinstance(item, dict) and item.get("id") == view["id"]:
                            item["email"] = view["email"] or item.get("email") or ""
                            item["plan"] = view["plan"] or item.get("plan") or ""
                            if view["usage"]:
                                item["usage"] = view["usage"]
                                item["updated"] = time.time()
                self._save(agent, fresh)
        return {
            "agent": agent, "title": self.title(agent), "profiles": views,
            "live": sorted(live_fp.keys()), "root": str(self.root / agent),
            "loginMode": "device" if agent == "codex" else ("command" if self.login_command(agent) else "snapshot"),
            "loginCommand": self.login_command(agent),
        }

    def save(self, agent: str, name: str) -> dict[str, Any]:
        if agent not in GROUPS:
            raise ValueError("this agent has no account files")
        label = str(name or "").strip()[:60]
        if not label:
            if agent == "codex":
                label = str(codex_accounts.identity(self.codex_home).get("email") or "")
                if not label:
                    raise ValueError("account name is required")
            else:
                label = "默认账号"
        with self.lock:
            data = self._load(agent)
            data["profiles"] = [item for item in data["profiles"] if isinstance(item, dict)]
            if agent == "codex":
                info = codex_accounts.identity(self.codex_home)
                auth = self.codex_home / "auth.json"
                if not auth.is_file() or auth.stat().st_size > MAX_FILE:
                    raise ValueError("no account files found on this node")
                account_id = info.get("account_id")
                existing = next((entry for entry in data["profiles"] if account_id and
                                 codex_accounts.identity(self._profile_home(self.root, agent, entry["id"])).get("account_id")
                                 == account_id), None)
                if existing is None:
                    profile_id, home = self._make_profile("codex", label)
                    existing = {"id": profile_id, "created": time.time()}
                    data["profiles"].append(existing)
                else:
                    profile_id = existing["id"]
                    home = self._profile_home(self.root, agent, profile_id)
                entries = self._copy_codex_live_to(home)
                existing.update(name=label, email=info.get("email", ""), plan=info.get("plan", ""),
                                updated=time.time(), files=entries, usage={}, pendingActivation=False)
                self.usages.pop(str(home), None)
                data.update(active=profile_id, imported=True)
                self._save(agent, data)
            else:
                present = self._present(agent)
                if not present:
                    raise ValueError("no account files found on this node")
                live = self._fingerprint(agent)
                duplicate = any(self._stored_map(item) and self._stored_map(item) == live for item in data["profiles"])
                if not duplicate:
                    profile_id = hashlib.sha256((label + str(time.time())).encode()).hexdigest()[:12]
                    folder = self.root / agent / profile_id / "files"
                    entries = []
                    for rel, path in present:
                        target = folder / rel
                        _secure_dir(target.parent)
                        shutil.copy2(path, target)
                        _secure_file(target)
                        entries.append({"rel": rel, "sha256": _sha(path), "size": path.stat().st_size})
                    data["profiles"].append({"id": profile_id, "name": label or "默认账号",
                                             "created": time.time(), "files": entries})
                    data["active"] = profile_id
                    data["imported"] = True
                    self._save(agent, data)
        return self.list(agent)

    def switch(self, agent: str, profile_id: str) -> dict[str, Any]:
        if agent not in GROUPS:
            raise ValueError("this agent has no account files")
        if not PROFILE_RE.fullmatch(str(profile_id or "")):
            raise ValueError("invalid profile id")
        with self.lock:
            data = self._load(agent)
            profile = next((item for item in data["profiles"]
                            if isinstance(item, dict) and item.get("id") == profile_id), None)
            if profile is None:
                raise ValueError("account profile not found")
            if agent == "codex":
                home = self._profile_home(self.root, agent, profile_id)
                self._copy_codex_profile_to_live(home)
                profile.pop("pendingActivation", None)
            else:
                folder = self.root / agent / profile_id / "files"
                for entry in profile.get("files") or []:
                    rel = str(entry.get("rel") or "")
                    if not rel or rel.startswith("/") or ".." in rel.split("/"):
                        continue
                    source = folder / rel
                    if not source.is_file():
                        continue
                    target = self.home / rel
                    _secure_dir(target.parent)
                    shutil.copy2(source, target)
                    _secure_file(target)
            data["active"] = profile_id
            self._save(agent, data)
        return self.list(agent)

    def read_switched_codex(self, profile_id: str) -> dict[str, Any]:
        with self.lock:
            expected = codex_accounts.identity(self._profile_home(self.root, "codex", profile_id))
            server = None
            account = None
            routing = None
            try:
                server = codex_accounts.CodexAppServer(self.codex_home)
                server.initialize()
                read = server.account_read()
                account = read.get("account")
                routing = read.get("workspaceRouting")
            except Exception:
                pass
            finally:
                if server is not None:
                    server.close()
            email = account.get("email") if isinstance(account, dict) and account.get("type") == "chatgpt" else ""
            native_id = routing.get("chatgptAccountId") if isinstance(routing, dict) else None
            expected_id = expected.get("account_id")
            verified = bool(email and expected.get("email") == email
                            and (not native_id or not expected_id or native_id == expected_id))
            return {"state": "verified" if verified else "unknown", "profileId": profile_id,
                    **({"email": email} if verified else {})}

    def delete(self, agent: str, profile_id: str) -> dict[str, Any]:
        if agent not in GROUPS:
            raise ValueError("this agent has no account files")
        if not PROFILE_RE.fullmatch(str(profile_id or "")):
            raise ValueError("invalid profile id")
        with self.lock:
            data = self._load(agent)
            data["profiles"] = [item for item in data["profiles"]
                                if not (isinstance(item, dict) and item.get("id") == profile_id)]
            if data.get("active") == profile_id:
                data.pop("active", None)
            self._save(agent, data)
            shutil.rmtree(self.root / agent / profile_id, ignore_errors=True)
        return self.list(agent)

    def login_start(self, agent: str, profile_id: str = "", executable: str = "", *, loopback: bool = False) -> dict[str, Any]:
        if agent != "codex":
            command = self.login_command(agent)
            if command and executable:
                rest = command.split(" ", 1)
                exe = '"' + executable + '"' if " " in executable else executable
                command = exe + ((" " + rest[1]) if len(rest) > 1 else "")
            if not command:
                return {"mode": "snapshot", "title": self.title(agent),
                        "hint": "先在该 Agent 完成登录，再点保存当前"}
            parts = command.split(" ", 1) if command else []
            argv = ([executable] if executable else []) + ((parts[1].split() if len(parts) > 1 else []))
            return {"mode": "command", "command": command, "argv": argv, "title": self.title(agent),
                    "hint": "在终端完成登录后返回这里保存当前账号"}
        command = codex_accounts.resolve_codex_command(executable)
        with self.lock:
            data = self._load(agent)
            target = next((item for item in data["profiles"]
                           if isinstance(item, dict) and item.get("id") == profile_id), None)
            if target is None and profile_id:
                raise ValueError("account profile not found")
            if target is None:
                profile_id, _ = self._make_profile("codex", "新账号")
            config = self.codex_home / "config.toml"
        _secure_dir(self.root / "codex")
        home = Path(tempfile.mkdtemp(prefix=".login-", dir=self.root / "codex"))
        server = None
        try:
            _secure_dir(home)
            if config.is_file():
                shutil.copy2(config, home / "config.toml")
                _secure_file(home / "config.toml")
            server = codex_accounts.CodexAppServer(home, command, file_credentials=True)
            server.initialize()
            if loopback:
                # Leave an existing native sign-in on the target's fixed port alone.
                with socket.socket() as check:
                    if check.connect_ex(("127.0.0.1", 1455)) == 0:
                        raise CodexCallbackPortBusy("Codex callback port is busy")
            result = server.login_start(loopback=loopback)
            login_id = str(result.get("loginId") or "")
            if not login_id:
                raise RuntimeError("Codex did not return a login id")
            state = ""
            if loopback:
                authorization = urlsplit(str(result.get("authUrl") or ""))
                query = parse_qs(authorization.query)
                state = (query.get("state") or [""])[0]
                if (not server.owns_callback_listener() or authorization.scheme != "https" or authorization.netloc != "auth.openai.com"
                        or authorization.path != "/oauth/authorize" or authorization.fragment or not state
                        or query.get("redirect_uri") not in (["http://127.0.0.1:1455/auth/callback"],
                                                              ["http://localhost:1455/auth/callback"])):
                    raise RuntimeError("Codex did not bind the expected loopback callback")
        except Exception:
            if server is not None:
                server.close()
            _discard_login_home(home)
            raise
        session = {
            "loginId": login_id, "status": "pending", "profileId": profile_id,
            "server": server, "callback_state": state, "staging_home": home,
        }
        with self.lock:
            self.logins[login_id] = session
        threading.Thread(target=self._wait_login, args=(login_id, profile_id, home, server), daemon=True).start()
        return {"mode": "loopback" if loopback else "device", "loginId": login_id, "status": "pending",
                "profileId": profile_id, "url": result.get("authUrl" if loopback else "verificationUrl") or "",
                "code": result.get("userCode") or ""}

    def login_callback(self, login_id: str, code: str, state: str) -> dict[str, Any]:
        if not code or len(code) > 2048 or not state or len(state) > 512:
            raise ValueError("invalid Codex callback")
        with self.lock:
            session = self.logins.get(login_id)
            expected = session.get("callback_state") if session and session["status"] == "pending" else ""
            if not expected or not hmac.compare_digest(state.encode(), expected.encode()):
                raise ValueError("invalid Codex callback")
            if not session["server"].owns_callback_listener():
                raise ValueError("the target Codex no longer owns its callback listener")
            session["callback_state"] = ""
        relay = http.client.HTTPConnection("127.0.0.1", 1455, timeout=20)
        try:
            relay.request("GET", "/auth/callback?" + urlencode({"code": code, "state": state}))
            response = relay.getresponse()
            if response.status not in (200, 302, 303):
                raise RuntimeError("Codex rejected the callback")
        finally:
            relay.close()
        return self.login_status(login_id)

    def _wait_login(self, login_id: str, profile_id: str, home: Path, server: codex_accounts.CodexAppServer) -> None:
        session = self.logins.get(login_id)
        try:
            event = server.wait_notification("account/login/completed", 300)
            if not event or event.get("loginId") != login_id or not event.get("success"):
                raise RuntimeError("Codex login did not complete")
            read = server.account_read()
            account = read.get("account")
            if not isinstance(account, dict) or account.get("type") != "chatgpt":
                raise RuntimeError("Codex did not confirm the new account")
            usage = {}
            try:
                usage = codex_accounts.normalize_usage(server.rate_limits())
            except Exception:
                usage = {}
            info = codex_accounts.identity(home)
            email = str(account.get("email") or info.get("email") or "")
            plan = str(account.get("planType") or info.get("plan") or "")
            entries = self._entries_codex(home)
            if not any(item["rel"] == ".codex/auth.json" for item in entries):
                raise RuntimeError("Codex did not save native credentials")
            with self.lock:
                if session is None or session["status"] != "pending":
                    return
                data = self._load("codex")
                item = next((entry for entry in data["profiles"]
                             if isinstance(entry, dict) and entry.get("id") == profile_id), None)
                profile_home = self._profile_home(self.root, "codex", profile_id)
                _secure_dir(profile_home)
                for entry in entries:
                    name = Path(entry["rel"]).name
                    os.replace(home / name, profile_home / name)
                if item is None:
                    item = {"id": profile_id, "created": time.time()}
                    data["profiles"].append(item)
                item.update({"name": email or item.get("name") or "新账号", "email": email,
                             "plan": plan, "updated": time.time(), "files": entries, "usage": usage,
                             "pendingActivation": True})
                self.usages.pop(str(profile_home), None)
                self._save("codex", data)
                session.update(status="success", email=email, plan=plan)
        except Exception:
            with self.lock:
                if session is not None and session["status"] == "pending":
                    session.update(status="error", error="Codex 未确认登录完成")
        finally:
            server.close()
            _discard_login_home(home)
            with self.lock:
                if session is not None:
                    for field in ("server", "callback_state", "staging_home"):
                        session.pop(field, None)
            # Allow the last status poll to collect a terminal result.
            def forget():
                with self.lock:
                    if self.logins.get(login_id) is session:
                        self.logins.pop(login_id, None)

            expiry = threading.Timer(60, forget)
            expiry.daemon = True
            expiry.start()

    def login_status(self, login_id: str) -> dict[str, Any]:
        session = self.logins.get(str(login_id or ""))
        if not session:
            return {"status": "unknown"}
        return {key: session[key] for key in ("loginId", "status", "profileId", "email", "plan", "error")
                if key in session}

    def login_cancel(self, login_id: str) -> dict[str, Any]:
        session = self.logins.get(str(login_id or ""))
        with self.lock:
            if not session or session["status"] != "pending":
                return self.login_status(login_id)
            session["status"] = "cancelled"
            server = session["server"]
        server.login_cancel(login_id)
        server.close()
        home = session.get("staging_home")
        if home is not None:
            try:
                (home / "auth.json").unlink(missing_ok=True)
            except OSError:
                pass
        return self.login_status(login_id)

    def logout(self, agent: str) -> dict[str, Any]:
        if agent != "codex":
            raise ValueError("native logout is only available for Codex")
        server = codex_accounts.CodexAppServer(self.codex_home)
        try:
            server.initialize()
            server.logout()
        finally:
            server.close()
        with self.lock:
            data = self._load(agent)
            data.pop("active", None)
            self._save(agent, data)
        return self.list(agent)

    def probe(self, agent: str, profile_id: str = "") -> dict[str, Any]:
        if agent != "codex":
            return {"loggedIn": bool(self._fingerprint(agent))}
        home = self._profile_home(self.root, agent, profile_id) if profile_id else self.codex_home
        result = codex_accounts.probe(home)
        if profile_id:
            with self.lock:
                data = self._load(agent)
                for item in data["profiles"]:
                    if isinstance(item, dict) and item.get("id") == profile_id:
                        item["email"] = result.get("email") or item.get("email") or ""
                        item["plan"] = result.get("plan") or item.get("plan") or ""
                        item["usage"] = result.get("usage") or item.get("usage") or {}
                        item["updated"] = time.time()
                self._save(agent, data)
        return result
