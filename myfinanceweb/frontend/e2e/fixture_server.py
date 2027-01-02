"""Run the real Flask server against in-memory synthetic fixtures for Playwright E2E tests.

Uses myfinanceweb/app/server.py directly for routing, static serving, Origin checks,
change parsing, error responses, and Cache-Control headers. Never connects to PostgreSQL.
"""

from __future__ import annotations

import copy
import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

from flask import jsonify, request

ROOT = Path(__file__).resolve().parents[2]
APP_DIR = ROOT / "app"
FIXTURES_PATH = Path(__file__).resolve().parent / "fixtures.json"

sys.path.insert(0, str(APP_DIR))
import server  # noqa: E402

SITE_DIR = Path(os.environ.get("SITE_DIR", str(ROOT / "frontend" / "dist"))).resolve()
if not (SITE_DIR / "index.html").is_file():
    raise SystemExit(f"SITE_DIR is missing index.html: {SITE_DIR}")
server.SITE_DIR = SITE_DIR

_INITIAL_FIXTURES = json.loads(FIXTURES_PATH.read_text(encoding="utf-8"))
_lock = threading.Lock()
_books: dict[str, dict[str, Any]] = copy.deepcopy(_INITIAL_FIXTURES)
_control: dict[str, Any] = {
    "fail_next_load": None,
    "fail_next_edit": False,
    "conflict_next_edit": False,
    "delay_ms": {},
    "last_edit": None,
}


def _reset_state() -> None:
    global _books
    with _lock:
        _books = copy.deepcopy(_INITIAL_FIXTURES)
        _control["fail_next_load"] = None
        _control["fail_next_edit"] = False
        _control["conflict_next_edit"] = False
        _control["delay_ms"] = {}
        _control["last_edit"] = None


def _splits_tuples(splits: list[dict[str, Any]] | None) -> list[tuple[int, int]]:
    if splits is None:
        return []
    return [(part["cents"], part["subcategory_id"]) for part in splits]


def _load_book_fixture(book: str) -> dict[str, Any]:
    with _lock:
        delay_ms = _control["delay_ms"].pop(book, 0)
        fail_book = _control["fail_next_load"]
        if fail_book == book or fail_book == "*":
            _control["fail_next_load"] = None
            raise RuntimeError("injected load failure")
        payload = copy.deepcopy(_books[book])
    if delay_ms > 0:
        time.sleep(delay_ms / 1000.0)
    return payload


def _apply_changes_fixture(book: str, changes: list[dict[str, Any]]) -> int:
    with _lock:
        if _control["fail_next_edit"]:
            _control["fail_next_edit"] = False
            raise RuntimeError("injected edit failure")
        if _control["conflict_next_edit"]:
            _control["conflict_next_edit"] = False
            raise server.Conflict

        data = _books[book]
        known = {row["id"] for row in data["subcategories"]}
        used = {change["to_subcategory"] for change in changes}
        used |= {sub_id for change in changes for _, sub_id in change["to_splits"]}
        if not used <= known:
            raise server.BadChange("unknown subcategory")

        tx_by_id = {tx["id"]: tx for tx in data["transactions"]}
        staged: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for change in changes:
            tx = tx_by_id.get(change["id"])
            if tx is None:
                raise server.Conflict
            if (
                tx["subcategory_id"] != change["from_subcategory"]
                or tx["adjusted_cents"] != change["from_cents"]
                or tx["comments"] != change["from_comments"]
                or tx["is_capital"] != change["from_capital"]
                or _splits_tuples(tx["splits"]) != change["from_splits"]
            ):
                raise server.Conflict

            to_cents = change["to_cents"]
            stored_adjusted = None if to_cents == tx["cost_cents"] else to_cents
            after = change["to_splits"]
            before = change["from_splits"]
            if (before, change["from_cents"]) != (after, to_cents) and after:
                total = tx["cost_cents"] if stored_adjusted is None else stored_adjusted
                if sum(cents for cents, _ in after) != total:
                    raise server.BadChange("the parts do not add up to the amount")

            staged.append(
                (
                    tx,
                    {
                        "subcategory_id": change["to_subcategory"],
                        "adjusted_cents": stored_adjusted,
                        "comments": change["to_comments"],
                        "is_capital": change["to_capital"],
                        "splits": (
                            [{"cents": cents, "subcategory_id": sub_id} for cents, sub_id in after]
                            if after
                            else None
                        ),
                    },
                )
            )

        for tx, patch in staged:
            tx.update(patch)
        _control["last_edit"] = {"book": book, "body": copy.deepcopy(request.get_json(silent=True))}
        return len(changes)


server.load_book = _load_book_fixture
server.apply_changes = _apply_changes_fixture


@server.app.post("/__test__/reset")
def test_reset():
    _reset_state()
    return jsonify({"status": "ok"})


@server.app.post("/__test__/control")
def test_control():
    body = request.get_json(silent=True) or {}
    with _lock:
        if "fail_next_load" in body:
            _control["fail_next_load"] = body["fail_next_load"]
        if "fail_next_edit" in body:
            _control["fail_next_edit"] = bool(body["fail_next_edit"])
        if "conflict_next_edit" in body:
            _control["conflict_next_edit"] = bool(body["conflict_next_edit"])
        if "delay_ms" in body and isinstance(body["delay_ms"], dict):
            _control["delay_ms"].update(body["delay_ms"])
    return jsonify({"status": "ok"})


@server.app.get("/__test__/last-edit")
def test_last_edit():
    with _lock:
        return jsonify(_control["last_edit"])


def main() -> None:
    port = int(os.environ.get("PORT", "18000"))
    server.app.run(host="127.0.0.1", port=port, threaded=True, use_reloader=False)


if __name__ == "__main__":
    main()
