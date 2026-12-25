import { el } from "./charts.js";
import { formatCents, totals } from "./logic.js";

const PAGE_SIZE = 100;

const $ = (id) => document.getElementById(id);
let page = 0;
let pagedFilters = null;

function amount(row) {
  return row.adjustedCents === null
    ? [formatCents(row.cents)]
    : [formatCents(row.cents), " ", el("span", { class: "muted" }, `(was ${formatCents(row.costCents)})`)];
}

// `rows` are the rows that match state.filters.
export function drawTransactions(state, rows) {
  // setFilters always replaces the object, so a redraw with the same filters stays on its page.
  if (state.filters !== pagedFilters) page = 0;
  pagedFilters = state.filters;
  const lastPage = Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1);
  page = Math.min(page, lastPage);
  const first = page * PAGE_SIZE;
  const shown = rows.slice(first, first + PAGE_SIZE);

  $("transactions-count").textContent = rows.length === 0
    ? "No transactions match these filters."
    : `${rows.length.toLocaleString("en-US")} ${rows.length === 1 ? "transaction" : "transactions"}, total ${formatCents(totals(rows, {}).total)}`;
  $("transactions-table").hidden = rows.length === 0;
  $("transactions-rows").replaceChildren(...shown.map((row) =>
    el("tr", {},
      el("td", { class: "date" }, row.date),
      el("td", { class: "merchant" }, row.merchant, row.comments && el("span", { class: "comment muted" }, row.comments)),
      el("td", { class: "number amount" }, ...amount(row)),
      el("td", { class: "category" }, row.label))));

  $("pager").hidden = lastPage === 0;
  $("page-text").textContent = `${first + 1} to ${first + shown.length} of ${rows.length.toLocaleString("en-US")}`;
  $("page-newer").disabled = page === 0;
  $("page-older").disabled = page === lastPage;
  const turn = (by) => () => {
    page += by;
    drawTransactions(state, rows);
    $("transactions-title").focus({ preventScroll: true });
    $("transactions").scrollIntoView();
  };
  $("page-newer").onclick = turn(-1);
  $("page-older").onclick = turn(1);
}
