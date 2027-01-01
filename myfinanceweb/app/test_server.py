"""API tests. They only ever connect to the disposable Postgres on 127.0.0.1:5434:

docker run --rm -d --name myfinanceweb-test -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5434:5432 postgres:19
"""

import http.client
import json
import os
import tempfile
import threading
import time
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
        INSERT INTO expenses (id, date, merchant, category_id, subcategory_id, cost, adjusted_cost, comments, source_account)
        VALUES (1, '2026-12-01', 'Synthetic Bakery', 1, 1, 12.34, NULL, NULL, 'amex'),
               (2, '2026-12-02', 'Synthetic Refund', 1, 1, -5.10, 0.00, 'paid back', 'ws_debit'),
               (3, '2026-12-03', 'Synthetic Castle', 2, 2, 99999999.99, 0.29, NULL, 'ws_credit'),
               (4, '2023-12-31', 'Synthetic Old Bakery', 1, 1, 5.00, NULL, NULL, NULL),
               (5, '2024-01-01', 'Synthetic New Year Bakery', 1, 1, 4.00, NULL, NULL, 'simplii_debit');
        INSERT INTO contribution_room (plan, tax_year, room)
        VALUES ('RRSP', 2026, 60755.00), ('TFSA', 2026, 10685.77);
        INSERT INTO registered_contributions (id, date, plan, account, account_name, tax_year, amount, seq)
        VALUES (1, '2026-04-07', 'RRSP', 'SYNTH-RRSP', 'Synthetic RRSP', 2026, 1656.26, 1),
               (2, '2026-12-14', 'TFSA', 'SYNTH-TFSA', NULL, 2026, 1124.33, 1);
    """,
    "parents_finance": """
        INSERT INTO expense_type (id, type) VALUES (1, 'variable');
        INSERT INTO categories (id, name) VALUES (1, 'Garden');
        INSERT INTO subcategories (id, name, category_id, expense_type_id) VALUES (1, 'Seeds', 1, 1);
        INSERT INTO expenses (id, date, merchant, category_id, subcategory_id, cost, source_account)
        VALUES (1, '2026-11-30', 'Synthetic Nursery', 1, 1, 7.00, 'rogers'),
               (2, '2023-06-15', 'Synthetic Old Nursery', 1, 1, 3.00, NULL);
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
         "adjusted_cents": None, "subcategory_id": 1, "comments": None, "splits": None, "is_capital": False,
         "source_account": "amex"},
        {"id": 2, "date": "2026-12-02", "merchant": "Synthetic Refund", "cost_cents": -510,
         "adjusted_cents": 0, "subcategory_id": 1, "comments": "paid back", "splits": None, "is_capital": False,
         "source_account": "ws_debit"},
        {"id": 3, "date": "2026-12-03", "merchant": "Synthetic Castle", "cost_cents": 9999999999,
         "adjusted_cents": 29, "subcategory_id": 2, "comments": None, "splits": None, "is_capital": False,
         "source_account": "ws_credit"},
        {"id": 5, "date": "2024-01-01", "merchant": "Synthetic New Year Bakery", "cost_cents": 400,
         "adjusted_cents": None, "subcategory_id": 1, "comments": None, "splits": None, "is_capital": False,
         "source_account": "simplii_debit"},
    ],
    "contributions": {
        "rooms": [
            {"plan": "RRSP", "tax_year": 2026, "room_cents": 6075500},
            {"plan": "TFSA", "tax_year": 2026, "room_cents": 1068577},
        ],
        "entries": [
            {"id": 2, "date": "2026-12-14", "plan": "TFSA", "account": "SYNTH-TFSA", "account_name": None,
             "tax_year": 2026, "amount_cents": 112433},
            {"id": 1, "date": "2026-04-07", "plan": "RRSP", "account": "SYNTH-RRSP", "account_name": "Synthetic RRSP",
             "tax_year": 2026, "amount_cents": 165626},
        ],
    },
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
            if book == "finance":
                conn.execute((HERE / "test_contributions_schema.sql").read_text())
            conn.execute((HERE / "../db/grants.sql").read_text())
            conn.execute(rows)


class ServerCase(unittest.TestCase):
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


class ServerTest(ServerCase):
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
        self.assertIsNone(response.json["contributions"])

    def test_finance_returns_only_2024_onwards(self):
        response = self.client.get("/api/books/finance")
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["date"] for row in response.json["transactions"]],
                         ["2026-12-01", "2026-12-02", "2026-12-03", "2024-01-01"])

    def test_source_account_is_returned_for_each_book(self):
        finance = self.client.get("/api/books/finance").json["transactions"]
        self.assertEqual([row["source_account"] for row in finance],
                         ["amex", "ws_debit", "ws_credit", "simplii_debit"])
        parents = self.client.get("/api/books/parents_finance").json["transactions"]
        self.assertEqual([row["source_account"] for row in parents], ["rogers", None])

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


def values(subcategory_id, adjusted_cents=None):
    return {"subcategory_id": subcategory_id, "adjusted_cents": adjusted_cents}


def change(row_id, before, after):
    # Both sides keep the row's comment from EditTest.setUp, no split and non-capital unless a test names others.
    kept = {"comments": "two bags" if row_id == 11 else None, "splits": None, "is_capital": False}
    return {"id": row_id, "from": before and kept | before, "to": after and kept | after}


def split(*parts):
    return {"splits": [{"cents": cents, "subcategory_id": subcategory_id} for cents, subcategory_id in parts]}


class EditTest(ServerCase):
    """Edits rows 11 to 13 of `finance`, which exist only during these tests."""

    def setUp(self):
        super().setUp()
        self.admin = psycopg.connect(ADMIN_URL.format("finance"), autocommit=True)
        self.addCleanup(self.admin.close)
        self.addCleanup(self.admin.execute, "DELETE FROM expenses WHERE id > 10")
        self.admin.execute("""
            INSERT INTO expenses (id, date, merchant, category_id, subcategory_id, cost, adjusted_cost, comments, source_account)
            VALUES (11, '2026-12-04', 'Synthetic Market', 1, 1, 45.00, NULL, 'two bags', 'ws_debit'),
                   (12, '2026-12-04', 'Synthetic Market', 1, 1, 20.00, NULL, NULL, 'amex'),
                   (13, '2026-12-05', 'Synthetic Landlord', 2, 2, 30.00, 10.00, NULL, NULL)
        """)
        self.before = self.rows()

    def rows(self):
        # Straight from the table: the API hides category_id and rows before 2024.
        return {row[0]: tuple(map(str, row[1:])) for row in self.admin.execute("""
            SELECT id, date, merchant, category_id, subcategory_id, cost, adjusted_cost, source_account, comments,
                   is_capital
            FROM expenses
        """)}

    def post(self, body, book="finance", headers={"Origin": "http://localhost"}, **options):
        if not options:
            options = {"json": body}
        return self.client.post(f"/api/books/{book}/edit", headers=headers, **options)

    def edit(self, *changes):
        response = self.post({"changes": list(changes)})
        self.assertEqual((response.status_code, response.json), (200, {"updated": len(changes)}))

    def assert_changed(self, expected):
        self.assertEqual(self.rows(), self.before | expected)

    def assert_refused(self, response, status):
        self.assertEqual(response.status_code, status)
        self.assertEqual(list(response.json), ["error"])
        self.assertEqual(self.rows(), self.before)

    def test_category_edit_changes_only_subcategory_and_its_category(self):
        self.edit(change(11, values(1), values(2)))
        self.assert_changed({11: ("2026-12-04", "Synthetic Market", "2", "2", "45.00", "None", "ws_debit", "two bags", "False")})

    def test_category_edit_keeps_an_adjusted_amount(self):
        self.edit(change(13, values(2, 1000), values(1, 1000)))
        self.assert_changed({13: ("2026-12-05", "Synthetic Landlord", "1", "1", "30.00", "10.00", "None", "None", "False")})

    def test_amount_edit_keeps_the_original_amount(self):
        self.edit(change(11, values(1), values(1, 0)))
        self.assert_changed({11: ("2026-12-04", "Synthetic Market", "1", "1", "45.00", "0.00", "ws_debit", "two bags", "False")})
        row = next(row for row in self.client.get("/api/books/finance").json["transactions"] if row["id"] == 11)
        self.assertEqual((row["cost_cents"], row["adjusted_cents"]), (4500, 0))

    def test_amount_edit_is_exact_to_the_cent(self):
        for cents, stored in ((29, "0.29"), (-1230, "-12.30"), (9999999999, "99999999.99"),
                              (-9999999999, "-99999999.99")):
            with self.subTest(cents):
                self.edit(change(11, values(1), values(1, cents)))
                self.assertEqual(self.rows()[11][5], stored)
                self.edit(change(11, values(1, cents), values(1)))
        self.assert_changed({})

    def test_original_amount_or_null_clears_an_edit(self):
        for cents in (3000, None):
            with self.subTest(cents):
                self.edit(change(13, values(2, 1000), values(2, cents)))
                self.assert_changed({13: ("2026-12-05", "Synthetic Landlord", "2", "2", "30.00", "None", "None", "None", "False")})
                self.edit(change(13, values(2), values(2, 1000)))

    def test_comment_edit_changes_only_the_comment(self):
        for row_id, before, after in ((12, None, "Café <b>50% off</b>"), (11, "two bags", None)):
            with self.subTest(row_id):
                there = change(row_id, values(1) | {"comments": before}, values(1) | {"comments": after})
                self.edit(there)
                self.assert_changed({row_id: (*self.before[row_id][:-2], str(after), "False")})
                self.edit({"id": row_id, "from": there["to"], "to": there["from"]})
                self.assert_changed({})

    def test_capital_edit_changes_only_is_capital(self):
        there = change(11, values(1) | {"is_capital": False}, values(1) | {"is_capital": True})
        self.edit(there)
        self.assert_changed({11: (*self.before[11][:-1], "True")})
        row = next(row for row in self.client.get("/api/books/finance").json["transactions"] if row["id"] == 11)
        self.assertIs(row["is_capital"], True)
        self.edit({"id": 11, "from": there["to"], "to": there["from"]})
        self.assert_changed({})

    def parts(self):
        return self.admin.execute(
            "SELECT expense_id, position, subcategory_id, amount::text FROM expense_splits ORDER BY 1, 2").fetchall()

    def test_split_is_created_changed_and_removed_without_touching_the_expense(self):
        first, second = split((3000, 1), (2000, 2), (-500, 1)), split((29, 2), (4471, 1))
        for before, after, stored in (
            ({}, first, [(11, 0, 1, "30.00"), (11, 1, 2, "20.00"), (11, 2, 1, "-5.00")]),
            (first, second, [(11, 0, 2, "0.29"), (11, 1, 1, "44.71")]),
            (second, first, [(11, 0, 1, "30.00"), (11, 1, 2, "20.00"), (11, 2, 1, "-5.00")]),
            (first, {}, []),
        ):
            self.edit(change(11, values(1) | before, values(1) | after))
            self.assertEqual(self.parts(), stored)
            self.assert_changed({})
            row = next(row for row in self.client.get("/api/books/finance").json["transactions"] if row["id"] == 11)
            self.assertEqual(row["splits"], after.get("splits"))

    def test_split_adds_up_to_the_amount_after_the_change(self):
        parts = split((600, 1), (400, 2))
        self.edit(change(13, values(2, 1000), values(2, 1000) | parts))  # adjusted amount, not cost
        self.edit(change(11, values(1), values(1, 1000) | parts))  # adjusted in the same change
        before = self.parts()
        for name, body in {
            "too little": change(12, values(1), values(1) | split((600, 1), (400, 2))),
            "one cent off": change(12, values(1), values(1) | split((600, 1), (1401, 2))),
            "amount of a split expense": change(13, values(2, 1000) | parts, values(2, 1100) | parts),
            "unknown subcategory": change(12, values(1), values(1) | split((600, 1), (1400, 999))),
        }.items():
            with self.subTest(name):
                good = change(11, values(1, 1000) | parts, values(1))
                response = self.post({"changes": [good, body]})
                self.assertEqual((response.status_code, self.parts()), (400, before))

    def test_split_conflicts_change_nothing(self):
        parts, other = split((3000, 1), (1500, 2)), split((1500, 2), (3000, 1))
        self.edit(change(11, values(1), values(1) | parts))
        before = self.parts()
        for name, stale in {"not split": {}, "other order": other}.items():
            for after in ({}, split((4000, 1), (500, 2)), stale):
                with self.subTest(name, after=after):
                    response = self.post({"changes": [change(11, values(1) | stale, values(1) | after)]})
                    self.assertEqual((response.status_code, self.parts()), (409, before))

    def test_only_one_of_two_splits_at_the_same_moment_is_saved(self):
        # Both requests wait for the same row, so both have sent `from` before either one saves.
        bodies = [split((3000, 1), (1500, 2)), split((2000, 1), (2500, 2))]
        statuses = []

        def send(after):
            with server.app.test_client() as client:
                body = {"changes": [change(11, values(1), values(1) | after)]}
                statuses.append(client.post("/api/books/finance/edit", json=body,
                                            headers={"Origin": "http://localhost"}).status_code)

        with psycopg.connect(ADMIN_URL.format("finance")) as holder:
            holder.execute("SELECT 1 FROM expenses WHERE id = 11 FOR UPDATE")
            threads = [threading.Thread(target=send, args=(after,)) for after in bodies]
            for thread in threads:
                thread.start()
            waiting = "SELECT count(*) FROM pg_stat_activity WHERE usename = 'finance_web' AND wait_event_type = 'Lock'"
            deadline = time.monotonic() + 4
            while self.admin.execute(waiting).fetchone()[0] < 2 and time.monotonic() < deadline:
                time.sleep(0.02)
            self.assertEqual(self.admin.execute(waiting).fetchone()[0], 2)
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(statuses), [200, 409])
        self.assertEqual(len(self.parts()), 2)

    def test_parts_that_do_not_add_up_can_be_kept_or_removed(self):
        # After a change by hand in SQL.
        self.edit(change(11, values(1), values(1) | split((3000, 1), (1500, 2))))
        self.admin.execute("UPDATE expense_splits SET amount = 1 WHERE expense_id = 11 AND position = 0")
        bad = split((100, 1), (1500, 2))
        self.edit(change(11, values(1) | bad, values(2) | bad))
        self.edit(change(11, values(2) | bad, values(1)))
        self.assertEqual(self.parts(), [])
        self.assert_changed({})

    def test_a_used_subcategory_stays_and_parts_go_with_their_expense(self):
        self.edit(change(11, values(1), values(1) | split((3000, 1), (1500, 2))))
        self.admin.execute("DELETE FROM expenses WHERE id = 13")
        self.admin.execute("UPDATE expenses SET subcategory_id = 1 WHERE subcategory_id = 2")
        self.addCleanup(self.admin.execute, "UPDATE expenses SET subcategory_id = 2 WHERE id = 3")
        with self.assertRaises(psycopg.errors.ForeignKeyViolation):
            self.admin.execute("DELETE FROM subcategories WHERE id = 2")
        self.admin.execute("DELETE FROM expenses WHERE id = 11")
        self.assertEqual(self.parts(), [])

    def test_undo_restores_rows_with_different_values(self):
        changes = [change(11, values(1), values(2, 500)), change(13, values(2, 1000), values(1))]
        self.edit(*changes)
        self.assert_changed({
            11: ("2026-12-04", "Synthetic Market", "2", "2", "45.00", "5.00", "ws_debit", "two bags", "False"),
            13: ("2026-12-05", "Synthetic Landlord", "1", "1", "30.00", "None", "None", "None", "False"),
        })
        self.edit(*({"id": c["id"], "from": c["to"], "to": c["from"]} for c in changes))
        self.assert_changed({})

    def test_same_date_and_merchant_can_both_be_zero(self):
        self.edit(change(11, values(1), values(1, 0)), change(12, values(1), values(1, 0)))
        self.assert_changed({
            11: ("2026-12-04", "Synthetic Market", "1", "1", "45.00", "0.00", "ws_debit", "two bags", "False"),
            12: ("2026-12-04", "Synthetic Market", "1", "1", "20.00", "0.00", "amex", "None", "False"),
        })

    def test_conflict_changes_nothing(self):
        # The stale change comes last, so the first two must be rolled back.
        good = [change(11, values(1), values(2)), change(12, values(1), values(1, 0))]
        for name, stale in {
            "category": change(13, values(1, 1000), values(1, 0)),
            "amount": change(13, values(2, 1001), values(1, 0)),
            "amount edited meanwhile": change(13, values(2), values(1, 0)),
            "comment": change(13, values(2, 1000) | {"comments": "stale"}, values(1, 0)),
            "capital": change(13, values(2, 1000) | {"is_capital": True}, values(1, 0)),
            "missing row": change(999, values(1), values(2)),
            "ID beyond bigint": change(10**30, values(1), values(2)),
        }.items():
            with self.subTest(name):
                self.assert_refused(self.post({"changes": [*good, stale]}), 409)

    def test_500_changes_are_accepted(self):
        # Accepted by validation: the rows do not exist, so this is a conflict and not a 400.
        changes = [change(row_id, values(1), values(2)) for row_id in range(1000, 1500)]
        self.assert_refused(self.post({"changes": changes}), 409)

    def test_malformed_changes_are_400(self):
        good = change(11, values(1), values(2))
        bodies = {
            "list": [good],
            "no changes": {},
            "changes is an object": {"changes": good},
            "empty": {"changes": []},
            "501 changes": {"changes": [good, *(change(i, values(1), values(2)) for i in range(1000, 1500))]},
            "repeated ID": {"changes": [good, change(11, values(2), values(1))]},
            "unknown subcategory": {"changes": [good, change(12, values(1), values(999))]},
            "change is not an object": {"changes": [good, 12]},
            "from is not an object": {"changes": [change(11, None, values(2))]},
        }
        for key in good:
            bodies[f"missing {key}"] = {"changes": [{k: v for k, v in good.items() if k != key}]}
        for side in ("from", "to"):
            for key in good[side]:
                short = {k: v for k, v in good[side].items() if k != key}
                bodies[f"missing {side}.{key}"] = {"changes": [good | {side: short}]}
            for cents in (12.5, True, "0", 10000000000, -10000000000):
                bodies[f"{side}.adjusted_cents {cents!r}"] = {"changes": [good | {side: good[side] | values(1, cents)}]}
            for comments in (5, True, ["x"], "x" * 1001, "a\0b"):
                bodies[f"{side}.comments {str(comments)[:9]!r}"] = {
                    "changes": [good | {side: good[side] | {"comments": comments}}]}
            for capital in (None, 0, 1, "false", []):
                bodies[f"{side}.is_capital {capital!r}"] = {
                    "changes": [good | {side: good[side] | {"is_capital": capital}}]}
            good_part = {"cents": 2000, "subcategory_id": 1}
            for name, splits in {
                "text": "x", "object": {}, "empty": [], "one part": [good_part], "21 parts": [good_part] * 21,
                "part is not an object": [good_part, 5], "no cents": [good_part, {"subcategory_id": 1}],
                "no subcategory": [good_part, {"cents": 2500}],
                **{f"cents {cents!r}": [good_part, good_part | {"cents": cents}]
                   for cents in (0, 12.5, True, "5", None, 10000000000)},
                **{f"subcategory {value!r}": [good_part, good_part | {"subcategory_id": value}]
                   for value in (None, True, "1")},
            }.items():
                bodies[f"{side}.splits {name}"] = {"changes": [good | {side: good[side] | {"splits": splits}}]}
            for subcategory_id in (None, True, "1", 1.0):
                bodies[f"{side}.subcategory_id {subcategory_id!r}"] = {"changes": [good | {side: good[side] | values(subcategory_id)}]}
        for row_id in (None, True, "11", 11.0, [11]):
            bodies[f"id {row_id!r}"] = {"changes": [good | {"id": row_id}]}
        for name, body in bodies.items():
            with self.subTest(name):
                self.assert_refused(self.post(body), 400)

    def test_body_that_is_not_json_is_400(self):
        good = json.dumps({"changes": [change(11, values(1), values(2))]})
        for name, options in {
            "invalid": {"data": good[:-1], "content_type": "application/json"},
            "null": {"data": "null", "content_type": "application/json"},
            "no body": {"data": "", "content_type": "application/json"},
            "form content type": {"data": good, "content_type": "text/plain"},
        }.items():
            with self.subTest(name):
                self.assert_refused(self.post(None, **options), 400)

    def test_unknown_book_is_404(self):
        self.assert_refused(self.post({"changes": [change(11, values(1), values(2))]}, book="nope"), 404)

    def test_other_origins_are_403(self):
        body = {"changes": [change(11, values(1), values(2))]}
        for origin in ("https://evil.example", "https://localhost.evil.example", "http://localhost:8080",
                       "null", "", "http://["):
            with self.subTest(origin):
                self.assert_refused(self.post(body, headers={"Origin": origin}), 403)
        with self.subTest("no Origin"):
            self.assert_refused(self.post(body, headers={}), 403)

    def test_own_origin_is_accepted(self):
        # Traefik ends TLS, so the page's Origin is https while this server sees http.
        response = self.post({"changes": [change(11, values(1), values(2))]},
                             headers={"Origin": "https://myfinance.internal", "Host": "myfinance.internal"})
        self.assertEqual((response.status_code, response.json), (200, {"updated": 1}))
        self.assert_changed({11: ("2026-12-04", "Synthetic Market", "2", "2", "45.00", "None", "ws_debit", "two bags", "False")})

    def test_edit_writes_only_the_named_book(self):
        response = self.post({"changes": [change(1, values(1), values(1, 0))]}, book="parents_finance")
        with psycopg.connect(ADMIN_URL.format("parents_finance")) as conn:
            stored = conn.execute("SELECT adjusted_cost::text FROM expenses WHERE id = 1").fetchone()
            conn.execute("UPDATE expenses SET adjusted_cost = NULL")
        self.assertEqual((response.status_code, stored), (200, ("0.00",)))
        self.assert_changed({})

    def test_database_failure_is_503_without_row_values(self):
        body = {"changes": [change(11, values(1), values(2))]}
        failure = psycopg.errors.CheckViolation("Failing row contains (11, Synthetic Market, 45.00).")
        with self.assertLogs(level="DEBUG") as logs, mock.patch.object(psycopg, "connect", side_effect=failure):
            response = self.post(body)
        self.assertEqual(response.json, {"error": "database unavailable"})
        self.assertNotIn("Synthetic", "\n".join(logs.output))
        self.assert_refused(response, 503)

    def test_locked_row_is_503_and_changes_nothing(self):
        # Takes 5 seconds. Without a lock timeout, Postgres ends the holder after 15, so the edit fails this test
        # by succeeding instead of waiting forever.
        with psycopg.connect(ADMIN_URL.format("finance"),
                             options="-c idle_in_transaction_session_timeout=15s") as holder:
            holder.execute("SELECT 1 FROM expenses WHERE id = 12 FOR UPDATE")
            with self.assertLogs() as logs:
                response = self.post({"changes": [change(11, values(1), values(2)), change(12, values(1), values(2))]})
            self.assertIn("LockNotAvailable", "\n".join(logs.output))
            self.assert_refused(response, 503)

    def test_wrong_method_is_json_405(self):
        response = self.client.post("/api/books/finance")
        self.assert_refused(response, 405)
        self.assertIn("GET", response.headers["Allow"])

    def test_finance_web_cannot_write_anything_else(self):
        for statement in (
            "INSERT INTO expenses (date, merchant, category_id, subcategory_id, cost)"
            " VALUES ('2026-12-06', 'Synthetic Kiosk', 1, 1, 1.00)",
            "DELETE FROM expenses WHERE id = 11",
            "UPDATE expenses SET cost = 0 WHERE id = 11",
            "UPDATE expenses SET source_account = 'ws_credit' WHERE id = 11",
            "UPDATE expense_splits SET amount = 1",
            "INSERT INTO merchant_name_auto_match (merchant_name, merchant_category, merchant_subcategory)"
            " VALUES ('Synthetic Kiosk', 'Food', 'Snacks')",
            "UPDATE contribution_room SET room = 0 WHERE plan = 'TFSA'",
            "INSERT INTO registered_contributions (date, plan, account, tax_year, amount)"
            " VALUES ('2026-12-20', 'TFSA', 'SYNTH-TFSA', 2026, 10.00)",
        ):
            with self.subTest(statement), psycopg.connect(WEB_URL.format("finance")) as conn:
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    conn.execute(statement)
        self.assert_changed({})


if __name__ == "__main__":
    unittest.main()
