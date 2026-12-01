"""Unit tests for read-only, secret-redacted extensions inventory."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tether.node.extensions_inventory import extensions_overview


class TestExtensionsInventory(unittest.TestCase):
    def test_reads_mcp_and_skills_without_leaking_secrets(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".codex" / "skills" / "my-codex-skill").mkdir(parents=True)
            (home / ".codex" / "skills" / "my-codex-skill" / "SKILL.md").write_text("# skill\n", encoding="utf-8")
            (home / ".codex" / "config.toml").write_text(
                '[mcp_servers.github]\nurl = "https://example.test/mcp?token=sk-secret-url"\n'
                '[mcp_servers.github.headers]\nAuthorization = "Bearer super-secret-bearer"\n',
                encoding="utf-8",
            )

            (home / ".dsh" / "skills").mkdir(parents=True)
            (home / ".dsh" / "skills" / "dsh-note.md").write_text("# note\n", encoding="utf-8")
            (home / ".dsh" / "mcp.json").write_text(
                json.dumps({
                    "mcpServers": {
                        "tether": {
                            "command": "node",
                            "args": ["server.js"],
                            "env": {"DEEPSEEK_API_KEY": "sk-secret-key-123"},
                        }
                    }
                }),
                encoding="utf-8",
            )

            (home / ".claude.json").write_text(
                json.dumps({
                    "mcpServers": {
                        "playwright": {
                            "type": "stdio",
                            "command": "npx",
                            "env": {"API_TOKEN": "tok-secret-999"},
                        }
                    }
                }),
                encoding="utf-8",
            )
            (home / ".qoder").mkdir(parents=True)
            (home / ".qoder" / "mcp.json").write_text("{malformed-json", encoding="utf-8")
            (home / ".agents" / "skills" / "shared-skill").mkdir(parents=True)
            (home / ".agents" / "skills" / "shared-skill" / "SKILL.md").write_text("# shared\n", encoding="utf-8")

            overview = extensions_overview(home=home)
            serialized = json.dumps(overview, ensure_ascii=False)

            self.assertTrue(overview["readonly"])
            for secret in ("sk-secret-url", "super-secret-bearer", "sk-secret-key-123", "tok-secret-999"):
                self.assertNotIn(secret, serialized)

            by_id = {src["id"]: src for src in overview["sources"]}
            self.assertEqual(by_id["codex"]["mcp_servers"], [{"name": "github", "transport": "http"}])
            self.assertIn("my-codex-skill", by_id["codex"]["skills"])
            self.assertIn("shared-skill", by_id["codex"]["skills"])
            self.assertEqual(by_id["dsh"]["mcp_servers"], [{"name": "tether", "transport": "stdio"}])
            self.assertIn("dsh-note", by_id["dsh"]["skills"])
            self.assertEqual(by_id["claude_code"]["mcp_servers"], [{"name": "playwright", "transport": "stdio"}])
            self.assertEqual(by_id["qoder"]["mcp_servers"], [])

            self.assertTrue(by_id["qoder"]["mcp_scan_error"])
            for agent_id in ("codex", "dsh", "claude_code", "antigravity"):
                self.assertFalse(by_id[agent_id]["mcp_scan_error"])
                self.assertFalse(by_id[agent_id]["skills_scan_error"])

    def test_scans_gemini_settings_plugins_and_qoder_cn_configs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".gemini").mkdir(parents=True)
            (home / ".gemini" / "settings.json").write_text(
                json.dumps({
                    "mcpServers": {
                        "github": {"httpUrl": "https://api.example.test/mcp", "headers": {"Authorization": "Bearer secret-ag"}}
                    }
                }),
                encoding="utf-8",
            )
            (home / ".gemini" / "config" / "plugins" / "owner-preferences").mkdir(parents=True)
            (home / ".gemini" / "config" / "plugins" / "owner-preferences" / "mcp_config.json").write_text(
                json.dumps({"mcpServers": {"codex-github": {"type": "http", "url": "https://example.test"}}}),
                encoding="utf-8",
            )
            (home / ".qoder-cn" / "skills" / "qoder-only-skill").mkdir(parents=True)
            (home / ".qoder-cn" / "skills" / "qoder-only-skill" / "SKILL.md").write_text("# q\n", encoding="utf-8")
            (home / ".qoder-cn" / "settings.json").write_text(
                json.dumps({
                    "mcpServers": {
                        "Context7": {"type": "http", "url": "https://ctx.example.test"},
                        "GitHub": {"type": "http", "headers": {"X-Token": "tok-qoder-secret"}},
                    }
                }),
                encoding="utf-8",
            )
            (home / ".codex" / "skills" / ".system" / "openai-docs").mkdir(parents=True)
            (home / ".codex" / "skills" / ".system" / "openai-docs" / "SKILL.md").write_text("# sys\n", encoding="utf-8")

            overview = extensions_overview(home=home)
            serialized = json.dumps(overview, ensure_ascii=False)
            self.assertNotIn("secret-ag", serialized)
            self.assertNotIn("tok-qoder-secret", serialized)

            by_id = {src["id"]: src for src in overview["sources"]}
            self.assertEqual(
                by_id["antigravity"]["mcp_servers"],
                [{"name": "codex-github", "transport": "http"}, {"name": "github", "transport": "http"}],
            )
            self.assertEqual(
                by_id["qoder"]["mcp_servers"],
                [{"name": "Context7", "transport": "http"}, {"name": "GitHub", "transport": "http"}],
            )
            self.assertIn("qoder-only-skill", by_id["qoder"]["skills"])
            self.assertIn("openai-docs", by_id["codex"]["skills"])
            for src in overview["sources"]:
                self.assertFalse(src["mcp_scan_error"])
                self.assertFalse(src["skills_scan_error"])

    def test_missing_configs_return_empty_gracefully(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            overview = extensions_overview(home=Path(tmp))
            self.assertTrue(overview["readonly"])
            self.assertEqual(len(overview["sources"]), 5)
            for src in overview["sources"]:
                self.assertTrue(src["readonly"])
                self.assertEqual(src["mcp_count"], 0)
                self.assertEqual(src["skills_count"], 0)

    def test_invalid_config_sets_scan_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".codex").mkdir(parents=True)
            (home / ".codex" / "config.toml").write_text("this is not = = valid toml", encoding="utf-8")
            (home / ".qoder").mkdir(parents=True)
            (home / ".qoder" / "mcp.json").write_text("{bad-json", encoding="utf-8")

            overview = extensions_overview(home=home)
            serialized = json.dumps(overview, ensure_ascii=False)
            by_id = {src["id"]: src for src in overview["sources"]}

            self.assertTrue(by_id["codex"]["mcp_scan_error"])
            self.assertTrue(by_id["qoder"]["mcp_scan_error"])
            self.assertEqual(by_id["codex"]["mcp_count"], 0)
            self.assertEqual(by_id["qoder"]["mcp_count"], 0)
            self.assertTrue(by_id["codex"]["config_present"])
            self.assertTrue(by_id["qoder"]["config_present"])
            self.assertNotIn("this is not", serialized)
            self.assertNotIn("bad-json", serialized)

    def test_read_failure_keeps_other_configs_and_flags_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".qoder").mkdir(parents=True)
            (home / ".qoder" / "mcp.json").write_text(
                json.dumps({"mcpServers": {"alpha": {"command": "node"}}}), encoding="utf-8"
            )
            bad = home / ".qoder" / "settings.json"
            bad.write_text(json.dumps({"mcpServers": {"beta": {"command": "node"}}}), encoding="utf-8")
            (home / ".claude.json").write_text(
                json.dumps({"mcpServers": {"gamma": {"command": "node"}}}), encoding="utf-8"
            )
            original_read_text = Path.read_text

            def fake_read_text(self, *args, **kwargs):
                if self == bad:
                    raise PermissionError("denied")
                return original_read_text(self, *args, **kwargs)

            with mock.patch.object(Path, "read_text", fake_read_text):
                overview = extensions_overview(home=home)

            serialized = json.dumps(overview, ensure_ascii=False)
            by_id = {src["id"]: src for src in overview["sources"]}
            self.assertTrue(by_id["qoder"]["mcp_scan_error"])
            self.assertEqual([s["name"] for s in by_id["qoder"]["mcp_servers"]], ["alpha"])
            self.assertFalse(by_id["claude_code"]["mcp_scan_error"])
            self.assertEqual([s["name"] for s in by_id["claude_code"]["mcp_servers"]], ["gamma"])
            self.assertNotIn("denied", serialized)

    def test_skills_enumeration_failure_keeps_successful_sources(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            dsh_skills = home / ".dsh" / "skills"
            (dsh_skills / "dsh-skill").mkdir(parents=True)
            (dsh_skills / "dsh-skill" / "SKILL.md").write_text("# s\n", encoding="utf-8")
            (home / ".codex" / "skills" / "codex-skill").mkdir(parents=True)
            (home / ".codex" / "skills" / "codex-skill" / "SKILL.md").write_text("# c\n", encoding="utf-8")
            original_iterdir = Path.iterdir

            def fake_iterdir(self):
                if self == dsh_skills:
                    raise PermissionError("no listing")
                return original_iterdir(self)

            with mock.patch.object(Path, "iterdir", fake_iterdir):
                overview = extensions_overview(home=home)

            by_id = {src["id"]: src for src in overview["sources"]}
            self.assertTrue(by_id["dsh"]["skills_scan_error"])
            self.assertEqual(by_id["dsh"]["skills_count"], 0)
            self.assertFalse(by_id["dsh"]["mcp_scan_error"])
            self.assertFalse(by_id["codex"]["skills_scan_error"])
            self.assertIn("codex-skill", by_id["codex"]["skills"])

    def test_plugin_enumeration_failure_marks_antigravity_mcp_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            plugins = home / ".gemini" / "config" / "plugins"
            (plugins / "plugin-a").mkdir(parents=True)
            (home / ".gemini" / "settings.json").write_text(
                json.dumps({"mcpServers": {"gh": {"command": "node"}}}), encoding="utf-8"
            )
            original_iterdir = Path.iterdir

            def fake_iterdir(self):
                if self == plugins:
                    raise PermissionError("no listing")
                return original_iterdir(self)

            with mock.patch.object(Path, "iterdir", fake_iterdir):
                overview = extensions_overview(home=home)

            ag = {src["id"]: src for src in overview["sources"]}["antigravity"]
            self.assertTrue(ag["mcp_scan_error"])
            self.assertEqual([s["name"] for s in ag["mcp_servers"]], ["gh"])

    def test_codex_enabled_plugin_mcps_are_aggregated_and_deduplicated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            source = home / "marketplace-src"
            (source / "plugins" / "alpha").mkdir(parents=True)
            (source / "plugins" / "alpha" / "mcp.json").write_text(
                json.dumps({"mcpServers": {
                    "shared": {"command": "node", "env": {"TOKEN": "secret-plugin-value"}},
                    "alpha-only": {"type": "http", "url": "https://alpha.test"},
                }}),
                encoding="utf-8",
            )
            beta = home / ".codex" / "plugins" / "cache" / "mkt" / "beta" / "1.0.0"
            beta.mkdir(parents=True)
            (beta / ".mcp.json").write_text(
                json.dumps({"mcpServers": {
                    "shared": {"type": "stdio", "command": "different"},
                    "beta-only": {"command": "node"},
                }}),
                encoding="utf-8",
            )
            gamma = home / ".codex" / "plugins" / "cache" / "mkt" / "gamma" / "1.0.0"
            gamma.mkdir(parents=True)
            (gamma / ".mcp.json").write_text(
                json.dumps({"mcpServers": {"gamma-only": {"command": "node"}}}), encoding="utf-8"
            )
            (home / ".codex").mkdir(parents=True, exist_ok=True)
            source_line = str(source).replace("\\", "/")
            (home / ".codex" / "config.toml").write_text(
                f'[marketplaces.mkt]\nsource = "{source_line}"\n'
                '[plugins."alpha@mkt"]\nenabled = true\n'
                '[plugins."beta@mkt"]\nenabled = true\n'
                '[plugins."gamma@mkt"]\nenabled = false\n'
                '[mcp_servers.base]\ncommand = "node"\n',
                encoding="utf-8",
            )

            overview = extensions_overview(home=home)
            serialized = json.dumps(overview, ensure_ascii=False)
            codex = {src["id"]: src for src in overview["sources"]}["codex"]

            self.assertEqual(
                [s["name"] for s in codex["mcp_servers"]],
                ["alpha-only", "base", "beta-only", "shared"],
            )
            self.assertNotIn("gamma-only", [s["name"] for s in codex["mcp_servers"]])
            self.assertFalse(codex["mcp_scan_error"])
            self.assertNotIn("secret-plugin-value", serialized)

    def test_qoder_and_claude_plugin_cache_mcps_are_scanned_and_deduplicated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            qcn = home / ".qoder-cn" / "plugins" / "cache" / "mkt" / "ctx" / "1.0.0"
            qcn.mkdir(parents=True)
            (qcn / "mcp.json").write_text(
                json.dumps({"mcpServers": {
                    "context7": {"type": "http", "url": "https://ctx.test"},
                    "dup": {"command": "node"},
                }}),
                encoding="utf-8",
            )
            qo = home / ".qoder" / "plugins" / "cache" / "mkt" / "ctx" / "2.0.0"
            qo.mkdir(parents=True)
            (qo / ".mcp.json").write_text(
                json.dumps({"mcpServers": {
                    "dup": {"type": "http", "url": "https://dup.test"},
                    "qonly": {"command": "node"},
                }}),
                encoding="utf-8",
            )
            cl = home / ".claude" / "plugins" / "cache" / "mkt" / "px" / "0.1.0"
            cl.mkdir(parents=True)
            (cl / "mcp_config.json").write_text(
                json.dumps({"mcpServers": {"clonly": {"command": "node"}}}), encoding="utf-8"
            )

            overview = extensions_overview(home=home)
            by_id = {src["id"]: src for src in overview["sources"]}

            self.assertEqual(
                [s["name"] for s in by_id["qoder"]["mcp_servers"]],
                ["context7", "dup", "qonly"],
            )
            self.assertEqual(
                [s["name"] for s in by_id["claude_code"]["mcp_servers"]],
                ["clonly"],
            )
            self.assertFalse(by_id["qoder"]["mcp_scan_error"])
            self.assertFalse(by_id["claude_code"]["mcp_scan_error"])


if __name__ == "__main__":
    unittest.main()