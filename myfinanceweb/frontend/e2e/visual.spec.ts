import { expect, test, type Locator, type Page } from "@playwright/test";

// Pin the browser clock so year-dependent calculations (FHSA carryforward room) stay deterministic.
const FIXED_TIME = new Date("2026-02-15T12:00:00Z");

type VisualProfile = {
  name: string;
  viewport: { width: number; height: number };
  colorScheme: "light" | "dark";
};

const PROFILES: VisualProfile[] = [
  { name: "desktop-light", viewport: { width: 1280, height: 800 }, colorScheme: "light" },
  { name: "desktop-dark", viewport: { width: 1280, height: 800 }, colorScheme: "dark" },
  { name: "mobile-light", viewport: { width: 390, height: 844 }, colorScheme: "light" },
  { name: "mobile-dark", viewport: { width: 390, height: 844 }, colorScheme: "dark" },
];

async function waitForStableRender(page: Page, chartRegions: Locator[] = []): Promise<void> {
  for (const region of chartRegions) {
    const canvas = region.locator("canvas").first();
    await expect(canvas).toBeVisible();
    await expect
      .poll(async () => {
        const box = await canvas.boundingBox();
        return box !== null && box.width > 100 && box.height > 100;
      })
      .toBe(true);
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
}

async function expectWithinViewport(regions: Locator[], width: number): Promise<void> {
  for (const region of regions) {
    await expect(region).toBeVisible();
    const { x, width: regionWidth } = await region.evaluate((element) => element.getBoundingClientRect().toJSON());
    expect(x).toBeGreaterThanOrEqual(-1);
    expect(x + regionWidth).toBeLessThanOrEqual(width + 1);
  }
}

for (const profile of PROFILES) {
  test.describe(`visual ${profile.name}`, () => {
    test.use({
      viewport: profile.viewport,
      colorScheme: profile.colorScheme,
      deviceScaleFactor: 1,
      contextOptions: { reducedMotion: "reduce" },
    });

    test.beforeEach(async ({ page, request }) => {
      const reset = await request.post("/__test__/reset");
      expect(reset.ok()).toBeTruthy();
      await page.clock.setFixedTime(FIXED_TIME);
    });

    test("expenses and transactions", async ({ page }) => {
      await page.goto("/#finance");

      const header = page.locator("header.page-header");
      const summary = page.getByRole("region", { name: "Spending summary" });
      const sources = page.getByRole("region", { name: "Source Accounts" });
      const categories = page.getByRole("region", { name: "Categories" });
      const monthlyChart = page.getByRole("region", { name: "Monthly total" });
      const yearlyChart = page.getByRole("region", { name: "Yearly totals" });
      const pivot = page.getByRole("region", { name: "Month by category" }).first();
      const transactions = page.getByRole("region", { name: "Transactions" });

      await expect(summary).toContainText("2,262.00");
      await expect(transactions).toContainText("1 to 20 of 24");
      await waitForStableRender(page, [monthlyChart, yearlyChart]);

      await expect(page.locator(".change", { hasText: /^new$/ }).first()).toHaveClass(/^change\s*$/);
      await expectWithinViewport([header, summary, sources, categories, monthlyChart, yearlyChart, pivot, transactions], profile.viewport.width);
    });

    test("populated contributions", async ({ page }) => {
      await page.goto("/#finance/contributions");

      const yearSelect = page.getByRole("combobox", { name: "Tax year", exact: true });
      const summary = page.getByRole("region", { name: "Contributions summary" });
      const tfsaCard = page.getByRole("region", { name: "TFSA" });
      const fhsaCard = page.getByRole("region", { name: "FHSA" });
      const rrspCard = page.getByRole("region", { name: "RRSP" });
      const monthlyChart = page.getByRole("region", { name: "Monthly contributions" });

      await expect(yearSelect).toBeVisible();
      await yearSelect.selectOption("2026");
      await expect(summary).toContainText("6,500.00");
      await expect(tfsaCard).toContainText("35.7% used");
      await expect(fhsaCard).toContainText("4,000.00");
      await waitForStableRender(page, [monthlyChart]);

      await expectWithinViewport([summary, tfsaCard, fhsaCard, monthlyChart], profile.viewport.width);

      // Also cover over-limit (TFSA) and missing-room (RRSP) visual states in 2025.
      await yearSelect.selectOption("2025");
      await expect(tfsaCard).toContainText("Over by 500.00");
      await expect(rrspCard).toContainText("Room not set");
      await waitForStableRender(page, [monthlyChart]);

      await expectWithinViewport([tfsaCard, rrspCard], profile.viewport.width);
    });
  });
}
