import { useState } from "react";
import {
  allContributionPlans, CONTRIBUTION_ALL_YEARS, contributionPlans, contributionThrough, contributionTotals,
  contributionYears, formatCents, monthlyContributions, yearlyContributions,
} from "./domain/logic";
import type { AllContributionPlan, ContributionPlan, Contributions as ContributionData } from "./domain/logic";
import type { AppState } from "./App";
import { baseOption, compact, MONTHS, theme } from "./charts";
import Chart from "./Chart";

type Colors = ReturnType<typeof theme>;
type Plan = ContributionPlan | AllContributionPlan;
type Fhsa = { estimated: boolean; remainingCents: number; openingYear: number | null };

const PERCENT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const PLAN_COLOR_INDEX: Record<string, number> = { TFSA: 2, RRSP: 0, FHSA: 1 };

// Outside the component so hidden histories survive a switch to Expenses and back.
const collapsedPlans = new Set<string>();
let drawnBook: string | null = null;

function planColor(colors: Colors, plan: string, index: number): string {
  const slot = PLAN_COLOR_INDEX[plan];
  return colors.series[(slot ?? index) % colors.series.length]!;
}

function monthAxisLabel(month: string, taxYear: number): string {
  const [year, number] = month.split("-");
  const name = MONTHS[Number(number) - 1]!;
  return Number(year) === taxYear ? name : `${name} ${year}`;
}

function depositCountText(count: number): string {
  return `${count} ${count === 1 ? "deposit" : "deposits"}`;
}

function taxYearCountText(count: number): string {
  return `${count} ${count === 1 ? "tax year" : "tax years"}`;
}

function Stats({ items }: { items: [string, string | number][] }) {
  return <dl className="plan-stats">
    {items.map(([term, value]) => <div key={term}><dt className="muted">{term}</dt><dd className="number">{value}</dd></div>)}
  </dl>;
}

function DepositHistory({ plan, entries, allYears }: { plan: string; entries: Plan["entries"]; allYears: boolean }) {
  const [open, setOpen] = useState(() => !collapsedPlans.has(plan));
  if (entries.length === 0) {
    return <p className="muted plan-empty">{allYears ? "No deposits in any tax year." : "No deposits in this tax year."}</p>;
  }
  const toggle = () => {
    if (open) collapsedPlans.add(plan);
    else collapsedPlans.delete(plan);
    setOpen(!open);
  };
  return <div className="plan-history">
    <button type="button" className="button plan-toggle" id={`contrib-toggle-${plan.toLowerCase()}`} aria-expanded={open} onClick={toggle}>
      {`${open ? "Hide" : "Show"} ${depositCountText(entries.length)}`}
    </button>
    <div className="scroll" hidden={!open}>
      <table className="deposits">
        <thead><tr>
          <th scope="col">Date</th>
          {allYears && <th scope="col">Tax year</th>}
          <th scope="col">Account</th>
          <th scope="col" className="number">Amount</th>
        </tr></thead>
        <tbody>{entries.map((entry) => <tr key={entry.id}>
          <td className="date">{entry.date}</td>
          {allYears && <td className="year">{entry.taxYear}</td>}
          <td className="account" title={entry.accountName !== entry.account ? entry.account : undefined}>{entry.accountName}</td>
          <td className="number">{formatCents(entry.amountCents)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </div>;
}

type PlanCardProps = { data: Plan; index: number; colors: Colors; allYears: boolean; fhsa: Fhsa };

function PlanCard({ data, index, colors, allYears, fhsa }: PlanCardProps) {
  const { plan, roomCents, contributedCents, remainingCents, percentUsed, over, count, accounts, entries } = data;
  const years = "years" in data ? data.years : [];
  const titleId = `contrib-plan-title-${plan.toLowerCase()}`;

  let badgeText = "Room not set";
  let badgeClass = "plan-badge";
  let primaryLabel = "Contributed";
  let primaryValue = formatCents(contributedCents);
  let primaryClass = "figure";
  let progress = null;

  if (allYears) {
    badgeText = taxYearCountText(years.length);
  } else {
    if (over) {
      badgeText = `Over by ${formatCents(-remainingCents!)}`;
      badgeClass = "plan-badge over";
    } else if (percentUsed !== null) {
      badgeText = `${PERCENT.format(percentUsed)}% used`;
    } else if (roomCents === 0) {
      badgeText = contributedCents > 0 ? `Over by ${formatCents(contributedCents)}` : "0% used";
      if (contributedCents > 0) badgeClass = "plan-badge over";
    }

    if (over) {
      primaryLabel = "Over contribution limit";
      primaryValue = formatCents(-remainingCents!);
      primaryClass = "figure over";
    } else if (roomCents !== null) {
      primaryLabel = "Remaining room";
      primaryValue = formatCents(remainingCents!);
    }

    if (roomCents !== null && (roomCents > 0 || over)) {
      const rawPct = roomCents > 0 ? (contributedCents * 100) / roomCents : 100;
      const clampedPct = Math.max(0, Math.min(100, rawPct));
      progress = <div className="plan-track" role="progressbar" aria-label={`${plan} room used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(rawPct)}>
        <span className={`plan-bar${over ? " over" : ""}`} style={{ width: `${clampedPct}%`, background: over ? undefined : planColor(colors, plan, index) }} />
      </div>;
    }
  }

  // The parent owns expansion: it changes this section's class and the Expand button, so both stay constant here.
  return <section className="card plan-card" aria-labelledby={titleId}>
    <div className="card-head">
      <div>
        <h2 id={titleId}>{plan}</h2>
        <p className="muted">{primaryLabel}</p>
      </div>
      <div className="card-tools">
        <span className={badgeClass}>{badgeText}</span>
        <button type="button" className="button card-expand" aria-expanded="false" aria-label={`Expand ${plan}`}>Expand</button>
      </div>
    </div>
    <p className={primaryClass}>{primaryValue}</p>
    {plan === "FHSA" && <p className="muted">{`${fhsa.estimated ? "Estimated room · " : ""}Jan 1 – Dec 31 · $8,000 annual limit plus carryforward · $40,000 lifetime`}</p>}
    {progress}
    <Stats items={allYears
      ? [["Deposits", count], ["Tax years", years.length], ["Accounts", accounts.length]]
      : [["Contributed", formatCents(contributedCents)], ["Room", roomCents === null ? "–" : formatCents(roomCents)], ["Deposits", count]]} />
    {plan === "FHSA" && <ul className="plan-accounts" aria-label="FHSA lifetime details">
      <li>Lifetime room remaining<strong className="number">{`$${formatCents(fhsa.remainingCents)}`}</strong></li>
      {fhsa.openingYear !== null && <li>15-year closure deadline<strong>{`Dec 31, ${fhsa.openingYear + 15}`}</strong></li>}
    </ul>}
    {allYears
      ? years.length > 0 && <div className="plan-years-wrap">
        <p className="muted plan-breakdown-title">By tax year</p>
        <ul className="plan-years" aria-label={`${plan} by tax year`}>
          {years.map(({ taxYear, amountCents, count: yearCount }) => <li key={taxYear}>
            <span className="year">{taxYear}</span>
            <span className="number">{`${formatCents(amountCents)} (${yearCount})`}</span>
          </li>)}
        </ul>
      </div>
      : accounts.length > 0 && <ul className="plan-accounts" aria-label={`${plan} accounts`}>
        {accounts.map(({ account, accountName, amountCents, count: accountCount }) => <li key={account}>
          <span className="plan-account-name" title={accountName !== account ? account : undefined}>{accountName}</span>
          <span className="number">{`${formatCents(amountCents)} (${accountCount})`}</span>
        </li>)}
      </ul>}
    <DepositHistory plan={plan} entries={entries} allYears={allYears} />
  </section>;
}

// Null when there is nothing to plot.
function chartOption(contributions: ContributionData | null, taxYear: number | typeof CONTRIBUTION_ALL_YEARS, colors: Colors): object | null {
  let labels: string[];
  let series: { plan: string; values: number[] }[];
  let totals: number[];
  let description: string;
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
  if (!totals.some((cents) => cents > 0)) return null;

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

  return {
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
        label: { show: true, position: "top", color: colors.text, fontSize: 11, formatter: ({ value }: { value: number }) => compact(value) },
        labelLayout: { hideOverlap: true },
      },
    ],
  };
}

export default function Contributions({ state, update }: { state: AppState; update: (values: Partial<AppState>) => void }) {
  if (state.book !== drawnBook) {
    collapsedPlans.clear();
    drawnBook = state.book;
  }

  const { contributions } = state;
  const years = contributionYears(contributions);
  const taxYear = state.contribYear === CONTRIBUTION_ALL_YEARS
    ? CONTRIBUTION_ALL_YEARS
    : years.find((year) => year === state.contribYear) ?? years[0] ?? CONTRIBUTION_ALL_YEARS;
  const allYears = taxYear === CONTRIBUTION_ALL_YEARS;
  const colors = theme();
  const option = chartOption(contributions, taxYear, colors);

  if (years.length === 0) return <div><div className="state contrib-empty" id="contrib-empty"><p>No contributions yet.</p></div></div>;

  const selectYear = (value: string) => {
    update({ contribYear: value === CONTRIBUTION_ALL_YEARS ? value : Number(value) });
  };

  const through = contributionThrough(contributions);
  const plans: Plan[] = taxYear === CONTRIBUTION_ALL_YEARS ? allContributionPlans(contributions) : contributionPlans(contributions, taxYear);
  const summary = contributionTotals(plans);
  const fhsa: Fhsa = {
    estimated: (contributions?.rooms ?? []).some((row) => row.plan === "FHSA" && row.tax_year === taxYear && row.estimated),
    remainingCents: contributions!.fhsaLifetimeRemainingCents!, // set by withFhsaRoom when the book loads
    openingYear: state.book === "finance" ? 2023 : null,
  };
  const depositTaxYears = new Set((contributions?.entries ?? []).map((row) => row.tax_year)).size;
  if (!plans.some(({ plan }) => plan === "FHSA")) {
    plans.push({
      plan: "FHSA", roomCents: null, remainingCents: null, percentUsed: null, over: false,
      contributedCents: 0, count: 0, accounts: [], entries: [], years: [],
    });
  }

  return <div>
    <section className="controls" id="contrib-controls" aria-label="Contribution tax year">
      <label className="field">
        <span>Tax year</span>
        <select id="contrib-year" autoComplete="off" value={String(taxYear)} onChange={(event) => selectYear(event.target.value)}>
          <option value={CONTRIBUTION_ALL_YEARS}>All years</option>
          {years.map((year) => <option key={year} value={String(year)}>{year}</option>)}
        </select>
      </label>
      {through !== null && <p className="muted" id="contrib-through-wrap">Latest deposit <span id="contrib-through">{through}</span></p>}
    </section>

    <div className="view" id="contrib-body">
      <section className="summary" id="contrib-summary" aria-label="Contributions summary">
        <div className="card tile tile-total">
          <h2>Total contributed</h2>
          <p className="figure" id="contrib-total">{formatCents(summary.contributedCents)}</p>
          <p className="muted tile-note" id="contrib-total-note">
            {allYears
              ? `${depositCountText(summary.count)}${depositTaxYears > 0 ? ` across ${taxYearCountText(depositTaxYears)}` : ""}`
              : `${depositCountText(summary.count)} in ${taxYear}`}
          </p>
          {allYears && <p className="muted tile-note" id="contrib-all-years-hint">Select a tax year to see remaining room.</p>}
        </div>
      </section>

      <div className="pair" id="contrib-plans">
        {plans.map((data, index) => <PlanCard key={data.plan} data={data} index={index} colors={colors} allYears={allYears} fhsa={fhsa} />)}
      </div>

      <section className="card" id="contrib-monthly-card" aria-labelledby="contrib-monthly-title">
        <div className="card-head">
          <div>
            <h2 id="contrib-monthly-title">{allYears ? "Contributions by tax year" : "Monthly contributions"}</h2>
            <p className="muted" id="contrib-monthly-note">
              {allYears ? "Deposits by tax year and plan for all loaded years." : "Deposits by month and plan for the selected tax year."}
            </p>
          </div>
          <button type="button" className="button card-expand" aria-expanded="false" aria-label={allYears ? "Expand Contributions by tax year" : "Expand Monthly contributions"}>Expand</button>
        </div>
        {option === null
          ? <p className="muted contrib-chart-empty" id="contrib-monthly-empty">{allYears ? "No deposits recorded." : "No deposits recorded for this tax year."}</p>
          : <Chart id="contrib-monthly-chart" option={option} />}
      </section>
    </div>
  </div>;
}
