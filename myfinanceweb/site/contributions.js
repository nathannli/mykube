import { baseOption, chartIn, compact, el, MONTHS, theme } from "./charts.js";
import {
  allContributionPlans, CONTRIBUTION_ALL_YEARS, contributionPlans, contributionThrough, contributionTotals,
  contributionYears, formatCents, monthlyContributions, yearlyContributions,
} from "./logic.js";

const echarts = globalThis.echarts;
const PERCENT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const PLAN_COLOR_INDEX = { TFSA: 2, RRSP: 0 };

const $ = (id) => document.getElementById(id);
const collapsedPlans = new Set();
let drawnBook = null;

function planColor(colors, plan, index) {
  const slot = PLAN_COLOR_INDEX[plan];
  return colors.series[(slot ?? index) % colors.series.length];
}

function monthAxisLabel(month, taxYear) {
  const [year, number] = month.split("-");
  const name = MONTHS[Number(number) - 1];
  return Number(year) === taxYear ? name : `${name} ${year}`;
}

function depositCountText(count) {
  return `${count} ${count === 1 ? "deposit" : "deposits"}`;
}

function drawPlanCard(planData, index, colors, allYears) {
  const {
    plan, roomCents, contributedCents, remainingCents, percentUsed, over, count, accounts, entries, years,
  } = planData;
  const open = !collapsedPlans.has(plan);
  const titleId = `contrib-plan-title-${plan.toLowerCase()}`;

  let badgeText;
  let badgeClass = "plan-badge";
  let primaryLabel;
  let primaryValue;
  let primaryClass = "figure";
  let progress = null;
  let stats;

  if (allYears) {
    badgeText = `${years.length} ${years.length === 1 ? "tax year" : "tax years"}`;
    primaryLabel = "Contributed";
    primaryValue = formatCents(contributedCents);
    stats = el("dl", { class: "plan-stats" },
      el("div", {}, el("dt", { class: "muted" }, "Deposits"), el("dd", { class: "number" }, String(count))),
      el("div", {}, el("dt", { class: "muted" }, "Tax years"), el("dd", { class: "number" }, String(years.length))),
      el("div", {}, el("dt", { class: "muted" }, "Accounts"), el("dd", { class: "number" }, String(accounts.length))));
  } else {
    badgeText = "Room not set";
    if (over) {
      badgeText = `Over by ${formatCents(-remainingCents)}`;
      badgeClass = "plan-badge over";
    } else if (percentUsed !== null) {
      badgeText = `${PERCENT.format(percentUsed)}% used`;
    } else if (roomCents === 0) {
      badgeText = contributedCents > 0 ? `Over by ${formatCents(contributedCents)}` : "0% used";
      if (contributedCents > 0) badgeClass = "plan-badge over";
    }

    primaryLabel = "Remaining room";
    primaryValue = remainingCents === null ? formatCents(contributedCents) : formatCents(remainingCents);
    if (roomCents === null) {
      primaryLabel = "Contributed";
    } else if (over) {
      primaryLabel = "Over contribution limit";
      primaryValue = formatCents(-remainingCents);
      primaryClass = "figure over";
    }

    if (roomCents !== null && (roomCents > 0 || over)) {
      const rawPct = roomCents > 0 ? (contributedCents * 100) / roomCents : 100;
      const clampedPct = Math.max(0, Math.min(100, rawPct));
      const fill = el("span", { class: `plan-bar${over ? " over" : ""}` });
      fill.style.width = `${clampedPct}%`;
      if (!over) fill.style.background = planColor(colors, plan, index);
      progress = el("div", {
        class: "plan-track",
        role: "progressbar",
        "aria-label": `${plan} room used`,
        "aria-valuemin": "0",
        "aria-valuemax": "100",
        "aria-valuenow": String(Math.round(rawPct)),
      }, fill);
    }

    stats = el("dl", { class: "plan-stats" },
      el("div", {}, el("dt", { class: "muted" }, "Contributed"), el("dd", { class: "number" }, formatCents(contributedCents))),
      el("div", {}, el("dt", { class: "muted" }, "Room"), el("dd", { class: "number" }, roomCents === null ? "–" : formatCents(roomCents))),
      el("div", {}, el("dt", { class: "muted" }, "Deposits"), el("dd", { class: "number" }, String(count))));
  }

  let breakdown = null;
  if (allYears) {
    if (years.length > 0) {
      breakdown = el("div", { class: "plan-years-wrap" },
        el("p", { class: "muted plan-breakdown-title" }, "By tax year"),
        el("ul", { class: "plan-years", "aria-label": `${plan} by tax year` },
          ...years.map(({ taxYear, amountCents, count: yearCount }) =>
            el("li", {},
              el("span", { class: "year" }, String(taxYear)),
              el("span", { class: "number" }, `${formatCents(amountCents)} (${yearCount})`)))));
    }
  } else if (accounts.length > 0) {
    breakdown = el("ul", { class: "plan-accounts", "aria-label": `${plan} accounts` },
      ...accounts.map(({ account, accountName, amountCents, count: accountCount }) =>
        el("li", {},
          el("span", accountName !== account ? { class: "plan-account-name", title: account } : { class: "plan-account-name" }, accountName),
          el("span", { class: "number" }, `${formatCents(amountCents)} (${accountCount})`))));
  }

  let history = el("p", { class: "muted plan-empty" }, allYears ? "No deposits in any tax year." : "No deposits in this tax year.");
  if (entries.length > 0) {
    const toggleId = `contrib-toggle-${plan.toLowerCase()}`;
    const tableWrap = el("div", { class: "scroll" },
      el("table", { class: "deposits" },
        el("thead", {}, el("tr", {},
          el("th", { scope: "col" }, "Date"),
          allYears ? el("th", { scope: "col" }, "Tax year") : null,
          el("th", { scope: "col" }, "Account"),
          el("th", { scope: "col", class: "number" }, "Amount"))),
        el("tbody", {}, ...entries.map((entry) =>
          el("tr", {},
            el("td", { class: "date" }, entry.date),
            allYears ? el("td", { class: "year" }, String(entry.taxYear)) : null,
            el("td", entry.accountName !== entry.account ? { class: "account", title: entry.account } : { class: "account" }, entry.accountName),
            el("td", { class: "number" }, formatCents(entry.amountCents)))))));
    tableWrap.hidden = !open;

    const toggle = el("button", {
      type: "button",
      class: "button plan-toggle",
      id: toggleId,
      "aria-expanded": String(open),
    }, `${open ? "Hide" : "Show"} ${depositCountText(entries.length)}`);
    toggle.addEventListener("click", () => {
      const nextOpen = collapsedPlans.has(plan);
      if (nextOpen) collapsedPlans.delete(plan);
      else collapsedPlans.add(plan);
      toggle.setAttribute("aria-expanded", String(nextOpen));
      toggle.textContent = `${nextOpen ? "Hide" : "Show"} ${depositCountText(entries.length)}`;
      tableWrap.hidden = !nextOpen;
    });

    history = el("div", { class: "plan-history" }, toggle, tableWrap);
  }

  return el("section", { class: "card plan-card", "aria-labelledby": titleId },
    el("div", { class: "card-head" },
      el("div", {},
        el("h2", { id: titleId }, plan),
        el("p", { class: "muted" }, primaryLabel)),
      el("div", { class: "card-tools" },
        el("span", { class: badgeClass }, badgeText),
        el("button", { type: "button", class: "button card-expand", "aria-expanded": "false", "aria-label": `Expand ${plan}` }, "Expand"))),
    el("p", { class: primaryClass }, primaryValue),
    progress,
    stats,
    breakdown,
    history);
}

function drawContributionChart(contributions, taxYear, colors) {
  let labels;
  let series;
  let totals;
  let description;
  if (taxYear === CONTRIBUTION_ALL_YEARS) {
    const yearly = yearlyContributions(contributions);
    labels = yearly.years.map(String);
    series = yearly.series;
    totals = yearly.totals;
    description = "Registered contributions by tax year for all loaded years.";
  } else {
    const monthly = monthlyContributions(contributions, taxYear);
    labels = monthly.months.map((month) => monthAxisLabel(month, taxYear));
    series = monthly.series;
    totals = monthly.totals;
    description = `Monthly registered contributions for tax year ${taxYear}.`;
  }

  const hasDeposits = totals.some((cents) => cents > 0);
  $("contrib-monthly-empty").hidden = hasDeposits;
  $("contrib-monthly-chart").hidden = !hasDeposits;
  if (!hasDeposits) {
    echarts.getInstanceByDom($("contrib-monthly-chart"))?.dispose();
    return;
  }

  const base = baseOption(colors, description, labels);
  const bars = series.map(({ plan, values }, index) => ({
    type: "bar",
    name: plan,
    stack: "contrib",
    data: values,
    color: planColor(colors, plan, index),
    barMaxWidth: 28,
    cursor: "default",
    itemStyle: { borderColor: colors.surface, borderWidth: 1 },
  }));

  chartIn("contrib-monthly-chart").setOption({
    ...base,
    grid: { ...base.grid, top: 44 },
    tooltip: { ...base.tooltip, axisPointer: { type: "shadow" } },
    legend: { data: series.map(({ plan }) => plan), selectedMode: false, top: 0, left: 0, textStyle: { color: colors.text } },
    series: [
      ...bars,
      {
        type: "line",
        name: "Total",
        data: totals.map((value) => (value > 0 ? value : "-")),
        color: colors.muted,
        silent: true,
        lineStyle: { width: 0 },
        symbol: "circle",
        symbolSize: 0.1,
        label: { show: true, position: "top", color: colors.text, fontSize: 11, formatter: ({ value }) => compact(value) },
        labelLayout: { hideOverlap: true },
      },
    ],
  }, { notMerge: true });
}

export function drawContributions(state) {
  if (state.book !== drawnBook) {
    collapsedPlans.clear();
    echarts.getInstanceByDom($("contrib-monthly-chart"))?.dispose();
    drawnBook = state.book;
  }

  const { contributions } = state;
  const years = contributionYears(contributions);
  const hasData = years.length > 0;
  $("contrib-controls").hidden = !hasData;
  $("contrib-empty").hidden = hasData;
  $("contrib-body").hidden = !hasData;
  if (!hasData) {
    echarts.getInstanceByDom($("contrib-monthly-chart"))?.dispose();
    return;
  }

  if (state.contribYear !== CONTRIBUTION_ALL_YEARS && !years.includes(state.contribYear)) {
    state.contribYear = years[0];
  }
  const taxYear = state.contribYear;
  const allYears = taxYear === CONTRIBUTION_ALL_YEARS;
  $("contrib-year").replaceChildren(
    el("option", { value: CONTRIBUTION_ALL_YEARS }, "All years"),
    ...years.map((year) => el("option", { value: String(year) }, String(year))),
  );
  $("contrib-year").value = String(taxYear);

  const through = contributionThrough(contributions);
  $("contrib-through-wrap").hidden = through === null;
  $("contrib-through").textContent = through ?? "";

  const plans = allYears ? allContributionPlans(contributions) : contributionPlans(contributions, taxYear);
  const summary = contributionTotals(plans);
  const depositTaxYears = new Set((contributions.entries ?? []).map((row) => row.tax_year)).size;

  $("contrib-total").textContent = formatCents(summary.contributedCents);
  $("contrib-total-note").textContent = allYears
    ? `${depositCountText(summary.count)}${depositTaxYears > 0 ? ` across ${depositTaxYears} ${depositTaxYears === 1 ? "tax year" : "tax years"}` : ""}`
    : `${depositCountText(summary.count)} in ${taxYear}`;
  $("contrib-summary").classList.toggle("all-years", allYears);
  $("contrib-all-years-hint").hidden = !allYears;
  $("contrib-room-tile").hidden = allYears;
  $("contrib-remaining-tile").hidden = allYears;

  if (!allYears) {
    $("contrib-room").textContent = summary.roomCents === null ? "–" : formatCents(summary.roomCents);
    $("contrib-room-note").textContent = summary.missingRoomPlans.length > 0
      ? `Room not set for ${summary.missingRoomPlans.join(", ")}`
      : `CRA room for ${taxYear}`;

    const remainingNode = $("contrib-remaining");
    if (summary.remainingCents === null) {
      remainingNode.textContent = "–";
      remainingNode.className = "figure";
      $("contrib-remaining-note").textContent = "Needs room for every plan";
    } else if (summary.remainingCents < 0) {
      remainingNode.textContent = formatCents(-summary.remainingCents);
      remainingNode.className = "figure over";
      $("contrib-remaining-note").textContent = "Over combined room";
    } else {
      remainingNode.textContent = formatCents(summary.remainingCents);
      remainingNode.className = "figure";
      $("contrib-remaining-note").textContent = "Left to contribute";
    }
  }

  $("contrib-monthly-title").textContent = allYears ? "Contributions by tax year" : "Monthly contributions";
  $("contrib-monthly-note").textContent = allYears
    ? "Deposits by tax year and plan for all loaded years."
    : "Deposits by month and plan for the selected tax year.";
  $("contrib-monthly-empty").textContent = allYears ? "No deposits recorded." : "No deposits recorded for this tax year.";

  const colors = theme();
  $("contrib-plans").replaceChildren(...plans.map((planData, index) => drawPlanCard(planData, index, colors, allYears)));
  drawContributionChart(contributions, taxYear, colors);
}
