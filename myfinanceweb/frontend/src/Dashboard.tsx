import { Fragment, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import Chart from "./Chart";
import type { AppState } from "./App";
import {
  categoryTrend, comparisonRange, dataThrough, dateRangeText, sourceAccountTotals, formatCents, monthlyByYear, periodOptions, periodRange, pivot,
  rankCategories, rankSubcategories, yearlyTotals,
} from "./domain/logic";
import type { Filters } from "./domain/logic";
import { baseOption, compact, MONTHS, theme } from "./charts";

type Props = { state: AppState; onFilter: (filters: Filters) => void; update: (values: Partial<AppState>) => void };
type Colors = ReturnType<typeof theme>;
type Line = ReturnType<typeof lineSeries>;
const FULL_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const PERCENT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0, signDisplay: "exceptZero" });
const monthOf = (year: string, index: number) => `${year}-${String(index + 1).padStart(2, "0")}`;
const periodLabel = (period: string) => { const [year, month] = period.split("-"); return month ? `${MONTHS[Number(month) - 1]} ${year}` : year; };

function lineSeries(colors: Colors, id: string | number, name: string, values: (number | null)[], index: number) {
  const color = colors.series[index % 8];
  const again = index >= 8;
  return {
    type: "line", id: String(id), name, data: values.map((value) => value ?? "-"), color,
    lineStyle: { width: 2, type: again ? "dashed" : "solid" }, symbol: again ? "diamond" : "circle",
    symbolSize: 8, showSymbol: true, showAllSymbol: true,
    itemStyle: { color, borderColor: colors.surface, borderWidth: 1 }, emphasis: { focus: "series" },
  };
}

function Lines({ id, option, series, initial, onPoint }: {
  id: string; option: object; series: Line[]; initial: (line: Line, index: number) => boolean;
  onPoint: (id: string, index: number) => void;
}) {
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const selection = Object.fromEntries(series.map((line, index) => [line.name, selected[line.name] ?? initial(line, index)]));
  const latest = useRef({ series, selection, onPoint });
  latest.current = { series, selection, onPoint };
  useEffect(() => {
    const node = document.getElementById(`${id}-chart`);
    if (!node) return;
    const click = (event: MouseEvent) => {
      const echarts = (globalThis as unknown as { echarts?: { getInstanceByDom: (node: HTMLElement) => { convertToPixel: (finder: object, point: number[]) => number[] } | undefined } }).echarts;
      const chart = echarts?.getInstanceByDom(node);
      if (!chart) return;
      const box = node.getBoundingClientRect();
      let nearest: { distance: number; id: string; index: number } | null = null;
      for (const line of latest.current.series) {
        if (!latest.current.selection[line.name]) continue;
        line.data.forEach((value, index) => {
          if (typeof value !== "number") return;
          const [x, y] = chart.convertToPixel({ seriesId: line.id }, [index, value]);
          const distance = Math.hypot(box.left + x - event.clientX, box.top + y - event.clientY);
          if (distance < (nearest?.distance ?? 20)) nearest = { distance, id: line.id, index };
        });
      }
      if (nearest) { event.stopPropagation(); const point = nearest as { id: string; index: number }; latest.current.onPoint(point.id, point.index); }
    };
    node.addEventListener("click", click);
    return () => node.removeEventListener("click", click);
  }, [id]);
  return <>
    <div className="legend" id={`${id}-legend`} role="group" aria-label={id === "trend" ? "Categories shown" : "Years shown"}>
      {series.map((line) => <button key={line.id} type="button" aria-pressed={selection[line.name]} onClick={() => setSelected((current) => ({ ...current, [line.name]: !selection[line.name] }))}>
        <span className="key" style={{ borderTop: `3px ${line.lineStyle.type} ${line.color}` }} />{line.name}
      </button>)}
    </div>
    <Chart id={`${id}-chart`} className={`chart${id === "trend" ? " chart-tall" : ""}`} option={{ ...option, series, legend: { show: false, selected: selection } }} />
  </>;
}

function Expand({ title }: { title: string }) { return <button aria-label={`Expand ${title}`} type="button" className="button card-expand" aria-expanded="false">Expand</button>; }

export default function Dashboard(props: Props) {
  if (!props.state.period || !props.state.taxonomy) return null;
  return <ReadyDashboard {...props} state={{ ...props.state, period: props.state.period, taxonomy: props.state.taxonomy }} />;
}

function ReadyDashboard({ state, onFilter, update }: Omit<Props, "state"> & { state: AppState & { period: string; taxonomy: NonNullable<AppState["taxonomy"]> } }) {
  const rankingRef = useRef<HTMLOListElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [rankedOpen, setRankedOpen] = useState<Set<number>>(new Set());
  const [pivotOpen, setPivotOpen] = useState<Set<number>>(new Set());
  useEffect(() => { setRankedOpen(new Set()); setPivotOpen(new Set()); }, [state.book]);
  useEffect(() => {
    const card = rankingRef.current?.closest("section.card");
    if (!card) return;
    const read = () => setExpanded(card.classList.contains("is-expanded"));
    const observer = new MutationObserver(read);
    observer.observe(card, { attributes: true, attributeFilter: ["class"] });
    read();
    return () => observer.disconnect();
  }, []);
  const toggle = (setter: typeof setRankedOpen, id: number) => setter((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const colors = theme();
  const through = dataThrough(state.allRows);
  const range = periodRange(state.period, through);
  const compareRange = comparisonRange(state.period, state.compare, through);
  const ranked = rankCategories(state.rows, range, compareRange, state.type, state.allRows).map((item) => ({
    ...item, subcategories: expanded && rankedOpen.has(item.categoryId)
      ? rankSubcategories(state.rows, range, compareRange, state.type, item.categoryId, state.allRows) : [],
  }));
  const amounts = ranked.flatMap((item) => [item.cents, ...item.subcategories.map((sub) => sub.cents)]);
  const low = Math.min(0, ...amounts), high = Math.max(0, ...amounts);
  const percent = (cents: number) => `${cents * 100 / (high - low || 1)}%`;
  const listTransactions = (filters: Filters) => onFilter({ ...filters, type: state.type, ...periodRange(state.period, null) });
  const rankButton = (name: string, item: { cents: number; compareCents: number | null; change: { cents: number | null; percent: number | null } }, onClick: () => void, open?: boolean, id?: string) => {
    const { cents, compareCents, change } = item;
    let text = "–";
    if (change.cents !== null) {
      if (change.cents !== 0 && compareCents === 0) text = "new";
      else text = change.percent === null ? `${change.cents > 0 ? "+" : ""}${formatCents(change.cents)}` : `${PERCENT.format(change.percent)}%`;
    }
    return <button type="button" id={id} aria-expanded={open} onClick={onClick}>
      <span className="name">{name}</span><span className="track" aria-hidden="true"><span className={`bar ${cents < 0 ? "negative" : ""}`} style={{ left: percent(Math.min(cents, 0) - low), width: percent(Math.abs(cents)) }} /></span>
      <span className="number">{formatCents(cents)}</span><span className={`change ${compareCents === 0 || change.cents === null ? "" : change.cents > 0 ? "up" : change.cents < 0 ? "down" : ""}`} role={change.cents === null ? "img" : undefined} aria-label={change.cents === null ? "nothing to compare with" : undefined}>{text}</span>
    </button>;
  };
  const byYear = monthlyByYear(state.rows, state.allRows);
  const years = Object.keys(monthlyByYear(state.allRows)).filter((year) => year >= "2024").sort().reverse();
  const monthlySeries = years.map((year, index) => lineSeries(colors, year, year, byYear[year] ?? Array(12).fill(null), index));
  const year = state.period.slice(0, 4);
  const place = new Map(state.taxonomy.categories.map(({ id }, index) => [id, index]));
  const trendSeries = categoryTrend(state.rows, year, state.allRows).map(({ categoryId, category, values }) => lineSeries(colors, categoryId, category, values, place.get(categoryId) ?? 0));
  const trendBase = baseOption(colors, `Monthly cost per category in ${year}. The month by category table has these numbers.`, MONTHS);
  const yearly = yearlyTotals(state.rows, state.allRows).filter(({ year: item }) => item >= "2024");
  const yearlyBase = baseOption(colors, `Yearly totals. ${yearly.map((item) => `${item.year}: ${formatCents(item.total)}, fixed ${formatCents(item.fixed)}, variable ${formatCents(item.variable)}`).join(". ")}.`, yearly.map((item) => item.year));
  const bar = (name: string, key: "fixed" | "variable", color: string) => ({ type: "bar", name, stack: "year", data: yearly.map((item) => item[key]), color, barMaxWidth: 24, cursor: "default", itemStyle: { borderColor: colors.surface, borderWidth: 1 } });
  const yearlyOption = { ...yearlyBase, grid: { ...yearlyBase.grid, top: 44 }, tooltip: { ...yearlyBase.tooltip, axisPointer: { type: "shadow" } }, legend: { data: ["Fixed", "Variable"], selectedMode: false, top: 0, left: 0, textStyle: { color: colors.text } }, series: [bar("Fixed", "fixed", colors.series[0]), bar("Variable", "variable", colors.series[1]), { type: "line", name: "Total", data: yearly.map((item) => item.total), color: colors.muted, silent: true, lineStyle: { width: 0 }, symbol: "circle", symbolSize: 0.1, label: { show: true, position: "top", color: colors.text, fontSize: 11, formatter: ({ value }: { value: number }) => compact(value) }, labelLayout: { hideOverlap: true } }] };
  const { months, columns, cell } = pivot(state.rows, null, { month: state.pivotMonth, year: state.pivotYear }, state.allRows);
  const max = Math.max(1, ...months.flatMap((month) => columns.map(({ categoryId }) => cell(month, categoryId) ?? 0)));
  const amountCell = (cents: number | null, label: string, className: string, filters: Filters) => <td key={label} className={className} style={cents !== null && cents > 0 && className !== "total" ? { "--heat": `${Math.round(Math.sqrt(Math.min(cents / max, 1)) * 55)}%` } as CSSProperties : undefined}>{cents !== null && <button type="button" aria-label={`${label}: ${formatCents(cents)}`} onClick={() => onFilter(filters)}>{formatCents(cents)}</button>}</td>;
  const rowCells = (name: string, className: string, filters: Filters, amount: (month: string) => number | null) => months.map((month) => amountCell(amount(month), `${name}, ${periodLabel(month)}`, className, { ...filters, ...periodRange(month, null) }));
  const { sources } = sourceAccountTotals(state.rows, range);
  return <div>
    <section className="card" aria-labelledby="sources-title">
      <div className="card-head">
        <div>
          <h2 id="sources-title">Source Accounts</h2>
          <p className="muted">Same period and expense class as the total above ({dateRangeText(range)}).</p>
        </div>
        <Expand title="Source Accounts" />
      </div>
      {sources.length ? <div className="scroll">
        <table className="deposits sources">
          <thead><tr><th scope="col">Source Account</th><th scope="col" className="number">Amount</th><th scope="col" className="number">Share</th></tr></thead>
          <tbody>{sources.map(({ source, cents, share }) => <tr key={source}>
            <td>{source}</td>
            <td className="number">{formatCents(cents)}</td>
            <td className="number">{share === null ? "—" : share > 0 && share < 1 ? "<1%" : Math.round(share) + "%"}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="muted">No transactions in this period.</p>}
    </section>
    <div className="pair">
      <section className="card" aria-labelledby="categories-title"><div className="card-head"><div><h2 id="categories-title">Categories</h2><p className="muted" id="categories-sub">{periodLabel(state.period)}, change against {compareRange.start} to {compareRange.end}{expanded ? ". Select a category to see its subcategories, or a subcategory to list its transactions." : ""}</p></div><div className="card-tools"><div className="segmented" id="types" role="group" aria-label="Expense type">{["all", "fixed", "variable"].map((type) => <button key={type} type="button" value={type} aria-pressed={state.type === type} onClick={() => update({ type })}>{type[0].toUpperCase() + type.slice(1)}</button>)}</div><Expand title="Categories" /></div></div>
        <ol className="ranking" id="ranking" ref={rankingRef}>{ranked.map((item) => <li key={item.categoryId}>{rankButton(item.category, item, () => expanded ? toggle(setRankedOpen, item.categoryId) : listTransactions({ categoryId: item.categoryId }), expanded ? rankedOpen.has(item.categoryId) : undefined, expanded ? `ranking-category-${item.categoryId}` : undefined)}{item.subcategories.length > 0 && <ol aria-label={`${item.category} subcategories`}>{item.subcategories.map((sub) => <li key={sub.subcategoryId}>{rankButton(sub.subcategory, sub, () => listTransactions({ subcategoryId: sub.subcategoryId }))}</li>)}</ol>}</li>)}{ranked.length === 0 && <li className="muted">No {state.capital === "capital" ? "capital " : state.capital === "non_capital" ? "non-capital " : ""}{state.type === "all" ? "" : `${state.type} `}expenses in this period.</li>}</ol>
      </section>
      <section className="card" aria-labelledby="trend-title"><div className="card-head"><div><h2 id="trend-title">Category trend {year}</h2><p className="muted">Select a point to list its transactions, or a name to hide its line.</p></div><Expand title={`Category trend ${year}`} /></div><Lines key={`trend-${state.book}`} id="trend" option={{ ...trendBase, tooltip: { ...trendBase.tooltip, order: "valueDesc" } }} series={trendSeries} initial={() => true} onPoint={(id, index) => onFilter({ categoryId: Number(id), ...periodRange(monthOf(year, index), null) })} /></section>
    </div>
    <div className="pair"><section className="card" aria-labelledby="monthly-title"><div className="card-head"><div><h2 id="monthly-title">Monthly total</h2><p className="muted">One line per year. Select a point to list its transactions.</p></div><Expand title="Monthly total" /></div><Lines key={`monthly-${state.book}`} id="monthly" option={baseOption(colors, "Monthly total, one line per year. The Total row of the month by category table has these numbers.", MONTHS)} series={monthlySeries} initial={(_, index) => index < 3} onPoint={(id, index) => onFilter(periodRange(monthOf(id, index), null))} /></section>
      <section className="card" aria-labelledby="yearly-title"><div className="card-head"><div><h2 id="yearly-title">Yearly totals</h2><p className="muted">Fixed and variable, with the total above.</p></div><Expand title="Yearly totals" /></div><Chart id="yearly-chart" className="chart" option={yearlyOption} /></section></div>
    <section className="card" aria-labelledby="pivot-title"><div className="card-head"><div><h2 id="pivot-title">Month by category</h2><p className="muted">Stronger colour means higher cost. Open a category to see its subcategories.</p></div><div className="card-tools"><label className="pivot-filter"><span>Month</span><select id="pivot-month" autoComplete="off" value={state.pivotMonth ?? ""} onChange={(event) => update({ pivotMonth: event.target.value })}><option value="">All months</option>{FULL_MONTHS.map((name, index) => <option key={name} value={String(index + 1).padStart(2, "0")}>{name}</option>)}</select></label><label className="pivot-filter"><span>Year</span><select id="pivot-year" autoComplete="off" value={state.pivotYear ?? ""} onChange={(event) => update({ pivotYear: event.target.value })}><option value="">All years</option>{periodOptions(state.allRows).years.map((value) => <option key={value} value={value}>{value}</option>)}</select></label><Expand title="Month by category" /></div></div>
      <div className="scroll" id="pivot-scroll" tabIndex={0} role="region" aria-labelledby="pivot-title"><table className="pivot" id="pivot"><thead><tr><th scope="col">Category</th>{months.map((month) => <th key={month} scope="col">{periodLabel(month)}</th>)}</tr></thead><tbody><tr><th scope="row" className="total">Total</th>{rowCells("Total", "total", {}, (month) => byYear[month.slice(0, 4)]?.[Number(month.slice(5)) - 1] ?? null)}</tr>{columns.map(({ categoryId, category, subcategories }) => <Fragment key={categoryId}><tr><th scope="row" id={`pivot-category-${categoryId}`}><button type="button" aria-expanded={pivotOpen.has(categoryId)} onClick={() => toggle(setPivotOpen, categoryId)}>{category}</button></th>{rowCells(category, "", { categoryId }, (month) => cell(month, categoryId))}</tr>{pivotOpen.has(categoryId) && subcategories.map(({ subcategoryId, subcategory }) => <tr key={subcategoryId}><th scope="row" className="sub" aria-label={`${category} / ${subcategory}`}>{subcategory}</th>{rowCells(`${category} / ${subcategory}`, "sub", { subcategoryId }, (month) => cell(month, categoryId, subcategoryId))}</tr>)}</Fragment>)}</tbody></table></div>
    </section>
  </div>;
}
