#!/usr/bin/env bash
set -euo pipefail

IFACE="${1:?usage: $0 <iface>}"
CONF="/etc/unbound/unbound.conf.d/ipv6-acl.conf"

# Pick first non-deprecated global unicast (2000::/3) IPv6 address on IFACE
ADDR=$(ip -6 -o addr show dev "$IFACE" scope global -deprecated | awk '$4 ~ /^[23]/ {print $4; exit}')
if [[ -z "${ADDR:-}" ]]; then
  exit 0
fi

PREFIX=$(python3 -c "import ipaddress, sys; print(ipaddress.ip_interface(sys.argv[1]).network)" "$ADDR")
DESIRED=$(printf "server:\n\taccess-control: %s allow\n" "$PREFIX")

if [[ -f "$CONF" ]] && [[ "$(cat "$CONF")" == "$DESIRED" ]]; then
  exit 0
fi

TMP=$(mktemp)
printf "%s\n" "$DESIRED" > "$TMP"
chmod 644 "$TMP"
mv "$TMP" "$CONF"

unbound-checkconf >/dev/null
systemctl reload-or-restart unbound
logger -t sync-unbound-ipv6-acl "Updated Unbound IPv6 ACL to $PREFIX"
