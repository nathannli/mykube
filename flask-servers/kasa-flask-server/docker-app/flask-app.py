import asyncio
import re
from contextlib import asynccontextmanager, suppress
from typing import Any

import requests
from config import Config
from flask import Flask, jsonify, request
from kasa import (
    Credentials,
    Device,
    DeviceConfig,
    Module,
)
from my_logger import Logger
from prometheus_client import (
    CONTENT_TYPE_LATEST,
    CollectorRegistry,
    Gauge,
    generate_latest,
)
from time_of_use_electricity_pricing import TimeOfUseElectricityPricing

CONFIG = Config()
LOGGER = Logger().get_logger()
LOGGER.info(f"Loaded config: {CONFIG}")
TOU_PRICING = TimeOfUseElectricityPricing()

app = Flask(__name__)
METRICS_DEVICE_TIMEOUT_SECONDS = 20


def obscure_credentials(message: str) -> str:
    # Regex to find URLs with credentials: scheme://username:password@host/...
    return re.sub(r"(ftp://)([^:/\s]+):([^@/\s]+)@", r"\1nnn:nnn@", message)


async def send_discord_message(message: str) -> None:
    """Send a message to Discord webhook asynchronously with error handling."""
    try:
        payload_dict = {"message": obscure_credentials(message)}
        loop = asyncio.get_event_loop()
        await loop.run_in_executor(
            None,
            lambda: requests.post(
                CONFIG.DISCORD_ALERT_BOT_URL, json=payload_dict, timeout=5
            ),
        )
    except Exception as e:
        LOGGER.error(f"Failed to send Discord message: {e}")


def should_manage_plug(plug: Any) -> bool:
    """Check if plug should be managed (turned off/monitored)."""
    return plug.alias is not None and plug.alias in CONFIG.DESKTOPS


def should_manage_radiator(plug: Any) -> bool:
    """Check if plug is a radiator to be managed."""
    return plug.alias is not None and plug.alias in CONFIG.RADIATORS


def log_device_error(ip: str, error: Exception, context: str = "Got Nothing"):
    """Log device-related errors with consistent formatting."""
    LOGGER.error(f"IP: {ip} ------------ {context}: error: {error}")


async def connect_to_device(
    device_config: DeviceConfig, ip: str, max_retries: int = 3
) -> Device:
    """Connect to and refresh a device with retry logic."""
    for attempt in range(max_retries):
        dev = None
        try:
            dev = await Device.connect(config=device_config)
            return dev
        except Exception as e:
            if dev is not None:
                with suppress(Exception):
                    await dev.disconnect()
            if attempt < max_retries - 1:
                LOGGER.warning(
                    f"IP: {ip} - Connection error on attempt {attempt + 1}/{max_retries}, retrying in 10 seconds: {e}"
                )
                await asyncio.sleep(10)
            else:
                LOGGER.error(f"IP: {ip} - Failed after {max_retries} attempts: {e}")
                raise


async def connect_to_kp125m_device(
    ip: str, timeout: int = 10, max_retries: int = 3
) -> Device:
    """Connect to a KP125M device with credentials, retrying on timeout."""
    device_config = DeviceConfig(
        host=ip,
        credentials=Credentials(
            username=CONFIG.KASA_USERNAME, password=CONFIG.KASA_PASSWORD
        ),
        connection_type=CONFIG.get_kp125m_device_connect_param(ip),
        timeout=timeout,
    )
    return await connect_to_device(device_config, ip, max_retries)


async def connect_to_hs300_device(
    ip: str, timeout: int = 10, max_retries: int = 3
) -> Device:
    """Connect to an HS300 device, retrying on timeout."""
    device_config = DeviceConfig(
        host=ip,
        credentials=Credentials(
            username=CONFIG.KASA_USERNAME, password=CONFIG.KASA_PASSWORD
        ),
        connection_type=CONFIG.KASA_HS300_DEVICE_CONNECT_PARAM,
        timeout=timeout,
    )
    return await connect_to_device(device_config, ip, max_retries)


@asynccontextmanager
async def managed_device_connection(connect_func, *args, **kwargs):
    """Context manager for device connections with automatic disconnect."""
    dev = await connect_func(*args, **kwargs)
    try:
        yield dev
    finally:
        await dev.disconnect()


async def get_metrics_HS300(ip: str) -> dict[Any, Any]:
    output_dict = {}
    try:
        async with managed_device_connection(connect_to_hs300_device, ip) as dev:
            for plug in dev.children:
                plug_name = plug.alias
                if plug_name is not None:
                    energy = plug.modules[Module.Energy]
                    energy_consumption = energy.current_consumption
                    if energy_consumption is not None:
                        output_dict[plug_name] = int(energy_consumption)
        return output_dict
    except Exception as e:
        log_device_error(ip, e)
        raise e


async def turn_off_desktop_plugs_if_no_power_HS300(
    ip: str, excluded_devices: list[str] | set[str] | None = None
) -> bool:
    excluded = set(
        CONFIG.RADIATOR_POWEROFF_EXCLUDED_DEVICES
        if excluded_devices is None
        else excluded_devices
    )
    all_off = True
    try:
        async with managed_device_connection(connect_to_hs300_device, ip) as dev:
            for plug in dev.children:
                if should_manage_plug(plug):
                    if plug.alias in excluded:
                        LOGGER.info(
                            f"Skipping poweroff for excluded plug {plug.alias}"
                        )
                        continue
                    if plug.is_on:
                        plug_energy = plug.modules[Module.Energy]
                        if (
                            plug_energy.current_consumption
                            < CONFIG.LOW_POWER_THRESHOLD_WATTS
                        ):
                            await plug.turn_off()
                            await send_discord_message(f"Plug {plug.alias} turned off")
                        else:
                            # keep going so later idle plugs still get turned off
                            LOGGER.warning(f"Plug {plug.alias} is still on")
                            all_off = False
        return all_off
    except Exception as e:
        log_device_error(ip, e)
        return False


async def check_all_desktop_plugs_are_off_HS300(
    excluded_devices: list[str] | set[str] | None = None,
) -> bool:
    excluded = set(
        CONFIG.RADIATOR_POWEROFF_EXCLUDED_DEVICES
        if excluded_devices is None
        else excluded_devices
    )
    try:
        async with managed_device_connection(
            connect_to_hs300_device, CONFIG.HS300_IP
        ) as dev:
            for plug in dev.children:
                if should_manage_plug(plug):
                    if plug.alias in excluded:
                        LOGGER.info(
                            f"Skipping poweroff check for excluded plug {plug.alias}"
                        )
                        continue
                    if plug.is_on:
                        LOGGER.warning(f"Plug {plug.alias} is still on")
                        return False
        return True
    except Exception as e:
        log_device_error(CONFIG.HS300_IP, e)
        return False


async def check_all_desktop_plugs_are_off_KP125M(
    ip_list: list[str], excluded_devices: list[str] | set[str] | None = None
) -> bool:
    excluded = set(
        CONFIG.RADIATOR_POWEROFF_EXCLUDED_DEVICES
        if excluded_devices is None
        else excluded_devices
    )
    for ip in ip_list:
        try:
            async with managed_device_connection(connect_to_kp125m_device, ip) as dev:
                if should_manage_plug(dev):
                    if dev.alias in excluded:
                        LOGGER.info(
                            f"Skipping poweroff check for excluded plug {dev.alias}"
                        )
                        continue
                    if dev.is_on:
                        LOGGER.error(f"Plug {dev.alias} is still on")
                        return False
        except Exception as e:
            log_device_error(ip, e)
            return False
    return True


async def turn_off_radiator_KP125M(ip_list: list[str]) -> bool:
    for ip in ip_list:
        try:
            async with managed_device_connection(connect_to_kp125m_device, ip) as dev:
                if should_manage_radiator(dev) and dev.is_on:
                    await dev.turn_off()
                    await send_discord_message("Radiator turned off")
        except Exception as e:
            log_device_error(ip, e)
            return False
    return True


async def turn_off_desktop_plugs_if_no_power_KP125M(
    ip_list: list[str], excluded_devices: list[str] | set[str] | None = None
) -> bool:
    excluded = set(
        CONFIG.RADIATOR_POWEROFF_EXCLUDED_DEVICES
        if excluded_devices is None
        else excluded_devices
    )
    all_off = True
    for ip in ip_list:
        try:
            async with managed_device_connection(connect_to_kp125m_device, ip) as dev:
                if should_manage_plug(dev):
                    if dev.alias in excluded:
                        LOGGER.info(
                            f"Skipping poweroff for excluded plug {dev.alias}"
                        )
                        continue
                    if dev.is_on:
                        device_energy = dev.modules[Module.Energy]
                        if (
                            device_energy.current_consumption
                            < CONFIG.LOW_POWER_THRESHOLD_WATTS
                        ):
                            await dev.turn_off()
                            await send_discord_message(f"Plug {dev.alias} turned off")
                        else:
                            # keep going so later idle plugs still get turned off
                            LOGGER.warning(f"Plug {dev.alias} is still on")
                            all_off = False
        except Exception as e:
            log_device_error(ip, e)
            all_off = False
    return all_off


async def get_metrics_KP125M(ip_list: list[str]) -> dict[Any, Any]:
    output_dict = {}
    for ip in ip_list:
        try:
            async with managed_device_connection(connect_to_kp125m_device, ip) as dev:
                device_alias = dev.alias
                if device_alias is not None:
                    energy = dev.modules[Module.Energy]
                    energy_consumption = energy.current_consumption
                    if energy_consumption is not None:
                        output_dict[device_alias] = int(energy_consumption)
        except Exception as e:
            log_device_error(ip, e)
            continue
    return output_dict


async def collect_metrics():
    polls = [get_metrics_HS300(CONFIG.HS300_IP)] + [
        get_metrics_KP125M([ip]) for ip in CONFIG.KP125M_IPS
    ]
    ips = [CONFIG.HS300_IP, *CONFIG.KP125M_IPS]
    results = await asyncio.gather(
        *[
            asyncio.wait_for(poll, timeout=METRICS_DEVICE_TIMEOUT_SECONDS)
            for poll in polls
        ],
        return_exceptions=True,
    )
    data = {}
    device_status = {}
    for ip, result in zip(ips, results):
        if isinstance(result, BaseException):
            log_device_error(ip, result, context="Metrics poll failed or timed out")
            device_status[ip] = False
        else:
            data.update(result)
            device_status[ip] = bool(result)
    return data, device_status


@app.route("/metrics")
def metrics():
    registry = CollectorRegistry()
    data, device_status = asyncio.run(collect_metrics())
    status_gauge = Gauge(
        name="kasa_device_poll_success",
        documentation="Whether the device returned power readings during this scrape",
        labelnames=["ip"],
        registry=registry,
    )
    for ip, success in device_status.items():
        status_gauge.labels(ip=ip).set(success)

    # gauge for devices
    g = Gauge(
        name=CONFIG.NAME,
        documentation="Power consumption in watts for each device",
        labelnames=["device"],
        unit="watts",
        registry=registry,
    )
    for key, value in data.items():
        g.labels(device=key).set(value)

    # Gauge for electricity price
    price_gauge = Gauge(
        name="electricity_price",
        documentation="Current electricity price in CAD per kWh",
        registry=registry,
    )
    price_gauge.set(TOU_PRICING.get_current_price())
    # LOGGER.info(TOU_PRICING)

    return generate_latest(registry), 200, {"Content-Type": CONTENT_TYPE_LATEST}


async def trigger_power_off_desktops_async(
    excluded_devices: list[str] | set[str] | None = None,
):
    """Execute power off sequence for all devices."""
    await turn_off_desktop_plugs_if_no_power_HS300(
        CONFIG.HS300_IP, excluded_devices=excluded_devices
    )
    await turn_off_desktop_plugs_if_no_power_KP125M(
        CONFIG.KP125M_IPS, excluded_devices=excluded_devices
    )

    desktops_off = (
        await check_all_desktop_plugs_are_off_HS300(
            excluded_devices=excluded_devices
        )
        and await check_all_desktop_plugs_are_off_KP125M(
            CONFIG.KP125M_IPS, excluded_devices=excluded_devices
        )
    )
    if desktops_off:
        await turn_off_radiator_KP125M(CONFIG.KP125M_IPS)
    else:
        LOGGER.warning("Desktops still on — radiator left on")


@app.route("/poweroff", methods=["POST"])
def trigger_power_off():
    try:
        LOGGER.info(
            "Poweroff requested from remote_addr=%s x_forwarded_for=%s user_agent=%s",
            request.remote_addr,
            request.headers.get("X-Forwarded-For"),
            request.headers.get("User-Agent"),
        )
        payload = request.get_json(silent=True)
        excluded_devices = None
        if isinstance(payload, dict) and "exclude" in payload:
            raw_exclude = payload["exclude"]
            if not isinstance(raw_exclude, list) or not all(
                isinstance(d, str) for d in raw_exclude
            ):
                return jsonify(
                    {
                        "status": "failure",
                        "message": "exclude must be a list of device names",
                    }
                ), 400
            excluded_devices = raw_exclude
        asyncio.run(trigger_power_off_desktops_async(excluded_devices=excluded_devices))
        return jsonify({"status": "success", "message": "poweroff success"}), 200
    except Exception as e:
        LOGGER.exception(f"power off error: {e}")
        return jsonify(
            {
                "status": "failure",
                "message": "power off failure",
            }
        ), 400


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=9101)
