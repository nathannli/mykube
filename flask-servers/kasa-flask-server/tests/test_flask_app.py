import importlib.util
import os
import sys
import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, patch


APP_PATH = Path(__file__).parent.parent / "docker-app" / "flask-app.py"
APP_DIR = APP_PATH.parent
sys.path.insert(0, str(APP_DIR))
os.environ.setdefault("HS300_IP", "10.20.0.40")
os.environ.setdefault("KP125M_IPS", "10.20.0.1")
os.environ.setdefault("KASA_USERNAME", "test")
os.environ.setdefault("KASA_PASSWORD", "test")
os.environ.setdefault("RADIATORS", "- radiator")
os.environ.setdefault("HS300_DEVICE_NAME_LIST", "- 13kf\n- 14kf\n- 9950x\n- 7950x\n- 14ks\n- 285k")
os.environ.setdefault("MONITORS", "- LG45\n- kuycon")
os.environ.setdefault("DESKTOPS", "- 13kf\n- 14kf\n- 9950x\n- 285k\n- 7950x\n- 14ks\n- 5950x\n- 9600k")
os.environ.setdefault("RADIATOR_POWEROFF_EXCLUDED_DEVICES", "")
os.environ.setdefault("LOW_POWER_THRESHOLD_WATTS", "7")
os.environ.setdefault("DISCORD_ALERT_BOT_URL", "http://localhost:5000/alert")

spec = importlib.util.spec_from_file_location("kasa_flask_app", APP_PATH)
flask_app = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = flask_app
spec.loader.exec_module(flask_app)


def test_kp125m_failure_does_not_discard_other_metrics():
    good_device = type(
        "Device",
        (),
        {
            "alias": "LG45",
            "modules": {
                flask_app.Module.Energy: type(
                    "Energy", (), {"current_consumption": 28.0}
                )()
            },
        },
    )()

    good_device.disconnect = AsyncMock()

    with patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(
            side_effect=[
                good_device,
                RuntimeError("TPAP discover response missing tpap object"),
            ]
        ),
    ):

        assert asyncio.run(
            flask_app.get_metrics_KP125M(["10.20.0.1", "10.20.0.2"])
        ) == {
            "LG45": 28
        }


def _make_device(alias, is_on=True):
    dev = type("Device", (), {"alias": alias, "is_on": is_on})()
    dev.turn_off = AsyncMock()
    dev.disconnect = AsyncMock()
    return dev


def test_radiator_turns_off_when_all_desktops_off():
    """Gate passes -> radiator turn_off() is awaited."""
    radiator = _make_device("radiator")

    with patch.object(
        flask_app,
        "turn_off_desktop_plugs_if_no_power_HS300",
        AsyncMock(return_value=True),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(return_value=radiator),
    ), patch.object(
        flask_app,
        "check_all_desktop_plugs_are_off_HS300",
        AsyncMock(return_value=True),
    ), patch.object(
        flask_app,
        "check_all_desktop_plugs_are_off_KP125M",
        AsyncMock(return_value=True),
    ), patch.object(
        flask_app,
        "send_discord_message",
        AsyncMock(),
    ):
        asyncio.run(flask_app.trigger_power_off_desktops_async())

    radiator.turn_off.assert_awaited()


def test_radiator_untouched_when_desktop_still_on():
    """Gate fails -> radiator is never turned off (core new behavior)."""
    radiator = _make_device("radiator")

    with patch.object(
        flask_app,
        "turn_off_desktop_plugs_if_no_power_HS300",
        AsyncMock(return_value=True),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(return_value=radiator),
    ), patch.object(
        flask_app,
        "check_all_desktop_plugs_are_off_HS300",
        AsyncMock(return_value=False),
    ), patch.object(
        flask_app,
        "check_all_desktop_plugs_are_off_KP125M",
        AsyncMock(return_value=True),
    ):
        asyncio.run(flask_app.trigger_power_off_desktops_async())

    radiator.turn_off.assert_not_awaited()


def test_radiator_alias_not_in_desktops():
    """Guards accidental list edits: radiator must never match DESKTOPS."""
    assert "radiator" not in flask_app.CONFIG.DESKTOPS
    assert "radiator" in flask_app.CONFIG.RADIATORS

    radiator = _make_device("radiator", is_on=True)
    assert not flask_app.should_manage_plug(radiator)
    assert flask_app.should_manage_radiator(radiator)


def _make_energy_device(alias, is_on=True, watts=100.0):
    dev = type(
        "Device",
        (),
        {
            "alias": alias,
            "is_on": is_on,
            "modules": {
                flask_app.Module.Energy: type(
                    "Energy", (), {"current_consumption": watts}
                )()
            },
        },
    )()

    async def _turn_off():
        dev.is_on = False

    dev.turn_off = AsyncMock(side_effect=_turn_off)
    dev.disconnect = AsyncMock()
    return dev


def _make_hs300(children):
    strip = type("HS300", (), {"children": children})()
    strip.disconnect = AsyncMock()
    return strip


def test_excluded_hs300_device_on_still_turns_off_radiator():
    """Excluded HS300 desktop stays on -> non-excluded idle desktop turns off -> radiator turns off."""
    excluded_pc = _make_energy_device("13kf", is_on=True, watts=150.0)
    idle_pc = _make_energy_device("14kf", is_on=True, watts=2.0)
    hs300 = _make_hs300([excluded_pc, idle_pc])
    radiator = _make_energy_device("radiator", is_on=True, watts=500.0)

    with patch.object(
        flask_app,
        "connect_to_hs300_device",
        AsyncMock(return_value=hs300),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(return_value=radiator),
    ), patch.object(
        flask_app,
        "send_discord_message",
        AsyncMock(),
    ):
        asyncio.run(
            flask_app.trigger_power_off_desktops_async(excluded_devices=["13kf"])
        )

    excluded_pc.turn_off.assert_not_awaited()
    idle_pc.turn_off.assert_awaited_once()
    radiator.turn_off.assert_awaited_once()


def test_excluded_kp125m_device_on_still_turns_off_radiator():
    """Excluded KP125M desktop stays on -> radiator still turns off."""
    hs300 = _make_hs300([_make_energy_device("13kf", is_on=False, watts=0.0)])
    excluded_kp = _make_energy_device("9600k", is_on=True, watts=120.0)
    radiator = _make_energy_device("radiator", is_on=True, watts=500.0)
    kp_by_ip = {"10.20.0.1": excluded_kp, "10.20.0.2": radiator}

    async def fake_kp_connect(ip, *args, **kwargs):
        return kp_by_ip[ip]

    with patch.object(
        flask_app.CONFIG,
        "KP125M_IPS",
        ["10.20.0.1", "10.20.0.2"],
    ), patch.object(
        flask_app,
        "connect_to_hs300_device",
        AsyncMock(return_value=hs300),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(side_effect=fake_kp_connect),
    ), patch.object(
        flask_app,
        "send_discord_message",
        AsyncMock(),
    ):
        asyncio.run(
            flask_app.trigger_power_off_desktops_async(excluded_devices=["9600k"])
        )

    excluded_kp.turn_off.assert_not_awaited()
    radiator.turn_off.assert_awaited_once()


def test_non_excluded_device_on_blocks_radiator_even_with_exclusions():
    """Another non-excluded desktop still on -> radiator stays on."""
    excluded_pc = _make_energy_device("13kf", is_on=True, watts=150.0)
    other_pc = _make_energy_device("14kf", is_on=True, watts=80.0)
    hs300 = _make_hs300([excluded_pc, other_pc])
    radiator = _make_energy_device("radiator", is_on=True, watts=500.0)

    with patch.object(
        flask_app,
        "connect_to_hs300_device",
        AsyncMock(return_value=hs300),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(return_value=radiator),
    ), patch.object(
        flask_app,
        "send_discord_message",
        AsyncMock(),
    ):
        asyncio.run(
            flask_app.trigger_power_off_desktops_async(excluded_devices=["13kf"])
        )

    radiator.turn_off.assert_not_awaited()


def test_config_default_exclusions_used_when_no_override():
    """CONFIG.RADIATOR_POWEROFF_EXCLUDED_DEVICES applies when excluded_devices is None."""
    excluded_pc = _make_energy_device("14ks", is_on=True, watts=90.0)
    hs300 = _make_hs300([excluded_pc])
    radiator = _make_energy_device("radiator", is_on=True, watts=500.0)

    with patch.object(
        flask_app.CONFIG,
        "RADIATOR_POWEROFF_EXCLUDED_DEVICES",
        ["14ks"],
    ), patch.object(
        flask_app,
        "connect_to_hs300_device",
        AsyncMock(return_value=hs300),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(return_value=radiator),
    ), patch.object(
        flask_app,
        "send_discord_message",
        AsyncMock(),
    ):
        asyncio.run(flask_app.trigger_power_off_desktops_async())

    radiator.turn_off.assert_awaited_once()


def test_poweroff_route_accepts_exclude_list():
    """POST /poweroff forwards JSON exclude list to trigger_power_off_desktops_async."""
    client = flask_app.app.test_client()
    mock_trigger = AsyncMock()

    with patch.object(flask_app, "trigger_power_off_desktops_async", mock_trigger):
        resp = client.post("/poweroff", json={"exclude": ["13kf", "9600k"]})

    assert resp.status_code == 200
    mock_trigger.assert_awaited_once_with(excluded_devices=["13kf", "9600k"])


def test_poweroff_route_rejects_invalid_exclude_type():
    """POST /poweroff returns 400 if exclude is not a list of strings."""
    client = flask_app.app.test_client()
    resp = client.post("/poweroff", json={"exclude": "13kf"})
    assert resp.status_code == 400


def test_excluded_idle_devices_are_not_turned_off():
    """Excluded devices drawing < threshold must not be powered off on HS300 or KP125M."""
    excluded_hs300 = _make_energy_device("13kf", is_on=True, watts=1.0)
    idle_hs300 = _make_energy_device("14kf", is_on=True, watts=2.0)
    hs300 = _make_hs300([excluded_hs300, idle_hs300])
    excluded_kp = _make_energy_device("5950x", is_on=True, watts=0.5)
    radiator = _make_energy_device("radiator", is_on=True, watts=500.0)
    kp_by_ip = {"10.20.0.1": excluded_kp, "10.20.0.2": radiator}

    async def fake_kp_connect(ip, *args, **kwargs):
        return kp_by_ip[ip]

    with patch.object(
        flask_app.CONFIG,
        "KP125M_IPS",
        ["10.20.0.1", "10.20.0.2"],
    ), patch.object(
        flask_app,
        "connect_to_hs300_device",
        AsyncMock(return_value=hs300),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(side_effect=fake_kp_connect),
    ), patch.object(
        flask_app,
        "send_discord_message",
        AsyncMock(),
    ):
        asyncio.run(
            flask_app.trigger_power_off_desktops_async(
                excluded_devices=["13kf", "5950x"]
            )
        )

    excluded_hs300.turn_off.assert_not_awaited()
    excluded_kp.turn_off.assert_not_awaited()
    idle_hs300.turn_off.assert_awaited_once()
    radiator.turn_off.assert_awaited_once()


def test_busy_or_unreachable_plug_does_not_skip_later_idle_plugs():
    """A busy plug or failed IP earlier in the list must not stop later idle plugs turning off."""
    busy_hs300 = _make_energy_device("13kf", is_on=True, watts=150.0)
    idle_hs300 = _make_energy_device("9950x", is_on=True, watts=2.0)
    hs300 = _make_hs300([busy_hs300, idle_hs300])
    busy_kp = _make_energy_device("5950x", is_on=True, watts=120.0)
    idle_kp = _make_energy_device("9600k", is_on=True, watts=1.0)

    async def fake_kp_connect(ip, *args, **kwargs):
        if ip == "10.20.0.2":
            raise RuntimeError("unreachable")
        return {"10.20.0.1": busy_kp, "10.20.0.3": idle_kp}[ip]

    with patch.object(
        flask_app,
        "connect_to_hs300_device",
        AsyncMock(return_value=hs300),
    ), patch.object(
        flask_app,
        "connect_to_kp125m_device",
        AsyncMock(side_effect=fake_kp_connect),
    ), patch.object(
        flask_app,
        "send_discord_message",
        AsyncMock(),
    ):
        hs300_all_off = asyncio.run(
            flask_app.turn_off_desktop_plugs_if_no_power_HS300(
                "10.20.0.40", excluded_devices=[]
            )
        )
        kp_all_off = asyncio.run(
            flask_app.turn_off_desktop_plugs_if_no_power_KP125M(
                ["10.20.0.1", "10.20.0.2", "10.20.0.3"], excluded_devices=[]
            )
        )

    assert hs300_all_off is False
    assert kp_all_off is False
    busy_hs300.turn_off.assert_not_awaited()
    idle_hs300.turn_off.assert_awaited_once()
    busy_kp.turn_off.assert_not_awaited()
    idle_kp.turn_off.assert_awaited_once()


def test_require_list_env_parses_and_fails_when_missing(monkeypatch):
    """require_list_env raises when unset, returns [] for empty, parses YAML bullets and CSV."""
    import pytest
    from config import require_list_env

    monkeypatch.delenv("RADIATOR_POWEROFF_EXCLUDED_DEVICES", raising=False)
    with pytest.raises(RuntimeError, match="RADIATOR_POWEROFF_EXCLUDED_DEVICES"):
        require_list_env("RADIATOR_POWEROFF_EXCLUDED_DEVICES")

    monkeypatch.setenv("RADIATOR_POWEROFF_EXCLUDED_DEVICES", "")
    assert require_list_env("RADIATOR_POWEROFF_EXCLUDED_DEVICES") == []

    monkeypatch.setenv(
        "RADIATOR_POWEROFF_EXCLUDED_DEVICES",
        "  - 5950x\n  - odyssey-g9-57\n\n",
    )
    assert require_list_env("RADIATOR_POWEROFF_EXCLUDED_DEVICES") == [
        "5950x",
        "odyssey-g9-57",
    ]

    monkeypatch.setenv("RADIATOR_POWEROFF_EXCLUDED_DEVICES", "5950x, 14ks")
    assert require_list_env("RADIATOR_POWEROFF_EXCLUDED_DEVICES") == ["5950x", "14ks"]


def test_v1_metrics_isolates_stalled_devices_and_recovers(monkeypatch):
    import time

    monkeypatch.setattr(flask_app, "METRICS_DEVICE_TIMEOUT_SECONDS", 0.05)
    monkeypatch.setattr(flask_app.CONFIG, "KP125M_IPS", ["bad", "good"])
    cancelled = set()
    started_ips = set()
    all_started = asyncio.Event()

    async def stalled_connect(ip, *args, **kwargs):
        started_ips.add(ip)
        if len(started_ips) == 3:
            all_started.set()
        if ip == "good":
            await all_started.wait()
            return _make_energy_device("healthy", watts=28)
        try:
            await asyncio.Event().wait()
        finally:
            cancelled.add(ip)

    client = flask_app.app.test_client()
    with patch.object(flask_app, "connect_to_hs300_device", stalled_connect), patch.object(
        flask_app, "connect_to_kp125m_device", stalled_connect
    ):
        started = time.monotonic()
        response = client.get("/metrics")
        elapsed = time.monotonic() - started

    assert response.status_code == 200
    body = response.get_data(as_text=True)
    assert 'kasapower_watts{device="healthy"} 28.0' in body
    assert 'kasa_device_poll_success{ip="good"} 1.0' in body
    assert 'kasa_device_poll_success{ip="bad"} 0.0' in body
    assert f'kasa_device_poll_success{{ip="{flask_app.CONFIG.HS300_IP}"}} 0.0' in body
    assert "electricity_price" in body
    assert elapsed < 1
    assert cancelled == {flask_app.CONFIG.HS300_IP, "bad"}

    recovered = _make_hs300([_make_energy_device("recovered", watts=42)])
    with patch.object(
        flask_app, "connect_to_hs300_device", AsyncMock(return_value=recovered)
    ), patch.object(flask_app, "connect_to_kp125m_device", stalled_connect):
        response = client.get("/metrics")
    assert 'kasapower_watts{device="recovered"} 42.0' in response.get_data(as_text=True)
    recovered.disconnect.assert_awaited_once()


def test_v1_metrics_does_not_reuse_previous_readings(monkeypatch):
    monkeypatch.setattr(flask_app.CONFIG, "KP125M_IPS", [])
    client = flask_app.app.test_client()
    with patch.object(
        flask_app, "get_metrics_HS300", AsyncMock(return_value={"desktop": 90})
    ):
        assert 'kasapower_watts{device="desktop"} 90.0' in client.get("/metrics").get_data(as_text=True)
    with patch.object(
        flask_app, "get_metrics_HS300", AsyncMock(side_effect=OSError(113, "unreachable"))
    ):
        response = client.get("/metrics")
    assert response.status_code == 200
    assert 'device="desktop"' not in response.get_data(as_text=True)


def test_connect_uses_readings_from_device_connect():
    device = _make_energy_device("desktop", watts=90)
    device.update = AsyncMock()
    with patch.object(flask_app.Device, "connect", AsyncMock(return_value=device)):
        assert asyncio.run(flask_app.connect_to_device(object(), "test")) is device
    device.update.assert_not_awaited()
