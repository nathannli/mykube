import {
  buildRows, change, comparisonRange, dataThrough, filterRows, formatCents, periodOptions, periodRange, totals,
} from "./logic.js";
import { changeText, drawCharts, el, periodLabel } from "./charts.js";
import { drawTransactions } from "./transactions.js";

const BOOKS = { "#finance": "finance", "#parents": "parents_finance" };

export const state = {
  book: null, rows: [], taxonomy: null, period: null, compare: "last_year", type: "all", filters: {},
};

const $ = (id) => document.getElementById(id);
let request = null;

function showState(text, canRetry = false) {
  $("state").hidden = text === null;
  $("content").hidden = text !== null;
  $("state-text").textContent = text ?? "";
  $("retry").hidden = !canRetry;
}

function periodSelectOptions({ months, years }) {
  const group = (label, periods) =>
    el("optgroup", { label }, ...periods.map((period) => el("option", { value: period }, periodLabel(period))));
  return [group("Months", months), group("Years", years)];
}

function categorySelectOptions({ categories, subcategories }) {
  const byName = (a, b) => a.name.localeCompare(b.name);
  return categories.toSorted(byName).map((category) =>
    el("optgroup", { label: category.name },
      el("option", { value: `category-${category.id}` }, `${category.name} (all)`),
      ...subcategories.filter((item) => item.category_id === category.id).toSorted(byName)
        .map((item) => el("option", { value: `subcategory-${item.id}` }, `${category.name} / ${item.name}`))));
}

function drawSummary() {
  const through = dataThrough(state.rows);
  const compareRange = comparisonRange(state.period, state.compare, through);
  const current = totals(state.rows, periodRange(state.period, through));
  const compared = totals(state.rows, compareRange);
  const compareCents = compared.count === 0 ? null : compared.total;
  const dates = `${compareRange.start} to ${compareRange.end}`;

  $("period").value = state.period;
  $("compare").value = state.compare;
  $("through").textContent = through;
  $("total").textContent = formatCents(current.total);
  $("fixed").textContent = formatCents(current.fixed);
  $("variable").textContent = formatCents(current.variable);
  $("total-change").replaceChildren(changeText(change(current.total, compareCents), compareCents, true));
  $("total-compared").textContent = compareCents === null
    ? `No transactions from ${dates}`
    : `against ${formatCents(compareCents)} from ${dates}`;
}

function drawDashboard() {
  drawSummary();
  drawCharts(state, showTransactions);
}

function drawFiltered() {
  const { query, categoryId, subcategoryId, type, start, end } = state.filters;
  if ($("filter-query").value !== (query ?? "")) $("filter-query").value = query ?? "";
  $("filter-category").value = subcategoryId ? `subcategory-${subcategoryId}` : categoryId ? `category-${categoryId}` : "";
  // Filters always hold a whole month or a whole year.
  $("filter-period").value = !start ? "" : start.slice(0, 7) === end.slice(0, 7) ? start.slice(0, 7) : start.slice(0, 4);
  $("filter-type").value = type ?? "all";
  $("filter-clear").hidden = !(query || categoryId || subcategoryId || start || (type ?? "all") !== "all");
  drawTransactions(state, filterRows(state.rows, state.filters));
}

export function setFilters(filters) {
  state.filters = filters;
  drawFiltered();
}

function showTransactions(filters) {
  setFilters(filters);
  $("transactions-title").focus({ preventScroll: true });
  $("transactions").scrollIntoView();
}

export function applyBook(book, payload) {
  if (book !== state.book) return;
  const { transactions, ...taxonomy } = payload;
  state.rows = buildRows(payload);
  state.taxonomy = taxonomy;
  if (state.rows.length === 0) return showState("No transactions");

  const options = periodOptions(state.rows);
  state.period ??= options.months[0];
  $("period").replaceChildren(...periodSelectOptions(options));
  $("filter-period").replaceChildren(el("option", { value: "" }, "All time"), ...periodSelectOptions(options));
  $("filter-category").replaceChildren(el("option", { value: "" }, "All categories"), ...categorySelectOptions(taxonomy));
  showState(null); // before drawing, because a hidden chart has no size
  drawDashboard();
  drawFiltered();
}

async function loadBook() {
  request?.abort();
  request = new AbortController();
  const { signal } = request;
  const book = BOOKS[location.hash] ?? "finance";
  // Ids mean something else in the other book, so no period or filter is carried over.
  Object.assign(state, { book, rows: [], taxonomy: null, period: null, filters: {} });
  for (const link of $("books").children) {
    if (BOOKS[link.hash] === book) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  showState("Loading…");
  try {
    const response = await fetch(`api/books/${book}`, { signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    applyBook(book, await response.json());
  } catch (error) {
    if (signal.aborted) return;
    console.error(error);
    showState("Could not load.", true);
  }
}

$("period").addEventListener("change", (event) => {
  state.period = event.target.value;
  drawDashboard();
});
$("compare").addEventListener("change", (event) => {
  state.compare = event.target.value;
  drawDashboard();
});
$("types").addEventListener("click", (event) => {
  if (!event.target.value) return;
  state.type = event.target.value;
  drawDashboard();
});

$("filter-query").addEventListener("input", (event) => setFilters({ ...state.filters, query: event.target.value }));
$("filter-category").addEventListener("change", (event) => {
  const [kind, id] = event.target.value.split("-");
  setFilters({
    ...state.filters,
    categoryId: kind === "category" ? Number(id) : undefined,
    subcategoryId: kind === "subcategory" ? Number(id) : undefined,
  });
});
$("filter-period").addEventListener("change", (event) => {
  const { start, end } = event.target.value ? periodRange(event.target.value, null) : {};
  setFilters({ ...state.filters, start, end });
});
$("filter-type").addEventListener("change", (event) => setFilters({ ...state.filters, type: event.target.value }));
$("filter-clear").addEventListener("click", () => {
  setFilters({});
  $("transactions-title").focus({ preventScroll: true }); // the button hides itself
});

$("retry").addEventListener("click", loadBook);
window.addEventListener("hashchange", loadBook);
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (state.rows.length > 0) drawDashboard();
});
loadBook();
