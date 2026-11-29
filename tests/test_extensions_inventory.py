"""Unit tests for read-only, secret-redacted extensions inventory."""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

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

    def test_missing_configs_return_empty_gracefully(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            overview = extensions_overview(home=Path(tmp))
            self.assertTrue(overview["readonly"])
            self.assertEqual(len(overview["sources"]), 5)
            for src in overview["sources"]:
                self.assertTrue(src["readonly"])
                self.assertEqual(src["mcp_count"], 0)
                self.assertEqual(src["skills_count"], 0)


if __name__ == "__main__":
    unittest.main()
