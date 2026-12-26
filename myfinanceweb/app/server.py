"""Flask server for the finance dashboard, backed by one Postgres database per book."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import psycopg
from flask import Flask, abort, jsonify, request, send_from_directory
from psycopg.rows import dict_row

BOOKS = {"finance": "FINANCE_DATABASE_URL", "parents_finance": "PARENTS_FINANCE_DATABASE_URL"}

# Finance data before 2024 is incomplete and cannot be recovered.
SINCE = {"finance": "2024-01-01"}

SITE_DIR = Path(os.environ.get("SITE_DIR", "/srv/site"))

QUERIES = {
    "expense_types": "SELECT id, type FROM expense_type ORDER BY id",
    "categories": "SELECT id, name FROM categories ORDER BY id",
    "subcategories": "SELECT id, name, category_id, expense_type_id FROM subcategories ORDER BY id",
    "transactions": """
        SELECT id, to_char(date, 'YYYY-MM-DD') AS date, merchant,
               (cost * 100)::bigint AS cost_cents,
               (adjusted_cost * 100)::bigint AS adjusted_cents,
               subcategory_id, comments
        FROM expenses
        WHERE %(since)s::date IS NULL OR date >= %(since)s::date
        ORDER BY id
    """,
}

app = Flask(__name__, static_folder=None)


def _database_url(book: str) -> str:
    url = os.environ.get(BOOKS[book])
    if not url:
        raise RuntimeError(f"{BOOKS[book]} is not set")
    return url


def load_book(book: str) -> dict[str, list[dict[str, Any]]]:
    with psycopg.connect(_database_url(book), connect_timeout=5, row_factory=dict_row) as conn:
        # One snapshot, so no transaction can name a subcategory that an earlier query did not see.
        conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
        return {
            key: conn.execute(query, {"since": SINCE.get(book)} if key == "transactions" else None).fetchall()
            for key, query in QUERIES.items()
        }


def _database_unavailable(action: str, error: Exception):
    # Type only: a psycopg message, and so a traceback, can contain row values.
    app.logger.error("%s failed: %s", action, type(error).__name__)
    return jsonify({"error": "database unavailable"}), 503


@app.get("/")
def index():
    return send_from_directory(SITE_DIR, "index.html")


@app.get("/api/books/<book>")
def api_book(book: str):
    if book not in BOOKS:
        abort(404)
    try:
        return jsonify(load_book(book))
    except Exception as error:
        return _database_unavailable(f"loading {book}", error)


@app.get("/healthz")
def healthz():
    for book in BOOKS:
        try:
            with psycopg.connect(_database_url(book), connect_timeout=5) as conn:
                conn.execute("SELECT 1")
        except Exception as error:
            return _database_unavailable(f"health check of {book}", error)
    return jsonify({"status": "ok"})


@app.get("/<path:filename>")
def site_file(filename: str):
    return send_from_directory(SITE_DIR, filename)


@app.errorhandler(404)
def not_found(error):
    if request.path.startswith("/api/"):
        return jsonify({"error": "not found"}), 404
    return error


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
