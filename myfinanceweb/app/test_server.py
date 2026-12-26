"""API tests. They only ever connect to the disposable Postgres on 127.0.0.1:5434:

docker run --rm -d --name myfinanceweb-test -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5434:5432 postgres:19
"""

import http.client
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

import psycopg
from werkzeug.serving import make_server

import server

HERE = Path(__file__).parent
ADMIN_URL = "postgresql://postgres:postgres@127.0.0.1:5434/{}"
WEB_URL = "postgresql://finance_web:finance_web@127.0.0.1:5434/{}"

FIXTURES = {
    "finance": """
        INSERT INTO expense_type (id, type) VALUES (1, 'variable'), (2, 'fixed');
        INSERT INTO categories (id, name) VALUES (1, 'Food'), (2, 'Home');
        INSERT INTO subcategories (id, name, category_id, expense_type_id)
        VALUES (1, 'Snacks', 1, 1), (2, 'Lease', 2, 2);
        INSERT INTO expenses (id, date, merchant, category_id, subcategory_id, cost, adjusted_cost, comments)
        VALUES (1, '2026-12-01', 'Synthetic Bakery', 1, 1, 12.34, NULL, NULL),
               (2, '2026-12-02', 'Synthetic Refund', 1, 1, -5.10, 0.00, 'paid back'),
               (3, '2026-12-03', 'Synthetic Castle', 2, 2, 99999999.99, 0.29, NULL),
               (4, '2023-12-31', 'Synthetic Old Bakery', 1, 1, 5.00, NULL, NULL),
               (5, '2024-01-01', 'Synthetic New Year Bakery', 1, 1, 4.00, NULL, NULL);
    """,
    "parents_finance": """
        INSERT INTO expense_type (id, type) VALUES (1, 'variable');
        INSERT INTO categories (id, name) VALUES (1, 'Garden');
        INSERT INTO subcategories (id, name, category_id, expense_type_id) VALUES (1, 'Seeds', 1, 1);
        INSERT INTO expenses (id, date, merchant, category_id, subcategory_id, cost)
        VALUES (1, '2026-11-30', 'Synthetic Nursery', 1, 1, 7.00),
               (2, '2023-06-15', 'Synthetic Old Nursery', 1, 1, 3.00);
    """,
}

FINANCE = {
    "expense_types": [{"id": 1, "type": "variable"}, {"id": 2, "type": "fixed"}],
    "categories": [{"id": 1, "name": "Food"}, {"id": 2, "name": "Home"}],
    "subcategories": [
        {"id": 1, "name": "Snacks", "category_id": 1, "expense_type_id": 1},
        {"id": 2, "name": "Lease", "category_id": 2, "expense_type_id": 2},
    ],
    "transactions": [
        {"id": 1, "date": "2026-12-01", "merchant": "Synthetic Bakery", "cost_cents": 1234,
         "adjusted_cents": None, "subcategory_id": 1, "comments": None},
        {"id": 2, "date": "2026-12-02", "merchant": "Synthetic Refund", "cost_cents": -510,
         "adjusted_cents": 0, "subcategory_id": 1, "comments": "paid back"},
        {"id": 3, "date": "2026-12-03", "merchant": "Synthetic Castle", "cost_cents": 9999999999,
         "adjusted_cents": 29, "subcategory_id": 2, "comments": None},
        {"id": 5, "date": "2024-01-01", "merchant": "Synthetic New Year Bakery", "cost_cents": 400,
         "adjusted_cents": None, "subcategory_id": 1, "comments": None},
    ],
}


def setUpModule():
    with psycopg.connect(ADMIN_URL.format("postgres"), autocommit=True) as conn:
        for book in FIXTURES:
            conn.execute(f"DROP DATABASE IF EXISTS {book} WITH (FORCE)")
        conn.execute("DROP ROLE IF EXISTS finance_web")
        conn.execute("CREATE ROLE finance_web LOGIN PASSWORD 'finance_web'")
        for book in FIXTURES:
            conn.execute(f"CREATE DATABASE {book}")
    for book, rows in FIXTURES.items():
        with psycopg.connect(ADMIN_URL.format(book)) as conn:
            conn.execute((HERE / "test_schema.sql").read_text())
            conn.execute((HERE / "../db/grants.sql").read_text())
            conn.execute(rows)


class ServerTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        site = Path(folder.name, "site")
        site.mkdir()
        (site / "index.html").write_text("synthetic page")
        Path(folder.name, "server.py").write_text("outside the site")
        self.patch(mock.patch.object(server, "SITE_DIR", site))
        self.patch(mock.patch.dict(os.environ, {
            name: WEB_URL.format(book) for book, name in server.BOOKS.items()
        }))
        self.client = server.app.test_client()

    def patch(self, patcher):
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_returns_all_rows_of_a_book(self):
        response = self.client.get("/api/books/finance")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json, FINANCE)
        for row in response.json["transactions"]:
            self.assertIs(type(row["cost_cents"]), int)

    def test_each_book_returns_its_own_rows(self):
        response = self.client.get("/api/books/parents_finance")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json["categories"], [{"id": 1, "name": "Garden"}])
        self.assertEqual([row["merchant"] for row in response.json["transactions"]],
                         ["Synthetic Nursery", "Synthetic Old Nursery"])

    def test_finance_returns_only_2024_onwards(self):
        response = self.client.get("/api/books/finance")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["date"] for row in response.json["transactions"]],
                         ["2026-12-01", "2026-12-02", "2026-12-03", "2024-01-01"])

    def test_unknown_api_paths_are_json_404(self):
        for path in ("/api/books/nope", "/api/anything"):
            with self.subTest(path):
                response = self.client.get(path)
                self.assertEqual(response.status_code, 404)
                self.assertEqual(response.json, {"error": "not found"})

    def test_healthz(self):
        response = self.client.get("/healthz")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json, {"status": "ok"})

    def test_healthz_checks_both_databases(self):
        for name in server.BOOKS.values():
            with self.subTest(name), mock.patch.dict(os.environ, {name: WEB_URL.format("missing")}):
                with self.assertLogs():
                    response = self.client.get("/healthz")
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json, {"error": "database unavailable"})

    def test_unreachable_book_is_503(self):
        # An empty URL would otherwise make libpq fall back to its default host.
        for url in (WEB_URL.format("missing"), ""):
            with self.subTest(url), mock.patch.dict(os.environ, {server.BOOKS["finance"]: url}):
                with self.assertLogs():
                    response = self.client.get("/api/books/finance")
                self.assertEqual(response.status_code, 503)
                self.assertEqual(response.json, {"error": "database unavailable"})

    def test_serves_only_files_of_the_site(self):
        for path in ("/", "/index.html"):
            with self.subTest(path), self.client.get(path) as response:
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.text, "synthetic page")
        self.assertEqual(self.client.get("/../server.py").status_code, 404)

    def test_cache_headers(self):
        for path, expected in (("/", "no-cache"), ("/healthz", "no-store"), ("/api/books/finance", "no-store")):
            with self.subTest(path), self.client.get(path) as response:
                self.assertEqual(response.headers["Cache-Control"], expected)

    def test_logs_contain_no_merchant(self):
        # A real server, because the test client never reaches werkzeug's request log.
        live = make_server("127.0.0.1", 0, server.app)
        thread = threading.Thread(target=live.serve_forever)
        thread.start()
        self.addCleanup(live.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(live.shutdown)

        def get(path):
            conn = http.client.HTTPConnection("127.0.0.1", live.server_port, timeout=10)
            try:
                conn.request("GET", path)
                response = conn.getresponse()
                return response.status, response.read().decode()
            finally:
                conn.close()

        failure = psycopg.errors.CheckViolation("Failing row contains (1, Synthetic Bakery, 12.34).")
        with self.assertLogs(level="DEBUG") as logs:
            status, body = get("/api/books/finance")
            self.assertEqual(status, 200)
            self.assertIn("Synthetic Bakery", body)
            with mock.patch.object(psycopg, "connect", side_effect=failure):
                for path in ("/api/books/finance", "/healthz"):
                    status, body = get(path)
                    self.assertEqual(status, 503)
                    self.assertNotIn("Synthetic", body)

        output = "\n".join(logs.output)
        self.assertEqual({record.name for record in logs.records}, {"server", "werkzeug"})
        self.assertIn("CheckViolation", output)
        self.assertNotIn("Synthetic", output)


if __name__ == "__main__":
    unittest.main()
