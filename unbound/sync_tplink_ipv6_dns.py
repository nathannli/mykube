#!/usr/bin/env python3
import argparse
import ipaddress
import json
import os
import ssl
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

IFACE = "enp1s0"
RPI4_IID = "e65f:1ff:fe01:de5d"
MINI_IID = "eaff:1eff:fed2:d4aa"
ROUTER_URL = "http://10.20.0.1"
BAO_ADDR = "https://10.20.0.203:8200"
BAO_SECRET_PATH = "/v1/secret/data/homelab/tplink-router"
BAO_CA_CERT = "/etc/ipv6-dns-sync/openbao-ca.crt"
BAO_TOKEN_FILE = Path("/etc/ipv6-dns-sync/bao-token")
STATE_DIR = Path("/var/lib/ipv6-dns-sync")
LAST_PREFIX_FILE = STATE_DIR / "last-prefix"
LAST_RENEW_FILE = STATE_DIR / "last-token-renew"


def get_current_gua_prefix(iface: str) -> ipaddress.IPv6Network | None:
    out = subprocess.check_output(
        ["ip", "-6", "-o", "addr", "show", "dev", iface, "scope", "global", "-deprecated"],
        text=True,
    )
    for line in out.splitlines():
        parts = line.split()
        if len(parts) < 4:
            continue
        cidr = parts[3]
        if cidr[0] in ("2", "3"):
            return ipaddress.ip_interface(cidr).network
    return None


def make_host_addr(net: ipaddress.IPv6Network, iid: str) -> str:
    prefix_int = int(net.network_address)
    iid_int = int(ipaddress.IPv6Address(f"::{iid}"))
    return str(ipaddress.IPv6Address(prefix_int | iid_int))


def bao_request(method: str, path: str, body: dict | None = None) -> dict:
    token = BAO_TOKEN_FILE.read_text().strip()
    ctx = ssl.create_default_context(cafile=BAO_CA_CERT)
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        f"{BAO_ADDR}{path}",
        data=data,
        method=method,
        headers={
            "X-Vault-Token": token,
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, context=ctx, timeout=10) as resp:
        return json.loads(resp.read().decode())


def maybe_renew_bao_token() -> None:
    now = time.time()
    if LAST_RENEW_FILE.exists() and (now - LAST_RENEW_FILE.stat().st_mtime) < 86400:
        return
    bao_request("POST", "/v1/auth/token/renew-self", {})
    STATE_DIR.mkdir(parents=True, exist_ok=True)
    LAST_RENEW_FILE.touch()


def get_router_password() -> str:
    resp = bao_request("GET", BAO_SECRET_PATH)
    return resp["data"]["data"]["password"]


def verify_dns_server(addr: str, timeout_s: int = 180) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            out = subprocess.check_output(
                ["dig", "+time=2", "+tries=1", f"@{addr}", "mymetabase.internal", "A", "+short"],
                text=True,
                stderr=subprocess.DEVNULL,
            ).strip()
            if out == "10.20.0.167":
                return True
        except subprocess.CalledProcessError:
            pass
        time.sleep(5)
    return False


def same_ipv6(a: str, b: str) -> bool:
    try:
        return ipaddress.IPv6Address(a.strip()) == ipaddress.IPv6Address(b.strip())
    except ValueError:
        return False


def update_router_dns(primary: str, secondary: str, password: str, dry_run: bool = False) -> str:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1280, "height": 1000})
        page = context.new_page()
        page.set_default_timeout(20000)
        try:
            page.goto(f"{ROUTER_URL}/webpages/index.html#/login", wait_until="networkidle")
            pw_box = page.get_by_label("Local Password:")
            pw_box.wait_for(state="visible")
            pw_box.fill(password)
            page.get_by_role("button", name="LOG IN").click()

            # Wait for either dashboard or single-session confirmation modal
            page.wait_for_timeout(1500)
            for confirm_name in ("LOG IN", "OK", "Confirm"):
                dialog_btn = page.locator(".tp-dialog, .su-dialog, [role=dialog]").get_by_role(
                    "button", name=confirm_name
                )
                if dialog_btn.count() > 0 and dialog_btn.first.is_visible():
                    dialog_btn.first.click()
                    break

            page.get_by_role("tab", name="Advanced").wait_for(state="visible")
            page.goto(f"{ROUTER_URL}/webpages/index.html#/ipv6", wait_until="networkidle")

            adv = page.get_by_text("Advanced Settings", exact=True)
            adv.wait_for(state="visible")
            adv.click()

            pri_input = page.get_by_label("Primary DNS:")
            sec_input = page.get_by_label("Secondary DNS:")
            pri_input.wait_for(state="visible")

            cur_pri = pri_input.input_value()
            cur_sec = sec_input.input_value()
            if same_ipv6(cur_pri, primary) and same_ipv6(cur_sec, secondary):
                return f"unchanged (router already has {cur_pri}, {cur_sec})"

            if dry_run:
                return f"dry-run (would change {cur_pri}/{cur_sec} -> {primary}/{secondary})"

            pri_input.fill(primary)
            sec_input.fill(secondary)
            save_btn = page.get_by_role("button", name="SAVE")
            save_btn.click()
            page.wait_for_timeout(4000)
            return f"updated ({cur_pri}/{cur_sec} -> {primary}/{secondary})"
        finally:
            try:
                logout_btn = page.get_by_role("button", name="Log Out")
                if logout_btn.count() > 0 and logout_btn.first.is_visible():
                    logout_btn.first.click()
                    page.wait_for_timeout(500)
            except Exception:
                pass
            browser.close()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--force", action="store_true", help="Check/update router even if prefix unchanged")
    parser.add_argument("--dry-run", action="store_true", help="Log in and check without saving")
    args = parser.parse_args()

    maybe_renew_bao_token()

    net = get_current_gua_prefix(IFACE)
    if net is None:
        print("No global unicast IPv6 prefix found on", IFACE, file=sys.stderr)
        return 1

    prefix_str = str(net)
    last_prefix = LAST_PREFIX_FILE.read_text().strip() if LAST_PREFIX_FILE.exists() else ""
    if not args.force and last_prefix == prefix_str:
        return 0

    primary = make_host_addr(net, RPI4_IID)
    secondary = make_host_addr(net, MINI_IID)

    for label, addr in (("rpi4", primary), ("mini", secondary)):
        if not verify_dns_server(addr, timeout_s=180):
            print(f"Aborting: {label} ({addr}) failed DNS check", file=sys.stderr)
            return 1

    password = get_router_password()
    result = update_router_dns(primary, secondary, password, dry_run=args.dry_run)
    print(f"TP-Link IPv6 DNS sync: {result}")

    if not args.dry_run:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        LAST_PREFIX_FILE.write_text(prefix_str + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
