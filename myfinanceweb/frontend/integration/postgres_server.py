"""Run the real Flask server on the disposable Postgres of app/test_server.py, for Playwright.

DESTRUCTIVE: setup and /__test__/reset drop the databases `finance` and `parents_finance` on 127.0.0.1:5434.
Require an empty cluster on startup and verify its identity before every reset.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

import psycopg
from flask import jsonify

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "app"))
import server  # noqa: E402
import test_server  # noqa: E402

# libpq reads these, and PGHOSTADDR would send a connection to another server than the URL names.
for name in [name for name in os.environ if name.startswith("PG")]:
    del os.environ[name]


def cluster_id(*, fresh: bool = False) -> str:
    with psycopg.connect(test_server.ADMIN_URL.format("postgres"), connect_timeout=5) as conn:
        if fresh:
            databases = conn.execute("SELECT datname FROM pg_database WHERE NOT datistemplate").fetchall()
            role = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = 'finance_web'").fetchone()
            if databases != [("postgres",)] or role:
                sys.exit("Refusing to initialize tests on a non-empty PostgreSQL cluster.")
        return str(conn.execute("SELECT system_identifier FROM pg_control_system()").fetchone()[0])


@server.app.post("/__test__/reset")
def test_reset():
    if cluster_id() != server.app.config["TEST_CLUSTER_ID"]:
        return jsonify({"error": "Test cluster changed"}), 409
    test_server.setUpModule()
    return jsonify({"status": "ok"})


def main() -> None:
    site = Path(os.environ["SITE_DIR"]).resolve()
    if not (site / "index.html").is_file():
        sys.exit(f"SITE_DIR is missing index.html (run `npm run build`): {site}")
    server.SITE_DIR = site
    # Unconditionally, so an inherited URL of a real database is never used. finance_web keeps the real grants.
    for book, name in server.BOOKS.items():
        os.environ[name] = test_server.WEB_URL.format(book)
    server.app.config["TEST_CLUSTER_ID"] = cluster_id(fresh=True)
    test_server.setUpModule()
    logging.getLogger("werkzeug").setLevel(logging.WARNING)
    server.app.run(host="127.0.0.1", port=int(os.environ["PORT"]), threaded=True, use_reloader=False)


if __name__ == "__main__":
    main()
