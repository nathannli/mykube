import { readFile } from "node:fs/promises";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { parseXlsx } from "./xlsx";

async function resetFixtures(request: APIRequestContext): Promise<void> {
  const response = await request.post("/__test__/reset");
  expect(response.ok()).toBeTruthy();
}

async function controlServer(request: APIRequestContext, body: Record<string, unknown>): Promise<void> {
  const response = await request.post("/__test__/control", { data: body });
  expect(response.ok()).toBeTruthy();
}

async function lastEdit(request: APIRequestContext): Promise<{ book: string; body: { changes: Array<Record<string, unknown>> } } | null> {
  const response = await request.get("/__test__/last-edit");
  expect(response.ok()).toBeTruthy();
  return response.json();
}

function trackConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      errors.push(`console.error: ${msg.text()}`);
    }
  });
  return errors;
}

const summaryRegion = (page: Page) => page.getByRole("region", { name: "Spending summary" });
const controlsRegion = (page: Page) => page.getByRole("region", { name: "Period and comparison" });
const sourcesRegion = (page: Page) => page.getByRole("region", { name: "Source Accounts" });
const categoriesRegion = (page: Page) => page.getByRole("region", { name: "Categories" });
const pivotRegion = (page: Page) => page.getByRole("region", { name: "Month by category" }).first();
const txRegion = (page: Page) => page.getByRole("region", { name: "Transactions" });

test.describe("myfinanceweb parity", () => {
  test.beforeEach(async ({ request }) => {
    await resetFixtures(request);
  });

  test("loads finance summary, handles book switches, hash history, and missing contributions", async ({ page }) => {
    const errors = trackConsoleErrors(page);

    await page.goto("/");
    await expect(page.getByRole("heading", { name: "My finance" })).toBeVisible();
    await expect(summaryRegion(page)).toContainText("2,262.00");
    await expect(summaryRegion(page)).toContainText("1,500.00");
    await expect(summaryRegion(page)).toContainText("762.00");
    await expect(summaryRegion(page)).toContainText("Up 802.00 (55% more)");
    await expect(summaryRegion(page)).toContainText("vs 1,460.00 total spent in the same period last year (Feb 1–15, 2025)");
    await expect(controlsRegion(page)).toContainText("Data through 2026-02-15");

    // Section navigation visible for finance.
    const sectionNav = page.getByRole("navigation", { name: "Section" });
    await expect(sectionNav).toBeVisible();
    await sectionNav.getByRole("link", { name: "Contributions" }).click();
    await expect(page).toHaveURL(/#finance\/contributions$/);
    await expect(page.getByRole("combobox", { name: "Tax year", exact: true })).toBeVisible();

    // Switch to Parents: contributions is null, so Section nav hides and view resets to Expenses.
    const bookNav = page.getByRole("navigation", { name: "Book" });
    await bookNav.getByRole("link", { name: "Parents" }).click();
    await expect(page).toHaveURL(/#parents$/);
    await expect(sectionNav).toBeHidden();
    await expect(summaryRegion(page)).toContainText("260.00");
    await expect(summaryRegion(page)).toContainText("180.00");
    await expect(summaryRegion(page)).toContainText("80.00");
    await expect(txRegion(page)).toContainText("4 transactions, total 370.00");
    // Pre-2024 row is kept in parents_finance.
    await expect(txRegion(page)).toContainText("Legacy Power");

    // Direct hash #parents/contributions falls back to Expenses view.
    await page.goto("/#parents/contributions");
    await expect(sectionNav).toBeHidden();
    await expect(summaryRegion(page)).toContainText("260.00");

    // Browser back/forward hash navigation works.
    await page.goto("/#finance");
    await expect(summaryRegion(page)).toContainText("2,262.00");
    await sectionNav.getByRole("link", { name: "Contributions" }).click();
    await expect(page).toHaveURL(/#finance\/contributions$/);
    await bookNav.getByRole("link", { name: "Parents" }).click();
    await expect(page).toHaveURL(/#parents$/);

    await page.goBack();
    await expect(page).toHaveURL(/#finance\/contributions$/);
    await expect(page.getByRole("combobox", { name: "Tax year", exact: true })).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/#finance$/);
    await expect(summaryRegion(page)).toContainText("2,262.00");

    await page.goForward();
    await expect(page).toHaveURL(/#finance\/contributions$/);

    expect(errors).toEqual([]);
  });

  test("handles failed book load with retry and prevents stale responses on book switch", async ({ page, request }) => {
    await controlServer(request, { fail_next_load: "finance" });
    await page.goto("/");
    await expect(page.getByText("Could not load.")).toBeVisible();
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(summaryRegion(page)).toContainText("2,262.00");

    // Delay finance response, then switch immediately to Parents; stale finance must not win.
    await controlServer(request, { delay_ms: { finance: 700 } });
    const bookNav = page.getByRole("navigation", { name: "Book" });
    await bookNav.getByRole("link", { name: "Parents" }).click();
    await expect(summaryRegion(page)).toContainText("260.00");

    // Trigger slow finance reload and switch right back to Parents.
    await bookNav.getByRole("link", { name: "Nathan" }).click();
    await bookNav.getByRole("link", { name: "Parents" }).click();
    await page.waitForTimeout(900);
    await expect(page).toHaveURL(/#parents$/);
    await expect(summaryRegion(page)).toContainText("260.00");
    await expect(summaryRegion(page)).not.toContainText("2,262.00");
  });

  test("reload after an edit conflict resets the expense class and search", async ({ page, request }) => {
    await page.goto("/");
    const group = controlsRegion(page).getByRole("group", { name: "Expense class" });
    await group.getByRole("button", { name: "Non-capital", exact: true }).click();
    await expect(summaryRegion(page)).toContainText("1,837.00");
    await txRegion(page).getByLabel("Search").fill("Bakery");
    await controlServer(request, { conflict_next_edit: true });
    await txRegion(page).getByRole("button", { name: /Non-capital, click to mark capital, 2026-02-04 Fresh Bakery/ }).click();
    await txRegion(page).getByRole("button", { name: "Reload" }).click();
    await expect(summaryRegion(page)).toContainText("2,262.00");
    await expect(group.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(txRegion(page).getByLabel("Search")).toHaveValue("");
  });

  test("updates summary, comparisons, capital filter, and Source Accounts totals", async ({ page }) => {
    await page.goto("/#finance");
    await expect(summaryRegion(page)).toContainText("2,262.00");

    // Source Accounts groups amex + amex_annual as Amex, maps null -> Unknown, keeps future_card verbatim.
    await expect(sourcesRegion(page)).toContainText("Feb 1–15, 2026");
    const expandSources = sourcesRegion(page).getByRole("button", { name: "Expand Source Accounts" });
    await expandSources.click();
    await expect(page.getByRole("dialog", { name: "Source Accounts" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(expandSources).toBeFocused();
    const sourcesRows = sourcesRegion(page).locator("tbody tr");
    await expect(sourcesRows).toHaveCount(7);
    await expect(sourcesRows.nth(0)).toContainText("Unknown");
    await expect(sourcesRows.nth(0)).toContainText("1,500.00");
    await expect(sourcesRows.nth(0)).toContainText("66%");
    await expect(sourcesRows.nth(1)).toContainText("Amex");
    await expect(sourcesRows.nth(1)).toContainText("505.00");
    await expect(sourcesRows.nth(1)).toContainText("22%");
    await expect(sourcesRows.nth(3)).toContainText("future_card");
    await expect(sourcesRows.nth(3)).toContainText("70.00");

    // Previous period comparison (2026-01-01 to 2026-01-15 = 1,590.00).
    await controlsRegion(page).getByRole("combobox", { name: "Compare with", exact: true }).selectOption("previous");
    await expect(summaryRegion(page)).toContainText("Up 672.00 (42% more)");
    await expect(summaryRegion(page)).toContainText("vs 1,590.00 total spent in the previous period (Jan 1–15, 2026)");

    // Capital filter slices summary, source accounts, and transactions.
    const capitalGroup = controlsRegion(page).getByRole("group", { name: "Expense class" });
    await capitalGroup.getByRole("button", { name: "Non-capital", exact: true }).click();
    await expect(summaryRegion(page)).toContainText("Non-capital spending");
    await expect(summaryRegion(page)).toContainText("1,837.00");
    await expect(summaryRegion(page)).toContainText("337.00");

    await capitalGroup.getByRole("button", { name: "Capital", exact: true }).click();
    await expect(summaryRegion(page)).toContainText("Capital spending");
    await expect(summaryRegion(page)).toContainText("425.00");
    await expect(sourcesRegion(page).locator("tbody tr")).toHaveCount(1);
    await expect(sourcesRegion(page).locator("tbody tr").first()).toContainText("Amex");
    await expect(sourcesRegion(page).locator("tbody tr").first()).toContainText("425.00");
    await expect(sourcesRegion(page).locator("tbody tr").first()).toContainText("100%");

    await capitalGroup.getByRole("button", { name: "All", exact: true }).click();

    // Non-positive period total shows em dash for share.
    await controlsRegion(page).getByRole("combobox", { name: "Period", exact: true }).selectOption("2025-11");
    await expect(summaryRegion(page)).toContainText("-120.00");
    await expect(sourcesRegion(page).locator("tbody tr").first()).toContainText("—");

    // Empty comparison period.
    await controlsRegion(page).getByRole("combobox", { name: "Compare with", exact: true }).selectOption("last_year");
    await controlsRegion(page).getByRole("combobox", { name: "Period", exact: true }).selectOption("2024-12");
    await expect(summaryRegion(page)).toContainText("No transactions in the comparison period");
  });

  test("supports ranking, expanded card dialog, pivot drill-down, charts, and responsive layout", async ({ page }) => {
    const errors = trackConsoleErrors(page);
    await page.goto("/#finance");

    // Charts render with non-zero size.
    for (const name of ["Monthly total", "Yearly totals"]) {
      const card = page.getByRole("region", { name });
      const canvas = card.locator("canvas").first();
      await expect(canvas).toBeVisible();
      const box = await canvas.boundingBox();
      expect(box && box.width > 100 && box.height > 100).toBeTruthy();
    }
    const trendCanvas = page.getByRole("region", { name: /Category trend/ }).locator("canvas").first();
    await expect(trendCanvas).toBeVisible();

    // Legend toggle updates aria-pressed.
    const yearLegendBtn = page.getByRole("group", { name: "Years shown" }).getByRole("button", { name: "2026" });
    await expect(yearLegendBtn).toHaveAttribute("aria-pressed", "true");
    await yearLegendBtn.click();
    await expect(yearLegendBtn).toHaveAttribute("aria-pressed", "false");
    await yearLegendBtn.click();
    await expect(yearLegendBtn).toHaveAttribute("aria-pressed", "true");

    // Expense type filter in Categories card.
    const catTypes = categoriesRegion(page).getByRole("group", { name: "Expense type" });
    await catTypes.getByRole("button", { name: "Fixed", exact: true }).click();
    await expect(categoriesRegion(page).getByRole("list").locator("li")).toHaveCount(1);
    await expect(categoriesRegion(page)).toContainText("Housing");
    await catTypes.getByRole("button", { name: "All", exact: true }).click();

    const expandTransactions = txRegion(page).getByRole("button", { name: "Expand Transactions" });
    await expandTransactions.click();
    await expect(page.getByRole("dialog", { name: "Transactions" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(expandTransactions).toBeFocused();

    // Expand Categories card -> dialog, drill into subcategories, Escape closes and restores focus.
    const expandBtn = categoriesRegion(page).getByRole("button", { name: "Expand Categories" });
    await expandBtn.click();
    const dialog = page.getByRole("dialog", { name: "Categories" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: /Food/ }).click();
    await expect(dialog.getByRole("list", { name: "Food subcategories" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(expandBtn).toBeFocused();

    // Pivot Month/Year filter, expand category row, click cell to filter transactions.
    await pivotRegion(page).getByRole("combobox", { name: "Year", exact: true }).selectOption("2026");
    await pivotRegion(page).getByRole("combobox", { name: "Month", exact: true }).selectOption("02");
    const foodRowBtn = pivotRegion(page).locator("tbody th").getByRole("button", { name: /^Food\b/ });
    await foodRowBtn.click();
    await expect(foodRowBtn).toHaveAttribute("aria-expanded", "true");
    await pivotRegion(page).getByRole("button", { name: /Food \/ Grocery, Feb 2026:/ }).click();
    await expect(page.getByRole("heading", { name: "Transactions" })).toBeFocused();
    await expect(txRegion(page)).toContainText("Corner Market");
    await txRegion(page).getByRole("button", { name: "Clear filters" }).click();

    // Narrow mobile layout keeps page functional with no console errors.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(summaryRegion(page)).toContainText("2,262.00");
    await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("renders contributions across single tax year, missing room, over-limit, and All years", async ({ page }) => {
    await page.goto("/#finance/contributions");
    const yearSelect = page.getByRole("combobox", { name: "Tax year", exact: true });
    await expect(yearSelect).toBeVisible();

    // 2026 tax year.
    await yearSelect.selectOption("2026");
    const summary = page.getByRole("region", { name: "Contributions summary" });
    await expect(summary).toContainText("6,500.00");
    await expect(summary).toContainText("2 deposits in 2026");

    const tfsaCard = page.getByRole("region", { name: "TFSA" });
    await expect(tfsaCard).toContainText("4,500.00");
    await expect(tfsaCard).toContainText("35.7% used");
    await expect(tfsaCard.getByRole("progressbar", { name: "TFSA room used" })).toHaveAttribute("aria-valuenow", "36");

    const fhsaCard = page.getByRole("region", { name: "FHSA" });
    await expect(fhsaCard).toContainText("4,000.00");

    // Toggle deposit history.
    const toggle = tfsaCard.getByRole("button", { name: "Hide 1 deposit" });
    await toggle.click();
    await expect(tfsaCard.getByRole("button", { name: "Show 1 deposit" })).toHaveAttribute("aria-expanded", "false");

    // 2025 tax year: TFSA over limit, RRSP missing room and includes Jan 2026 deposit with null account_name.
    await yearSelect.selectOption("2025");
    await expect(summary).toContainText("10,500.00");
    await expect(tfsaCard).toContainText("Over by 500.00");
    const rrspCard = page.getByRole("region", { name: "RRSP" });
    await expect(rrspCard).toContainText("Room not set");
    await expect(rrspCard).toContainText("3,000.00");
    await expect(rrspCard).toContainText("rrsp-01");

    // All years view.
    await yearSelect.selectOption("all");
    await expect(summary).toContainText("17,000.00");
    await expect(summary).toContainText("Select a tax year to see remaining room.");
    await expect(page.getByRole("heading", { name: "Contributions by tax year" })).toBeVisible();
  });

  test("handles transaction pagination, filters, split display, and verified xlsx exports", async ({ page }) => {
    await page.goto("/#finance");

    // 23 distinct transactions (tx 102 is split into 2 rows, so 24 table rows).
    await expect(txRegion(page)).toContainText("23 transactions");
    await expect(txRegion(page)).toContainText("1 to 20 of 24");
    await expect(txRegion(page)).toContainText("(was 100.00)");
    await expect(txRegion(page)).toContainText("(part of 100.00)");
    await expect(txRegion(page)).toContainText("split does not add up");

    // Pagination.
    await txRegion(page).getByRole("button", { name: "Older" }).click();
    await expect(txRegion(page)).toContainText("21 to 24 of 24");
    await txRegion(page).getByRole("button", { name: "Newer" }).click();
    await expect(txRegion(page)).toContainText("1 to 20 of 24");

    // Page size.
    await txRegion(page).getByLabel("Rows").selectOption("50");
    await expect(txRegion(page).locator("tbody tr")).toHaveCount(24);
    await txRegion(page).getByLabel("Rows").selectOption("20");

    // Filters combine and Clear filters restores focus.
    await txRegion(page).getByLabel("Source Account").selectOption("Amex");
    await expect(txRegion(page)).toContainText("Corner Market");
    await expect(txRegion(page)).toContainText("Trail Outfitters");
    await expect(txRegion(page)).not.toContainText("Maple Landlord");

    // Filtered XLSX export.
    const [filteredDownload] = await Promise.all([
      page.waitForEvent("download"),
      txRegion(page).getByRole("button", { name: "Download filtered" }).click(),
    ]);
    expect(filteredDownload.suggestedFilename()).toBe("finance-transactions-filtered.xlsx");
    const filteredPath = await filteredDownload.path();
    expect(filteredPath).toBeTruthy();
    const filteredXlsx = parseXlsx(await readFile(filteredPath!));
    expect(filteredXlsx.sheetXml).not.toMatch(/<f>/);
    expect(filteredXlsx.headers).toEqual([
      "Date", "Merchant", "Comment", "Amount", "Category", "Subcategory",
      "Type", "Source Account", "Class", "Split part", "Original amount", "ID",
    ]);
    expect(filteredXlsx.rows.every((row) => row["Source Account"] === "Amex")).toBeTruthy();
    expect(filteredXlsx.rows.map((row) => (row.ID as { number: number }).number)).toEqual([101, 104, 105, 112, 114, 116]);

    // Clear filters restores all rows and focuses Transactions heading.
    await txRegion(page).getByRole("button", { name: "Clear filters" }).click();
    await expect(page.getByRole("heading", { name: "Transactions" })).toBeFocused();
    await expect(txRegion(page)).toContainText("23 transactions");

    // Download all XLSX export: verify splits, bad split, formula safety, dates as numbers.
    const [allDownload] = await Promise.all([
      page.waitForEvent("download"),
      txRegion(page).getByRole("button", { name: "Download all" }).click(),
    ]);
    expect(allDownload.suggestedFilename()).toBe("finance-transactions.xlsx");
    const allPath = await allDownload.path();
    expect(allPath).toBeTruthy();
    const allXlsx = parseXlsx(await readFile(allPath!));
    expect(allXlsx.sheetXml).not.toMatch(/<f>/);
    expect(allXlsx.rows).toHaveLength(24);

    const tx102Rows = allXlsx.rows.filter((row) => (row.ID as { number: number }).number === 102);
    expect(tx102Rows.map((row) => [row["Split part"], row.Amount, row["Original amount"]])).toEqual([
      ["1 of 2", { style: "3", number: 60 }, { style: "3", number: 120 }],
      ["2 of 2", { style: "3", number: 40 }, null],
    ]);

    const tx106Row = allXlsx.rows.find((row) => (row.ID as { number: number }).number === 106)!;
    expect(tx106Row.Merchant).toBe("=SUM(A1)");
    expect(tx106Row.Comment).toBe("<tag> & note");
    expect(tx106Row["Split part"]).toBe("split does not add up");
    expect(tx106Row["Source Account"]).toBe("future_card");
    expect(tx106Row.Date).toEqual({ style: "2", number: 46061 });
  });

  test("persists single edits, splits, bulk actions, undo, failures, and conflicts", async ({ page, request }) => {
    await page.goto("/#finance");

    // Single category edit via combobox + keyboard, verify payload has no source_account or cost_cents.
    const catOpener = txRegion(page).getByRole("button", { name: /Edit category Food \/ Grocery, 2026-02-15 Corner Market/ });
    await catOpener.click();
    const combo = txRegion(page).getByRole("combobox", { name: "New category" });
    await combo.fill("Subway");
    await combo.press("Enter");
    await expect(txRegion(page)).toContainText("Saved.");
    await expect(txRegion(page).getByRole("button", { name: /Edit category Transit \/ Subway, 2026-02-15 Corner Market/ })).toBeFocused();

    const catEdit = await lastEdit(request);
    expect(catEdit?.book).toBe("finance");
    const catChange = catEdit?.body.changes[0] as { id: number; from: Record<string, unknown>; to: Record<string, unknown> };
    expect(catChange.id).toBe(101);
    expect(catChange.from).toEqual({ subcategory_id: 2, adjusted_cents: 8000, comments: "weekly run", splits: null, is_capital: false });
    expect(catChange.to).toEqual({ subcategory_id: 4, adjusted_cents: 8000, comments: "weekly run", splits: null, is_capital: false });
    expect("source_account" in catChange.to).toBeFalsy();
    expect("cost_cents" in catChange.to).toBeFalsy();

    // Undo reverses last save.
    await txRegion(page).getByRole("button", { name: "Undo" }).click();
    await expect(txRegion(page).getByRole("button", { name: /Edit category Food \/ Grocery, 2026-02-15 Corner Market/ })).toBeVisible();

    // Single amount edit -> adjusted_cents, then restore original -> adjusted_cents: null.
    const amtOpener = txRegion(page).getByRole("button", { name: /Edit amount 80\.00 \(was 100\.00\), 2026-02-15 Corner Market/ });
    await amtOpener.click();
    const amount = txRegion(page).getByLabel("Amount", { exact: true });
    await amount.fill("92.50");
    await controlServer(request, { fail_next_edit: true });
    await amount.press("Enter");
    await expect(txRegion(page)).toContainText("Not saved. Try again.");
    await expect(amount).toBeFocused();
    await expect(amount).toHaveValue("92.50");
    await page.keyboard.press("Enter");
    await expect(txRegion(page)).toContainText("92.50 (was 100.00)");

    // Reload proves persistence and clears undo.
    await page.reload();
    await expect(txRegion(page)).toContainText("92.50 (was 100.00)");
    await expect(txRegion(page).getByRole("button", { name: "Undo" })).toHaveCount(0);

    await txRegion(page).getByRole("button", { name: /Edit amount 92\.50 \(was 100\.00\), 2026-02-15 Corner Market/ }).click();
    await txRegion(page).getByRole("button", { name: "Restore original" }).click();
    await expect(txRegion(page)).toContainText("Saved.");
    const restoreEdit = await lastEdit(request);
    expect((restoreEdit?.body.changes[0] as { to: { adjusted_cents: number | null } }).to.adjusted_cents).toBeNull();

    // Comment edit + Escape cancel restores focus.
    const commentOpener = txRegion(page).getByRole("button", { name: /Add comment, 2026-02-12 Maple Landlord/ });
    await commentOpener.click();
    await txRegion(page).getByLabel("Comment", { exact: true }).fill("draft comment");
    await page.keyboard.press("Escape");
    await expect(commentOpener).toBeFocused();
    await expect(txRegion(page)).not.toContainText("draft comment");

    // Capital toggle on split part applies to whole transaction.
    await txRegion(page).getByRole("button", { name: /Non-capital, click to mark capital, 2026-02-14 City Bistro, part 1/ }).click();
    await expect(txRegion(page)).toContainText("Saved.");
    await expect(txRegion(page).getByRole("button", { name: /Capital, click to mark non-capital, 2026-02-14 City Bistro, part 1/ })).toBeVisible();
    await expect(txRegion(page).getByRole("button", { name: /Capital, click to mark non-capital, 2026-02-14 City Bistro, part 2/ })).toBeVisible();
    await txRegion(page).getByRole("button", { name: "Undo" }).click();

    // Split creation on unsplit row, validation, block amount edit while split, and split removal.
    await txRegion(page).getByRole("button", { name: /Edit category Transit \/ Subway, 2026-02-06 Metro Pass/ }).click();
    await txRegion(page).getByRole("button", { name: "Split", exact: true }).click();
    await txRegion(page).getByLabel("Amount of part 1", { exact: true }).fill("30.00");
    await txRegion(page).getByLabel("Amount of part 2", { exact: true }).fill("10.00");
    await txRegion(page).getByLabel("Category of part 2", { exact: true }).selectOption("subcategory-2");
    await txRegion(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(txRegion(page).getByRole("alert")).toContainText("The parts must add up to 50.00.");

    await txRegion(page).getByLabel("Amount of part 2", { exact: true }).fill("20.00");
    await expect(txRegion(page)).toContainText("Left: 0.00");
    await txRegion(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(txRegion(page)).toContainText("Saved.");
    await expect(txRegion(page)).toContainText("(part of 50.00)");

    // Clicking amount on a split row opens the split editor (cannot edit total while split).
    await txRegion(page).getByRole("button", { name: /Edit amount 30\.00 \(part of 50\.00\), 2026-02-06 Metro Pass, part 1/ }).click();
    await expect(txRegion(page).getByRole("form", { name: "Split 50.00" })).toBeVisible();
    await txRegion(page).getByRole("button", { name: "Remove split" }).click();
    await expect(txRegion(page)).toContainText("Saved.");
    await expect(txRegion(page)).not.toContainText("2026-02-06 Metro Pass, part 1");

    // Failed save (503) and conflict (409).
    await controlServer(request, { fail_next_edit: true });
    await txRegion(page).getByRole("button", { name: /Non-capital, click to mark capital, 2026-02-04 Fresh Bakery/ }).click();
    await expect(txRegion(page)).toContainText("Not saved. Try again.");

    await controlServer(request, { conflict_next_edit: true });
    await txRegion(page).getByRole("button", { name: /Non-capital, click to mark capital, 2026-02-04 Fresh Bakery/ }).click();
    await expect(txRegion(page)).toContainText("This transaction changed since the page loaded. Reload to continue.");
    await expect(txRegion(page).getByRole("button", { name: "Reload" })).toBeVisible();

    // Selection clears when filter changes; bulk capital works.
    await txRegion(page).getByRole("checkbox", { name: /Select 2026-02-04 Fresh Bakery/ }).check();
    await txRegion(page).getByRole("checkbox", { name: /Select 2026-02-03 Harbor Coffee/ }).check();
    await expect(txRegion(page)).toContainText("2 selected");

    await txRegion(page).getByLabel("Search").fill("Bakery");
    await expect(txRegion(page)).not.toContainText("2 selected");
    await txRegion(page).getByRole("button", { name: "Clear filters" }).click();

    await txRegion(page).getByRole("checkbox", { name: /Select 2026-02-04 Fresh Bakery/ }).check();
    await txRegion(page).getByRole("checkbox", { name: /Select 2026-02-03 Harbor Coffee/ }).check();
    page.once("dialog", (dialog) => dialog.accept());
    await txRegion(page).getByRole("button", { name: "Mark capital", exact: true }).click();
    await expect(txRegion(page)).toContainText("Saved.");
    await expect(txRegion(page).getByRole("button", { name: /Capital, click to mark non-capital, 2026-02-04 Fresh Bakery/ })).toBeVisible();
    await expect(txRegion(page).getByRole("button", { name: /Capital, click to mark non-capital, 2026-02-03 Harbor Coffee/ })).toBeVisible();
  });
});
