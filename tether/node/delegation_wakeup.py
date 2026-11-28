"""Thin background wakeup watcher for Codeg sub-agent delegation completions."""

from __future__ import annotations

import threading
import time
from typing import Any, Callable


class DelegationWakeupWatcher:
    """Poll Codeg's existing ACP connections and nudge idle parents after delegation ends.

    Keeps coordination strictly inside Codeg's native broker / `acp_prompt` path:
    no custom multi-agent protocol, bounded retries, per-(parent, tool_use_id) dedup,
    and automatic opt-out when a parent is already prompting or waiting for input.
    """

    def __init__(
        self,
        api_post: Callable[[str, dict[str, Any], float], Any],
        is_active: Callable[[], bool] | None = None,
        *,
        poll_interval: float = 2.0,
        settle_grace: float = 3.0,
        max_wakeups_per_parent: int = 8,
        max_send_retries: int = 3,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._api_post = api_post
        self._is_active = is_active or (lambda: True)
        self.poll_interval = max(0.2, float(poll_interval))
        self.settle_grace = max(0.0, float(settle_grace))
        self.max_wakeups_per_parent = max(1, int(max_wakeups_per_parent))
        self.max_send_retries = max(1, int(max_send_retries))
        self._clock = clock

        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

        # parent_conn_id -> { parent_tool_use_id: delegation_meta }
        self._tracked: dict[str, dict[str, dict[str, Any]]] = {}
        # (parent_conn_id, parent_tool_use_id) -> {"completed_at": float, "meta": dict}
        self._pending: dict[tuple[str, str], dict[str, Any]] = {}
        self._fired: set[tuple[str, str]] = set()
        self._wakeup_counts: dict[str, int] = {}

    def start(self) -> None:
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            thread = threading.Thread(
                target=self._run_loop,
                name="tether-delegation-wakeup",
                daemon=True,
            )
            self._thread = thread
            thread.start()

    def stop(self, timeout: float = 2.0) -> None:
        self._stop_event.set()
        with self._lock:
            thread = self._thread
            self._thread = None
        if thread is not None and thread.is_alive():
            thread.join(timeout=timeout)

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                if self._is_active():
                    self.poll_once()
            except Exception:
                pass
            self._stop_event.wait(self.poll_interval)

    @staticmethod
    def _has_blocking_interaction(snapshot: dict[str, Any]) -> bool:
        for field in (
            "pending_permission",
            "pending_question",
            "pending_plan_approval",
            "pending_user_message",
        ):
            if snapshot.get(field) is not None:
                return True
        return False

    @staticmethod
    def _format_wakeup_prompt(meta: dict[str, Any]) -> str:
        agent_type = str(meta.get("agent_type") or "subagent")
        child_conv_id = meta.get("child_conversation_id")
        task_id = str(meta.get("task_id") or "").strip()
        parts = [f"子代理 `{agent_type}`"]
        if task_id:
            parts.append(f"（task_id: `{task_id}`）")
        elif child_conv_id is not None:
            parts.append(f"（会话 #{child_conv_id}）")
        target = "".join(parts)
        return (
            f"[后台协同通知] {target} 已完成执行并交还控制权。"
            f"请调用 `get_delegation_status`（传入 task_id: `{task_id}`）读取完整输出并继续推进当前任务；"
            "如需针对结果继续讨论或追加下一轮分工，请携带上下文发起新的 `delegate_to_agent`。"
        ) if task_id else (
            f"[后台协同通知] {target} 已完成执行并交还控制权。"
            "请检查已回传结果并继续推进当前任务；如需下一轮分工或讨论，请携带上下文发起新的 `delegate_to_agent`。"
        )

    def poll_once(self) -> list[tuple[str, str]]:
        """Execute one deterministic poll cycle. Returns woken `(parent_conn_id, tool_use_id)` keys."""
        if not self._is_active():
            return []
        try:
            connections = self._api_post("acp_list_connections", {}, 3.0)
        except Exception:
            return []
        if not isinstance(connections, list):
            return []

        live_by_id: dict[str, dict[str, Any]] = {}
        for conn in connections:
            if not isinstance(conn, dict):
                continue
            cid = conn.get("id")
            if isinstance(cid, str) and cid:
                live_by_id[cid] = conn

        now = self._clock()
        woken: list[tuple[str, str]] = []
        prompts_to_send: list[tuple[tuple[str, str], str, str]] = []

        # Prune vanished parent connections first.
        for dead_id in set(self._tracked) - set(live_by_id):
            self._tracked.pop(dead_id, None)
            self._wakeup_counts.pop(dead_id, None)
        for key in list(self._pending):
            if key[0] not in live_by_id:
                self._pending.pop(key, None)

        snapshots: dict[str, dict[str, Any]] = {}
        for cid, conn in live_by_id.items():
            if conn.get("status") not in {"connected", "prompting"}:
                continue
            try:
                snap = self._api_post("acp_get_session_snapshot", {"connectionId": cid}, 3.0)
            except Exception:
                continue
            if not isinstance(snap, dict):
                continue
            snapshots[cid] = snap

            active_raw = snap.get("active_delegations", [])
            if not isinstance(active_raw, list):
                continue
            current_map: dict[str, dict[str, Any]] = {}
            for item in active_raw:
                if not isinstance(item, dict):
                    continue
                tuid = item.get("parent_tool_use_id")
                if isinstance(tuid, str) and tuid:
                    current_map[tuid] = dict(item)

            prev_map = self._tracked.get(cid, {})
            for ended_tuid, ended_meta in prev_map.items():
                if ended_tuid in current_map:
                    continue
                key = (cid, ended_tuid)
                if key not in self._fired and key not in self._pending:
                    self._pending[key] = {"completed_at": now, "meta": ended_meta}
            self._tracked[cid] = current_map

        for key in list(self._pending):
            parent_conn_id, _ = key
            snap = snapshots.get(parent_conn_id)
            if snap is None:
                continue
            if snap.get("status") == "prompting":
                # Parent resumed on its own; never double-prompt.
                self._fired.add(key)
                self._pending.pop(key, None)
                continue
            if self._has_blocking_interaction(snap):
                continue
            if self._wakeup_counts.get(parent_conn_id, 0) >= self.max_wakeups_per_parent:
                self._pending.pop(key, None)
                continue
            entry = self._pending[key]
            if now - float(entry["completed_at"]) < self.settle_grace:
                continue
            next_retry_at = float(entry.get("next_retry_at") or 0.0)
            if now < next_retry_at:
                continue

            prompts_to_send.append((key, parent_conn_id, entry, self._format_wakeup_prompt(entry["meta"])))

        for key, parent_conn_id, entry, wakeup_text in prompts_to_send:
            try:
                self._api_post(
                    "acp_prompt",
                    {
                        "connectionId": parent_conn_id,
                        "blocks": [{"type": "text", "text": wakeup_text}],
                        "folderId": None,
                        "conversationId": None,
                        "clientMessageId": None,
                    },
                    10.0,
                )
                self._fired.add(key)
                self._wakeup_counts[parent_conn_id] = self._wakeup_counts.get(parent_conn_id, 0) + 1
                self._pending.pop(key, None)
                woken.append(key)
            except Exception:
                attempts = int(entry.get("attempts") or 0) + 1
                entry["attempts"] = attempts
                if attempts >= self.max_send_retries:
                    self._fired.add(key)
                    self._pending.pop(key, None)
                else:
                    entry["next_retry_at"] = now + min(30.0, float(2 ** attempts))

        return woken
