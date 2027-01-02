import { expect, test, type Locator, type Page } from "@playwright/test";

// Pin the browser clock so year-dependent calculations (FHSA carryforward room) stay deterministic.
const FIXED_TIME = new Date("2026-02-15T12:00:00Z");

// Both legacy and React render in the same browser/OS run against identical fixtures.
// threshold: 0.15 absorbs minor subpixel AA variance while still catching text-color regressions
// in both light and dark modes (e.g. "new" badge colored as .up instead of neutral .change).
const SNAPSHOT_OPTIONS = {
  animations: "disabled" as const,
  caret: "hide" as const,
  scale: "css" as const,
  threshold: 0.15,
  maxDiffPixelRatio: 0,
};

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

async function expectRegionSnapshot(locator: Locator, snapshotName: string): Promise<void> {
  await expect(locator).toBeVisible();
  await expect(locator).toHaveScreenshot(snapshotName, SNAPSHOT_OPTIONS);
}

// Snapshot names intentionally omit MYFINANCEWEB_TARGET so the legacy run (--update-snapshots=all)
// writes the exact paths that the react run (--update-snapshots=none) verifies.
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

      await expectRegionSnapshot(header, `expenses-header-${profile.name}.png`);
      await expectRegionSnapshot(summary, `expenses-summary-${profile.name}.png`);
      await expectRegionSnapshot(sources, `expenses-sources-${profile.name}.png`);
      await expectRegionSnapshot(categories, `expenses-categories-${profile.name}.png`);
      await expectRegionSnapshot(monthlyChart, `expenses-monthly-chart-${profile.name}.png`);
      await expectRegionSnapshot(yearlyChart, `expenses-yearly-chart-${profile.name}.png`);
      await expectRegionSnapshot(pivot, `expenses-pivot-${profile.name}.png`);
      await expectRegionSnapshot(transactions, `expenses-transactions-${profile.name}.png`);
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

      await expectRegionSnapshot(summary, `contributions-summary-2026-${profile.name}.png`);
      await expectRegionSnapshot(tfsaCard, `contributions-tfsa-2026-${profile.name}.png`);
      await expectRegionSnapshot(fhsaCard, `contributions-fhsa-2026-${profile.name}.png`);
      await expectRegionSnapshot(monthlyChart, `contributions-monthly-2026-${profile.name}.png`);

      // Also cover over-limit (TFSA) and missing-room (RRSP) visual states in 2025.
      await yearSelect.selectOption("2025");
      await expect(tfsaCard).toContainText("Over by 500.00");
      await expect(rrspCard).toContainText("Room not set");
      await waitForStableRender(page, [monthlyChart]);

      await expectRegionSnapshot(tfsaCard, `contributions-tfsa-over-2025-${profile.name}.png`);
      await expectRegionSnapshot(rrspCard, `contributions-rrsp-missing-2025-${profile.name}.png`);
    });
  });
}
