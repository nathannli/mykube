import {
  applyToBook, buildRows, change, comparisonRange, CONTRIBUTION_ALL_YEARS, dataThrough, dateRangeText, filterRows, formatCents, parseRoute, periodOptions, periodRange, routeHash, sliceByCapital, sourceAccountOptions, sourceAccountTotals, totals, undoOf, withFhsaRoom,
} from "./logic.js";
import { drawCharts, drawRanking, el, periodLabel } from "./charts.js";
import { drawContributions } from "./contributions.js";
import { drawTransactions, subcategoryGroups } from "./transactions.js";
import { transactionsXlsx } from "./xlsx.js";

const PIVOT_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export const state = {
  book: null, view: "expenses", allRows: [], rows: [], taxonomy: null, contributions: null, contribYear: null,
  period: null, compare: "last_year", type: "all", capital: "all", filters: {},
  pivotMonth: null, pivotYear: null,
};

const $ = (id) => document.getElementById(id);
let request = null;
let loaded = null; // the payload behind state.rows
let lastUndo = null; // the changes that undo the last save
let expandedCard = null;
let inertNodes = [];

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

function fillPivotFilters(years) {
  $("pivot-month").replaceChildren(
    el("option", { value: "" }, "All months"),
    ...PIVOT_MONTHS.map((name, index) => el("option", { value: String(index + 1).padStart(2, "0") }, name)));
  $("pivot-year").replaceChildren(
    el("option", { value: "" }, "All years"),
    ...years.map((year) => el("option", { value: year }, year)));
  $("pivot-month").value = state.pivotMonth;
  $("pivot-year").value = state.pivotYear;
}

function drawSummary() {
  const through = dataThrough(state.allRows);
  const currentRange = periodRange(state.period, through);
  const compareRange = comparisonRange(state.period, state.compare, through);
  const current = totals(state.rows, currentRange);
  const compared = totals(state.rows, compareRange);
  const hasComparison = filterRows(state.allRows, compareRange).length > 0;
  const compareCents = hasComparison ? compared.total : null;
  const compareLabel = state.compare === "last_year" ? "in the same period last year" : "in the previous period";
  const compareDates = dateRangeText(compareRange);
  const sliceTitles = { non_capital: "Non-capital spending", capital: "Capital spending", all: "Total spending" };
  const sliceSpent = { non_capital: "non-capital spent", capital: "capital spent", all: "total spent" };

  for (const button of $("capital").children) button.setAttribute("aria-pressed", button.value === state.capital);
  $("period").value = state.period;
  $("compare").value = state.compare;
  $("through").textContent = through;
  $("total-title").textContent = sliceTitles[state.capital];
  $("total-period").textContent = dateRangeText(currentRange);
  $("total").textContent = formatCents(current.total);
  $("fixed").textContent = formatCents(current.fixed);
  $("variable").textContent = formatCents(current.variable);

  const changeNode = $("total-change");
  if (compareCents === null) {
    changeNode.textContent = "";
    changeNode.className = "change";
    $("total-compared").textContent = `No transactions in the comparison period (${compareDates})`;
    return;
  }

  const difference = change(current.total, compareCents);
  if (difference.cents === 0) {
    changeNode.textContent = "No change";
    changeNode.className = "change";
  } else {
    const direction = difference.cents > 0 ? "Up" : "Down";
    const percent = difference.percent === null ? null : Math.round(Math.abs(difference.percent));
    const detail = percent === null
      ? (compareCents === 0 ? "new spending" : null)
      : `${percent < 1 ? "<1" : percent}% ${difference.cents > 0 ? "more" : "less"}`;
    changeNode.textContent = `${direction} ${formatCents(Math.abs(difference.cents))}${detail ? ` (${detail})` : ""}`;
    changeNode.className = `change ${difference.cents > 0 ? "up" : "down"}`;
  }
  $("total-compared").textContent = `vs ${formatCents(compareCents)} ${sliceSpent[state.capital]} ${compareLabel} (${compareDates})`;
}

function drawDashboard() {
  drawSummary();
  drawSources();
  drawCharts(state, showTransactions);
}

function drawSources() {
  const through = dataThrough(state.allRows);
  const currentRange = periodRange(state.period, through);
  const { sources } = sourceAccountTotals(state.rows, currentRange);
  $("source-note").textContent = `Same period and expense class as the total above (${dateRangeText(currentRange)}).`;
  const shareText = (share) => share === null ? "—" : share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`;
  $("source-rows").replaceChildren(...sources.map(({ source, cents, share }) =>
    el("tr", {},
      el("td", {}, source),
      el("td", { class: "number" }, formatCents(cents)),
      el("td", { class: "number" }, shareText(share)))));
  $("source-table").hidden = sources.length === 0;
  $("source-empty").hidden = sources.length > 0;
}

function updateNav() {
  const hasContributions = state.contributions !== null;
  $("views").hidden = !hasContributions;
  for (const link of $("views").children) {
    link.href = routeHash(state.book, link.dataset.view);
    if (link.dataset.view === state.view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  for (const link of $("books").children) {
    if (link.dataset.book === state.book) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}

function renderActiveView() {
  if (expandedCard) setExpanded(expandedCard, false);
  if (state.contributions === null && state.view === "contributions") state.view = "expenses";
  updateNav();
  const isContributions = state.view === "contributions";
  if (!isContributions && state.allRows.length === 0) return showState("No transactions");
  $("expenses-view").hidden = isContributions;
  $("contributions-view").hidden = !isContributions;
  showState(null); // before drawing, because a hidden chart has no size
  if (isContributions) {
    drawContributions(state);
  } else {
    drawDashboard();
    drawFiltered();
  }
}

function drawFiltered() {
  const { query, categoryId, subcategoryId, type, source, start, end } = state.filters;
  if ($("filter-query").value !== (query ?? "")) $("filter-query").value = query ?? "";
  $("filter-category").value = subcategoryId ? `subcategory-${subcategoryId}` : categoryId ? `category-${categoryId}` : "";
  // Filters always hold a whole month or a whole year.
  $("filter-period").value = !start ? "" : start.slice(0, 7) === end.slice(0, 7) ? start.slice(0, 7) : start.slice(0, 4);
  $("filter-type").value = type ?? "all";
  $("filter-source").value = source ?? "";
  $("filter-clear").hidden = !(query || categoryId || subcategoryId || start || source || (type ?? "all") !== "all");
  drawTransactions(state, filterRows(state.rows, state.filters), save);
}

export function setFilters(filters) {
  state.filters = filters;
  drawFiltered();
}

function showTransactions(filters) {
  if (expandedCard) setExpanded(expandedCard, false);
  setFilters(filters);
  $("transactions-title").focus({ preventScroll: true });
  $("transactions").scrollIntoView();
}

function cardTitle(card) {
  const id = card.getAttribute("aria-labelledby");
  return (id && document.getElementById(id)?.textContent) || "card";
}

function setExpanded(card, expanded) {
  const button = card.querySelector(".card-expand");
  if (!button) return;
  if (expanded) {
    if (expandedCard) setExpanded(expandedCard, false);
    for (let node = card; node !== document.body; node = node.parentElement) {
      for (const sibling of node.parentElement.children) {
        if (sibling !== node && !sibling.inert) {
          sibling.inert = true;
          inertNodes.push(sibling);
        }
      }
    }
    expandedCard = card;
    card.classList.add("is-expanded");
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    document.body.classList.add("has-expanded-card");
    card.scrollTop = 0;
    button.textContent = "Close";
    button.setAttribute("aria-expanded", "true");
    button.setAttribute("aria-label", `Close ${cardTitle(card)}`);
    button.focus({ preventScroll: true });
    if (state.view === "expenses" && state.allRows.length > 0) drawRanking(state, showTransactions);
    return;
  }
  if (expandedCard === card) expandedCard = null;
  for (const node of inertNodes) node.inert = false;
  inertNodes = [];
  card.classList.remove("is-expanded");
  card.removeAttribute("role");
  card.removeAttribute("aria-modal");
  document.body.classList.remove("has-expanded-card");
  card.scrollTop = 0;
  button.textContent = "Expand";
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-label", `Expand ${cardTitle(card)}`);
  if (state.view === "expenses" && state.allRows.length > 0) drawRanking(state, showTransactions);
}

export function applyBook(book, payload) {
  if (book !== state.book) return;
  if (payload.transactions.some((tx) => typeof tx.is_capital !== "boolean")) {
    return showState("Server update needed. Reload shortly.", true);
  }
  loaded = payload;
  const { transactions: _transactions, contributions = null, ...taxonomy } = payload;
  state.allRows = buildRows(payload);
  state.rows = sliceByCapital(state.allRows, state.capital);
  state.taxonomy = taxonomy;
  state.contributions = withFhsaRoom(contributions);
  if (state.allRows.length > 0) {
    const options = periodOptions(state.allRows);
    state.period ??= options.months[0];
    if (state.pivotMonth === null) state.pivotMonth = "";
    if (state.pivotYear === null) state.pivotYear = options.years[0] ?? "";
    $("period").replaceChildren(...periodSelectOptions(options));
    $("filter-period").replaceChildren(el("option", { value: "" }, "All time"), ...periodSelectOptions(options));
    $("filter-category").replaceChildren(el("option", { value: "" }, "All categories"), ...subcategoryGroups(taxonomy, ({ id, name }) =>
      el("option", { value: `category-${id}` }, `${name} (all)`)));
    $("filter-source").replaceChildren(el("option", { value: "" }, "All sources"),
      ...sourceAccountOptions(state.allRows).map(({ value, label }) => el("option", { value }, label)));
    fillPivotFilters(options.years);
  }
  renderActiveView();
}

function showEditStatus(text, action = "", onAction = null) {
  $("edit-status").textContent = text;
  $("edit-action").textContent = action;
  $("edit-action").hidden = !action;
  // The button is back at once after a quick save, so the second half of a double click must not reverse the undo.
  $("edit-action").onclick = (event) => {
    if (event.detail < 2) onAction();
  };
  $("edit-bar").classList.toggle("has-status", text !== "");
}

function setSaving(saving) {
  $("editing").disabled = saving;
  $("books").inert = saving;
  $("views").inert = saving;
}

// `openerId` is the control that gets the focus after the save.
async function save(changes, openerId) {
  if ($("editing").disabled) return;
  const { book } = state;
  const focused = document.activeElement;
  setSaving(true);
  showEditStatus("Saving…");
  let status = null;
  try {
    ({ status } = await fetch(`api/books/${book}/edit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes }),
    }));
  } catch (error) {
    console.error(error);
  }
  setSaving(false);

  const undo = () => save(lastUndo, "edit-action");
  if (status === 200) {
    lastUndo = undoOf(changes);
    applyBook(book, applyToBook(loaded, changes));
    showEditStatus("Saved.", "Undo", undo);
  } else if (status === 409) {
    showEditStatus("This transaction changed since the page loaded. Reload to continue.", "Reload", loadBook);
  } else {
    showEditStatus("Not saved. Try again.", lastUndo ? "Undo last save" : "", undo);
  }
  // Disabling a control drops its focus. Focus that moved somewhere else during the save stays there.
  if (document.activeElement === document.body || $("editing").contains(document.activeElement)) {
    // When a filter hides the first part of a split, the next part shown takes the focus.
    const target = status === 200 ? $(openerId) ?? document.querySelector(`[id^="${openerId}-"]`) : focused;
    target?.focus({ preventScroll: true });
    if (document.activeElement !== target) $("transactions-title").focus({ preventScroll: true });
  }
}

async function loadBook() {
  request?.abort();
  request = new AbortController();
  const { signal } = request;
  const { book, view } = parseRoute(location.hash);
  loaded = null;
  // Ids mean something else in the other book, so no period or filter is carried over.
  Object.assign(state, {
    book, view, allRows: [], rows: [], taxonomy: null, contributions: null, contribYear: null,
    period: null, capital: "all", filters: {}, pivotMonth: null, pivotYear: null,
  });
  updateNav();
  lastUndo = null;
  showEditStatus("");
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

$("capital").addEventListener("click", (event) => {
  if (!event.target.value || event.target.value === state.capital) return;
  state.capital = event.target.value;
  state.rows = sliceByCapital(state.allRows, state.capital);
  drawDashboard();
  setFilters({ ...state.filters });
});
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
$("pivot-month").addEventListener("change", (event) => {
  state.pivotMonth = event.target.value;
  drawDashboard();
});
$("pivot-year").addEventListener("change", (event) => {
  state.pivotYear = event.target.value;
  drawDashboard();
});
$("contrib-year").addEventListener("change", (event) => {
  const value = event.target.value;
  state.contribYear = value === CONTRIBUTION_ALL_YEARS ? CONTRIBUTION_ALL_YEARS : Number(value);
  drawContributions(state);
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
$("filter-source").addEventListener("change", (event) =>
  setFilters({ ...state.filters, source: event.target.value || undefined }));
$("filter-clear").addEventListener("click", () => {
  setFilters({});
  $("transactions-title").focus({ preventScroll: true }); // the button hides itself
});

$("download").addEventListener("click", () => {
  const url = URL.createObjectURL(transactionsXlsx(state.allRows));
  el("a", { href: url, download: `${state.book}-transactions.xlsx` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // some browsers read the file only after the click returns
});

$("edit-action").addEventListener("keydown", (event) => {
  if (event.key === "Enter" && event.repeat) event.preventDefault(); // a held Enter clicks again and again
});
$("retry").addEventListener("click", loadBook);
window.addEventListener("hashchange", (event) => {
  // The back button still works during a save, and the book must not change under it.
  if ($("editing").disabled) {
    history.replaceState(null, "", event.oldURL);
    return;
  }
  const { book, view } = parseRoute(location.hash);
  if (book === state.book && loaded !== null) {
    state.view = view;
    renderActiveView();
  } else {
    loadBook();
  }
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (state.view === "contributions" && state.contributions !== null) drawContributions(state);
  else if (state.allRows.length > 0) drawDashboard();
});

for (const card of document.querySelectorAll("main section.card")) {
  const button = card.querySelector(".card-expand");
  if (button) button.setAttribute("aria-label", `Expand ${cardTitle(card)}`);
}

$("content").addEventListener("click", (event) => {
  const expandButton = event.target.closest(".card-expand");
  if (expandButton) {
    const card = expandButton.closest("section.card");
    if (card) {
      event.stopPropagation();
      setExpanded(card, !card.classList.contains("is-expanded"));
    }
    return;
  }
  const card = event.target.closest("section.card");
  if (!card || !card.querySelector(".card-expand") || expandedCard === card) return;
  if (event.target.closest("button, a, input, select, textarea, label, .editor, .choices")) return;
  setExpanded(card, true);
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !expandedCard || document.querySelector(".editor")) return;
  const card = expandedCard;
  setExpanded(card, false);
  card.querySelector(".card-expand").focus({ preventScroll: true });
}, true);

loadBook();
