"""Flask server for the condo listings site backed by Postgres."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg
from flask import Flask, jsonify, request, send_from_directory
from psycopg.rows import dict_row

BUILDING = "488 University Avenue"
LISTING_TYPE = "both"
PREFERRED_SOURCE = "both"

SITE_DIR = Path(os.environ.get("SITE_DIR", "/srv/site"))

app = Flask(__name__, static_folder=None)


def _database_url() -> str:
    url = os.environ.get("CONDO_DATABASE_URL")
    if not url:
        raise RuntimeError("CONDO_DATABASE_URL is not set")
    return url


def _iso_datetime(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        parsed = value
    else:
        try:
            parsed = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat()


def _json_value(value: Any, fallback: Any) -> Any:
    if value is None:
        return fallback
    if isinstance(value, str):
        try:
            return json.loads(value)
        except json.JSONDecodeError:
            return fallback
    return value


def _listing_from_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "source": row["source"],
        "source_url": row["source_url"],
        "source_page": row["source_page"],
        "url": row["url"],
        "title": row["title"],
        "price": row["price"],
        "listing_type": row["listing_type"],
        "address": row["address"],
        "beds": row["beds"],
        "baths": row["baths"],
        "parking": row["parking"],
        "area": row["area"],
        "maintenance_fee": row["maintenance_fee"],
        "property_type": row["property_type"],
        "mls_number": row["mls_number"],
        "status": row["status"],
        "image": row["image"],
        "raw_lines": _json_value(row["raw_lines"], []),
        "raw_text": row["raw_text"],
        "scraped_at": _iso_datetime(row["scraped_at"]),
        "price_history": _json_value(row["price_history"], []),
    }


def _resolve_source(cur: psycopg.Cursor) -> str:
    """Use the latest 'both' snapshot source, or the latest source for this scope."""
    cur.execute(
        """
        SELECT source
        FROM condo_snapshots
        WHERE lower(building) = lower(%s)
          AND lower(listing_type) = lower(%s)
        ORDER BY (lower(source) = lower(%s)) DESC, captured_at DESC, id DESC
        LIMIT 1
        """,
        (BUILDING, LISTING_TYPE, PREFERRED_SOURCE),
    )
    row = cur.fetchone()
    return row["source"] if row else PREFERRED_SOURCE


def load_listings() -> dict[str, Any]:
    with psycopg.connect(_database_url(), connect_timeout=5, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            source = _resolve_source(cur)
            cur.execute(
                """
                SELECT id, captured_at, source, building, listing_type
                FROM condo_snapshots
                WHERE lower(source) = lower(%s)
                  AND lower(building) = lower(%s)
                  AND lower(listing_type) = lower(%s)
                ORDER BY captured_at DESC, id DESC
                LIMIT 1
                """,
                (source, BUILDING, LISTING_TYPE),
            )
            snapshot = cur.fetchone()
            if snapshot is None:
                return {
                    "captured_at": None,
                    "source": source,
                    "building": BUILDING,
                    "listing_type": LISTING_TYPE,
                    "listings": [],
                }
            cur.execute(
                """
                SELECT source, source_url, source_page, url, title, price, listing_type,
                       address, beds, baths, parking, area, maintenance_fee, property_type,
                       mls_number, status, image, raw_lines, raw_text, scraped_at,
                       price_history
                FROM condo_listings
                WHERE snapshot_id = %s
                ORDER BY id
                """,
                (snapshot["id"],),
            )
            listings = [_listing_from_row(row) for row in cur.fetchall()]
    return {
        "captured_at": _iso_datetime(snapshot["captured_at"]),
        "source": snapshot["source"],
        "building": snapshot["building"],
        "listing_type": snapshot["listing_type"],
        "listings": listings,
    }


def load_price_trend() -> dict[str, Any]:
    with psycopg.connect(_database_url(), connect_timeout=5, row_factory=dict_row) as conn:
        with conn.cursor() as cur:
            source = _resolve_source(cur)
            cur.execute(
                """
                SELECT payload
                FROM condo_price_trends
                WHERE lower(source) = lower(%s)
                  AND lower(building) = lower(%s)
                  AND lower(listing_type) = lower(%s)
                ORDER BY day
                """,
                (source, BUILDING, LISTING_TYPE),
            )
            points = [_json_value(row["payload"], {}) for row in cur.fetchall()]
    return {
        "source": source,
        "building": BUILDING,
        "listing_type": LISTING_TYPE,
        "points": points,
    }


@app.get("/")
def index():
    return send_from_directory(SITE_DIR, "index.html")


@app.get("/api/listings")
def api_listings():
    try:
        return jsonify(load_listings())
    except Exception:
        app.logger.exception("failed to load listings")
        return jsonify({"error": "database unavailable"}), 503


@app.get("/api/price-trend")
def api_price_trend():
    try:
        return jsonify(load_price_trend())
    except Exception:
        app.logger.exception("failed to load price trend")
        return jsonify({"error": "database unavailable"}), 503


@app.get("/healthz")
def healthz():
    try:
        with psycopg.connect(_database_url(), connect_timeout=5) as conn:
            conn.execute("SELECT 1")
    except Exception:
        app.logger.exception("health check failed")
        return jsonify({"status": "error"}), 503
    return jsonify({"status": "ok"})


@app.get("/<path:filename>")
def site_file(filename: str):
    return send_from_directory(SITE_DIR, filename)


@app.after_request
def cache_headers(response):
    if request.path.startswith("/api/") or request.path == "/healthz":
        response.headers["Cache-Control"] = "no-store"
    else:
        response.headers["Cache-Control"] = "no-cache"
    return response


def main() -> None:
    port = int(os.environ.get("PORT", "8000"))
    app.run(host="0.0.0.0", port=port, threaded=True)


if __name__ == "__main__":
    main()
