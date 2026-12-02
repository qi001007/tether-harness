from concurrent.futures import ThreadPoolExecutor
from types import SimpleNamespace

import pytest

from tether.node.fs_service import FsError, FsService
from tether.node.terminal import TerminalService


def fs_service(root, device):
    root.mkdir()
    fs = FsService.__new__(FsService)
    fs.data_dir = root
    fs.policy = SimpleNamespace(device=device)
    return fs


def test_terminal_index_persists_per_target_and_mutates_individual_sessions(tmp_path):
    first = fs_service(tmp_path / "first", "first")
    second = fs_service(tmp_path / "second", "second")

    def call(fs, action, **args):
        return fs.dispatch("terminal_project_index", {"action": action, **args})

    def put(index):
        return call(first, "put", terminal_id=f"tether-tab-{index}", folder_id=index + 1,
                    title=f"Shell {index}", kind="pty")

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(put, range(8)))
    first_id = "tether-tab-0"
    herdr_id = "0123456789abcdef01234567"
    call(first, "put", terminal_id=herdr_id, folder_id=1, title="Herdr", kind="herdr")
    with pytest.raises(FsError, match="already belongs"):
        call(first, "put", terminal_id=first_id, folder_id=2, title="Moved", kind="pty")
    with pytest.raises(FsError, match="invalid project terminal"):
        call(first, "put", terminal_id="tether-tab-8", folder_id=9, title="Shell", kind="pty",
             command="do not store")
    assert call(second, "list")["terminals"] == []
    reopened = FsService.__new__(FsService)
    reopened.data_dir = first.data_dir
    reopened.policy = first.policy
    records = {record["terminal_id"]: record for record in call(reopened, "list")["terminals"]}
    assert len(records) == 9
    assert records[first_id] == {"terminal_id": first_id, "folder_id": 1, "title": "Shell 0", "kind": "pty"}
    assert records[herdr_id] == {"terminal_id": herdr_id, "folder_id": 1, "title": "Herdr", "kind": "herdr"}
    call(reopened, "remove", terminal_id=herdr_id)
    assert {record["terminal_id"] for record in call(first, "list")["terminals"]} == set(records) - {herdr_id}


def test_project_node_pty_stop_targets_real_node_session_only(tmp_path):
    fs = fs_service(tmp_path / "node", "node")
    fs.terminal = TerminalService(tmp_path)
    session = fs.terminal.start({})
    terminal_id = session["session_id"]
    try:
        args = {"action": "put", "terminal_id": terminal_id,
                "folder_id": 1, "title": "Node shell", "kind": "node-pty"}
        fs.dispatch("terminal_project_index", args)
        assert fs.dispatch("terminal_project_index", {"action": "list"})["terminals"][0] == {
            key: value for key, value in args.items() if key != "action"
        }
        assert not fs.terminal.poll({"session_id": terminal_id})["closed"]
        fs.dispatch("terminal_project_index", {"action": "stop", "terminal_id": terminal_id})
        assert terminal_id not in fs.terminal.sessions
        assert fs.dispatch("terminal_project_index", {"action": "list"})["terminals"] == []
        with pytest.raises(FsError, match="session not found"):
            fs.dispatch("terminal_project_index", args)
    finally:
        if terminal_id in fs.terminal.sessions:
            fs.terminal.stop({"session_id": terminal_id})
