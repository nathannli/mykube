import { expect, test, type Page } from "@playwright/test";

// The synthetic fixtures hold 24 finance rows: two pages of 20.
const tx = (page: Page) => page.getByRole("region", { name: "Transactions" });
const pageText = (page: Page) => page.locator("#page-text");
const button = (page: Page, name: string) => tx(page).getByRole("button", { name, exact: true });
const section = (page: Page, name: string) => page.getByRole("navigation", { name: "Section" }).getByRole("link", { name });
const capital = (page: Page, name: string) => page.getByRole("group", { name: "Expense class" }).getByRole("button", { name, exact: true });

async function holdEdit(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/books/finance/edit", async (route) => { await held; await route.continue(); });
  return async () => { release(); await page.unrouteAll({ behavior: "wait" }); };
}

test.beforeEach(async ({ page, request }) => {
  await request.post("/__test__/reset");
  await page.goto("/#finance");
  await expect(pageText(page)).toHaveText("1 to 20 of 24");
});

test("header holds rows, downloads and expand, above the filters", async ({ page }) => {
  const tools = page.locator("#transactions > .card-head > .card-tools");
  await expect(tools.locator("#page-size, button")).toHaveCount(4);
  expect(await tools.locator("#page-size, button").evaluateAll((nodes) => nodes.map((node) => node.id || node.textContent)))
    .toEqual(["page-size", "download-filtered", "download-all", "Expand"]);
  await expect(page.locator("#transactions > .card-head + .filters")).toHaveCount(1);
});

test("keeps the page and page size across sections, not across filters or books", async ({ page }) => {
  await button(page, "Older").click();
  await expect(pageText(page)).toHaveText("21 to 24 of 24");
  await section(page, "Contributions").click();
  await section(page, "Expenses").click();
  await expect(pageText(page)).toHaveText("21 to 24 of 24");

  await capital(page, "All").click(); // already selected: nothing changes
  await expect(pageText(page)).toHaveText("21 to 24 of 24");
  await capital(page, "Non-capital").click();
  await expect(pageText(page)).toContainText("1 to 20 of");

  await page.evaluate(() => { Storage.prototype.setItem = Storage.prototype.getItem = () => { throw new Error("blocked"); }; });
  await tx(page).getByLabel("Rows").selectOption("50");
  await section(page, "Contributions").click();
  await section(page, "Expenses").click();
  await expect(tx(page).getByLabel("Rows")).toHaveValue("50");
});

test("clear filters shows only for a real filter and categories sort by name", async ({ page }) => {
  const type = tx(page).getByLabel("Type");
  await type.selectOption("fixed");
  await expect(button(page, "Clear filters")).toBeVisible();
  await type.selectOption("all");
  await expect(button(page, "Clear filters")).toHaveCount(0);
  const groups = await tx(page).getByLabel("Category").locator("optgroup").evaluateAll((nodes) => nodes.map((node) => (node as HTMLOptGroupElement).label));
  expect(groups).toEqual([...groups].sort((a, b) => a.localeCompare(b)));
});

test("a save and an undo disable only the editing area, and focus returns", async ({ page }) => {
  await expect(page.locator("#edit-bar")).not.toHaveClass(/has-status/);
  const mark = tx(page).getByRole("button", { name: /click to mark capital, 2026-02-12 Maple Landlord/ });
  let release = await holdEdit(page);
  await mark.click();
  await expect(page.locator("#editing")).toHaveJSProperty("disabled", true);
  await expect(page.locator("#download-all")).toBeEnabled();
  await expect(page.locator("#page-size")).toBeEnabled();
  await expect(button(page, "Older")).toBeEnabled();
  await release();
  await expect(page.locator("#edit-status")).toHaveText("Saved.");
  await expect(tx(page).getByRole("button", { name: /click to mark non-capital, 2026-02-12 Maple Landlord/ })).toBeFocused();

  release = await holdEdit(page);
  await button(page, "Undo").click();
  await expect(page.locator("#editing")).toHaveJSProperty("disabled", true);
  await release();
  await expect(button(page, "Undo")).toBeFocused();
});

test("a failed undo says so, and a held Enter does not repeat it", async ({ page, request }) => {
  await tx(page).getByRole("button", { name: /click to mark capital, 2026-02-12 Maple Landlord/ }).click();
  await expect(button(page, "Undo")).toBeVisible();
  await request.post("/__test__/control", { data: { fail_next_edit: true } });
  await button(page, "Undo").click();
  await expect(button(page, "Undo last save")).toBeFocused();

  let posts = 0;
  page.on("request", (sent) => { if (sent.method() === "POST") posts += 1; });
  await page.keyboard.down("Enter");
  await expect(button(page, "Undo")).toBeFocused();
  await page.keyboard.down("Enter"); // auto-repeat
  await page.keyboard.up("Enter");
  await expect(page.locator("#edit-status")).toHaveText("Saved.");
  expect(posts).toBe(1);
});

test("reload after a conflict starts the book afresh", async ({ page, request }) => {
  await capital(page, "Non-capital").click();
  await tx(page).getByLabel("Type").selectOption("variable");
  await request.post("/__test__/control", { data: { conflict_next_edit: true } });
  await tx(page).getByRole("button", { name: /click to mark capital, 2026-02-04 Fresh Bakery/ }).click();
  await button(page, "Reload").click();
  await expect(pageText(page)).toHaveText("1 to 20 of 24");
  await expect(capital(page, "All")).toHaveAttribute("aria-pressed", "true");
  await expect(tx(page).getByLabel("Type")).toHaveValue("all");
});

test("the expanded card stays expanded through paging, and Escape closes the editor first", async ({ page }) => {
  await button(page, "Expand Transactions").click();
  const dialog = page.getByRole("dialog", { name: "Transactions" });
  await dialog.getByRole("button", { name: "Older", exact: true }).click();
  await expect(pageText(page)).toHaveText("21 to 24 of 24");
  await expect(dialog.getByRole("button", { name: "Close Transactions" })).toHaveText("Close");
  await dialog.getByRole("button", { name: /^Add comment|^Edit comment/ }).first().click();
  await page.keyboard.press("Escape");
  await expect(dialog.getByRole("textbox", { name: "Comment" })).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("card heading expands, then a saved split edit closes it and focuses the first part", async ({ page }) => {
  await tx(page).getByRole("heading", { name: "Transactions" }).click();
  const dialog = page.getByRole("dialog", { name: "Transactions" });
  await dialog.getByRole("button", { name: /click to mark capital, 2026-02-14 City Bistro, part 2/ }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tx(page).getByRole("button", { name: /click to mark non-capital, 2026-02-14 City Bistro, part 1/ })).toBeFocused();
});

test("comparison and ranking preferences survive a book switch", async ({ page }) => {
  const compare = page.getByRole("combobox", { name: "Compare with", exact: true });
  const fixed = page.getByRole("group", { name: "Expense type" }).getByRole("button", { name: "Fixed" });
  await compare.selectOption("previous");
  await fixed.click();
  await page.getByRole("link", { name: "Parents" }).click();
  await expect(tx(page)).toContainText("Legacy Power");
  await expect(compare).toHaveValue("previous");
  await expect(fixed).toHaveAttribute("aria-pressed", "true");
});
