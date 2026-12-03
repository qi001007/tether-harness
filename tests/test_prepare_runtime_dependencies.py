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
        "node-pty/build/Release/conpty.dll",
    }
    build_metadata = {
        "@anthropic-ai/sdk/src/index.ts",
        "openai/src/index.ts",
        "openai/index.d.ts",
        "openai/index.d.mts",
        "other-dependency/index.d.cts",
        "openai/index.js.map",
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
