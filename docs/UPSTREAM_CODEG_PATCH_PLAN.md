# Upstream Codeg Rust Patch Plan (Stage C2)

> Scope: Minimal upstream Rust changes needed in `codeg` (`src-tauri` / `codeg-server`) to eliminate local HTTP env/MCP workarounds on Tether Node without breaking upstream behavior.
> Status: Design & patch specification (no direct upstream Rust build performed inside this Node compat worktree).

## 1. Per-PTY Isolated Environment (`terminal_spawn`)

### Problem
Tether's multi-agent orchestration spawns multiple local terminals cleanly within the same `codeg-server` process, but upstream `terminal_spawn` inherits the parent process environment without per-session env injection (`TETHER_NODE_URL`, `TETHER_TERMINAL_ROLE`, `HOME` overrides for isolated profiles, etc.).

### Proposed Rust Change
- **Struct / Command Signature**: Extend `TerminalSpawnInput` (Tauri command `terminal_spawn` + HTTP route `/api/terminal_spawn`) with optional:
  ```rust
  #[serde(default)]
  pub env: Option<BTreeMap<String, String>>,
  ```
- **Security Allowlist / Redaction Guard**:
  - Reject or strip dangerous loader keys unless explicitly allowed by host policy (`LD_PRELOAD`, `DYLD_INSERT_LIBRARIES`).
  - Pass `cmd.env(k, v)` onto `portable_pty::CommandBuilder` *only* for the spawned child PTY without mutating `std::env::set_var` on `codeg-server`.
  - Redact `env` values before writing terminal metadata or trace logs.
- **Tether Compatibility**: When upstream `terminal_spawn` ignores unknown fields on older builds, Tether falls back to shell-level `export` / PowerShell `$env:` preamble; once upstream merges this patch, Tether detects capability `terminal_spawn_env: true` and passes clean `env` directly.

## 2. Native `terminal` Delegation Target in `codeg-mcp`

### Problem
Today `codeg-mcp` supports ACP agent sessions as delegation targets, while local `terminal` tabs managed by `terminal_spawn` rely on external PTY polling rather than first-class `codeg-mcp` delegation tools.

### Proposed Rust Change
- **Target Schema**: Add `TargetKind::Terminal { terminal_id: String }` alongside `TargetKind::Acp { connection_id: String }` in `codeg-mcp` delegation registry.
- **MCP Tool Surface**:
  - `delegate_list_targets`: include live PTY terminals (`terminal_id`, `cwd`, `title`, `alive`).
  - `delegate_send_terminal(terminal_id, text, submit_enter)`: write UTF-8 bytes + optional `\r` via the existing `terminal_write` channel with ring-buffer cursor tracking (`seq_before`).
  - `delegate_read_terminal(terminal_id, since_seq, max_bytes)`: read settled PTY output delta since `since_seq` using an idle settle window (`settle_grace_ms`, default `3000ms`), mirroring `DelegationWakeupWatcher` stability rules.
- **Parent Wakeup Hook**: Emit a structured wakeup payload `[subagent_done target="terminal:<id>" ...]` when idle settle completes without racing interactive user typing.
