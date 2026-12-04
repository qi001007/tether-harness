from desktop.packaging.prepare_runtime import copy_node_dependencies


def test_windows_dependency_copy_omits_build_metadata_and_keeps_runtime_files(tmp_path):
    source = tmp_path / "npm" / "node_modules"
    runtime = {
        "@deepseek-ai/dsh/lib/types/index.d.ts",
        "@deepseek-ai/dsh/lib/bin.js",
        "@deepseek-ai/libreoffice-kit-win32-x64/bin/libreoffice-kit.exe",
        "@anthropic-ai/sdk/index.mjs",
        "openai/LICENSE",
        "openai/package.json",
        "openai/index.js",
        "other-dependency/src/runtime.ts",
        "other-dependency/test/runtime.js",
        "@mixmark-io/domino/lib/index.js",
        "@mixmark-io/domino/test/w3c/LICENSE",
        "@mixmark-io/domino/test/w3c/README.md",
        "@agentclientprotocol/sdk/dist/acp.js",
        "zod/src/v4/classic/index.ts",
        "express-handlebars/dist/index.js",
        "node-pty/build/Release/conpty.dll",
    }
    build_metadata = {
        "@anthropic-ai/sdk/src/index.ts",
        "openai/src/index.ts",
        "openai/index.d.ts",
        "openai/index.d.mts",
        "other-dependency/index.d.cts",
        "openai/index.js.map",
        "@mixmark-io/domino/test/w3c/level1/core/element.xml",
        "@agentclientprotocol/sdk/dist/acp.test.js",
        "zod/src/v4/classic/tests/object.test.ts",
        "fast-uri/test/fixtures/valid.json",
        "express-handlebars/spec/fixtures/layout.handlebars",
        "body-parser/node_modules/qs/test/parse.js",
    }
    for name in runtime | build_metadata:
        item = source / name
        item.parent.mkdir(parents=True, exist_ok=True)
        item.write_text(name, encoding="utf-8")

    for platform in ("win32", "linux"):
        destination = tmp_path / platform
        copy_node_dependencies(source, destination, source, omit_windows_metadata=platform == "win32")
        packaged = {file.relative_to(destination).as_posix() for file in destination.rglob("*") if file.is_file()}
        assert packaged == (runtime if platform == "win32" else runtime | build_metadata)
