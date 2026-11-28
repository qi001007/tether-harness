"""Unit and loopback HTTP integration tests for DelegationWakeupWatcher."""

from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import unittest
import urllib.error
import urllib.request

from tether.node.delegation_wakeup import DelegationWakeupWatcher


class _FakeClock:
    def __init__(self, start: float = 100.0) -> None:
        self.now = start

    def __call__(self) -> float:
        return self.now


class TestDelegationWakeupWatcher(unittest.TestCase):
    def test_wakes_idle_parent_once_after_settle_grace(self) -> None:
        clock = _FakeClock()
        prompts: list[dict] = []
        state = {
            "status": "connected",
            "pending_permission": None,
            "active_delegations": [
                {
                    "parent_tool_use_id": "tu-1",
                    "child_connection_id": "child-1",
                    "child_conversation_id": 42,
                    "agent_type": "codex",
                    "task_id": "task-abc",
                }
            ],
        }

        def api_post(command: str, args: dict, timeout: float):
            if command == "acp_list_connections":
                return [{"id": "parent-1", "agent_type": "claude_code", "status": state["status"]}]
            if command == "acp_get_session_snapshot":
                return dict(state)
            if command == "acp_prompt":
                prompts.append(args)
                return None
            raise AssertionError(f"unexpected command: {command}")

        watcher = DelegationWakeupWatcher(api_post, settle_grace=3.0, clock=clock)
        self.assertEqual(watcher.poll_once(), [])

        # Child finishes at t=102 -> still inside settle_grace.
        clock.now = 102.0
        state["active_delegations"] = []
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(prompts, [])

        # Past settle_grace -> parent receives exactly one prompt.
        clock.now = 105.5
        self.assertEqual(watcher.poll_once(), [("parent-1", "tu-1")])
        self.assertEqual(len(prompts), 1)
        self.assertEqual(prompts[0]["connectionId"], "parent-1")
        wakeup_text = prompts[0]["blocks"][0]["text"]
        self.assertIn("task-abc", wakeup_text)
        self.assertIn("get_delegation_status", wakeup_text)
        self.assertIn("delegate_to_agent", wakeup_text)
        self.assertNotIn("resume_delegation", wakeup_text)

        # Subsequent polls do not re-fire.
        clock.now = 120.0
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(len(prompts), 1)

    def test_retries_with_backoff_until_prompt_succeeds_without_double_counting(self) -> None:
        clock = _FakeClock()
        attempts = 0
        state = {
            "status": "connected",
            "pending_permission": None,
            "active_delegations": [{"parent_tool_use_id": "tu-1", "agent_type": "codex", "task_id": "t-1"}],
        }

        def api_post(command: str, args: dict, timeout: float):
            nonlocal attempts
            if command == "acp_list_connections":
                return [{"id": "parent-1", "agent_type": "claude_code", "status": "connected"}]
            if command == "acp_get_session_snapshot":
                return dict(state)
            if command == "acp_prompt":
                attempts += 1
                if attempts == 1:
                    raise RuntimeError("transient disconnect")
                return None
            return None

        watcher = DelegationWakeupWatcher(
            api_post, settle_grace=0.0, max_wakeups_per_parent=1, max_send_retries=3, clock=clock
        )
        watcher.poll_once()
        state["active_delegations"] = []

        # 1st attempt fails -> stays pending, backoff scheduled, budget NOT consumed.
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(attempts, 1)
        self.assertEqual(watcher._wakeup_counts.get("parent-1", 0), 0)

        # Inside 2s backoff window -> does not hammer acp_prompt.
        clock.now = 101.0
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(attempts, 1)

        # Past backoff -> 2nd attempt succeeds, budget consumed once.
        clock.now = 103.0
        self.assertEqual(watcher.poll_once(), [("parent-1", "tu-1")])
        self.assertEqual(attempts, 2)
        self.assertEqual(watcher._wakeup_counts.get("parent-1", 0), 1)

        # Never re-fires afterwards.
        clock.now = 120.0
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(attempts, 2)

    def test_stops_retrying_after_max_send_retries(self) -> None:
        clock = _FakeClock()
        attempts = 0
        state = {
            "status": "connected",
            "active_delegations": [{"parent_tool_use_id": "tu-1", "agent_type": "codex"}],
        }

        def api_post(command: str, args: dict, timeout: float):
            nonlocal attempts
            if command == "acp_list_connections":
                return [{"id": "parent-1", "agent_type": "codex", "status": "connected"}]
            if command == "acp_get_session_snapshot":
                return dict(state)
            if command == "acp_prompt":
                attempts += 1
                raise RuntimeError("persistent error")
            return None

        watcher = DelegationWakeupWatcher(
            api_post, settle_grace=0.0, max_wakeups_per_parent=2, max_send_retries=3, clock=clock
        )
        watcher.poll_once()
        state["active_delegations"] = []

        self.assertEqual(watcher.poll_once(), [])
        clock.now += 5.0
        self.assertEqual(watcher.poll_once(), [])
        clock.now += 10.0
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(attempts, 3)

        # After 3 failed attempts, entry is dropped without counting as a successful wakeup.
        clock.now += 60.0
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(attempts, 3)
        self.assertEqual(watcher._wakeup_counts.get("parent-1", 0), 0)

    def test_skips_when_parent_already_prompting_or_blocked(self) -> None:
        clock = _FakeClock()
        prompts: list[dict] = []
        state = {
            "status": "connected",
            "pending_permission": {"id": "perm-1"},
            "active_delegations": [{"parent_tool_use_id": "tu-1", "agent_type": "codex"}],
        }

        def api_post(command: str, args: dict, timeout: float):
            if command == "acp_list_connections":
                return [{"id": "parent-1", "agent_type": "codex", "status": state["status"]}]
            if command == "acp_get_session_snapshot":
                return dict(state)
            if command == "acp_prompt":
                prompts.append(args)
                return None
            return None

        watcher = DelegationWakeupWatcher(api_post, settle_grace=1.0, clock=clock)
        watcher.poll_once()

        # Delegation finishes while permission is pending -> held, not fired.
        clock.now = 101.0
        state["active_delegations"] = []
        self.assertEqual(watcher.poll_once(), [])
        clock.now = 105.0
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(prompts, [])

        # Parent already transitioned to prompting on its own -> cleared & never double-prompted.
        state["pending_permission"] = None
        state["status"] = "prompting"
        clock.now = 106.0
        self.assertEqual(watcher.poll_once(), [])
        state["status"] = "connected"
        clock.now = 110.0
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(prompts, [])

    def test_respects_max_wakeups_budget_per_parent(self) -> None:
        clock = _FakeClock()
        prompts: list[dict] = []
        active: list[dict] = [{"parent_tool_use_id": "tu-1", "agent_type": "codex"}]

        def api_post(command: str, args: dict, timeout: float):
            if command == "acp_list_connections":
                return [{"id": "parent-1", "agent_type": "codex", "status": "connected"}]
            if command == "acp_get_session_snapshot":
                return {"status": "connected", "active_delegations": list(active)}
            if command == "acp_prompt":
                prompts.append(args)
                return None
            return None

        watcher = DelegationWakeupWatcher(
            api_post, settle_grace=0.0, max_wakeups_per_parent=1, clock=clock
        )
        watcher.poll_once()
        active.clear()
        self.assertEqual(watcher.poll_once(), [("parent-1", "tu-1")])
        self.assertEqual(len(prompts), 1)

        # Second delegation on same parent exceeds budget -> suppressed.
        active.append({"parent_tool_use_id": "tu-2", "agent_type": "codex"})
        watcher.poll_once()
        active.clear()
        self.assertEqual(watcher.poll_once(), [])
        self.assertEqual(len(prompts), 1)


class TestDelegationWakeupLoopbackHttp(unittest.TestCase):
    def test_loopback_http_lifecycle_pending_permission_prompting_retry_and_wakeup(self) -> None:
        clock = _FakeClock(start=200.0)
        token = "loopback-secret-token"
        lock = threading.Lock()
        state = {
            "status": "connected",
            "pending_permission": None,
            "active_delegations": [
                {
                    "parent_tool_use_id": "tu-http-1",
                    "child_connection_id": "child-http-1",
                    "child_conversation_id": 77,
                    "agent_type": "codex",
                }
            ],
            "prompt_calls": 0,
            "prompts": [],
        }

        class _Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: object) -> None:
                return

            def do_POST(self) -> None:
                if self.headers.get("Authorization") != f"Bearer {token}":
                    self.send_response(401)
                    self.end_headers()
                    return
                length = int(self.headers.get("Content-Length") or "0")
                raw = self.rfile.read(length).decode("utf-8") if length else "{}"
                payload = json.loads(raw or "{}")
                cmd = self.path.removeprefix("/api/")
                with lock:
                    if cmd == "acp_list_connections":
                        resp = [{"id": "parent-http", "agent_type": "claude", "status": state["status"]}]
                    elif cmd == "acp_get_session_snapshot":
                        self.send_response(200)
                        self.send_header("Content-Type", "application/json")
                        self.end_headers()
                        body = {
                            "status": state["status"],
                            "pending_permission": state["pending_permission"],
                            "active_delegations": list(state["active_delegations"]),
                        }
                        self.wfile.write(json.dumps(body).encode("utf-8"))
                        return
                    elif cmd == "acp_prompt":
                        state["prompt_calls"] += 1
                        if state["prompt_calls"] == 1:
                            self.send_response(500)
                            self.end_headers()
                            self.wfile.write(b'{"error":"transient"}')
                            return
                        state["prompts"].append(payload)
                        resp = {"ok": True}
                    else:
                        self.send_response(404)
                        self.end_headers()
                        return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(resp).encode("utf-8"))

        server = ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()

        def api_post(command: str, args: dict, timeout: float):
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}/api/{command}",
                data=json.dumps(args or {}).encode("utf-8"),
                method="POST",
                headers={
                    "Authorization": f"Bearer {token}",
                    "Content-Type": "application/json",
                    "X-Requested-With": "XMLHttpRequest",
                },
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                text = resp.read().decode("utf-8")
                return json.loads(text) if text else None

        try:
            watcher = DelegationWakeupWatcher(
                api_post,
                poll_interval=0.1,
                settle_grace=3.0,
                max_send_retries=3,
                clock=clock,
            )
            # 1. Track active delegation #1 over real HTTP; parent resumes prompting on its own -> skipped cleanly.
            self.assertEqual(watcher.poll_once(), [])
            with lock:
                state["active_delegations"].clear()
            self.assertEqual(watcher.poll_once(), [])  # queued as pending
            with lock:
                state["status"] = "prompting"
            self.assertEqual(watcher.poll_once(), [])  # self-resumed -> never double-prompt
            with lock:
                state["status"] = "connected"
            clock.now += 5.0
            self.assertEqual(watcher.poll_once(), [])
            with lock:
                self.assertEqual(state["prompts"], [])

            # 2. Track active delegation #2 -> ends while pending_permission blocks -> unblocks -> HTTP 500 retry -> wakeup succeeds!
            with lock:
                state["active_delegations"].append(
                    {
                        "parent_tool_use_id": "tu-http-2",
                        "child_connection_id": "child-http-2",
                        "child_conversation_id": 78,
                        "agent_type": "codex",
                    }
                )
            self.assertEqual(watcher.poll_once(), [])

            with lock:
                state["active_delegations"].clear()
                state["pending_permission"] = {"request_id": "perm-1"}
            self.assertEqual(watcher.poll_once(), [])  # queued at clock.now
            clock.now += 5.0
            self.assertEqual(watcher.poll_once(), [])  # held by pending_permission
            with lock:
                self.assertEqual(state["prompt_calls"], 0)

            # Unblock permission -> settle_grace already elapsed -> first acp_prompt returns HTTP 500 -> backoff queued.
            with lock:
                state["pending_permission"] = None
            self.assertEqual(watcher.poll_once(), [])
            with lock:
                self.assertEqual(state["prompt_calls"], 1)
                self.assertEqual(state["prompts"], [])

            # Before retry backoff elapses (+2s), not sent yet; after +2.5s -> succeeds!
            clock.now += 1.0
            self.assertEqual(watcher.poll_once(), [])
            clock.now += 1.5
            woken = watcher.poll_once()
            self.assertEqual(woken, [("parent-http", "tu-http-2")])
            with lock:
                self.assertEqual(state["prompt_calls"], 2)
                self.assertEqual(len(state["prompts"]), 1)
                prompt_text = state["prompts"][0]["blocks"][0]["text"]
                self.assertIn("后台协同通知", prompt_text)
                self.assertIn("codex", prompt_text)
                self.assertIn("#78", prompt_text)
                self.assertEqual(state["prompts"][0]["connectionId"], "parent-http")

            # 3. Subsequent idle poll does not duplicate wakeup.
            clock.now += 5.0
            self.assertEqual(watcher.poll_once(), [])
            with lock:
                self.assertEqual(len(state["prompts"]), 1)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
