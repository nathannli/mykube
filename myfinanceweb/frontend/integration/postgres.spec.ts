import { expect, test, type Page } from "@playwright/test";

const BAKERY = "2026-12-01 Synthetic Bakery";
const CASTLE = "2026-12-03 Synthetic Castle";

test.beforeEach(async ({ page, request }) => {
  expect((await request.post("/__test__/reset")).status()).toBe(200);
  await page.goto("/");
});

// A row of `finance` as the server reads it from Postgres.
async function stored(page: Page, id = 1) {
  const response = await page.request.get("/api/books/finance");
  expect(response.status()).toBe(200);
  const book = await response.json();
  return book.transactions.find((row: { id: number }) => row.id === id);
}

// Waits for this save's own response: "Saved." can still be on screen from the save before.
async function saved(page: Page, action: () => Promise<unknown>) {
  const response = page.waitForResponse((r) => r.url().endsWith("/api/books/finance/edit"));
  await action();
  expect((await response).status()).toBe(200);
  await expect(page.locator("#edit-status")).toHaveText("Saved.");
}

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const undo = (page: Page) => saved(page, () => button(page, "Undo").click());

/** Saves, reloads and checks; then saves again, undoes, reloads and checks that the first state is back. */
async function persistsAndUndoes(page: Page, id: number, edit: () => Promise<unknown>, changed: object, shown: () => Promise<unknown>) {
  const before = await stored(page, id);
  await saved(page, edit);
  await page.reload();
  await shown();
  expect(await stored(page, id)).toEqual({ ...before, ...changed });
  await expect(button(page, "Undo")).toHaveCount(0);

  expect((await page.request.post("/__test__/reset")).status()).toBe(200);
  await page.reload();
  await saved(page, edit);
  await undo(page);
  await page.reload();
  await expect(button(page, new RegExp(`^Edit category .*${id === 1 ? BAKERY : CASTLE}`))).toBeVisible();
  expect(await stored(page, id)).toEqual(before);
}

test("category edit", async ({ page }) => {
  await persistsAndUndoes(page, 1, async () => {
    await button(page, `Edit category Food / Snacks, ${BAKERY}`).click();
    await page.getByRole("listbox", { name: "Categories" }).getByRole("option", { name: "Home / Lease" }).click();
  }, { subcategory_id: 2 }, () => expect(button(page, `Edit category Home / Lease, ${BAKERY}`)).toBeVisible());
});

test("amount edit", async ({ page }) => {
  await persistsAndUndoes(page, 1, async () => {
    await button(page, `Edit amount 12.34, ${BAKERY}`).click();
    await page.getByRole("textbox", { name: "Amount", exact: true }).fill("10.05");
    await button(page, "Save").click();
  }, { adjusted_cents: 1005 }, () => expect(button(page, `Edit amount 10.05 (was 12.34), ${BAKERY}`)).toBeVisible());
});

test("comment edit", async ({ page }) => {
  await persistsAndUndoes(page, 1, async () => {
    await button(page, `Add comment, ${BAKERY}`).click();
    await page.getByRole("textbox", { name: "Comment" }).fill("synthetic note");
    await button(page, "Save").click();
  }, { comments: "synthetic note" }, () => expect(button(page, `Edit comment synthetic note, ${BAKERY}`)).toBeVisible());
});

async function split(page: Page, first: string, second: string) {
  await page.getByRole("textbox", { name: "Amount of part 1" }).fill(first);
  await page.getByRole("textbox", { name: "Amount of part 2" }).fill(second);
  await page.getByRole("combobox", { name: "Category of part 2" }).selectOption({ label: "Home / Lease" });
  await button(page, "Save").click();
}

async function createSplit(page: Page) {
  await button(page, `Edit category Food / Snacks, ${BAKERY}`).click();
  await button(page, "Split").click();
  await split(page, "10.00", "2.34");
}

const PARTS = [{ cents: 1000, subcategory_id: 1 }, { cents: 234, subcategory_id: 2 }];
const firstPart = (page: Page, amount = "10.00") => button(page, `Edit amount ${amount} (part of 12.34), ${BAKERY}, part 1`);

test("split creation", async ({ page }) => {
  await persistsAndUndoes(page, 1, () => createSplit(page), { splits: PARTS }, async () => {
    await expect(firstPart(page)).toBeVisible();
    await expect(button(page, `Edit category Home / Lease, ${BAKERY}, part 2`)).toBeVisible();
  });
});

test("split change and removal", async ({ page }) => {
  await saved(page, () => createSplit(page));
  await page.reload();

  await firstPart(page).click();
  await saved(page, () => split(page, "7.00", "5.34"));
  await page.reload();
  await expect(firstPart(page, "7.00")).toBeVisible();
  const changed = [{ cents: 700, subcategory_id: 1 }, { cents: 534, subcategory_id: 2 }];
  expect((await stored(page)).splits).toEqual(changed);

  await firstPart(page, "7.00").click();
  await saved(page, () => button(page, "Remove split").click());
  await undo(page);
  await page.reload();
  expect((await stored(page)).splits).toEqual(changed);

  await firstPart(page, "7.00").click();
  await saved(page, () => button(page, "Remove split").click());
  await page.reload();
  await expect(button(page, `Edit amount 12.34, ${BAKERY}`)).toBeVisible();
  expect((await stored(page)).splits).toBeNull();
});

const mark = (page: Page, name: string) => button(page, `Non-capital, click to mark capital, ${name}`);
const unmark = (page: Page, name: string) => button(page, `Capital, click to mark non-capital, ${name}`);

test("capital flag on and off", async ({ page }) => {
  await persistsAndUndoes(page, 3, () => mark(page, CASTLE).click(), { is_capital: true }, async () => {
    await expect(unmark(page, CASTLE)).toBeVisible();
    await page.getByRole("group", { name: "Expense class" }).getByRole("button", { name: "Capital", exact: true }).click();
    await expect(page.locator("#transactions-count")).toContainText("1 transaction,");
  });

  await saved(page, () => mark(page, CASTLE).click());
  await page.reload();
  await saved(page, () => unmark(page, CASTLE).click());
  await page.reload();
  await expect(mark(page, CASTLE)).toBeVisible();
  expect((await stored(page, 3)).is_capital).toBe(false);
});

test("capital flag of a split transaction marks every part and keeps the split", async ({ page }) => {
  await saved(page, () => createSplit(page));
  await saved(page, () => mark(page, `${BAKERY}, part 1`).click());
  await page.reload();
  await expect(unmark(page, `${BAKERY}, part 1`)).toBeVisible();
  await expect(unmark(page, `${BAKERY}, part 2`)).toBeVisible();
  expect(await stored(page)).toMatchObject({ is_capital: true, splits: PARTS });
});
