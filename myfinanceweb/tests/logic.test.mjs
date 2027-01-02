import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRows, sliceByCapital, dataThrough, dateRangeText, periodOptions, periodRange, comparisonRange, totals, change,
  rankCategories, rankSubcategories, monthlyByYear, yearlyTotals, categoryTrend, pivot, filterRows,
  sourceAccountLabel, sourceAccountOptions, sourceAccountTotals,
  parseCents, formatCents, changesFor, isChanged, splitStatus, undoOf, applyToBook,
  parseRoute, routeHash, contributionYears, contributionThrough, contributionPlans, contributionTotals, monthlyContributions,
  allContributionPlans, yearlyContributions, withFhsaRoom,
} from "../frontend/src/domain/logic.ts";

// Category and subcategory ids overlap on purpose, as they do in the database.
const HOME = 1, FOOD = 2, TRAVEL = 3;
const RENT = 1, HOME_OTHER = 2, GROCERY = 3, FOOD_OTHER = 4, RAIL = 5;

const tx = (id, date, cost_cents, subcategory_id, extra = {}) =>
  ({ id, date, merchant: "Example Shop", cost_cents, adjusted_cents: null, subcategory_id, comments: null, splits: null, is_capital: false, source_account: null, ...extra });

const book = (...transactions) => ({
  expense_types: [{ id: 1, type: "Variable" }, { id: 2, type: "Fixed" }],
  categories: [{ id: HOME, name: "Home" }, { id: FOOD, name: "Food" }, { id: TRAVEL, name: "Travel" }],
  subcategories: [
    { id: RENT, name: "Rent", category_id: HOME, expense_type_id: 2 },
    { id: HOME_OTHER, name: "Other", category_id: HOME, expense_type_id: 1 },
    { id: GROCERY, name: "Grocery", category_id: FOOD, expense_type_id: 1 },
    { id: FOOD_OTHER, name: "Other", category_id: FOOD, expense_type_id: 1 },
    { id: RAIL, name: "Rail", category_id: TRAVEL, expense_type_id: 1 },
  ],
  transactions,
});

const rowsOf = (...transactions) => buildRows(book(...transactions));
const changeFor = (row, values) => changesFor([row], values)[0];
const ids = (rows) => rows.map((row) => row.id);
const T = "2026-12-18";
const DEC = { start: "2026-12-01", end: "2026-12-31" };
const NOV = { start: "2026-11-01", end: "2026-11-30" };

test("buildRows: an adjustment to 0 counts, a null adjustment falls back to cost", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 1234, GROCERY),
    tx(2, "2026-12-02", 4500, RAIL, { adjusted_cents: 0 }),
  );
  assert.equal(rows[0].cents, 0);
  assert.equal(rows[1].cents, 1234);
});

test("buildRows: full row shape, with the type in lower case", () => {
  assert.deepEqual(rowsOf(tx(7, "2026-12-02", 4500, RENT, { adjusted_cents: 4000, comments: "note" })), [{
    id: 7, key: "7", part: null, splits: null, badSplit: false, totalCents: 4000, ownSubcategoryId: RENT,
    date: "2026-12-02", month: "2026-12", year: "2026", merchant: "Example Shop",
    sourceAccount: null, sourceAccountLabel: "Unknown", comments: "note", isCapital: false,
    costCents: 4500, adjustedCents: 4000, cents: 4000, subcategoryId: RENT, subcategory: "Rent",
    categoryId: HOME, category: "Home", label: "Home / Rent", type: "fixed",
  }]);
});

test("sourceAccountLabel: registered codes, the Amex import type, raw fallback and Unknown", () => {
  for (const [code, label] of [
    ["amex", "Amex"], ["amex_annual", "Amex"], ["ws_debit", "Wealthsimple Debit"], ["ws_credit", "Wealthsimple Credit"],
    ["simplii_debit", "Simplii Debit"], ["rogers", "Rogers Mastercard"], ["simplii_visa", "Simplii Visa"], ["bmo", "BMO"],
    ["canadian_tire", "Canadian Tire"], ["cibc_mc", "CIBC Mastercard"], ["rbc_cc", "RBC Credit Card"],
    ["td_debit", "TD Debit"], ["td_visa", "TD Visa"], ["new_card", "new_card"], [null, "Unknown"], [undefined, "Unknown"],
  ]) assert.equal(sourceAccountLabel(code), label, String(code));
});

test("buildRows: rows and every split part carry the transaction's raw source and label", () => {
  const rows = buildRows(book(
    tx(1, "2026-12-01", 700, RAIL, { source_account: "amex" }),
    tx(2, "2026-12-02", 10000, HOME_OTHER, { splits: SPLITS, source_account: "ws_credit" }),
    tx(3, "2026-12-02", 300, RAIL, { source_account: null }),
  ));
  assert.deepEqual(rows.map((row) => [row.key, row.sourceAccount, row.sourceAccountLabel]), [
    ["3", null, "Unknown"],
    ["2", "ws_credit", "Wealthsimple Credit"], ["2-1", "ws_credit", "Wealthsimple Credit"], ["2-2", "ws_credit", "Wealthsimple Credit"],
    ["1", "amex", "Amex"],
  ]);
  // The split's parts share one source and are still counted once each, as before.
  assert.deepEqual(totals(rows, DEC), { count: 5, total: 11000, fixed: 5000, variable: 6000 });
  assert.deepEqual(filterRows(rows, { source: "ws_credit" }).map((row) => row.key), ["2", "2-1", "2-2"]);
  assert.deepEqual(filterRows(rows, { source: "Amex" }).map((row) => row.key), ["1"]);
  assert.deepEqual(filterRows(rows, { source: "Unknown" }).map((row) => row.key), ["3"]);
});

test("buildRows: newest date first, then highest id", () => {
  const rows = rowsOf(
    tx(9, "2026-12-01", 1, RENT), tx(10, "2026-12-02", 1, RENT), tx(11, "2026-12-01", 1, RENT), tx(2, "2027-01-01", 1, RENT),
  );
  assert.deepEqual(ids(rows), [2, 10, 11, 9]);
  assert.equal(dataThrough(rows), "2027-01-01");
});

for (const [period, through, start, end] of [
  ["2026-12", T, "2026-12-01", "2026-12-18"],
  ["2026-11", T, "2026-11-01", "2026-11-30"],
  ["2026", T, "2026-01-01", "2026-12-18"],
  ["2025", T, "2025-01-01", "2025-12-31"],
  ["2024-02", T, "2024-02-01", "2024-02-29"],
  ["2000-02", T, "2000-02-01", "2000-02-29"],
  ["2100-02", T, "2100-02-01", "2100-02-28"],
  ["2026-12", null, "2026-12-01", "2026-12-31"],
]) {
  test(`periodRange: ${period} through ${through}`, () => {
    assert.deepEqual(periodRange(period, through), { start, end });
  });
}

for (const [period, mode, through, start, end] of [
  ["2026-12", "last_year", T, "2025-12-01", "2025-12-18"],
  ["2026-12", "previous", T, "2026-11-01", "2026-11-18"],
  ["2026", "last_year", T, "2025-01-01", "2025-12-18"],
  ["2026", "previous", T, "2025-01-01", "2025-12-18"],
  ["2026-11", "last_year", T, "2025-11-01", "2025-11-30"],
  ["2026-01", "previous", T, "2025-12-01", "2025-12-31"],
  ["2026-03", "previous", "2026-03-30", "2026-02-01", "2026-02-28"],
  ["2024-02", "last_year", "2024-02-29", "2023-02-01", "2023-02-28"],
  ["2025-02", "last_year", "2025-02-28", "2024-02-01", "2024-02-29"],
  ["2024", "last_year", "2024-02-29", "2023-01-01", "2023-02-28"],
]) {
  test(`comparisonRange: ${period} ${mode} through ${through}`, () => {
    assert.deepEqual(comparisonRange(period, mode, through), { start, end });
  });
}

test("totals: whole cents, a refund lowers the total, range ends are inclusive", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 10, RENT), tx(2, "2026-12-31", 20, GROCERY),
    tx(3, "2026-11-30", 999, GROCERY), tx(4, "2027-01-01", 999, GROCERY),
  );
  assert.deepEqual(totals(rows, DEC), { count: 2, total: 30, fixed: 10, variable: 20 });
  const refunded = rowsOf(tx(1, "2026-12-01", 10, RENT), tx(2, "2026-12-02", 20, GROCERY), tx(3, "2026-12-03", -25, GROCERY));
  assert.deepEqual(totals(refunded, DEC), { count: 3, total: 5, fixed: 10, variable: -5 });
});

test("change: percentage only against a positive base", () => {
  assert.deepEqual(change(150, 100), { cents: 50, percent: 50 });
  assert.deepEqual(change(50, 100), { cents: -50, percent: -50 });
  assert.deepEqual(change(500, 0), { cents: 500, percent: null });
  assert.deepEqual(change(500, null), { cents: null, percent: null });
  assert.deepEqual(change(150, -100), { cents: 250, percent: null });
});

test("rankCategories: highest first, a net refund is present with negative cents", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", -700, RAIL), tx(2, "2026-12-01", 200, RAIL),
    tx(3, "2026-12-01", 100, GROCERY), tx(4, "2026-12-01", 900, RENT),
    tx(5, "2026-11-01", 50, GROCERY),
  );
  assert.deepEqual(rankCategories(rows, DEC, NOV, "all"), [
    { categoryId: HOME, category: "Home", cents: 900, compareCents: 0, change: { cents: 900, percent: null } },
    { categoryId: FOOD, category: "Food", cents: 100, compareCents: 50, change: { cents: 50, percent: 100 } },
    { categoryId: TRAVEL, category: "Travel", cents: -500, compareCents: 0, change: { cents: -500, percent: null } },
  ]);
});

test("rankCategories: nothing at all in the comparison period gives null for every category", () => {
  const rows = rowsOf(tx(1, "2026-12-01", 100, GROCERY), tx(2, "2026-12-01", 900, RENT));
  assert.deepEqual(rankCategories(rows, DEC, NOV, "all").map((c) => [c.compareCents, c.change.cents]), [[null, null], [null, null]]);
});

test("rankCategories: a category with rows only in the comparison period is present with 0", () => {
  const rows = rowsOf(tx(1, "2026-12-01", 100, GROCERY), tx(2, "2026-11-01", 80, RAIL));
  assert.deepEqual(rankCategories(rows, DEC, NOV, "all").map((c) => [c.categoryId, c.cents, c.compareCents]), [[FOOD, 100, 0], [TRAVEL, 0, 80]]);
});

test("rankCategories: the type filter applies to both ranges", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 900, RENT), tx(2, "2026-12-01", 30, HOME_OTHER), tx(3, "2026-12-01", 100, GROCERY),
    tx(4, "2026-11-01", 20, HOME_OTHER),
  );
  const pick = (type) => rankCategories(rows, DEC, NOV, type).map((c) => [c.categoryId, c.cents, c.compareCents]);
  // November has rows, only no fixed ones, so fixed spending there was 0 and not unknown.
  assert.deepEqual(pick("fixed"), [[HOME, 900, 0]]);
  assert.deepEqual(pick("variable"), [[FOOD, 100, 0], [HOME, 30, 20]]);
});

test("rankSubcategories: one category's parts add up to its rankCategories row", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 100, GROCERY), tx(2, "2026-12-02", 300, FOOD_OTHER), tx(3, "2026-12-01", 900, RENT),
    tx(4, "2026-11-01", 50, GROCERY),
  );
  assert.deepEqual(rankSubcategories(rows, DEC, NOV, "all", FOOD), [
    { subcategoryId: FOOD_OTHER, subcategory: "Other", cents: 300, compareCents: 0, change: { cents: 300, percent: null } },
    { subcategoryId: GROCERY, subcategory: "Grocery", cents: 100, compareCents: 50, change: { cents: 50, percent: 100 } },
  ]);
  assert.equal(rankCategories(rows, DEC, NOV, "all").find((c) => c.categoryId === FOOD).cents, 400);
  assert.deepEqual(rankSubcategories(rows, DEC, NOV, "fixed", HOME).map((c) => [c.subcategoryId, c.cents]), [[RENT, 900]]);
});

test("rankSubcategories: rows of another category in the comparison period make a missing one 0, not unknown", () => {
  const rows = rowsOf(tx(1, "2026-12-01", 100, GROCERY), tx(2, "2026-11-01", 900, RENT));
  assert.deepEqual(rankSubcategories(rows, DEC, NOV, "all", FOOD).map((c) => c.compareCents), [0]);
});

test("monthlyByYear: an empty month is null and later months keep their index", () => {
  const rows = rowsOf(
    tx(1, "2026-01-05", 100, RENT), tx(2, "2026-01-06", 50, GROCERY), tx(3, "2026-04-05", 70, RENT),
    tx(4, "2026-05-01", 40, RENT), tx(5, "2026-05-02", -40, RENT),
  );
  const _ = null;
  assert.deepEqual(monthlyByYear(rows), { 2026: [150, _, _, 70, 0, _, _, _, _, _, _, _] });
});

test("a row in a new year adds that year with no other change", () => {
  const before = [tx(1, "2026-12-05", 100, RENT), tx(2, "2025-03-05", 50, GROCERY)];
  const after = [...before, tx(3, "2027-01-02", 70, RENT)];
  assert.deepEqual(monthlyByYear(rowsOf(...after)), {
    ...monthlyByYear(rowsOf(...before)), 2027: [70, ...Array(11).fill(null)],
  });
  assert.deepEqual(periodOptions(rowsOf(...before)), { months: ["2026-12", "2025-03"], years: ["2026", "2025"] });
  assert.deepEqual(periodOptions(rowsOf(...after)), {
    months: ["2027-01", "2026-12", "2025-03"], years: ["2027", "2026", "2025"],
  });
});

test("yearlyTotals: oldest first, split by type", () => {
  const rows = rowsOf(tx(1, "2026-12-05", 100, RENT), tx(2, "2025-03-05", 50, GROCERY), tx(3, "2025-04-05", 7, RENT));
  assert.deepEqual(yearlyTotals(rows), [
    { year: "2025", total: 57, fixed: 7, variable: 50 },
    { year: "2026", total: 100, fixed: 100, variable: 0 },
  ]);
});

test("categoryTrend: 0 in a month with other rows, null in an empty month, other years ignored", () => {
  const rows = rowsOf(
    tx(1, "2026-01-05", 100, RENT), tx(2, "2026-01-06", 5, HOME_OTHER), tx(3, "2026-03-05", 40, GROCERY),
    tx(4, "2025-02-05", 999, RAIL),
  );
  const rest = Array(9).fill(null);
  assert.deepEqual(categoryTrend(rows, "2026"), [
    { categoryId: FOOD, category: "Food", values: [0, null, 40, ...rest] },
    { categoryId: HOME, category: "Home", values: [105, null, 0, ...rest] },
  ]);
});

test("pivot: monthLimit counts calendar months back from the newest, null means all", () => {
  const rows = rowsOf(tx(1, "2026-12-05", 100, RENT), tx(2, "2025-01-05", 60, GROCERY), tx(3, "2024-12-31", 50, RAIL));
  const limited = pivot(rows, 24);
  assert.equal(limited.months.length, 24);
  assert.deepEqual([limited.months[0], limited.months[11], limited.months[12], limited.months[23]], ["2026-12", "2026-01", "2025-12", "2025-01"]);
  assert.deepEqual(limited.columns.map((c) => c.category), ["Food", "Home"]);
  const all = pivot(rows, null);
  assert.equal(all.months.length, 25);
  assert.equal(all.months.at(-1), "2024-12");
  assert.deepEqual(all.columns.map((c) => c.category), ["Food", "Home", "Travel"]);
});

test("pivot: month and year filters select matching months", () => {
  const rows = rowsOf(
    tx(1, "2026-12-05", 100, RENT), tx(2, "2026-11-05", 10, GROCERY),
    tx(3, "2025-12-05", 60, GROCERY), tx(4, "2024-12-31", 50, RAIL),
  );
  const monthOnly = pivot(rows, null, { month: "12" });
  assert.deepEqual(monthOnly.months, ["2026-12", "2025-12", "2024-12"]);
  assert.deepEqual(monthOnly.columns.map((c) => c.category), ["Food", "Home", "Travel"]);

  const yearOnly = pivot(rows, null, { year: "2025" });
  assert.equal(yearOnly.months.length, 12);
  assert.equal(yearOnly.months[0], "2025-12");
  assert.equal(yearOnly.months.at(-1), "2025-01");
  assert.deepEqual(yearOnly.columns.map((c) => c.category), ["Food"]);

  const both = pivot(rows, null, { month: "12", year: "2026" });
  assert.deepEqual(both.months, ["2026-12"]);
  assert.equal(both.cell("2026-12", HOME), 100);
  assert.equal(both.cell("2026-11", HOME), null);
});

test("pivot: months after the newest data in the full book are left out", () => {
  const all = rowsOf(tx(1, "2027-02-05", 100, RENT), tx(2, "2027-01-05", 10, GROCERY), tx(3, "2026-12-05", 60, GROCERY));
  const slice = all.filter((row) => row.categoryId === FOOD);
  assert.deepEqual(pivot(all, null, { year: "2027" }).months, ["2027-02", "2027-01"]);
  assert.deepEqual(pivot(slice, null, { year: "2027" }, all).months, ["2027-02", "2027-01"]);
  assert.equal(pivot(all, null, { year: "2026" }).months.length, 12);
  assert.deepEqual(pivot(all, null, { month: "12" }).months, ["2026-12"]);
  assert.deepEqual(pivot(all, null, { month: "12", year: "2027" }).months, ["2027-12"]);
});

test("pivot: the two Other subcategories stay in separate rows", () => {
  const { columns, cell } = pivot(rowsOf(
    tx(1, "2026-12-05", 100, HOME_OTHER), tx(2, "2026-12-06", 7, FOOD_OTHER), tx(3, "2026-12-07", 20, GROCERY),
    tx(4, "2026-12-08", 3, GROCERY), tx(5, "2026-10-08", 30, RENT), tx(6, "2026-10-09", -30, RENT),
  ), null);
  assert.deepEqual(columns, [
    { categoryId: FOOD, category: "Food", subcategories: [
      { subcategoryId: GROCERY, subcategory: "Grocery" }, { subcategoryId: FOOD_OTHER, subcategory: "Other" },
    ] },
    { categoryId: HOME, category: "Home", subcategories: [
      { subcategoryId: HOME_OTHER, subcategory: "Other" }, { subcategoryId: RENT, subcategory: "Rent" },
    ] },
  ]);
  assert.equal(cell("2026-12", HOME, HOME_OTHER), 100);
  assert.equal(cell("2026-12", FOOD, FOOD_OTHER), 7);
  assert.equal(cell("2026-12", FOOD, GROCERY), 23);
  assert.equal(cell("2026-12", FOOD), 30);
  assert.equal(cell("2026-12", HOME, RENT), null);
  assert.equal(cell("2026-11", HOME), null);
  assert.equal(cell("2026-10", HOME), 0);
});

test("filterRows: the query matches merchant, comment and exact id", () => {
  const rows = rowsOf(
    tx(42, "2026-12-05", 100, RENT, { merchant: "Example Rail" }),
    tx(142, "2026-12-04", 100, RENT, { merchant: null }),
    tx(3, "2026-12-03", 100, RENT, { merchant: "Example Shop" }),
    tx(4, "2026-12-02", 100, RENT, { merchant: "Example Cafe", comments: "from the shop" }),
  );
  assert.deepEqual(ids(filterRows(rows, { query: "SHOP" })), [3, 4]);
  assert.deepEqual(ids(filterRows(rows, { query: " 42 " })), [42]);
  assert.deepEqual(ids(filterRows(rows, { query: "null" })), []);
  assert.deepEqual(ids(filterRows(rows, { query: "", categoryId: null, type: "all" })), [42, 142, 3, 4]);
  assert.deepEqual(ids(filterRows(rows, {})), [42, 142, 3, 4]);
});

test("filterRows: the filters combine, start and end are inclusive", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 1, HOME_OTHER), tx(2, "2026-12-31", 1, HOME_OTHER), tx(3, "2026-11-30", 1, HOME_OTHER),
    tx(4, "2027-01-01", 1, HOME_OTHER), tx(5, "2026-12-15", 1, RENT), tx(6, "2026-12-15", 1, FOOD_OTHER),
  );
  assert.deepEqual(ids(filterRows(rows, DEC)), [2, 6, 5, 1]);
  assert.deepEqual(ids(filterRows(rows, { ...DEC, categoryId: HOME })), [2, 5, 1]);
  assert.deepEqual(ids(filterRows(rows, { ...DEC, categoryId: HOME, type: "variable" })), [2, 1]);
  assert.deepEqual(ids(filterRows(rows, { ...DEC, subcategoryId: HOME_OTHER, query: "shop", type: "variable" })), [2, 1]);
  assert.deepEqual(ids(filterRows(rows, { categoryId: FOOD, subcategoryId: HOME_OTHER })), []);
});

test("filterRows: source matches a code or label, Unknown selects null, and clearing restores every row", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 100, GROCERY, { source_account: "amex" }),
    tx(2, "2026-12-02", 200, GROCERY, { source_account: "ws_debit" }),
    tx(3, "2026-12-03", 300, GROCERY, { source_account: "ws_credit" }),
    tx(4, "2026-12-04", 400, GROCERY, { source_account: null }),
    tx(5, "2026-12-05", 500, GROCERY, { source_account: "new_card" }),
  );
  assert.deepEqual(ids(filterRows(rows, { source: "amex" })), [1]);
  assert.deepEqual(ids(filterRows(rows, { source: "Amex" })), [1]);
  assert.deepEqual(ids(filterRows(rows, { source: "Wealthsimple Debit" })), [2]);
  assert.deepEqual(ids(filterRows(rows, { source: "ws_debit" })), [2]);
  assert.deepEqual(ids(filterRows(rows, { source: "ws_credit" })), [3]);
  assert.deepEqual(ids(filterRows(rows, { source: "Unknown" })), [4]);
  assert.deepEqual(ids(filterRows(rows, { source: "new_card" })), [5]);
  assert.deepEqual(ids(filterRows(rows, { source: "all" })), [5, 4, 3, 2, 1]);
  assert.deepEqual(ids(filterRows(rows, { source: "" })), [5, 4, 3, 2, 1]);
  assert.deepEqual(ids(filterRows(rows, { source: undefined })), [5, 4, 3, 2, 1]);
  assert.deepEqual(ids(filterRows(rows, { source: "Unknown", categoryId: FOOD })), [4]);
});

test("sourceAccountOptions: one option per shown label, Unknown for null, sorted by label", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 100, GROCERY, { source_account: "ws_credit" }),
    tx(2, "2026-12-02", 100, GROCERY, { source_account: "amex" }),
    tx(3, "2026-12-03", 100, GROCERY, { source_account: null }),
    tx(4, "2026-12-04", 100, GROCERY, { source_account: "amex" }),
    tx(5, "2026-12-05", 100, GROCERY, { source_account: "new_card" }),
    tx(6, "2026-12-06", 100, GROCERY, { source_account: "amex_annual" }),
  );
  assert.deepEqual(sourceAccountOptions(rows), [
    { value: "Amex", label: "Amex" }, { value: "new_card", label: "new_card" },
    { value: "Unknown", label: "Unknown" }, { value: "Wealthsimple Credit", label: "Wealthsimple Credit" },
  ]);
  assert.deepEqual(sourceAccountOptions([]), []);
});

test("sourceAccountTotals: same range and cents as totals, groups add up, legacy Amex merges, highest first", () => {
  const rows = rowsOf(
    tx(1, "2026-12-01", 700, RAIL, { source_account: "amex" }),
    tx(2, "2026-12-02", 10000, HOME_OTHER, { splits: SPLITS, source_account: "ws_credit" }),
    tx(3, "2026-12-02", 300, RAIL, { source_account: null }),
    tx(4, "2026-12-03", -200, GROCERY, { source_account: "amex" }),
    tx(5, "2026-11-01", 999, GROCERY, { source_account: "ws_debit" }),
    tx(6, "2026-12-04", 100, GROCERY, { source_account: "amex_annual" }),
  );
  const grouped = sourceAccountTotals(rows, DEC);
  assert.deepEqual(grouped.sources.map(({ source, cents, count, share }) => [source, cents, count, share]), [
    ["Wealthsimple Credit", 10000, 3, (10000 * 100) / 10900],
    ["Amex", 600, 3, (600 * 100) / 10900],
    ["Unknown", 300, 1, (300 * 100) / 10900],
  ]);
  assert.equal(grouped.total, 10900);
  assert.equal(grouped.total, totals(rows, DEC).total);
  assert.equal(grouped.sources.reduce((sum, group) => sum + group.cents, 0), grouped.total);
  // Only the current range is grouped, so November is not in December's breakdown.
  assert.deepEqual(sourceAccountTotals(rows, NOV), {
    total: 999,
    sources: [{ source: "Wealthsimple Debit", cents: 999, count: 1, share: 100 }],
  });
  const refund = rowsOf(tx(9, "2026-12-01", -100, GROCERY, { source_account: "amex" }));
  assert.deepEqual(sourceAccountTotals(refund, DEC).sources.map(({ source, cents, share }) => [source, cents, share]),
    [["Amex", -100, null]]);
  assert.deepEqual(sourceAccountTotals([], DEC), { total: 0, sources: [] });
});

for (const [text, cents] of [
  ["$1,234.50", 123450], ["45", 4500], ["-12.3", -1230], [" 12.34 ", 1234], ["-$5", -500], ["1234567.89", 123456789],
  ["1,234,567", 123456700], ["0", 0], ["-0", 0], ["0.29", 29], ["99,999,999.99", 9999999999], ["-99999999.99", -9999999999],
  ["", null], ["  ", null], ["1.234", null], ["abc", null], ["-", null], ["$", null], ["1e3", null],
  ["100000000", null], ["-100000000", null], ["12,34", null], ["1,2,3", null], ["1234,567", null], ["0,123", null],
]) {
  test(`parseCents: "${text}"`, () => assert.equal(parseCents(text), cents));
}

test("formatCents", () => {
  assert.deepEqual([123450, -1230, 0, -5, 123456789, 9999999999].map(formatCents),
    ["1,234.50", "-12.30", "0.00", "-0.05", "1,234,567.89", "99,999,999.99"]);
});

test("dateRangeText: one day, one month, one year and two years", () => {
  assert.equal(dateRangeText({ start: "2026-12-24", end: "2026-12-24" }), "Dec 24, 2026");
  assert.equal(dateRangeText({ start: "2026-12-01", end: "2026-12-24" }), "Dec 1–24, 2026");
  assert.equal(dateRangeText({ start: "2026-01-01", end: "2026-12-24" }), "Jan 1 – Dec 24, 2026");
  assert.equal(dateRangeText({ start: "2025-12-01", end: "2026-12-24" }), "Dec 1, 2025 – Dec 24, 2026");
});

test("empty book", () => {
  const rows = rowsOf();
  assert.deepEqual(rows, []);
  assert.equal(dataThrough(rows), null);
  assert.deepEqual(periodOptions(rows), { months: [], years: [] });
  for (const limit of [24, null]) {
    const { months, columns, cell } = pivot(rows, limit);
    assert.deepEqual([months, columns, cell("2026-12", HOME)], [[], [], null]);
  }
  assert.deepEqual(totals(rows, DEC), { count: 0, total: 0, fixed: 0, variable: 0 });
  assert.deepEqual([rankCategories(rows, DEC, NOV, "all"), monthlyByYear(rows), yearlyTotals(rows), categoryTrend(rows, "2026")], [[], {}, [], []]);
});

test("changesFor: a missing key keeps the row's value, 0 is a value", () => {
  const [row] = rowsOf(tx(9, "2026-12-01", 4500, GROCERY, { adjusted_cents: 4000 }));
  assert.deepEqual(changeFor(row, { subcategoryId: RAIL }), {
    id: 9,
    from: { subcategory_id: GROCERY, adjusted_cents: 4000, comments: null, splits: null, is_capital: false },
    to: { subcategory_id: RAIL, adjusted_cents: 4000, comments: null, splits: null, is_capital: false },
  });
  assert.deepEqual(changeFor(row, { adjustedCents: 0 }), {
    id: 9,
    from: { subcategory_id: GROCERY, adjusted_cents: 4000, comments: null, splits: null, is_capital: false },
    to: { subcategory_id: GROCERY, adjusted_cents: 0, comments: null, splits: null, is_capital: false },
  });
});

test("changesFor: a comment edit changes only the comment, and undo brings it back", () => {
  const before = book(tx(9, "2026-12-01", 4500, GROCERY, { adjusted_cents: 4000, comments: "old" }));
  for (const comments of ["new", null]) {
    const edit = [changeFor(buildRows(before)[0], { comments })];
    assert.deepEqual(edit[0].to, { ...edit[0].from, comments });
    const after = applyToBook(before, edit);
    assert.equal(buildRows(after)[0].comments, comments);
    assert.deepEqual(applyToBook(after, undoOf(edit)), before);
  }
});

test("changesFor and undo never carry source_account, and applyToBook keeps it", () => {
  const before = book(tx(9, "2026-12-01", 4500, GROCERY, { adjusted_cents: 4000, comments: "old", source_account: "ws_debit" }));
  const [row] = buildRows(before);
  const edit = [changeFor(row, { comments: "new", adjustedCents: 0, isCapital: true, subcategoryId: RAIL })];
  assert.deepEqual(Object.keys(edit[0].from), ["subcategory_id", "adjusted_cents", "comments", "splits", "is_capital"]);
  assert.deepEqual(Object.keys(edit[0].to), ["subcategory_id", "adjusted_cents", "comments", "splits", "is_capital"]);
  const after = applyToBook(before, edit);
  assert.equal(after.transactions[0].source_account, "ws_debit");
  assert.equal(buildRows(after)[0].sourceAccount, "ws_debit");
  assert.deepEqual(applyToBook(after, undoOf(edit)), before);
});

test("changesFor: the original amount and null both clear the edit", () => {
  const [row] = rowsOf(tx(9, "2026-12-01", 4500, GROCERY, { adjusted_cents: 0 }));
  assert.equal(changeFor(row, { adjustedCents: row.costCents }).to.adjusted_cents, null);
  assert.equal(changeFor(row, { adjustedCents: null }).to.adjusted_cents, null);
});

test("undoOf: an amount that was not edited goes back to null, not to the original amount", () => {
  const before = book(tx(9, "2026-12-01", 4500, GROCERY));
  const [row] = buildRows(before);
  const edit = [changeFor(row, { adjustedCents: 0 })];
  assert.deepEqual(undoOf(edit), [{
    id: 9,
    from: { subcategory_id: GROCERY, adjusted_cents: 0, comments: null, splits: null, is_capital: false },
    to: { subcategory_id: GROCERY, adjusted_cents: null, comments: null, splits: null, is_capital: false },
  }]);
  const [edited] = buildRows(applyToBook(before, edit));
  assert.equal(undoOf([changeFor(edited, { adjustedCents: edited.costCents })])[0].from.adjusted_cents, null);
});

test("applyToBook: undo restores rows that had different values", () => {
  const before = book(
    tx(1, "2026-12-01", 100, GROCERY), tx(2, "2026-12-02", 200, RENT, { adjusted_cents: 50 }), tx(3, "2026-12-03", 300, RENT),
  );
  const changes = buildRows(before).filter((row) => row.id !== 3).map((row) => changeFor(row, { subcategoryId: RAIL, adjustedCents: 7 }));
  const after = applyToBook(before, changes);
  assert.deepEqual(after.transactions.map((item) => [item.subcategory_id, item.adjusted_cents]), [[RAIL, 7], [RAIL, 7], [RENT, null]]);
  assert.deepEqual(applyToBook(after, undoOf(changes)), before);
});

test("applyToBook: the rows show the new category, type and cents, and the input book is not changed", () => {
  const before = book(tx(1, "2026-12-01", 100, GROCERY));
  const copy = structuredClone(before);
  const [row] = buildRows(applyToBook(before, [changeFor(buildRows(before)[0], { subcategoryId: RENT, adjustedCents: 0 })]));
  assert.deepEqual([row.label, row.categoryId, row.type, row.cents, row.costCents], ["Home / Rent", HOME, "fixed", 0, 100]);
  assert.deepEqual(before, copy);
});

// Parts of a 100.00 store trip: Grocery, Rent, Grocery again.
const SPLITS = [{ cents: 6000, subcategory_id: GROCERY }, { cents: 5000, subcategory_id: RENT }, { cents: -1000, subcategory_id: GROCERY }];
const splitBook = (extra = {}) => book(
  tx(1, "2026-12-01", 700, RAIL), tx(2, "2026-12-02", 10000, HOME_OTHER, { splits: SPLITS, comments: "trip", ...extra }), tx(3, "2026-12-02", 300, RAIL));

test("split: one row per part, in order, after the newer transaction of the same day", () => {
  const rows = buildRows(splitBook());
  assert.deepEqual(rows.map((row) => [row.key, row.id, row.part, row.cents, row.label, row.type, row.totalCents, row.comments]), [
    ["3", 3, null, 300, "Travel / Rail", "variable", 300, null],
    ["2", 2, 0, 6000, "Food / Grocery", "variable", 10000, "trip"],
    ["2-1", 2, 1, 5000, "Home / Rent", "fixed", 10000, "trip"],
    ["2-2", 2, 2, -1000, "Food / Grocery", "variable", 10000, "trip"],
    ["1", 1, null, 700, "Travel / Rail", "variable", 700, null],
  ]);
});

test("split: moves money between categories and types, and keeps the total", () => {
  const rows = buildRows(splitBook());
  assert.deepEqual(totals(rows, DEC), { count: 5, total: 11000, fixed: 5000, variable: 6000 });
  assert.equal(totals(buildRows(splitBook({ splits: null })), DEC).total, 11000);
  assert.deepEqual(rankCategories(rows, DEC, NOV, "all").map((c) => [c.category, c.cents]), [["Food", 5000], ["Home", 5000], ["Travel", 1000]]);
  assert.deepEqual(filterRows(rows, { categoryId: FOOD }).map((row) => row.cents), [6000, -1000]);
  assert.deepEqual(filterRows(rows, { query: "2" }).map((row) => row.part), [0, 1, 2]);
});

test("split: parts follow the edited amount, and parts that do not add up count as not split", () => {
  const edited = splitBook({ cost_cents: 12000, adjusted_cents: 10000 });
  assert.equal(buildRows(edited).length, 5);
  const [, row] = buildRows(splitBook({ cost_cents: 12000 }));
  assert.deepEqual([row.badSplit, row.part, row.cents, row.label, row.splits], [true, null, 12000, "Home / Other", SPLITS]);
  assert.equal(totals(buildRows(splitBook({ cost_cents: 12000 })), DEC).total, 13000);
});

test("changesFor: ticked parts of one transaction become one change, and other parts stay", () => {
  const before = splitBook();
  const rows = buildRows(before).filter(({ key }) => ["1", "2", "2-2"].includes(key));
  const changes = changesFor(rows, { subcategoryId: RENT });
  assert.deepEqual(changes.map(({ id, to }) => [id, to.subcategory_id, to.splits?.map((part) => part.subcategory_id)]),
    [[2, HOME_OTHER, [RENT, RENT, RENT]], [1, RENT, undefined]]);
  assert.deepEqual(applyToBook(applyToBook(before, changes), undoOf(changes)), before);
  const [one] = changesFor([buildRows(before)[2]], { subcategoryId: RAIL });
  assert.deepEqual(one.to.splits, [SPLITS[0], { cents: 5000, subcategory_id: RAIL }, SPLITS[2]]);
});

test("changesFor: creating, changing and removing a split can be undone, and removing it brings the row back", () => {
  const whole = splitBook({ splits: null });
  const create = [changeFor(buildRows(whole)[1], { splits: SPLITS })];
  const split = applyToBook(whole, create);
  assert.deepEqual(split, splitBook());
  assert.deepEqual(applyToBook(split, undoOf(create)), whole);
  const remove = [changeFor(buildRows(split)[2], { splits: null })];
  assert.deepEqual(applyToBook(split, remove), whole);
  assert.deepEqual(applyToBook(whole, undoOf(remove)), split);
});

test("isChanged", () => {
  const [, row] = buildRows(splitBook());
  assert.equal(isChanged(changeFor(row, { splits: structuredClone(SPLITS) })), false);
  assert.equal(isChanged(changeFor(row, { subcategoryId: GROCERY })), false);
  assert.equal(isChanged(changeFor(row, { splits: SPLITS.toReversed() })), true);
  assert.equal(isChanged(changeFor(row, { comments: "new" })), true);
});

test("splitStatus", () => {
  const part = (cents, subcategory_id = GROCERY) => ({ cents, subcategory_id });
  for (const [parts, total, left, problem] of [
    [[part(6000), part(4000)], 10000, 0, ""],
    [[part(-1200), part(-800)], -2000, 0, ""],
    [[part(10), part(20)], 30, 0, ""],
    [[part(6000), part(null)], 10000, 4000, "Enter an amount like 45.00 for every part."],
    [[part(10000), part(0)], 10000, 0, "No part can be 0.00."],
    [[part(6000), part(4000, null)], 10000, 0, "Choose a category for every part."],
    [[part(6000), part(5000)], 10000, -1000, "The parts must add up to 100.00."],
    [[part(10000)], 10000, 0, "A split needs at least 2 parts."],
  ]) assert.deepEqual(splitStatus(parts, total), { left, problem });
});

test("sliceByCapital: non_capital + capital == all, and split parts inherit isCapital", () => {
  const all = buildRows(book(
    tx(1, "2026-12-01", 1000, GROCERY),
    tx(2, "2026-12-02", 10000, HOME_OTHER, { splits: SPLITS, is_capital: true }),
    tx(3, "2026-12-03", 500, RAIL),
  ));
  const nonCap = sliceByCapital(all, "non_capital");
  const cap = sliceByCapital(all, "capital");
  assert.deepEqual(ids(nonCap), [3, 1]);
  assert.deepEqual(cap.map((r) => [r.id, r.part, r.isCapital]), [[2, 0, true], [2, 1, true], [2, 2, true]]);
  assert.equal(totals(nonCap, DEC).total + totals(cap, DEC).total, totals(all, DEC).total);
  assert.deepEqual(sliceByCapital(all, "all"), all);
});

test("sparse capital slice: compares against 0 when allRows has data in that period, null otherwise", () => {
  const all = buildRows(book(
    tx(1, "2026-11-10", 2000, GROCERY),
    tx(2, "2026-12-05", 5000, GROCERY, { is_capital: true }),
    tx(3, "2025-12-05", 1000, RAIL),
  ));
  const cap = sliceByCapital(all, "capital");
  // Nov 2026 has non-capital rows in allRows -> comparison is 0 (not null)
  const ranked = rankCategories(cap, DEC, NOV, "all", all);
  assert.deepEqual(ranked.map((c) => [c.category, c.cents, c.compareCents]), [["Food", 5000, 0]]);
  // Oct 2026 has no rows in allRows -> comparison is null (unknown)
  const oct = { start: "2026-10-01", end: "2026-10-31" };
  assert.equal(rankCategories(cap, DEC, oct, "all", all)[0].compareCents, null);
  // monthlyByYear fills 0 for months present in allRows and null for absent months
  const monthly = monthlyByYear(cap, all);
  assert.equal(monthly["2026"][10], 0); // Nov
  assert.equal(monthly["2026"][11], 5000); // Dec
  assert.equal(monthly["2026"][9], null); // Oct
  assert.equal(monthly["2025"][11], 0); // Dec 2025
  // yearlyTotals keeps 2025 with 0
  assert.deepEqual(yearlyTotals(cap, all), [
    { year: "2025", total: 0, fixed: 0, variable: 0 },
    { year: "2026", total: 5000, fixed: 0, variable: 5000 },
  ]);
  // categoryTrend uses 0 in Nov (present in allRows) and null in Oct
  const trend = categoryTrend(cap, "2026", all);
  assert.equal(trend[0].values[10], 0);
  assert.equal(trend[0].values[11], 5000);
  assert.equal(trend[0].values[9], null);
});

test("changesFor: isCapital changes whole transaction including all split parts, and undo restores it", () => {
  const before = splitBook();
  const rows = buildRows(before);
  // Ticking parts 0 and 2 of split tx 2 produces one change
  const mark = changesFor([rows[1], rows[3]], { isCapital: true });
  assert.equal(mark.length, 1);
  assert.equal(mark[0].from.is_capital, false);
  assert.equal(mark[0].to.is_capital, true);
  assert.equal(isChanged(mark[0]), true);
  const after = applyToBook(before, mark);
  assert.deepEqual(buildRows(after).filter((r) => r.id === 2).map((r) => r.isCapital), [true, true, true]);
  assert.deepEqual(applyToBook(after, undoOf(mark)), before);
});

test("parseRoute and routeHash: maps book and view hashes cleanly", () => {
  for (const [hash, expected] of [
    ["", { book: "finance", view: "expenses" }],
    ["#finance", { book: "finance", view: "expenses" }],
    ["#finance/expenses", { book: "finance", view: "expenses" }],
    ["#finance/contributions", { book: "finance", view: "contributions" }],
    ["#parents", { book: "parents_finance", view: "expenses" }],
    ["#parents/contributions", { book: "parents_finance", view: "contributions" }],
    ["#unknown/foo", { book: "finance", view: "expenses" }],
  ]) assert.deepEqual(parseRoute(hash), expected);

  assert.equal(routeHash("finance", "expenses"), "#finance");
  assert.equal(routeHash("finance", "contributions"), "#finance/contributions");
  assert.equal(routeHash("parents_finance", "expenses"), "#parents");
  assert.equal(routeHash("parents_finance", "contributions"), "#parents/contributions");
});

const SAMPLE_CONTRIBUTIONS = {
  rooms: [
    { plan: "RRSP", tax_year: 2026, room_cents: 6075500 },
    { plan: "TFSA", tax_year: 2026, room_cents: 1068577 },
    { plan: "TFSA", tax_year: 2025, room_cents: 700000 },
  ],
  entries: [
    { id: 3, date: "2026-11-27", plan: "TFSA", account: "ACC-A", account_name: "Managed TFSA", tax_year: 2026, amount_cents: 150000 },
    { id: 4, date: "2026-11-27", plan: "TFSA", account: "ACC-B", account_name: null, tax_year: 2026, amount_cents: 50000 },
    { id: 2, date: "2026-10-14", plan: "TFSA", account: "ACC-A", account_name: null, tax_year: 2026, amount_cents: 125000 },
    { id: 1, date: "2026-04-07", plan: "RRSP", account: "ACC-R", account_name: "Summit portfolio", tax_year: 2026, amount_cents: 165626 },
    { id: 5, date: "2027-02-15", plan: "RRSP", account: "ACC-R", account_name: "Summit portfolio", tax_year: 2026, amount_cents: 100000 },
  ],
};

test("contributionYears and contributionThrough: unions rooms and entries, newest first", () => {
  assert.deepEqual(contributionYears(null), []);
  assert.equal(contributionThrough(null), null);
  assert.deepEqual(contributionYears(SAMPLE_CONTRIBUTIONS), [2026, 2025]);
  assert.equal(contributionThrough(SAMPLE_CONTRIBUTIONS), "2027-02-15");
  assert.deepEqual(contributionYears({ rooms: [], entries: [{ tax_year: 2027, date: "2027-01-05" }] }), [2027]);
});

test("contributionPlans: orders TFSA before RRSP, computes remaining, percent, accounts, and sorted entries", () => {
  const plans = contributionPlans(SAMPLE_CONTRIBUTIONS, 2026);
  assert.deepEqual(plans.map((p) => p.plan), ["TFSA", "RRSP"]);

  const [tfsa, rrsp] = plans;
  assert.equal(tfsa.roomCents, 1068577);
  assert.equal(tfsa.contributedCents, 325000);
  assert.equal(tfsa.remainingCents, 743577);
  assert.equal(tfsa.over, false);
  assert.equal(tfsa.count, 3);
  assert.deepEqual(tfsa.entries.map((e) => e.id), [4, 3, 2]);
  assert.deepEqual(tfsa.accounts, [
    { account: "Managed TFSA", accountName: "Managed TFSA", amountCents: 275000, count: 2 },
    { account: "ACC-B", accountName: "ACC-B", amountCents: 50000, count: 1 },
  ]);
  assert.deepEqual(tfsa.entries.map((e) => e.accountName), ["ACC-B", "Managed TFSA", "Managed TFSA"]);

  assert.equal(rrsp.contributedCents, 265626);
  assert.equal(rrsp.remainingCents, 5809874);
  assert.deepEqual(rrsp.entries.map((e) => e.id), [5, 1]);

  assert.deepEqual(contributionTotals(plans), {
    contributedCents: 590626,
    roomCents: 7144077,
    remainingCents: 6553451,
    count: 5,
    missingRoomPlans: [],
  });
});

test("contributionPlans: handles missing room, zero deposits, and over-contribution", () => {
  const data = {
    rooms: [
      { plan: "TFSA", tax_year: 2026, room_cents: 100000 },
      { plan: "FHSA", tax_year: 2026, room_cents: 800000 },
    ],
    entries: [
      { id: 1, date: "2026-03-01", plan: "TFSA", account: "A", tax_year: 2026, amount_cents: 125000 },
      { id: 2, date: "2026-03-02", plan: "RRSP", account: "B", tax_year: 2026, amount_cents: 50000 },
    ],
  };
  const plans = contributionPlans(data, 2026);
  assert.deepEqual(plans.map((p) => p.plan), ["TFSA", "RRSP", "FHSA"]);
  const [tfsa, rrsp, fhsa] = plans;
  assert.deepEqual([tfsa.remainingCents, tfsa.over, tfsa.percentUsed], [-25000, true, 125]);
  assert.deepEqual([rrsp.roomCents, rrsp.remainingCents, rrsp.over, rrsp.percentUsed], [null, null, false, null]);
  assert.deepEqual([fhsa.contributedCents, fhsa.remainingCents, fhsa.over, fhsa.percentUsed, fhsa.count], [0, 800000, false, 0, 0]);
  assert.deepEqual(contributionTotals(plans), {
    contributedCents: 175000,
    roomCents: null,
    remainingCents: null,
    count: 2,
    missingRoomPlans: ["RRSP"],
  });
});

test("monthlyContributions: keeps 12 months plus RRSP first-60-days months in next calendar year", () => {
  const monthly = monthlyContributions(SAMPLE_CONTRIBUTIONS, 2026);
  assert.equal(monthly.months.length, 13);
  assert.equal(monthly.months[0], "2026-01");
  assert.equal(monthly.months[11], "2026-12");
  assert.equal(monthly.months[12], "2027-02");
  assert.deepEqual(monthly.series.map((s) => s.plan), ["TFSA", "RRSP"]);
  // Nov 2026 (index 10): 150000 + 50000 TFSA
  assert.equal(monthly.series[0].values[10], 200000);
  // Apr 2026 (index 3): 165626 RRSP
  assert.equal(monthly.series[1].values[3], 165626);
  // Feb 2027 (index 12): 100000 RRSP (first 60 days for 2026 tax year)
  assert.equal(monthly.series[1].values[12], 100000);
  assert.equal(monthly.totals[10], 200000);
  assert.equal(monthly.totals[12], 100000);
});

const MULTI_YEAR_CONTRIBUTIONS = {
  rooms: [
    { plan: "RRSP", tax_year: 2026, room_cents: 6075500 },
    { plan: "TFSA", tax_year: 2026, room_cents: 1068577 },
    { plan: "TFSA", tax_year: 2025, room_cents: 700000 },
  ],
  entries: [
    { id: 1, date: "2025-02-10", plan: "RRSP", account: "ACC-R", account_name: null, tax_year: 2024, amount_cents: 50000 },
    { id: 2, date: "2025-06-01", plan: "TFSA", account: "ACC-A", account_name: "Managed TFSA", tax_year: 2025, amount_cents: 200000 },
    { id: 3, date: "2026-03-01", plan: "TFSA", account: "ACC-A", account_name: null, tax_year: 2026, amount_cents: 150000 },
    { id: 4, date: "2026-04-01", plan: "RRSP", account: "ACC-R", account_name: "Summit portfolio", tax_year: 2026, amount_cents: 100000 },
    { id: 5, date: "2027-02-20", plan: "RRSP", account: "ACC-R", account_name: "Summit portfolio", tax_year: 2026, amount_cents: 25000 },
  ],
};

test("allContributionPlans: totals each plan across all years and breaks it down by tax year", () => {
  assert.deepEqual(allContributionPlans(null), []);
  const plans = allContributionPlans(MULTI_YEAR_CONTRIBUTIONS);
  assert.deepEqual(plans.map((p) => p.plan), ["TFSA", "RRSP"]);
  const [tfsa, rrsp] = plans;

  assert.equal(tfsa.contributedCents, 350000);
  assert.equal(tfsa.count, 2);
  assert.equal(tfsa.roomCents, null);
  assert.equal(tfsa.remainingCents, null);
  assert.deepEqual(tfsa.years, [
    { taxYear: 2026, amountCents: 150000, count: 1 },
    { taxYear: 2025, amountCents: 200000, count: 1 },
  ]);
  assert.deepEqual(tfsa.entries.map((e) => e.id), [3, 2]);
  assert.deepEqual(tfsa.accounts, [{ account: "Managed TFSA", accountName: "Managed TFSA", amountCents: 350000, count: 2 }]);
  assert.deepEqual(tfsa.entries.map((e) => e.accountName), ["Managed TFSA", "Managed TFSA"]);

  // The 2027-02-20 RRSP deposit counts for tax year 2026, not calendar year 2027.
  assert.equal(rrsp.contributedCents, 175000);
  assert.equal(rrsp.count, 3);
  assert.deepEqual(rrsp.years, [
    { taxYear: 2026, amountCents: 125000, count: 2 },
    { taxYear: 2024, amountCents: 50000, count: 1 },
  ]);
  assert.deepEqual(rrsp.entries.map((e) => e.id), [5, 4, 1]);
  assert.deepEqual(rrsp.accounts, [{ account: "Summit portfolio", accountName: "Summit portfolio", amountCents: 175000, count: 3 }]);
  assert.deepEqual(rrsp.entries.map((e) => e.accountName), ["Summit portfolio", "Summit portfolio", "Summit portfolio"]);

  assert.deepEqual(contributionTotals(plans), {
    contributedCents: 525000,
    roomCents: null,
    remainingCents: null,
    count: 5,
    missingRoomPlans: ["TFSA", "RRSP"],
  });
});

test("allContributionPlans: a plan with room but no deposits has no year rows", () => {
  const data = {
    rooms: [
      { plan: "TFSA", tax_year: 2026, room_cents: 100000 },
      { plan: "FHSA", tax_year: 2026, room_cents: 800000 },
    ],
    entries: [],
  };
  const plans = allContributionPlans(data);
  assert.deepEqual(plans.map((p) => p.plan), ["TFSA", "FHSA"]);
  assert.deepEqual([plans[0].contributedCents, plans[0].count, plans[0].years, plans[0].entries], [0, 0, [], []]);
  assert.equal(contributionTotals(plans).contributedCents, 0);
});

test("yearlyContributions: stacks per-plan totals for every tax year with deposits, oldest first", () => {
  assert.deepEqual(yearlyContributions(null), { years: [], series: [], totals: [] });
  const yearly = yearlyContributions(MULTI_YEAR_CONTRIBUTIONS);
  assert.deepEqual(yearly.years, [2024, 2025, 2026]);
  assert.deepEqual(yearly.series.map((s) => s.plan), ["TFSA", "RRSP"]);
  assert.deepEqual(yearly.series[0].values, [0, 200000, 150000]);
  assert.deepEqual(yearly.series[1].values, [50000, 0, 125000]);
  assert.deepEqual(yearly.totals, [50000, 200000, 275000]);
  assert.equal(yearly.totals.reduce((sum, cents) => sum + cents, 0), 525000);
});

test("contributionPlans and allContributionPlans: one display name merges distinct accounts", () => {
  const data = {
    rooms: [{ plan: "TFSA", tax_year: 2026, room_cents: 1068577 }],
    entries: [
      { id: 1, date: "2026-04-14", plan: "TFSA", account: "OLD-1", account_name: "TFSA", tax_year: 2026, amount_cents: 50000 },
      { id: 2, date: "2026-09-28", plan: "TFSA", account: "OLD-2", account_name: "TFSA", tax_year: 2026, amount_cents: 700000 },
      { id: 3, date: "2025-06-01", plan: "TFSA", account: "OLD-3", account_name: "TFSA", tax_year: 2025, amount_cents: 100000 },
    ],
  };
  const [tfsa] = contributionPlans(data, 2026);
  assert.deepEqual(tfsa.accounts, [{ account: "TFSA", accountName: "TFSA", amountCents: 750000, count: 2 }]);
  assert.deepEqual(tfsa.entries.map((e) => e.accountName), ["TFSA", "TFSA"]);
  const [allTfsa] = allContributionPlans(data);
  assert.deepEqual(allTfsa.accounts, [{ account: "TFSA", accountName: "TFSA", amountCents: 850000, count: 3 }]);
  assert.deepEqual(allTfsa.entries.map((e) => e.id), [2, 1, 3]);
});

test("FHSA uses calendar dates, preserves RRSP tax years and carries at most $8,000", () => {
  const entries = [
    { plan: "FHSA", date: "2024-12-31", tax_year: 2024, amount_cents: 300_000 },
    { plan: "FHSA", date: "2025-01-01", tax_year: 2024, amount_cents: 100_000 },
    { plan: "RRSP", date: "2025-01-01", tax_year: 2024, amount_cents: 100_000 },
  ];
  const data = withFhsaRoom({ entries }, 2026);
  assert.deepEqual(data.entries.map((row) => row.tax_year), [2024, 2025, 2024]);
  assert.deepEqual(data.rooms.map((row) => row.room_cents), [800_000, 1_300_000, 1_600_000]);
  assert.equal(monthlyContributions(data, 2025).totals[0], 100_000);
});

test("FHSA respects recorded room and caps estimates at lifetime room", () => {
  const entries = [2023, 2024, 2025, 2026, 2027].map((year) => ({
    plan: "FHSA", date: year + "-01-01", amount_cents: year === 2027 ? 700_000 : 800_000,
  }));
  const rooms = [{ plan: "FHSA", tax_year: 2023, room_cents: 900_000 }];
  const data = withFhsaRoom({ entries, rooms }, 2028);
  assert.equal(data.rooms[0].room_cents, 900_000);
  assert.equal(data.rooms.at(-1).room_cents, 100_000);
  assert.equal(withFhsaRoom({ entries: [] }, 2026).rooms[0].room_cents, 800_000);
  assert.equal(withFhsaRoom(null), null);
});
