import { useCallback, useEffect, useRef, useState } from "react";
import * as logic from "./domain/logic";
import type { Book, Change, Contributions, Filters, Row, Taxonomy } from "./domain/logic";
import { Button } from "@heroui/react";
import ReportCards from "./ReportCards";
import Transactions, { SubcategoryGroups } from "./transactions/Transactions";

type Payload = Book;
export type AppState = {
  book: string; view: string; allRows: Row[]; rows: Row[]; taxonomy: Taxonomy | null; contributions: Contributions | null;
  contribYear: number | string | null; period: string | null; compare: string; type: string; capital: string;
  filters: Filters; pivotMonth: string | null; pivotYear: string | null;
};
const initial = (book: string, view: string): AppState => ({ book, view, allRows: [], rows: [], taxonomy: null, contributions: null,
  contribYear: null, period: null, compare: "last_year", type: "all", capital: "all", filters: {}, pivotMonth: null, pivotYear: null });
const label = (period: string) => period.length === 4 ? period : `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(period.slice(5)) - 1]} ${period.slice(0, 4)}`;

export default function App() {
  const route = logic.parseRoute(location.hash);
  const [state, setState] = useState<AppState>(() => initial(route.book, route.view));
  const [loading, setLoading] = useState<string | null>("Loading…");
  const [retry, setRetry] = useState(0);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const [action, setAction] = useState<"undo" | "reload" | null>(null);
  const payload = useRef<Payload | null>(null);
  const undo = useRef<Change[] | null>(null);
  const busy = useRef(false);
  const refocusUndo = useRef(false);
  const stateRef = useRef(state); stateRef.current = state;
  const update = useCallback((values: Partial<AppState>) => setState(previous => {
    const next = { ...previous, ...values };
    if (values.capital !== undefined) { next.rows = logic.sliceByCapital(next.allRows, next.capital); next.filters = { ...next.filters }; }
    return next;
  }), []);
  const showTransactions = useCallback((filters: Filters) => {
    update({ filters });
    requestAnimationFrame(() => { document.getElementById("transactions-title")?.focus({ preventScroll: true }); document.getElementById("transactions")?.scrollIntoView(); });
  }, [update]);
  useEffect(() => {
    const change = (event: HashChangeEvent) => {
      if (busy.current) { history.replaceState(null, "", event.oldURL); return; }
      const next = logic.parseRoute(location.hash);
      if (next.book === stateRef.current.book && payload.current) update({ view: next.view });
      else setState(previous => ({ ...initial(next.book, next.view), compare: previous.compare, type: previous.type }));
    };
    addEventListener("hashchange", change);
    return () => removeEventListener("hashchange", change);
  }, [update]);
  useEffect(() => {
    const controller = new AbortController();
    const book = state.book;
    payload.current = null; undo.current = null; setStatus(""); setAction(null); setLoading("Loading…");
    fetch(`/api/books/${book}`, { signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json() as Promise<Payload>;
    }).then(data => {
      if (controller.signal.aborted || stateRef.current.book !== book) return;
      if (data.transactions.some(tx => typeof tx.is_capital !== "boolean")) { setLoading("Server update needed. Reload shortly."); return; }
      payload.current = data;
      const rows = logic.buildRows(data);
      const options = logic.periodOptions(rows);
      const { transactions: _transactions, contributions = null, ...taxonomy } = data;
      setState(previous => ({ ...previous, allRows: rows, rows, capital: "all", filters: {}, contribYear: null, taxonomy, contributions: logic.withFhsaRoom(contributions), period: options.months[0] ?? null, pivotMonth: "", pivotYear: options.years[0] ?? "" }));
      setLoading(null);
    }).catch(error => { if (!controller.signal.aborted) { console.error(error); setLoading("Could not load."); } });
    return () => controller.abort();
  }, [state.book, retry]);
  const save = useCallback(async (changes: Change[], openerId?: string) => {
    if (busy.current || !payload.current) return;
    busy.current = true; setSaving(true); setStatus("Saving…"); setAction(null);
    let result = 0;
    try { result = (await fetch(`/api/books/${stateRef.current.book}/edit`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ changes }) })).status; }
    catch (error) { console.error(error); }
    if (result === 200) {
      undo.current = logic.undoOf(changes);
      payload.current = { ...payload.current, ...logic.applyToBook(payload.current, changes) };
      const allRows = logic.buildRows(payload.current);
      setState(previous => ({ ...previous, allRows, rows: logic.sliceByCapital(allRows, previous.capital) }));
      setStatus("Saved."); setAction("undo");
    } else if (result === 409) { setStatus("This transaction changed since the page loaded. Reload to continue."); setAction("reload"); }
    else { setStatus("Not saved. Try again."); setAction(undo.current ? "undo" : null); }
    busy.current = false; setSaving(false);
    refocusUndo.current = openerId === "edit-action";
  }, []);
  // An effect, because the button is back only after React has drawn the result of the undo.
  useEffect(() => {
    if (saving || !refocusUndo.current) return;
    refocusUndo.current = false;
    // Focus that moved somewhere else during the undo stays there.
    if (document.activeElement !== document.body && !document.getElementById("editing")?.contains(document.activeElement)) return;
    (document.getElementById("edit-action") ?? document.getElementById("transactions-title"))?.focus({ preventScroll: true });
  }, [saving]);
  const isContributions = state.view === "contributions" && state.contributions !== null;
  const options = logic.periodOptions(state.allRows);
  const range = state.period ? logic.periodRange(state.period, logic.dataThrough(state.allRows)) : null;
  const current = range ? logic.totals(state.rows, range) : null;
  const comparedRange = state.period ? logic.comparisonRange(state.period, state.compare, logic.dataThrough(state.allRows)) : null;
  const compared = comparedRange ? logic.totals(state.rows, comparedRange) : null;
  const comparisonAvailable = comparedRange && logic.filterRows(state.allRows, comparedRange).length > 0;
  const difference = current && compared && comparisonAvailable ? logic.change(current.total, compared.total) : null;
  const comparisonText = difference && difference.cents !== null && compared ? difference.cents === 0 ? "No change" : `${difference.cents > 0 ? "Up" : "Down"} ${logic.formatCents(Math.abs(difference.cents))}${difference.percent === null ? (compared.total === 0 ? " (new spending)" : "") : ` (${Math.round(Math.abs(difference.percent)) < 1 ? "<1" : Math.round(Math.abs(difference.percent))}% ${difference.cents > 0 ? "more" : "less"})`}` : "";
  return <>
    <header className="wrap page-header"><h1>My finance</h1><div className="header-nav">
      {state.contributions !== null && <nav className="segmented" aria-label="Section" inert={saving}><a href={logic.routeHash(state.book, "expenses")} aria-current={!isContributions ? "page" : undefined}>Expenses</a><a href={logic.routeHash(state.book, "contributions")} aria-current={isContributions ? "page" : undefined}>Contributions</a></nav>}
      <nav className="segmented" aria-label="Book" inert={saving}><a href="#finance" aria-current={state.book === "finance" ? "page" : undefined}>Nathan</a><a href="#parents" aria-current={state.book === "parents_finance" ? "page" : undefined}>Parents</a></nav>
    </div></header>
    {loading !== null ? <div className="wrap state" role="status"><p>{loading}</p>{loading !== "Loading…" && <Button className="button" onPress={() => setRetry(n => n + 1)}>Try again</Button>}</div> :
    <main className="wrap">{isContributions ? <ReportCards state={state} onFilter={showTransactions} update={update} contributions /> : !state.allRows.length ? <div className="state">No transactions</div> : <>
      <section className="controls" aria-label="Period and comparison"><div className="segmented" role="group" aria-label="Expense class">{[["all", "All"], ["non_capital", "Non-capital"], ["capital", "Capital"]].map(([value, text]) => <button key={value} type="button" value={value} aria-pressed={state.capital === value} onClick={() => { if (value !== state.capital) update({ capital: value }); }}>{text}</button>)}</div>
        <label className="field"><span>Period</span><select value={state.period ?? ""} onChange={e => update({ period: e.target.value })}><optgroup label="Months">{options.months.map((p: string) => <option key={p} value={p}>{label(p)}</option>)}</optgroup><optgroup label="Years">{options.years.map((p: string) => <option key={p} value={p}>{label(p)}</option>)}</optgroup></select></label>
        <label className="field"><span>Compare with</span><select value={state.compare} onChange={e => update({ compare: e.target.value })}><option value="last_year">Last year</option><option value="previous">Previous period</option></select></label><p className="muted">Data through {logic.dataThrough(state.allRows)}</p></section>
      {current && range && <section className="summary" aria-label="Spending summary"><div className="card tile tile-total"><h2>{state.capital === "all" ? "Total" : state.capital === "capital" ? "Capital" : "Non-capital"} spending</h2><p className="muted tile-period">{logic.dateRangeText(range)}</p><p className="figure">{logic.formatCents(current.total)}</p><p className="tile-change">{compared && comparedRange && (comparisonAvailable ? <><span className={`change ${difference && difference.cents !== null && difference.cents > 0 ? "up" : difference && difference.cents !== null && difference.cents < 0 ? "down" : ""}`}>{comparisonText}</span> <span className="muted">vs {logic.formatCents(compared.total)} {state.capital === "all" ? "total" : state.capital === "capital" ? "capital" : "non-capital"} spent {state.compare === "last_year" ? "in the same period last year" : "in the previous period"} ({logic.dateRangeText(comparedRange)})</span></> : `No transactions in the comparison period (${logic.dateRangeText(comparedRange)})`)}</p></div><div className="card tile"><h2>Fixed spending</h2><p className="figure">{logic.formatCents(current.fixed)}</p><p className="muted tile-note">Part of total spending</p></div><div className="card tile"><h2>Variable spending</h2><p className="figure">{logic.formatCents(current.variable)}</p><p className="muted tile-note">Part of total spending</p></div></section>}
      <ReportCards state={state} onFilter={showTransactions} update={update}>
      <section className="card" id="transactions" aria-labelledby="transactions-title"><Transactions state={state} rows={logic.filterRows(state.rows, state.filters)} save={save} disabled={saving} hasStatus={status !== ""} filters={<div className="filters">
        <label className="field field-search"><span>Search</span><input autoComplete="off" type="search" placeholder="Merchant, comment or ID" value={state.filters.query ?? ""} onChange={e => update({ filters: { ...state.filters, query: e.target.value } })} /></label>
        <label className="field"><span>Category</span><select autoComplete="off" value={state.filters.subcategoryId ? `subcategory-${state.filters.subcategoryId}` : state.filters.categoryId ? `category-${state.filters.categoryId}` : ""} onChange={e => { const [kind, id] = e.target.value.split("-"); update({ filters: { ...state.filters, categoryId: kind === "category" ? Number(id) : undefined, subcategoryId: kind === "subcategory" ? Number(id) : undefined } }); }}><option value="">All categories</option>{state.taxonomy && <SubcategoryGroups taxonomy={state.taxonomy} first={(category) => <option value={`category-${category.id}`}>{category.name} (all)</option>} />}</select></label>
        <label className="field"><span>Period</span><select autoComplete="off" value={!state.filters.start ? "" : state.filters.start.slice(0, 7) === state.filters.end?.slice(0, 7) ? state.filters.start.slice(0, 7) : state.filters.start.slice(0, 4)} onChange={e => update({ filters: { ...state.filters, ...(e.target.value ? logic.periodRange(e.target.value, null) : { start: undefined, end: undefined }) } })}><option value="">All time</option><optgroup label="Months">{options.months.map((p: string) => <option key={p} value={p}>{label(p)}</option>)}</optgroup><optgroup label="Years">{options.years.map((p: string) => <option key={p} value={p}>{label(p)}</option>)}</optgroup></select></label>
        <label className="field"><span>Type</span><select autoComplete="off" value={state.filters.type ?? "all"} onChange={e => update({ filters: { ...state.filters, type: e.target.value } })}><option value="all">All types</option><option value="fixed">Fixed</option><option value="variable">Variable</option></select></label>
        <label className="field"><span>Source Account</span><select autoComplete="off" value={state.filters.source ?? ""} onChange={e => update({ filters: { ...state.filters, source: e.target.value || undefined } })}><option value="">All sources</option>{logic.sourceAccountOptions(state.allRows).map(({ value, label }) => <option key={value} value={value}>{label}</option>)}</select></label>
        {Object.entries(state.filters).some(([key, value]) => value && !(key === "type" && value === "all")) && <button type="button" className="button" onClick={() => { update({ filters: {} }); document.getElementById("transactions-title")?.focus({ preventScroll: true }); }}>Clear filters</button>}
      </div>}><span id="edit-status" role="status">{status}</span>{action && <button type="button" id="edit-action" className="button" onKeyDown={e => { if (e.key === "Enter" && e.repeat) e.preventDefault(); }} onClick={e => { if (e.detail >= 2) return; if (action === "reload") setRetry(n => n + 1); else if (undo.current) void save(undo.current, "edit-action"); }}>{action === "reload" ? "Reload" : status === "Saved." ? "Undo" : "Undo last save"}</button>}</Transactions></section>
      </ReportCards>
    </>}</main>}
  </>;
}
