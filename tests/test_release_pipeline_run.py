"""发布编排器的安全性回归。

`run` 把 bump→build→test→gate→publish→pin 串成一条命令，所以它的风险不在
「能不能跑完」，而在「未经批准时会不会偷偷把包推给全网」。这里全部走桩：
不发真请求、不碰 Hub、不发布，只验证闸门与状态文件。
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("release_pipeline_under_test",
                                              ROOT / "scripts" / "release_pipeline.py")
pipeline = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(pipeline)

STAGE_BUILD = pipeline.stage_build
COMMIT = "a" * 40
TAG = "v0.5.16-preview.1"
RELEASE = {"id": 7, "tag_name": TAG, "draft": True, "target_commitish": COMMIT,
           "html_url": f"https://github.com/o/r/releases/tag/{TAG}",
           "assets": [{"name": name, "state": "uploaded", "size": 10}
                      for name in pipeline.required_assets("0.5.16", "preview")]}


@pytest.fixture
def calls(monkeypatch, tmp_path):
    """Stub every side effect and record what the chain actually asked for."""
    log: list[tuple] = []

    monkeypatch.setattr(pipeline, "ROOT", tmp_path)
    monkeypatch.setattr(pipeline, "_repo", lambda: "o/r")
    monkeypatch.setattr(pipeline.subprocess, "run", lambda *a, **k: SimpleNamespace(stdout=COMMIT))
    monkeypatch.setattr(pipeline, "bump", lambda root, version, write: 0)
    monkeypatch.setattr(pipeline, "stage_build",
                        lambda version, channel, ref, sign, poll, timeout, approve=True, **kwargs:
                        log.append(("build", "ran" if approve else "refused")) or (0 if approve else 2))
    monkeypatch.setattr(pipeline, "stage_test",
                        lambda *a, **k: log.append(("test",)) or 0)
    monkeypatch.setattr(pipeline, "stage_gate",
                        lambda *a, **k: log.append(("gate",)) or 0)
    published = False

    def fake_github(method, path, body=None):
        nonlocal published
        log.append(("github", method, path))
        if method == "GET" and path == "/repos/o/r/releases?per_page=100":
            return 200, [{"id": 6, "tag_name": "v0.5.16"}, dict(RELEASE, draft=not published)]
        if method == "PATCH" and path == "/repos/o/r/releases/7":
            assert body == {"draft": False, "tag_name": TAG, "target_commitish": COMMIT, "make_latest": "false"}
            published = True
            return 200, RELEASE | body
        pytest.fail(f"unexpected GitHub request {method} {path}")

    def fake_hub(method, path, body=None):
        log.append(("hub", method, path, body))
        return 200, {"pinned": "0.5.16"}

    monkeypatch.setattr(pipeline, "_github", fake_github)
    monkeypatch.setattr(pipeline, "_hub", fake_hub)
    monkeypatch.setattr(pipeline, "check_public_feed",
                        lambda version, channel: log.append(("public", version, channel)))
    return log


def _run(calls, **kwargs) -> int:
    options = {"version": "0.5.16", "channel": "preview", "until": "gate",
               "approve": set(), "ref": "main", "sign": False, "write": False}
    options.update(kwargs)
    return pipeline.run_chain(**options)


def test_rebuild_retargets_only_the_uploaded_draft_and_checks_the_result(monkeypatch) -> None:
    path = "/repos/o/r/releases/7"
    draft = dict(RELEASE, target_commitish="b" * 40)
    requests = []

    def request(method, url, body=None):
        requests.append((method, url))
        if url == f"/repos/o/r/git/ref/tags/{TAG}":
            return 404, {}
        assert url == path
        if method == "PATCH":
            assert body == {"draft": True, "tag_name": TAG, "target_commitish": COMMIT}
            draft.update(body)
        return 200, draft

    monkeypatch.setattr(pipeline, "_github", request)
    pipeline.confirm_draft_target("o/r", 7, TAG, COMMIT)
    assert requests[-2:] == [("PATCH", path), ("GET", path)]
    requests.clear()
    pipeline.confirm_draft_target("o/r", 7, TAG, COMMIT)
    assert requests == [("GET", path)]


def test_rebuild_syncs_stale_draft_body_even_when_target_is_correct(monkeypatch):
    draft = dict(RELEASE, body="old")
    writes = []

    def request(method, url, body=None):
        if "/git/ref/tags/" in url:
            return 404, {}
        if method == "PATCH":
            writes.append(body)
            draft.update(body)
            draft["body"] = body["body"].replace("\n", "\r\n")
        return 200, draft

    monkeypatch.setattr(pipeline, "_github", request)
    for _ in range(2):
        pipeline.confirm_draft_target("o/r", 7, TAG, COMMIT, notes="new\nnotes")
    assert writes == [{"draft": True, "tag_name": TAG, "target_commitish": COMMIT, "body": "new\nnotes"}]


@pytest.mark.parametrize("override", [{"draft": False}, {"tag_name": "v2.0.0"}, {}])
def test_rebuild_refuses_public_release_wrong_draft_or_existing_tag(monkeypatch, override) -> None:
    def request(method, url, body=None):
        assert method == "GET"
        return 200, dict(RELEASE, target_commitish="b" * 40) | override

    monkeypatch.setattr(pipeline, "_github", request)
    with pytest.raises(RuntimeError):
        pipeline.confirm_draft_target("o/r", 7, TAG, COMMIT)


def test_inconsistent_publication_response_never_switches_the_feed(calls, monkeypatch) -> None:
    def request(method, url, body=None):
        return (200, [RELEASE]) if method == "GET" else (200, dict(RELEASE, draft=False, tag_name="untagged"))

    monkeypatch.setattr(pipeline, "_github", request)
    assert _run(calls, until="pin", approve={"build", "publish", "pin"}) == 1
    assert not [entry for entry in calls if entry[0] == "hub"]


def test_a_bare_run_is_a_local_report_and_dispatches_no_ci(calls) -> None:
    assert _run(calls) == 2
    assert [entry[0] for entry in calls] == ["build", "test", "gate"]
    assert calls[0] == ("build", "refused")
    assert not [entry for entry in calls if entry[0] in ("github", "hub")]


def test_approved_build_runs_and_the_chain_still_stops_before_publish(calls) -> None:
    assert _run(calls, approve={"build"}) == 0
    assert calls[0] == ("build", "ran")
    assert not [entry for entry in calls if entry[0] in ("github", "hub")]


def test_publish_and_pin_are_refused_without_approval(calls) -> None:
    assert _run(calls, until="pin", approve={"build"}) == 2
    assert not [entry for entry in calls if entry[0] == "github"]
    assert not [entry for entry in calls if entry[0] == "hub"]
    state = json.loads((Path(pipeline.ROOT) / ".scratch/release-run/0.5.16/state.json")
                       .read_text(encoding="utf-8"))
    assert state["stages"]["publish"]["status"] == "refused"
    assert state["stages"]["pin"]["status"] == "refused"


def test_approved_chain_publishes_then_pins(calls) -> None:
    assert _run(calls, until="pin", approve={"build", "publish", "pin"}) == 0
    assert ("github", "PATCH", "/repos/o/r/releases/7") in calls
    assert ("hub", "POST", "/api/releases/pin", {"version": "0.5.16"}) in calls
    assert calls[-1] == ("public", "0.5.16", "preview")
    state = json.loads((Path(pipeline.ROOT) / ".scratch/release-run/0.5.16/state.json")
                       .read_text(encoding="utf-8"))
    assert state["stages"]["pin"]["status"] == "success"
    assert state["anomaly"] is False


def test_a_failing_gate_stops_the_chain(calls, monkeypatch) -> None:
    monkeypatch.setattr(pipeline, "stage_gate", lambda *a, **k: (calls.append(("gate",)), 1)[1])

    assert _run(calls, until="pin", approve={"build", "publish", "pin"}) == 1

    assert [entry[0] for entry in calls] == ["build", "test", "gate"]
    assert not [entry for entry in calls if entry[0] in ("github", "hub")]


def test_an_already_public_release_is_not_republished(calls, monkeypatch) -> None:
    def request(method, path, body=None):
        assert method == "GET" and path == "/repos/o/r/releases?per_page=100"
        return 200, [dict(RELEASE, draft=False)]

    monkeypatch.setattr(pipeline, "_github", request)
    assert pipeline.stage_publish("0.5.16", "preview", True) == 0
    state = json.loads((Path(pipeline.ROOT) / ".scratch/release-run/0.5.16/state.json")
                       .read_text(encoding="utf-8"))
    assert state["stages"]["publish"]["status"] == "already-public"
    assert pipeline.stage_publish("0.5.16", "preview", True, commit="b" * 40) == 1


def test_pin_rejects_a_draft_after_publish_was_not_approved(calls, monkeypatch) -> None:
    monkeypatch.setattr(pipeline, "_github", lambda *a, **k: (200, [dict(RELEASE)]))
    assert _run(calls, until="pin", approve={"build", "pin"}) == 1
    assert not [entry for entry in calls if entry[0] == "hub"]


def test_pin_allows_backfill_for_public_release_on_the_gated_commit(calls, monkeypatch) -> None:
    monkeypatch.setattr(pipeline, "_github", lambda *a, **k: (200, [dict(RELEASE, draft=False)]))
    monkeypatch.setattr(pipeline, "check_public_feed", lambda version, channel: None)
    assert _run(calls, until="pin", approve={"build", "pin"}) == 0
    assert not [entry for entry in calls if entry[:2] == ("github", "PATCH")]
    assert ("hub", "POST", "/api/releases/pin", {"version": "0.5.16"}) in calls


@pytest.mark.parametrize("override", [{"target_commitish": "b" * 40}, {"id": None}])
def test_publish_rejects_unverified_draft(calls, monkeypatch, override) -> None:
    def request(method, path, body=None):
        assert method == "GET" and path == "/repos/o/r/releases?per_page=100"
        return 200, [RELEASE | override]

    monkeypatch.setattr(pipeline, "_github", request)
    assert pipeline.stage_publish("0.5.16", "preview", True, commit=COMMIT) == 1


@pytest.mark.parametrize("name", ["preview.yml", "Tether-0.5.16-win-x64.exe",
                                  "Tether-node-runtime-0.5.16-linux-arm64.deb",
                                  "Tether-0.5.16-linux-x86_64.AppImage", "tether-update.json"])
def test_partial_upload_cannot_be_reused_or_published(calls, monkeypatch, name) -> None:
    asset = next(a for a in RELEASE["assets"] if a["name"] == name)
    monkeypatch.setitem(asset, "state", "starter")
    assert STAGE_BUILD("0.5.16", "preview", "main", False, 0, 0) == 1
    assert pipeline.stage_publish("0.5.16", "preview", True, commit=COMMIT) == 1
    assert all(action[1] == "GET" for action in calls)


def test_windows_linux_draft_cannot_be_reused_as_full_matrix(calls) -> None:
    assert STAGE_BUILD("0.5.16", "preview", "main", False, 0, 0, include_macos=True) == 1
    assert pipeline.stage_publish("0.5.16", "preview", True, commit=COMMIT, include_macos=True) == 1
    assert all(action[1] == "GET" for action in calls)


def test_build_reuses_existing_draft(calls, monkeypatch) -> None:
    monkeypatch.setattr(pipeline, "stage_build", STAGE_BUILD)
    assert pipeline.stage_build("0.5.16", "preview", "main", False, 0, 0) == 0
    assert calls == [("github", "GET", "/repos/o/r/releases?per_page=100")]


@pytest.mark.parametrize("run_id", [17, None])
def test_build_polls_only_its_own_dispatch(calls, monkeypatch, run_id) -> None:
    observed = []
    def request(method, path, body=None):
        if path.endswith("/releases?per_page=100"):
            return 200, []
        if method == "POST":
            assert body["return_run_details"] is True
            assert body["inputs"]["include_macos"] == "false"
            return (200, {"workflow_run_id": run_id}) if run_id else (204, None)
        assert path == "/repos/o/r/actions/runs/17"
        observed.append(path)
        if len(observed) == 1:
            raise ConnectionResetError("poll interrupted")
        if len(observed) == 2:
            return 200, {"id": 18, "status": "completed", "conclusion": "success"}
        return 200, {"id": 17, "status": "completed", "conclusion": "cancelled"}

    monkeypatch.setattr(pipeline, "_github", request)
    assert STAGE_BUILD("0.5.16", "preview", "main", False, 0, 2) == 1
    assert len(observed) == (3 if run_id else 0)


@pytest.mark.parametrize("result,assets,expected", [("success", True, 0), ("success", False, 1), ("skipped", True, 1)])
def test_dispatch_requires_complete_upload(calls, monkeypatch, result, assets, expected):
    listings = iter([[], [RELEASE if assets else dict(RELEASE, assets=[])]])
    def request(method, path, body=None):
        if method == "POST":
            return 200, {"workflow_run_id": 17}
        if path.endswith("/releases?per_page=100"):
            return 200, next(listings)
        return 200, {"id": 17, "status": "completed", "conclusion": result}

    monkeypatch.setattr(pipeline, "_github", request)
    assert STAGE_BUILD("0.5.16", "preview", "main", False, 0, 2) == expected


@pytest.mark.parametrize("status", ["running", "existing", "success", "PUBLISH-OK", "already-public"])
def test_state_file_flags_anomalies_only(calls, status) -> None:
    pipeline._record("0.5.17", "build", status, run_id=1)
    path = Path(pipeline.ROOT) / ".scratch/release-run/0.5.17/state.json"
    assert json.loads(path.read_text(encoding="utf-8"))["anomaly"] is False

    pipeline._record("0.5.17", "build", "failure", run_id=1)
    assert json.loads(path.read_text(encoding="utf-8"))["anomaly"] is True


def test_invalid_version_and_until_are_rejected_before_any_action(calls) -> None:
    assert _run(calls, version="0.5") == 2
    assert _run(calls, until="ship") == 2
    assert not calls

def test_unapproved_stages_run_without_remote_or_credentials(tmp_path, monkeypatch):
    monkeypatch.setattr(pipeline, "ROOT", tmp_path)
    monkeypatch.setattr(pipeline, "_repo", lambda: pytest.fail("unexpected remote lookup"))
    assert pipeline.stage_build("1.0.0", "preview", "main", False, 0, 0, approve=False) == 2
    assert pipeline.stage_publish("1.0.0", "preview", approve=False) == 2

@pytest.mark.parametrize(("replies", "paths", "result"), [
    ([(200, None)], ["pin"], 0),
    ([(409, "version_artifacts_not_cached"), (200, None), (200, None)], ["pin", "prepare", "pin"], 0),
    ([(404, "manifest_not_found"), (200, None), (200, None)], ["pin", "refresh", "pin"], 0),
    ([(409, "version_not_cached"), (200, None), (409, "version_artifacts_not_cached"),
      (200, None), (200, None)], ["pin", "refresh", "pin", "prepare", "pin"], 0),
    ([(409, "version_artifacts_not_cached"), (502, "artifact_hash_mismatch")], ["pin", "prepare"], 1),
    ([(403, "forbidden")], ["pin"], 1),
])
def test_pin_recovers_only_from_actionable_cache_errors(calls, monkeypatch, replies, paths, result):
    replies = iter(replies)
    seen = []

    def request(method, path, body):
        assert method == "POST"
        action = path.split("/")[-1]
        assert body == ({} if action == "refresh" else {"version": "0.5.16"})
        seen.append(action)
        status, code = next(replies)
        if action == "refresh" and status == 200:
            return status, {"cached_versions": ["0.5.16"]}
        return status, {"detail": {"code": code}} if code else {}

    monkeypatch.setattr(pipeline, "_hub", request)
    monkeypatch.setattr(pipeline, "_github", lambda *a, **k: (200, [dict(RELEASE, draft=False)]))
    assert pipeline.stage_pin("0.5.16", "preview", True, commit=COMMIT) == result
    assert seen == paths


def test_pin_waits_for_latest_and_rejects_an_inconsistent_public_feed(calls, monkeypatch):
    replies = iter([(404, {"detail": {"code": "manifest_not_found"}}),
                    (200, {"upstream_latest_version": "0.5.15"}),
                    (200, {"upstream_latest_version": "0.5.16"}), (200, {})])
    seen = []

    def request(method, path, body):
        seen.append(path.rsplit("/", 1)[-1])
        return next(replies)

    def inconsistent(version, channel):
        raise ValueError("Old notification version")

    monkeypatch.setattr(pipeline, "_hub", request)
    monkeypatch.setattr(pipeline, "_github", lambda *a, **k: (200, [dict(RELEASE, tag_name="v0.5.16", draft=False)]))
    monkeypatch.setattr(pipeline, "check_public_feed", inconsistent)
    monkeypatch.setattr(pipeline.time, "sleep", lambda _: None)
    assert pipeline.stage_pin("0.5.16", "stable", True, commit=COMMIT) == 1
    assert seen == ["pin", "refresh", "refresh", "pin"]


@pytest.mark.parametrize("change", [
    lambda manifest, bootstrap, headers: manifest.update(channel="stable"),
    lambda manifest, bootstrap, headers: manifest["components"].update(plugin={"version": "0.5.15"}),
    lambda manifest, bootstrap, headers: bootstrap["release_meta"].update(channel="stable"),
    lambda manifest, bootstrap, headers: bootstrap["release_meta"].update(release_notes="", highlights=[]),
    lambda manifest, bootstrap, headers: bootstrap["flags"].update(update_notes_modal_enabled=False),
    lambda manifest, bootstrap, headers: headers.update({"X-Tether-Manifest-Pinned": "0.5.15"}),
])
def test_public_feed_rejects_unannounced_or_misdirected_release(monkeypatch, change):
    manifest = {"channel": "preview", "release_notes": "Long signed notes",
                "components": {name: {"version": "0.5.16"} for name in ("app", "node", "plugin")}}
    bootstrap = {"flags": {"update_notes_modal_enabled": True}, "release_meta": {
        "component": "app", "latest_version": "0.5.16", "channel": "preview",
        "release_notes": "Short operator override", "highlights": []}}
    headers = {"X-Tether-Manifest-Pinned": "0.5.16", "X-Tether-Manifest-Stale": "0"}
    change(manifest, bootstrap, headers)

    class Response:
        def __init__(self, payload):
            self.headers = headers
            self.payload = payload
        def __enter__(self): return self
        def __exit__(self, *args): return False
        def read(self): return json.dumps(self.payload).encode()

    replies = iter((Response(manifest), Response(bootstrap)))
    monkeypatch.setenv("TETHER_HUB_URL", "https://hub.invalid")
    monkeypatch.setattr(pipeline.urllib.request, "urlopen", lambda *a, **k: next(replies))
    monkeypatch.setattr("tether.release.verify_signature", lambda value: None)
    with pytest.raises(ValueError):
        pipeline.check_public_feed("0.5.16", "preview")


def test_public_feed_accepts_operator_override_without_exact_note_match(monkeypatch):
    manifest = {"channel": "preview", "release_notes": "Detailed signed release notes",
                "components": {name: {"version": "0.5.16"} for name in ("app", "node", "plugin")}}
    bootstrap = {"flags": {"update_notes_modal_enabled": True}, "release_meta": {
        "component": "app", "latest_version": "0.5.16", "channel": "preview",
        "release_notes": "Short operator override", "highlights": []}}
    headers = {"X-Tether-Manifest-Pinned": "0.5.16", "X-Tether-Manifest-Stale": "0"}

    class Response:
        def __init__(self, payload): self.headers, self.payload = headers, payload
        def __enter__(self): return self
        def __exit__(self, *args): return False
        def read(self): return json.dumps(self.payload).encode()

    replies = iter((Response(manifest), Response(bootstrap)))
    monkeypatch.setenv("TETHER_HUB_URL", "https://hub.invalid")
    monkeypatch.setattr(pipeline.urllib.request, "urlopen", lambda *a, **k: next(replies))
    monkeypatch.setattr("tether.release.verify_signature", lambda value: None)
    pipeline.check_public_feed("0.5.16", "preview")
