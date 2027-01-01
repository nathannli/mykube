import {
  categoryTrend, comparisonRange, dataThrough, formatCents, monthlyByYear, periodRange, pivot, rankCategories, rankSubcategories, yearlyTotals,
} from "./logic.js";

const echarts = globalThis.echarts;

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const HUES = 8;
const CLICK_RADIUS = 20;
// For the monthly and yearly totals. The API already drops older finance rows; the parents book keeps them for the other cards.
const FIRST_YEAR = "2024";
const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const PERCENT = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0, signDisplay: "exceptZero" });

const $ = (id) => document.getElementById(id);
export const compact = (cents) => COMPACT.format(cents / 100);
const money = (cents) => (typeof cents === "number" ? formatCents(cents) : "–");
const monthOf = (year, index) => `${year}-${String(index + 1).padStart(2, "0")}`;

const openCategories = new Set();
const openRanked = new Set();
let drawnBook = null;

export function el(tag, attributes, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children.filter((child) => child !== null && child !== undefined && child !== ""));
  return node;
}

export function periodLabel(period) {
  const [year, month] = period.split("-");
  return month ? `${MONTHS[Number(month) - 1]} ${year}` : year;
}

export function changeText({ cents, percent }, compareCents, withAmount = false) {
  if (cents === null) return el("span", { class: "change", role: "img", "aria-label": "nothing to compare with" }, "–");
  if (cents !== 0 && compareCents === 0) return el("span", { class: "change" }, "new");
  const amount = `${cents > 0 ? "+" : ""}${formatCents(cents)}`;
  const share = percent === null ? null : `${PERCENT.format(percent)}%`;
  let text = amount;
  if (share !== null) text = withAmount ? `${amount} (${share})` : share;
  let direction = "";
  if (cents > 0) direction = "up";
  else if (cents < 0) direction = "down";
  return el("span", { class: `change ${direction}` }, text);
}

// ECharts

const resizer = new ResizeObserver((entries) => {
  for (const { target } of entries) if (target.clientWidth > 0) echarts.getInstanceByDom(target).resize();
});

export function chartIn(id) {
  const existing = echarts.getInstanceByDom($(id));
  if (existing) return existing;
  resizer.observe($(id));
  return echarts.init($(id));
}

export function theme() {
  const style = getComputedStyle(document.documentElement);
  const color = (name) => style.getPropertyValue(`--${name}`).trim();
  return {
    text: color("text"), muted: color("muted"), surface: color("surface"), border: color("border"),
    series: Array.from({ length: HUES }, (_, index) => color(`series-${index + 1}`)),
  };
}

export function baseOption(colors, description, categories) {
  const text = { color: colors.muted, fontSize: 12 };
  return {
    animation: false,
    aria: { show: true, label: { description } },
    textStyle: { fontFamily: getComputedStyle(document.body).fontFamily },
    grid: { left: 0, right: 12, top: 14, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
    tooltip: {
      trigger: "axis", confine: true, valueFormatter: money, backgroundColor: colors.surface, borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 13 }, axisPointer: { lineStyle: { color: colors.muted, type: "solid" } },
    },
    xAxis: {
      type: "category", data: categories, axisTick: { show: false }, axisLabel: { ...text, hideOverlap: true },
      axisLine: { lineStyle: { color: colors.border } },
    },
    yAxis: {
      type: "value", minInterval: 100, axisLabel: { ...text, formatter: compact },
      splitLine: { lineStyle: { color: colors.border } },
    },
  };
}

// After the eighth line the hues start again, with a dashed line and another point shape.
function lineSeries(colors, id, name, values, index) {
  const color = colors.series[index % HUES];
  const again = index >= HUES;
  return {
    type: "line", id: String(id), name, data: values.map((value) => value ?? "-"),
    color, lineStyle: { width: 2, type: again ? "dashed" : "solid" },
    // Without showAllSymbol a month between two gaps can be invisible on a narrow screen.
    symbol: again ? "diamond" : "circle", symbolSize: 8, showSymbol: true, showAllSymbol: true,
    itemStyle: { color, borderColor: colors.surface, borderWidth: 1 },
    emphasis: { focus: "series" },
  };
}

// Draws lines with a legend in HTML: the one of ECharts cuts off names that do not fit and has no keyboard use.
function drawLines(id, option, shown, onPoint) {
  const chart = chartIn(`${id}-chart`);
  const isShown = (name) => chart.getOption().legend[0].selected[name] !== false;
  // What the reader switched on or off survives a redraw.
  const chosen = chart.getOption()?.legend?.[0].selected;
  chart.setOption({ ...option, legend: { show: false, selected: { ...shown, ...chosen } } }, { notMerge: true });
  // A point is only 8px wide and ECharts reports no click next to it, so a finger would miss: take the nearest one.
  chart.getDom().onclick = (event) => {
    const box = chart.getDom().getBoundingClientRect();
    let nearest = { distance: CLICK_RADIUS };
    for (const { id: seriesId, data } of option.series.filter((line) => isShown(line.name))) {
      data.forEach((value, index) => {
        if (value === "-") return;
        const [x, y] = chart.convertToPixel({ seriesId }, [index, value]);
        const distance = Math.hypot(box.left + x - event.clientX, box.top + y - event.clientY);
        if (distance < nearest.distance) nearest = { distance, seriesId, index };
      });
    }
    if (nearest.seriesId) {
      // Point clicks filter transactions; they must not also expand the card.
      event.stopPropagation();
      onPoint(nearest.seriesId, nearest.index);
    }
  };
  $(`${id}-legend`).replaceChildren(...option.series.map(({ name, color, lineStyle }) => {
    const key = el("span", { class: "key" });
    key.style.borderTop = `3px ${lineStyle.type} ${color}`;
    const button = el("button", { type: "button", "aria-pressed": isShown(name) }, key, name);
    button.addEventListener("click", () => {
      chart.dispatchAction({ type: "legendToggleSelect", name });
      button.setAttribute("aria-pressed", isShown(name));
    });
    return button;
  }));
}

function drawMonthly(state, colors, onFilter) {
  const byYear = monthlyByYear(state.rows, state.allRows);
  const years = Object.keys(monthlyByYear(state.allRows)).filter((year) => year >= FIRST_YEAR).sort().reverse();
  const description = "Monthly total, one line per year. The Total row of the month by category table has these numbers.";
  drawLines("monthly", {
    ...baseOption(colors, description, MONTHS),
    series: years.map((year, index) => lineSeries(colors, year, year, byYear[year] ?? Array(12).fill(null), index)),
  }, Object.fromEntries(years.map((year, index) => [year, index < 3])),
  (year, index) => onFilter(periodRange(monthOf(year, index), null)));
}

function drawYearly(state, colors) {
  const years = yearlyTotals(state.rows, state.allRows).filter(({ year }) => year >= FIRST_YEAR);
  const description = `Yearly totals. ${years.map(({ year, total, fixed, variable }) =>
    `${year}: ${formatCents(total)}, fixed ${formatCents(fixed)}, variable ${formatCents(variable)}`).join(". ")}.`;
  const base = baseOption(colors, description, years.map(({ year }) => year));
  const bar = (name, key, color) => ({
    type: "bar", name, stack: "year", data: years.map((year) => year[key]), color, barMaxWidth: 24, cursor: "default",
    itemStyle: { borderColor: colors.surface, borderWidth: 1 },
  });
  chartIn("yearly-chart").setOption({
    ...base,
    grid: { ...base.grid, top: 44 },
    tooltip: { ...base.tooltip, axisPointer: { type: "shadow" } },
    legend: { data: ["Fixed", "Variable"], selectedMode: false, top: 0, left: 0, textStyle: { color: colors.text } },
    series: [
      bar("Fixed", "fixed", colors.series[0]),
      bar("Variable", "variable", colors.series[1]),
      { // no line and no points: it carries the label and the tooltip row
        type: "line", name: "Total", data: years.map(({ total }) => total), color: colors.muted, silent: true,
        lineStyle: { width: 0 }, symbol: "circle", symbolSize: 0.1,
        label: { show: true, position: "top", color: colors.text, fontSize: 11, formatter: ({ value }) => compact(value) },
        labelLayout: { hideOverlap: true },
      },
    ],
  }, { notMerge: true });
}

function drawTrend(state, colors, onFilter) {
  const year = state.period.slice(0, 4);
  const place = new Map(state.taxonomy.categories.map(({ id }, index) => [id, index]));
  const base = baseOption(colors, `Monthly cost per category in ${year}. The month by category table has these numbers.`, MONTHS);
  $("trend-title").textContent = `Category trend ${year}`;
  drawLines("trend", {
    ...base,
    tooltip: { ...base.tooltip, order: "valueDesc" },
    series: categoryTrend(state.rows, year, state.allRows).map(({ categoryId, category, values }) =>
      lineSeries(colors, categoryId, category, values, place.get(categoryId))),
  }, {},
  (categoryId, index) => onFilter({ categoryId: Number(categoryId), ...periodRange(monthOf(year, index), null) }));
}

// HTML

export function drawRanking(state, onFilter) {
  const through = dataThrough(state.allRows);
  const range = periodRange(state.period, through);
  const compareRange = comparisonRange(state.period, state.compare, through);
  // Only the full-screen card opens a category in place. In the small card a category lists its transactions.
  const expanded = $("ranking").closest(".is-expanded") !== null;
  const ranked = rankCategories(state.rows, range, compareRange, state.type, state.allRows).map((item) => ({
    ...item,
    subcategories: expanded && openRanked.has(item.categoryId)
      ? rankSubcategories(state.rows, range, compareRange, state.type, item.categoryId, state.allRows) : [],
  }));
  const shown = ranked.flatMap((item) => [item, ...item.subcategories]).map(({ cents }) => cents);
  const low = Math.min(0, ...shown);
  const high = Math.max(0, ...shown);
  const percent = (cents) => `${(cents * 100) / (high - low || 1)}%`;

  function rankButton(name, { cents, compareCents, change }, attributes, onClick) {
    const bar = el("span", { class: `bar ${cents < 0 ? "negative" : ""}` });
    bar.style.left = percent(Math.min(cents, 0) - low);
    bar.style.width = percent(Math.abs(cents));
    const button = el("button", { type: "button", ...attributes },
      el("span", { class: "name" }, name),
      el("span", { class: "track", "aria-hidden": "true" }, bar),
      el("span", { class: "number" }, formatCents(cents)),
      changeText(change, compareCents));
    button.addEventListener("click", onClick);
    return button;
  }

  const listTransactions = (filters) => onFilter({ ...filters, type: state.type, ...periodRange(state.period, null) });

  $("categories-sub").textContent = `${periodLabel(state.period)}, change against ${compareRange.start} to ${compareRange.end}${
    expanded ? ". Select a category to see its subcategories, or a subcategory to list its transactions." : ""}`;
  for (const button of $("types").children) button.setAttribute("aria-pressed", button.value === state.type);
  $("ranking").replaceChildren(...ranked.map((item) => {
    const { categoryId, category, subcategories } = item;
    if (!expanded) return el("li", {}, rankButton(category, item, {}, () => listTransactions({ categoryId })));
    const id = `ranking-category-${categoryId}`;
    const toggle = () => {
      if (!openRanked.delete(categoryId)) openRanked.add(categoryId);
      drawRanking(state, onFilter);
      $(id).focus({ preventScroll: true });
    };
    return el("li", {},
      rankButton(category, item, { id, "aria-expanded": openRanked.has(categoryId) }, toggle),
      subcategories.length === 0 ? null : el("ol", { "aria-label": `${category} subcategories` },
        ...subcategories.map((sub) =>
          el("li", {}, rankButton(sub.subcategory, sub, {}, () => listTransactions({ subcategoryId: sub.subcategoryId }))))));
  }));
  const sliceName = state.capital === "capital" ? "capital " : state.capital === "non_capital" ? "non-capital " : "";
  const typeName = state.type === "all" ? "" : `${state.type} `;
  if (ranked.length === 0) $("ranking").append(el("li", { class: "muted" }, `No ${sliceName}${typeName}expenses in this period.`));
}

function drawPivot(state, onFilter) {
  const { months, columns, cell } = pivot(state.rows, null, { month: state.pivotMonth, year: state.pivotYear }, state.allRows);
  const byYear = monthlyByYear(state.rows, state.allRows);
  const max = Math.max(1, ...months.flatMap((month) => columns.map(({ categoryId }) => cell(month, categoryId) ?? 0)));

  function amountCell(cents, label, className, filters) {
    if (cents === null) return el("td", { class: className });
    const button = el("button", { type: "button", "aria-label": `${label}: ${formatCents(cents)}` }, formatCents(cents));
    button.addEventListener("click", () => onFilter(filters));
    const node = el("td", { class: className }, button);
    // The square root keeps small categories visible next to a large one such as rent.
    if (cents > 0 && className !== "total") node.style.setProperty("--heat", `${Math.round(Math.sqrt(Math.min(cents / max, 1)) * 55)}%`);
    return node;
  }

  const monthColumns = months.map((month) => ({ month, label: periodLabel(month), range: periodRange(month, null) }));
  const amountRow = (head, name, className, filters, centsIn) => el("tr", {}, head,
    ...monthColumns.map(({ month, label, range }) => amountCell(centsIn(month), `${name}, ${label}`, className, { ...filters, ...range })));

  const body = columns.flatMap(({ categoryId, category, subcategories }) => {
    const open = openCategories.has(categoryId);
    const button = el("button", { type: "button", "aria-expanded": open }, category);
    button.addEventListener("click", () => {
      if (!openCategories.delete(categoryId)) openCategories.add(categoryId);
      drawPivot(state, onFilter);
      $(`pivot-category-${categoryId}`).firstChild.focus({ preventScroll: true });
    });
    return [
      amountRow(el("th", { scope: "row", id: `pivot-category-${categoryId}` }, button),
        category, "", { categoryId }, (month) => cell(month, categoryId)),
      ...(open ? subcategories.map(({ subcategoryId, subcategory }) => {
        const name = `${category} / ${subcategory}`;
        return amountRow(el("th", { scope: "row", class: "sub", "aria-label": name }, subcategory),
          name, "sub", { subcategoryId }, (month) => cell(month, categoryId, subcategoryId));
      }) : []),
    ];
  });

  $("pivot").replaceChildren(
    el("thead", {}, el("tr", {}, el("th", { scope: "col" }, "Category"), ...monthColumns.map(({ label }) => el("th", { scope: "col" }, label)))),
    el("tbody", {},
      amountRow(el("th", { scope: "row", class: "total" }, "Total"), "Total", "total", {},
        (month) => byYear[month.slice(0, 4)]?.[Number(month.slice(5)) - 1] ?? null),
      ...body));
}

export function drawCharts(state, onFilter) {
  if (state.book !== drawnBook) {
    // Nothing of the other book may stay: ids, names switched off, an open tooltip.
    openCategories.clear();
    openRanked.clear();
    for (const node of document.querySelectorAll(".chart")) echarts.getInstanceByDom(node)?.dispose();
    drawnBook = state.book;
  }
  const colors = theme();
  drawMonthly(state, colors, onFilter);
  drawYearly(state, colors);
  drawRanking(state, onFilter);
  drawTrend(state, colors, onFilter);
  drawPivot(state, onFilter);
}
