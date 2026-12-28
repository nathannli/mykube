// All dashboard calculations. Money is whole cents, dates are ISO strings and are never parsed
// with Date, which would bring time zones in.

const MAX_CENTS = 9_999_999_999; // the column is numeric(10,2)
const MONEY = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const byId = (items) => new Map(items.map((item) => [item.id, item]));
const pad = (number) => String(number).padStart(2, "0");

function shiftMonth(month, by) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

function lastDay(month) {
  const [year, number] = month.split("-").map(Number);
  if (number !== 2) return [4, 6, 9, 11].includes(number) ? 30 : 31;
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
}

function sumBy(rows, key) {
  const sums = new Map();
  for (const row of rows) sums.set(key(row), (sums.get(key(row)) ?? 0) + row.cents);
  return sums;
}

export function buildRows(book) {
  const types = byId(book.expense_types);
  const categories = byId(book.categories);
  const subcategories = byId(book.subcategories);
  return book.transactions
    .map((tx) => {
      const subcategory = subcategories.get(tx.subcategory_id);
      const category = categories.get(subcategory.category_id);
      return {
        id: tx.id,
        date: tx.date,
        month: tx.date.slice(0, 7),
        year: tx.date.slice(0, 4),
        merchant: tx.merchant,
        comments: tx.comments,
        costCents: tx.cost_cents,
        adjustedCents: tx.adjusted_cents,
        cents: tx.adjusted_cents ?? tx.cost_cents,
        subcategoryId: subcategory.id,
        subcategory: subcategory.name,
        categoryId: category.id,
        category: category.name,
        label: `${category.name} / ${subcategory.name}`,
        type: types.get(subcategory.expense_type_id).type.toLowerCase(),
      };
    })
    .sort((a, b) => {
      if (a.date === b.date) return b.id - a.id;
      return a.date < b.date ? 1 : -1;
    });
}

export function dataThrough(rows) {
  return rows[0]?.date ?? null;
}

export function dateRangeText({ start, end }) {
  const [startYear, startMonth, startDay] = start.split("-").map(Number);
  const [endYear, endMonth, endDay] = end.split("-").map(Number);
  if (startYear === endYear && startMonth === endMonth && startDay === endDay) {
    return `${MONTHS[startMonth - 1]} ${startDay}, ${startYear}`;
  }
  if (startYear === endYear && startMonth === endMonth) {
    return `${MONTHS[startMonth - 1]} ${startDay}–${endDay}, ${startYear}`;
  }
  if (startYear === endYear) {
    return `${MONTHS[startMonth - 1]} ${startDay} – ${MONTHS[endMonth - 1]} ${endDay}, ${startYear}`;
  }
  return `${MONTHS[startMonth - 1]} ${startDay}, ${startYear} – ${MONTHS[endMonth - 1]} ${endDay}, ${endYear}`;
}

export function periodOptions(rows) {
  const newestFirst = (values) => [...new Set(values)].sort().reverse();
  return { months: newestFirst(rows.map((row) => row.month)), years: newestFirst(rows.map((row) => row.year)) };
}

// The period moved back by `monthsBack`. It stops at `through` when the period is still incomplete.
function shiftedRange(period, monthsBack, through) {
  const isYear = period.length === 4;
  const first = isYear ? `${period}-01` : period;
  const last = isYear ? `${period}-12` : period;
  const partial = through !== null && through >= `${first}-01` && through < `${last}-${lastDay(last)}`;
  const endMonth = shiftMonth(partial ? through.slice(0, 7) : last, -monthsBack);
  const endDay = partial ? Math.min(Number(through.slice(8)), lastDay(endMonth)) : lastDay(endMonth);
  return { start: `${shiftMonth(first, -monthsBack)}-01`, end: `${endMonth}-${pad(endDay)}` };
}

export function periodRange(period, through) {
  return shiftedRange(period, 0, through);
}

export function comparisonRange(period, mode, through) {
  return shiftedRange(period, mode === "last_year" || period.length === 4 ? 12 : 1, through);
}

export function totals(rows, range) {
  const inRange = filterRows(rows, range);
  const byType = sumBy(inRange, (row) => row.type);
  return {
    count: inRange.length,
    total: inRange.reduce((sum, row) => sum + row.cents, 0),
    fixed: byType.get("fixed") ?? 0,
    variable: byType.get("variable") ?? 0,
  };
}

export function change(cents, compareCents) {
  if (compareCents === null) return { cents: null, percent: null };
  const difference = cents - compareCents;
  return { cents: difference, percent: compareCents > 0 ? (difference * 100) / compareCents : null };
}

// `id` and `name` are the row fields to group by.
function rank(rows, range, compareRange, filters, id, name) {
  const current = filterRows(rows, { ...range, ...filters });
  const compared = filterRows(rows, { ...compareRange, ...filters });
  // Looks at every type: a period with only variable rows had 0 fixed spending, not unknown.
  const hasComparison = filterRows(rows, compareRange).length > 0;
  const currentSums = sumBy(current, (row) => row[id]);
  const comparedSums = sumBy(compared, (row) => row[id]);
  const names = new Map([...current, ...compared].map((row) => [row[id], row[name]]));
  return [...names]
    .map(([key, label]) => {
      const cents = currentSums.get(key) ?? 0;
      const compareCents = hasComparison ? comparedSums.get(key) ?? 0 : null;
      return { [id]: key, [name]: label, cents, compareCents, change: change(cents, compareCents) };
    })
    .sort((a, b) => b.cents - a.cents || a[name].localeCompare(b[name]));
}

export function rankCategories(rows, range, compareRange, type) {
  return rank(rows, range, compareRange, { type }, "categoryId", "category");
}

export function rankSubcategories(rows, range, compareRange, type, categoryId) {
  return rank(rows, range, compareRange, { type, categoryId }, "subcategoryId", "subcategory");
}

export function monthlyByYear(rows) {
  const years = {};
  for (const [month, cents] of sumBy(rows, (row) => row.month)) {
    const [year, number] = month.split("-");
    years[year] ??= Array(12).fill(null);
    years[year][Number(number) - 1] = cents;
  }
  return years;
}

export function yearlyTotals(rows) {
  return periodOptions(rows).years.reverse().map((year) => {
    const { total, fixed, variable } = totals(rows, periodRange(year, null));
    return { year, total, fixed, variable };
  });
}

export function categoryTrend(rows, year) {
  const yearRows = rows.filter((row) => row.year === year);
  const monthsWithRows = new Set(yearRows.map((row) => row.month));
  const { columns, cell } = pivot(yearRows, null);
  return columns.map(({ categoryId, category }) => ({
    categoryId,
    category,
    values: Array.from({ length: 12 }, (_, index) => {
      const month = `${year}-${pad(index + 1)}`;
      return monthsWithRows.has(month) ? cell(month, categoryId) ?? 0 : null;
    }),
  }));
}

export function pivot(rows, monthLimit, { month = null, year = null } = {}) {
  const months = [];
  const selectedMonth = month ? pad(Number(month)) : null;
  if (selectedMonth || year) {
    if (selectedMonth && year) {
      months.push(`${year}-${selectedMonth}`);
    } else if (year) {
      for (let number = 12; number >= 1; number--) months.push(`${year}-${pad(number)}`);
    } else {
      for (const item of periodOptions(rows).years) months.push(`${item}-${selectedMonth}`);
    }
  } else if (rows.length > 0) {
    const newest = rows[0].month;
    const oldest = monthLimit === null ? rows.at(-1).month : shiftMonth(newest, 1 - monthLimit);
    for (let cursor = newest; cursor >= oldest; cursor = shiftMonth(cursor, -1)) months.push(cursor);
  }
  const monthSet = new Set(months);
  const shown = rows.filter((row) => monthSet.has(row.month));
  const cells = new Map([
    ...sumBy(shown, (row) => `${row.month}/${row.categoryId}`),
    ...sumBy(shown, (row) => `${row.month}/${row.categoryId}/${row.subcategoryId}`),
  ]);

  const categories = new Map();
  for (const { categoryId, category, subcategoryId, subcategory } of shown) {
    if (!categories.has(categoryId)) categories.set(categoryId, { categoryId, category, subcategories: new Map() });
    categories.get(categoryId).subcategories.set(subcategoryId, { subcategoryId, subcategory });
  }
  const columns = [...categories.values()]
    .map((column) => ({
      ...column,
      subcategories: [...column.subcategories.values()].sort((a, b) => a.subcategory.localeCompare(b.subcategory)),
    }))
    .sort((a, b) => a.category.localeCompare(b.category));

  return {
    months,
    columns,
    cell: (month, categoryId, subcategoryId) =>
      cells.get(subcategoryId === undefined ? `${month}/${categoryId}` : `${month}/${categoryId}/${subcategoryId}`) ?? null,
  };
}

export function filterRows(rows, { query, categoryId, subcategoryId, type, start, end }) {
  const text = (query ?? "").trim().toLowerCase();
  return rows.filter((row) =>
    (!text || String(row.id) === text || [row.merchant, row.comments].some((value) => value?.toLowerCase().includes(text))) &&
    (!categoryId || row.categoryId === categoryId) &&
    (!subcategoryId || row.subcategoryId === subcategoryId) &&
    (!type || type === "all" || row.type === type) &&
    (!start || row.date >= start) &&
    (!end || row.date <= end));
}

export function parseCents(text) {
  // Commas only as thousands separators: a decimal comma read as one would save 100 times the amount.
  const match = /^(-?)\$?(\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const [, sign, whole, fraction = ""] = match;
  const cents = Number(whole.replaceAll(",", "") + fraction.padEnd(2, "0"));
  if (cents > MAX_CENTS) return null;
  return sign && cents ? -cents : cents;
}

export function formatCents(cents) {
  return MONEY.format(cents / 100);
}

// One change for the edit API. A missing key keeps the row's value. The server stores the original amount as null.
export function changeFor(row, { subcategoryId = row.subcategoryId, adjustedCents = row.adjustedCents, comments = row.comments }) {
  return {
    id: row.id,
    from: { subcategory_id: row.subcategoryId, adjusted_cents: row.adjustedCents, comments: row.comments },
    to: { subcategory_id: subcategoryId, adjusted_cents: adjustedCents === row.costCents ? null : adjustedCents, comments },
  };
}

export function undoOf(changes) {
  return changes.map(({ id, from, to }) => ({ id, from: to, to: from }));
}

export function applyToBook(book, changes) {
  const edits = new Map(changes.map(({ id, to }) => [id, to]));
  return { ...book, transactions: book.transactions.map((tx) => ({ ...tx, ...edits.get(tx.id) })) };
}
