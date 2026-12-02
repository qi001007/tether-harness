from __future__ import annotations

import os
import sys
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

from tether.node.qoder_login import QoderLogin, qoder_authorization_url

FIXTURE_QUERY = "challenge=test&challenge_method=S256&client_id=test&machine_id=test&nonce=test"
LOGIN_ID = "fixture-qoder-login-001"


@pytest.mark.parametrize("host,region", [("qoder.cn", "cn"), ("qoder.com", "international")])
def test_accepts_only_qoder_device_authorization(host: str, region: str) -> None:
    url = f"https://{host}/device/selectAccounts?{FIXTURE_QUERY}"
    assert qoder_authorization_url(f"  {url}\n") == (url, region)
    assert qoder_authorization_url(url + "&sourceType=cli") == (url + "&sourceType=cli", region)
    for wrong in (url.replace(host, host + ".example"), url.replace(host, "user@" + host),
                  url.replace("https:", "http:"), url.replace("selectAccounts", "redirect"),
                  url + "#https://example.com", url + "&redirect_uri=http://localhost"):
        assert qoder_authorization_url(wrong) is None


@pytest.fixture
def login(tmp_path: Path) -> QoderLogin:
    (tmp_path / "login").write_text(
        "import os, time\n"
        "from pathlib import Path\n"
        "assert os.environ['BROWSER'] == 'www-browser' and os.environ['CI'] == '1'\n"
        f"print({('https://qoder.cn/device/selectAccounts?' + FIXTURE_QUERY)!r}, flush=True)\n"
        "while not Path('authorized').exists():\n"
        "    time.sleep(0.02)\n",
        encoding="utf-8",
    )
    runtime = SimpleNamespace(qoder_login_context=lambda **_options: (
        {"installed": True, "logged_in": (tmp_path / "authorized").exists(), "region": "cn"},
        Path(sys.executable), dict(os.environ),
    ))
    bridge = QoderLogin(runtime, tmp_path)
    yield bridge
    if bridge.attempt and bridge.attempt.process is not None:
        bridge.dispatch({"action": "cancel", "login_id": bridge.attempt.login_id})
        bridge.attempt.process.wait(timeout=4)


def test_device_browser_authorization_lives_on_target_and_is_verified(login: QoderLogin) -> None:
    start = login.dispatch({"action": "start", "login_id": LOGIN_ID})
    assert start == {"loginId": LOGIN_ID, "status": "pending", "region": "cn",
                     "url": "https://qoder.cn/device/selectAccounts?" + FIXTURE_QUERY}
    assert login.dispatch({"action": "status", "login_id": LOGIN_ID}) == {
        "loginId": LOGIN_ID, "status": "pending", "region": "cn",
    }
    with pytest.raises(ValueError, match="already pending"):
        login.dispatch({"action": "start", "login_id": LOGIN_ID + "-other"})
    (login.workspace / "authorized").touch()
    for _ in range(100):
        if login.dispatch({"action": "status", "login_id": LOGIN_ID})["status"] == "success":
            break
        time.sleep(0.02)
    else:
        pytest.fail("The target did not confirm the new Qoder login")
    assert login.dispatch({"action": "cancel", "login_id": LOGIN_ID})["status"] == "success"
    assert login.dispatch({"action": "probe"})["logged_in"] is True


def test_already_signed_in_does_not_start_a_process(login: QoderLogin) -> None:
    (login.workspace / "authorized").touch()
    assert login.dispatch({"action": "start", "login_id": LOGIN_ID}) == {
        "loginId": LOGIN_ID, "status": "success", "region": "cn",
    }
    assert login.attempt is not None and login.attempt.process is None
    assert login.dispatch({"action": "status", "login_id": LOGIN_ID})["status"] == "success"
    assert login.dispatch({"action": "cancel", "login_id": LOGIN_ID})["status"] == "success"


def test_cancel_before_and_during_authorization(login: QoderLogin) -> None:
    assert login.dispatch({"action": "cancel", "login_id": LOGIN_ID})["status"] == "cancelled"
    assert login.dispatch({"action": "start", "login_id": LOGIN_ID})["status"] == "cancelled"
    assert login.attempt is None
    next_id = LOGIN_ID + "-other"
    assert login.dispatch({"action": "start", "login_id": next_id})["status"] == "pending"
    assert login.dispatch({"action": "cancel", "login_id": next_id})["status"] == "cancelled"
    assert login.attempt is not None
    assert login.attempt.process.wait(timeout=4) != 0
    assert login.dispatch({"action": "probe"})["logged_in"] is False
