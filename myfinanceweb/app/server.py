"""Flask server for the finance dashboard, backed by one Postgres database per book.

Transactions include `source_account`, the stored account code or null when the
account is unknown. It is read-only here: the edit API never writes it and the
finance_web role has no UPDATE grant on that column.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import psycopg
from flask import Flask, abort, jsonify, request, send_from_directory
from psycopg.rows import dict_row
from werkzeug.exceptions import HTTPException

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
               subcategory_id, comments, is_capital, source_account,
               (SELECT json_agg(json_build_object('cents', (amount * 100)::bigint, 'subcategory_id', p.subcategory_id)
                                ORDER BY position)
                FROM expense_splits p WHERE p.expense_id = expenses.id) AS splits
        FROM expenses
        WHERE %(since)s::date IS NULL OR date >= %(since)s::date
        ORDER BY id
    """,
}

CONTRIBUTION_QUERIES = {
    "rooms": """
        SELECT plan, tax_year, (room * 100)::bigint AS room_cents
        FROM contribution_room
        ORDER BY tax_year DESC, plan
    """,
    "entries": """
        SELECT id, to_char(date, 'YYYY-MM-DD') AS date, plan, account, account_name, tax_year,
               (amount * 100)::bigint AS amount_cents
        FROM registered_contributions
        ORDER BY date DESC, id DESC
    """,
}

HAS_CONTRIBUTIONS = """
    SELECT to_regclass('public.contribution_room') IS NOT NULL
       AND to_regclass('public.registered_contributions') IS NOT NULL AS ok
"""

# Updates no row when the row is missing or no longer matches the `from` values.
EDIT = """
    UPDATE expenses e
    SET subcategory_id = s.id, category_id = s.category_id,
        adjusted_cost = NULLIF(%(to_cents)s::numeric / 100, e.cost),
        comments = %(to_comments)s,
        is_capital = %(to_capital)s
    FROM subcategories s
    WHERE s.id = %(to_subcategory)s AND e.id = %(id)s
      AND e.subcategory_id = %(from_subcategory)s
      AND e.adjusted_cost IS NOT DISTINCT FROM %(from_cents)s::numeric / 100
      AND e.comments IS NOT DISTINCT FROM %(from_comments)s::text
      AND e.is_capital = %(from_capital)s
"""

SPLITS = "SELECT (amount * 100)::bigint, subcategory_id FROM expense_splits WHERE expense_id = %s ORDER BY position"

MAX_CHANGES = 500
MAX_PARTS = 20
MAX_CENTS = 9_999_999_999  # numeric(10,2)
MAX_COMMENT = 1000

app = Flask(__name__, static_folder=None)


class BadChange(ValueError):
    """The request is malformed or names an unknown subcategory."""


class Conflict(Exception):
    """A row is missing or no longer matches `from`."""


def _database_url(book: str) -> str:
    url = os.environ.get(BOOKS[book])
    if not url:
        raise RuntimeError(f"{BOOKS[book]} is not set")
    return url


def load_book(book: str) -> dict[str, Any]:
    with psycopg.connect(_database_url(book), connect_timeout=5, row_factory=dict_row) as conn:
        # One snapshot, so no transaction can name a subcategory that an earlier query did not see.
        conn.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
        data: dict[str, Any] = {
            key: conn.execute(query, {"since": SINCE.get(book)} if key == "transactions" else None).fetchall()
            for key, query in QUERIES.items()
        }
        has_contributions = conn.execute(HAS_CONTRIBUTIONS).fetchone()["ok"]
        data["contributions"] = (
            {key: conn.execute(query).fetchall() for key, query in CONTRIBUTION_QUERIES.items()}
            if has_contributions
            else None
        )
        return data


def _parse_splits(splits: object) -> list[tuple[int, int]]:
    """Return (cents, subcategory_id) of each part. An expense that is not split has none."""
    if splits is None:
        return []
    if not isinstance(splits, list) or not 2 <= len(splits) <= MAX_PARTS:
        raise BadChange(f"splits must be null or a list of 2 to {MAX_PARTS} parts")
    parts = []
    for part in splits:
        if not isinstance(part, dict) or any(type(part.get(key)) is not int for key in ("cents", "subcategory_id")):
            raise BadChange("a part needs cents and subcategory_id, both integers")
        if not 0 < abs(part["cents"]) <= MAX_CENTS:
            raise BadChange("the cents of a part must not be 0 and must fit the column")
        parts.append((part["cents"], part["subcategory_id"]))
    return parts


def parse_changes(body: object) -> list[dict[str, Any]]:
    """Return the parameters of EDIT for each change."""
    changes = body.get("changes") if isinstance(body, dict) else None
    if not isinstance(changes, list) or not 1 <= len(changes) <= MAX_CHANGES:
        raise BadChange(f"changes must be a list of 1 to {MAX_CHANGES} items")
    try:
        parsed = [
            {
                "id": change["id"],
                "from_subcategory": change["from"]["subcategory_id"],
                "from_cents": change["from"]["adjusted_cents"],
                "from_comments": change["from"]["comments"],
                "from_splits": _parse_splits(change["from"]["splits"]),
                "from_capital": change["from"]["is_capital"],
                "to_subcategory": change["to"]["subcategory_id"],
                "to_cents": change["to"]["adjusted_cents"],
                "to_comments": change["to"]["comments"],
                "to_splits": _parse_splits(change["to"]["splits"]),
                "to_capital": change["to"]["is_capital"],
            }
            for change in changes
        ]
    except (KeyError, TypeError):
        raise BadChange(
            "a change needs id, from and to, each with subcategory_id, adjusted_cents, comments, splits and is_capital"
        ) from None
    for change in parsed:
        # type() and not isinstance(), because True is an int.
        if any(type(change[key]) is not int for key in ("id", "from_subcategory", "to_subcategory")):
            raise BadChange("id and subcategory_id must be integers")
        if any(type(change[key]) is not bool for key in ("from_capital", "to_capital")):
            raise BadChange("is_capital must be a boolean")
        for cents in (change["from_cents"], change["to_cents"]):
            if cents is not None and (type(cents) is not int or abs(cents) > MAX_CENTS):
                raise BadChange("adjusted_cents must be null or whole cents that fit the column")
        for comments in (change["from_comments"], change["to_comments"]):
            # Postgres text cannot hold a NUL character.
            if comments is not None and (
                not isinstance(comments, str) or len(comments) > MAX_COMMENT or "\0" in comments
            ):
                raise BadChange(f"comments must be null or text of at most {MAX_COMMENT} characters")
    if len({change["id"] for change in parsed}) != len(parsed):
        raise BadChange("an id is repeated")
    return parsed


def _apply_splits(conn: psycopg.Connection, change: dict[str, Any]) -> None:
    """Replace the parts of an expense. EDIT has locked its row, so no other edit can change them meanwhile."""
    before, after = change["from_splits"], change["to_splits"]
    if conn.execute(SPLITS, (change["id"],)).fetchall() != before:
        raise Conflict
    if (before, change["from_cents"]) == (after, change["to_cents"]):
        return
    if after:
        total = conn.execute(
            "SELECT (COALESCE(adjusted_cost, cost) * 100)::bigint FROM expenses WHERE id = %s", (change["id"],)
        ).fetchone()[0]
        if sum(cents for cents, _ in after) != total:
            raise BadChange("the parts do not add up to the amount")
    if before != after:
        conn.execute("DELETE FROM expense_splits WHERE expense_id = %s", (change["id"],))
        for position, (cents, subcategory_id) in enumerate(after):
            conn.execute(
                "INSERT INTO expense_splits (expense_id, position, subcategory_id, amount)"
                " VALUES (%s, %s, %s, %s::numeric / 100)",
                (change["id"], position, subcategory_id, cents),
            )


def apply_changes(book: str, changes: list[dict[str, Any]]) -> int:
    """Apply all changes, or none when one of them raises."""
    # Without a lock timeout, a row locked by another session would block the edit forever.
    with psycopg.connect(_database_url(book), connect_timeout=5, options="-c lock_timeout=5s") as conn:
        known = {row[0] for row in conn.execute("SELECT id FROM subcategories")}
        used = {change["to_subcategory"] for change in changes}
        used |= {subcategory_id for change in changes for _, subcategory_id in change["to_splits"]}
        if not used <= known:
            raise BadChange("unknown subcategory")
        for change in changes:
            if conn.execute(EDIT, change).rowcount != 1:
                raise Conflict
            _apply_splits(conn, change)
    return len(changes)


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


@app.post("/api/books/<book>/edit")
def api_edit(book: str):
    if book not in BOOKS:
        abort(404)
    # Only the host counts: Traefik ends TLS, so the page's https is http here.
    if request.headers.get("Origin") not in (f"https://{request.host}", f"http://{request.host}"):
        abort(403)
    try:
        return jsonify({"updated": apply_changes(book, parse_changes(request.get_json(silent=True)))})
    except BadChange as error:
        return jsonify({"error": str(error)}), 400
    except Conflict:
        return jsonify({"error": "a transaction changed or no longer exists"}), 409
    except Exception as error:
        return _database_unavailable(f"editing {book}", error)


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


@app.errorhandler(HTTPException)
def http_error(error):
    if request.path.startswith("/api/"):
        # Keeps the error's own headers, such as Allow on a 405.
        response = error.get_response()
        response.data = jsonify({"error": error.name.lower()}).data
        response.content_type = "application/json"
        return response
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
