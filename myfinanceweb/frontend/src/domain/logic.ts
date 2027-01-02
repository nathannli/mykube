// All dashboard calculations. Money is whole cents, dates are ISO strings and are never parsed
// with Date, which would bring time zones in.

export interface Named { id: number; name: string }
export interface Subcategory extends Named { category_id: number; expense_type_id: number }
export interface Taxonomy {
  expense_types: { id: number; type: string }[];
  categories: Named[];
  subcategories: Subcategory[];
}
export interface SplitPart { cents: number; subcategory_id: number }
export interface DraftPart { cents: number | null; subcategory_id: number | null }
export interface Transaction {
  id: number; date: string; merchant: string | null; cost_cents: number; adjusted_cents: number | null;
  subcategory_id: number; comments: string | null; splits: SplitPart[] | null; is_capital: boolean;
  source_account?: string | null;
}
export interface ContributionRoom { plan: string; tax_year: number; room_cents: number; estimated?: boolean }
export interface ContributionEntry {
  id: number; date: string; plan: string; account: string; account_name?: string | null; tax_year: number; amount_cents: number;
}
export interface Contributions {
  rooms?: ContributionRoom[];
  entries?: ContributionEntry[];
  fhsaLifetimeRemainingCents?: number;
}
export interface Book extends Taxonomy { transactions: Transaction[]; contributions?: Contributions | null }
export interface Row {
  id: number; key: string; part: number | null; splits: SplitPart[] | null; badSplit: boolean; totalCents: number;
  ownSubcategoryId: number; date: string; month: string; year: string; merchant: string | null;
  sourceAccount: string | null; sourceAccountLabel: string; comments: string | null; isCapital: boolean;
  costCents: number; adjustedCents: number | null; cents: number; subcategoryId: number; subcategory: string;
  categoryId: number; category: string; label: string; type: string;
}
export interface Range { start?: string; end?: string }
export interface Filters extends Range {
  query?: string; categoryId?: number; subcategoryId?: number; type?: string; source?: string;
}
export interface Editable {
  subcategory_id: number; adjusted_cents: number | null; comments: string | null;
  splits: SplitPart[] | null; is_capital: boolean;
}
export interface Change { id: number; from: Editable; to: Editable }
export interface EditValues {
  subcategoryId?: number; adjustedCents?: number | null; comments?: string | null;
  splits?: SplitPart[] | null; isCapital?: boolean;
}
export interface Deposit {
  id: number; date: string; plan: string; account: string; accountName: string; taxYear: number; amountCents: number;
}
export interface Account { account: string; accountName: string; amountCents: number; count: number }
export interface ContributionPlan {
  plan: string; taxYear: number; roomCents: number | null; contributedCents: number; remainingCents: number | null;
  percentUsed: number | null; over: boolean; count: number; accounts: Account[]; entries: Deposit[];
}
export interface AllContributionPlan {
  plan: string; roomCents: number | null; remainingCents: number | null; percentUsed: number | null; over: boolean;
  contributedCents: number; count: number; years: { taxYear: number; amountCents: number; count: number }[];
  entries: Deposit[]; accounts: Account[];
}

const MAX_CENTS = 9_999_999_999; // the column is numeric(10,2)
const MONEY = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const byId = <T extends { id: number }>(items: T[]) => new Map(items.map((item) => [item.id, item]));
const pad = (number: number) => String(number).padStart(2, "0");

function shiftMonth(month: string, by: number) {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${Math.floor(index / 12)}-${pad((index % 12) + 1)}`;
}

function lastDay(month: string) {
  const [year, number] = month.split("-").map(Number);
  if (number !== 2) return [4, 6, 9, 11].includes(number) ? 30 : 31;
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
}

function sumBy<T extends { cents: number }, K>(rows: T[], key: (row: T) => K) {
  const sums = new Map<K, number>();
  for (const row of rows) sums.set(key(row), (sums.get(key(row)) ?? 0) + row.cents);
  return sums;
}

const sumCents = (parts: DraftPart[]) => parts.reduce((sum, { cents }) => sum + (cents ?? 0), 0);

// The stable account codes the importers store. `amex_annual` is only an import type, kept here so an
// older row would still read as Amex; the importer now stores `amex` for both. A code with no entry is a
// new account: show it as stored rather than dropping it or guessing a label.
const SOURCE_ACCOUNT_LABELS: Record<string, string> = {
  amex: "Amex",
  amex_annual: "Amex",
  ws_debit: "Wealthsimple Debit",
  ws_credit: "Wealthsimple Credit",
  simplii_debit: "Simplii Debit",
  rogers: "Rogers Mastercard",
  simplii_visa: "Simplii Visa",
  bmo: "BMO",
  canadian_tire: "Canadian Tire",
  cibc_mc: "CIBC Mastercard",
  rbc_cc: "RBC Credit Card",
  td_debit: "TD Debit",
  td_visa: "TD Visa",
};

// NULL means the source is unknown. `undefined` only happens with a payload from an older server.
export function sourceAccountLabel(code: string | null | undefined): string {
  if (code === null || code === undefined) return "Unknown";
  return SOURCE_ACCOUNT_LABELS[code] ?? code;
}

export function buildRows(book: Book): Row[] {
  const types = byId(book.expense_types);
  const categories = byId(book.categories);
  const subcategories = byId(book.subcategories);
  return book.transactions
    .flatMap((tx) => {
      const totalCents = tx.adjusted_cents ?? tx.cost_cents;
      const badSplit = tx.splits !== null && sumCents(tx.splits) !== totalCents;
      // Parts that do not add up would make every total wrong, so such a transaction counts as not split.
      const isSplit = tx.splits !== null && !badSplit;
      const parts: SplitPart[] = isSplit ? tx.splits! : [{ cents: totalCents, subcategory_id: tx.subcategory_id }];
      return parts.map((part, index) => ({ tx, totalCents, badSplit, part, index: isSplit ? index : null }));
    })
    .map(({ tx, totalCents, badSplit, part, index }) => {
      const subcategory = subcategories.get(part.subcategory_id)!;
      const category = categories.get(subcategory.category_id)!;
      return {
        id: tx.id,
        key: index ? `${tx.id}-${index}` : String(tx.id), // the first part keeps the key of the transaction
        part: index,
        splits: tx.splits,
        badSplit,
        totalCents,
        ownSubcategoryId: tx.subcategory_id,
        date: tx.date,
        month: tx.date.slice(0, 7),
        year: tx.date.slice(0, 4),
        merchant: tx.merchant,
        sourceAccount: tx.source_account ?? null,
        sourceAccountLabel: sourceAccountLabel(tx.source_account),
        comments: tx.comments,
        isCapital: tx.is_capital,
        costCents: tx.cost_cents,
        adjustedCents: tx.adjusted_cents,
        cents: part.cents,
        subcategoryId: subcategory.id,
        subcategory: subcategory.name,
        categoryId: category.id,
        category: category.name,
        label: `${category.name} / ${subcategory.name}`,
        type: types.get(subcategory.expense_type_id)!.type.toLowerCase(),
      };
    })
    .sort((a, b) => {
      if (a.date === b.date) return b.id - a.id;
      return a.date < b.date ? 1 : -1;
    });
}

export function sliceByCapital(rows: Row[], capital: string): Row[] {
  if (capital === "non_capital") return rows.filter((row) => !row.isCapital);
  if (capital === "capital") return rows.filter((row) => row.isCapital);
  return rows;
}

export function dataThrough(rows: Row[]): string | null {
  return rows[0]?.date ?? null;
}

export function dateRangeText({ start, end }: Required<Range>): string {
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

export function periodOptions(rows: Row[]) {
  const newestFirst = (values: string[]) => [...new Set(values)].sort().reverse();
  return { months: newestFirst(rows.map((row) => row.month)), years: newestFirst(rows.map((row) => row.year)) };
}

// The period moved back by `monthsBack`. It stops at `through` when the period is still incomplete.
function shiftedRange(period: string, monthsBack: number, through: string | null): Required<Range> {
  const isYear = period.length === 4;
  const first = isYear ? `${period}-01` : period;
  const last = isYear ? `${period}-12` : period;
  const partial = through !== null && through >= `${first}-01` && through < `${last}-${lastDay(last)}`;
  const endMonth = shiftMonth(partial ? through.slice(0, 7) : last, -monthsBack);
  const endDay = partial ? Math.min(Number(through.slice(8)), lastDay(endMonth)) : lastDay(endMonth);
  return { start: `${shiftMonth(first, -monthsBack)}-01`, end: `${endMonth}-${pad(endDay)}` };
}

export function periodRange(period: string, through: string | null) {
  return shiftedRange(period, 0, through);
}

export function comparisonRange(period: string, mode: string, through: string | null) {
  return shiftedRange(period, mode === "last_year" || period.length === 4 ? 12 : 1, through);
}

export function totals(rows: Row[], range: Filters) {
  const inRange = filterRows(rows, range);
  const byType = sumBy(inRange, (row) => row.type);
  return {
    count: inRange.length,
    total: inRange.reduce((sum, row) => sum + row.cents, 0),
    fixed: byType.get("fixed") ?? 0,
    variable: byType.get("variable") ?? 0,
  };
}

// One option per displayed label, so two codes that read as the same account (amex and a legacy
// amex_annual) do not make duplicate entries. The filter matches labels, so the value is the label;
// "Unknown" is how NULL is chosen, and an unmapped code shows (and filters by) itself.
export function sourceAccountOptions(rows: Row[]) {
  const options = new Map<string, { value: string; label: string }>();
  for (const row of rows) {
    const label = row.sourceAccountLabel;
    if (!options.has(label)) options.set(label, { value: label, label });
  }
  return [...options.values()].sort((a, b) => a.label.localeCompare(b.label));
}

// Grouped by the displayed Source Account label with the same rows, range and cents measure as
// `totals`, so the group amounts add up to `total` (and to the summary total when given the same
// capital slice and range). Splits are already one row per part, and the parts add up to the expense.
export function sourceAccountTotals(rows: Row[], range: Filters) {
  const inRange = filterRows(rows, range);
  const total = inRange.reduce((sum, row) => sum + row.cents, 0);
  const groups = new Map<string, { source: string; cents: number; count: number }>();
  for (const row of inRange) {
    const source = row.sourceAccountLabel;
    const current = groups.get(source) ?? { source, cents: 0, count: 0 };
    current.cents += row.cents;
    current.count += 1;
    groups.set(source, current);
  }
  const sources = [...groups.values()]
    .map((group) => ({ ...group, share: total > 0 ? (group.cents * 100) / total : null }))
    .sort((a, b) => b.cents - a.cents || a.source.localeCompare(b.source));
  return { total, sources };
}

export function change(cents: number, compareCents: number | null) {
  if (compareCents === null) return { cents: null, percent: null };
  const difference = cents - compareCents;
  return { cents: difference, percent: compareCents > 0 ? (difference * 100) / compareCents : null };
}

// `id` and `name` are the row fields to group by.
function rank<I extends "categoryId" | "subcategoryId", N extends "category" | "subcategory">(
  rows: Row[], range: Range, compareRange: Range, filters: Filters, id: I, name: N, allRows = rows,
) {
  const current = filterRows(rows, { ...range, ...filters });
  const compared = filterRows(rows, { ...compareRange, ...filters });
  // Looks at every type and expense class: a period with data in allRows had 0 spending in an empty slice, not unknown.
  const hasComparison = filterRows(allRows, compareRange).length > 0;
  const currentSums = sumBy(current, (row) => row[id]);
  const comparedSums = sumBy(compared, (row) => row[id]);
  const names = new Map([...current, ...compared].map((row) => [row[id], row[name]]));
  return [...names]
    .map(([key, label]) => {
      const cents = currentSums.get(key) ?? 0;
      const compareCents = hasComparison ? comparedSums.get(key) ?? 0 : null;
      return { [id]: key, [name]: label, cents, compareCents, change: change(cents, compareCents) } as
        Record<I, number> & Record<N, string> & { cents: number; compareCents: number | null; change: ReturnType<typeof change> };
    })
    .sort((a, b) => b.cents - a.cents || (a[name] as string).localeCompare(b[name]));
}

export function rankCategories(rows: Row[], range: Range, compareRange: Range, type: string, allRows = rows) {
  return rank(rows, range, compareRange, { type }, "categoryId", "category", allRows);
}

export function rankSubcategories(rows: Row[], range: Range, compareRange: Range, type: string, categoryId: number, allRows = rows) {
  return rank(rows, range, compareRange, { type, categoryId }, "subcategoryId", "subcategory", allRows);
}

export function monthlyByYear(rows: Row[], allRows = rows) {
  const sums = sumBy(rows, (row) => row.month);
  const years: Record<string, (number | null)[]> = {};
  for (const month of new Set(allRows.map((row) => row.month))) {
    const [year, number] = month.split("-");
    years[year] ??= Array(12).fill(null);
    years[year][Number(number) - 1] = sums.get(month) ?? 0;
  }
  return years;
}

export function yearlyTotals(rows: Row[], allRows = rows) {
  return periodOptions(allRows).years.reverse().map((year) => {
    const { total, fixed, variable } = totals(rows, periodRange(year, null));
    return { year, total, fixed, variable };
  });
}

export function categoryTrend(rows: Row[], year: string, allRows = rows) {
  const yearRows = rows.filter((row) => row.year === year);
  const monthsWithRows = new Set(allRows.filter((row) => row.year === year).map((row) => row.month));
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

export function pivot(
  rows: Row[], monthLimit: number | null, { month = null, year = null }: { month?: string | null; year?: string | null } = {}, allRows = rows,
) {
  const months: string[] = [];
  // Months after the newest data would be empty columns ahead of it. The full book decides, not the slice shown.
  const hasData = (item: string) => item <= (allRows[0]?.month ?? "");
  const selectedMonth = month ? pad(Number(month)) : null;
  if (selectedMonth || year) {
    if (selectedMonth && year) {
      months.push(`${year}-${selectedMonth}`);
    } else if (year) {
      for (let number = 12; number >= 1; number--) if (hasData(`${year}-${pad(number)}`)) months.push(`${year}-${pad(number)}`);
    } else {
      for (const item of periodOptions(rows).years) if (hasData(`${item}-${selectedMonth}`)) months.push(`${item}-${selectedMonth}`);
    }
  } else if (rows.length > 0) {
    const newest = rows[0].month;
    const oldest = monthLimit === null ? rows[rows.length - 1]!.month : shiftMonth(newest, 1 - monthLimit);
    for (let cursor = newest; cursor >= oldest; cursor = shiftMonth(cursor, -1)) months.push(cursor);
  }
  const monthSet = new Set(months);
  const shown = rows.filter((row) => monthSet.has(row.month));
  const cells = new Map<string, number>([
    ...sumBy(shown, (row) => `${row.month}/${row.categoryId}`),
    ...sumBy(shown, (row) => `${row.month}/${row.categoryId}/${row.subcategoryId}`),
  ]);

  const categories = new Map<number, {
    categoryId: number; category: string; subcategories: Map<number, { subcategoryId: number; subcategory: string }>;
  }>();
  for (const { categoryId, category, subcategoryId, subcategory } of shown) {
    if (!categories.has(categoryId)) categories.set(categoryId, { categoryId, category, subcategories: new Map() });
    categories.get(categoryId)!.subcategories.set(subcategoryId, { subcategoryId, subcategory });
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
    cell: (month: string, categoryId: number, subcategoryId?: number) =>
      cells.get(subcategoryId === undefined ? `${month}/${categoryId}` : `${month}/${categoryId}/${subcategoryId}`) ?? null,
  };
}

// `source` matches a stored code or its display label. The label "Unknown" is how NULL is chosen.
export function filterRows(rows: Row[], { query, categoryId, subcategoryId, type, source, start, end }: Filters): Row[] {
  const text = (query ?? "").trim().toLowerCase();
  return rows.filter((row) =>
    (!text || String(row.id) === text || [row.merchant, row.comments].some((value) => value?.toLowerCase().includes(text))) &&
    (!categoryId || row.categoryId === categoryId) &&
    (!subcategoryId || row.subcategoryId === subcategoryId) &&
    (!type || type === "all" || row.type === type) &&
    (!source || source === "all" || row.sourceAccount === source || row.sourceAccountLabel === source) &&
    (!start || row.date >= start) &&
    (!end || row.date <= end));
}

export function parseCents(text: string): number | null {
  // Commas only as thousands separators: a decimal comma read as one would save 100 times the amount.
  const match = /^(-?)\$?(\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const [, sign, whole = "", fraction = ""] = match;
  const cents = Number(whole.replaceAll(",", "") + fraction.padEnd(2, "0"));
  if (cents > MAX_CENTS) return null;
  return sign && cents ? -cents : cents;
}

export function formatCents(cents: number): string {
  return MONEY.format(cents / 100);
}

// One change per transaction for the edit API, which refuses a repeated ID. A missing key keeps the current value.
// The server stores the original amount as null. On a split transaction, a category goes to the parts in `rows`.
export function changesFor(rows: Row[], { subcategoryId, ...values }: EditValues): Change[] {
  // Not Map.groupBy, which the ES2022 lib does not declare.
  const byTransaction = new Map<number, Row[]>();
  for (const row of rows) byTransaction.set(row.id, [...(byTransaction.get(row.id) ?? []), row]);
  return [...byTransaction].map(([id, group]) => {
    const [row, ...others] = group as [Row, ...Row[]];
    const from: Editable = {
      subcategory_id: row.ownSubcategoryId, adjusted_cents: row.adjustedCents, comments: row.comments,
      splits: row.splits, is_capital: row.isCapital,
    };
    const to = { ...from };
    if (values.adjustedCents !== undefined) to.adjusted_cents = values.adjustedCents === row.costCents ? null : values.adjustedCents;
    if (values.comments !== undefined) to.comments = values.comments;
    if (values.splits !== undefined) to.splits = values.splits;
    if (values.isCapital !== undefined) to.is_capital = values.isCapital;
    if (subcategoryId !== undefined && row.part === null) to.subcategory_id = subcategoryId;
    if (subcategoryId !== undefined && row.part !== null) {
      const chosen = new Set([row, ...others].map(({ part }) => part));
      to.splits = row.splits!.map((part, index) => (chosen.has(index) ? { ...part, subcategory_id: subcategoryId } : part));
    }
    return { id, from, to };
  });
}

export function isChanged({ from, to }: Change): boolean {
  return JSON.stringify(from) !== JSON.stringify(to);
}

// `parts` come from the split editor, where `cents` and `subcategory_id` are null until they are valid.
export function splitStatus(parts: DraftPart[], totalCents: number) {
  const left = totalCents - sumCents(parts);
  let problem = "";
  if (parts.length < 2) problem = "A split needs at least 2 parts.";
  else if (parts.some(({ cents }) => cents === null)) problem = "Enter an amount like 45.00 for every part.";
  else if (parts.some(({ cents }) => cents === 0)) problem = "No part can be 0.00.";
  else if (parts.some((part) => part.subcategory_id === null)) problem = "Choose a category for every part.";
  else if (left !== 0) problem = `The parts must add up to ${formatCents(totalCents)}.`;
  return { left, problem };
}

export function undoOf(changes: Change[]): Change[] {
  return changes.map(({ id, from, to }) => ({ id, from: to, to: from }));
}

export function applyToBook<B extends Pick<Book, "transactions">>(book: B, changes: Change[]): B {
  const edits = new Map(changes.map(({ id, to }) => [id, to]));
  return { ...book, transactions: book.transactions.map((tx) => ({ ...tx, ...edits.get(tx.id) })) };
}

const BOOK_SLUGS: Record<string, string> = { finance: "finance", parents: "parents_finance" };
const SLUG_OF_BOOK: Record<string, string> = { finance: "finance", parents_finance: "parents" };
const PLAN_ORDER: Record<string, number> = { TFSA: 0, RRSP: 1 };
export const CONTRIBUTION_ALL_YEARS = "all";

const comparePlans = (a: string, b: string) => (PLAN_ORDER[a] ?? 99) - (PLAN_ORDER[b] ?? 99) || a.localeCompare(b);

export function parseRoute(hash: string | null | undefined) {
  const [slug = "", section] = (hash ?? "").replace(/^#/, "").split("/");
  return {
    book: BOOK_SLUGS[slug] ?? "finance",
    view: section === "contributions" ? "contributions" : "expenses",
  };
}

export function routeHash(book: string, view = "expenses"): string {
  const slug = SLUG_OF_BOOK[book] ?? "finance";
  return view === "contributions" ? `#${slug}/contributions` : `#${slug}`;
}

export function contributionYears(contributions: Contributions | null | undefined): number[] {
  if (!contributions) return [];
  const years = new Set([
    ...(contributions.rooms ?? []).map((row) => row.tax_year),
    ...(contributions.entries ?? []).map((row) => row.tax_year),
  ]);
  return [...years].sort((a, b) => b - a);
}

export function withFhsaRoom<C extends Contributions | null | undefined>(contributions: C, currentYear = new Date().getFullYear()): C {
  if (!contributions) return contributions;
  const rooms = [...(contributions.rooms ?? [])];
  const deposits = new Map<number, number>();
  const entries = (contributions.entries ?? []).map((row) => {
    if (row.plan !== "FHSA") return row;
    const year = Number(row.date.slice(0, 4));
    deposits.set(year, (deposits.get(year) ?? 0) + row.amount_cents);
    return { ...row, tax_year: year };
  });
  const recorded = new Map(rooms.filter((row) => row.plan === "FHSA").map((row) => [row.tax_year, row.room_cents]));
  const years = [...recorded.keys(), ...deposits.keys()];
  const first = years.length ? Math.min(...years) : currentYear;
  const last = Math.max(currentYear, ...years);
  const annual = 800_000;
  let lifetime = 4_000_000;
  let carry = 0;
  for (let year = first; year <= last; year++) {
    const room = recorded.get(year) ?? Math.min(lifetime, annual + carry);
    if (!recorded.has(year)) rooms.push({ plan: "FHSA", tax_year: year, room_cents: room, estimated: true });
    const used = deposits.get(year) ?? 0;
    lifetime = Math.max(0, lifetime - used);
    carry = Math.min(annual, Math.max(0, room - used));
  }
  return { ...contributions, rooms, entries, fhsaLifetimeRemainingCents: lifetime };
}

export function contributionThrough(contributions: Contributions | null | undefined): string | null {
  let latest: string | null = null;
  for (const row of contributions?.entries ?? []) {
    if (latest === null || row.date > latest) latest = row.date;
  }
  return latest;
}

function groupAccounts(entries: Deposit[]): Account[] {
  const byRawAccount = new Map<string, Account>();
  for (const row of entries) {
    const current = byRawAccount.get(row.account) ?? {
      account: row.account, accountName: row.accountName, amountCents: 0, count: 0,
    };
    if (current.accountName === current.account && row.accountName !== row.account) {
      current.accountName = row.accountName;
    }
    current.amountCents += row.amountCents;
    current.count += 1;
    byRawAccount.set(row.account, current);
  }
  for (const row of entries) row.accountName = byRawAccount.get(row.account)!.accountName;
  const byAccount = new Map<string, Account>();
  for (const raw of byRawAccount.values()) {
    const current = byAccount.get(raw.accountName) ?? {
      account: raw.accountName, accountName: raw.accountName, amountCents: 0, count: 0,
    };
    current.amountCents += raw.amountCents;
    current.count += raw.count;
    byAccount.set(raw.accountName, current);
  }
  return [...byAccount.values()].sort(
    (a, b) => b.amountCents - a.amountCents || a.accountName.localeCompare(b.accountName),
  );
}

export function contributionPlans(contributions: Contributions | null | undefined, taxYear: number | null | undefined): ContributionPlan[] {
  if (!contributions || taxYear === null || taxYear === undefined) return [];
  const rooms = new Map(
    (contributions.rooms ?? [])
      .filter((row) => row.tax_year === taxYear)
      .map((row) => [row.plan, row.room_cents]),
  );
  const yearEntries = (contributions.entries ?? []).filter((row) => row.tax_year === taxYear);
  const plans = [...new Set([...rooms.keys(), ...yearEntries.map((row) => row.plan)])].sort(comparePlans);

  return plans.map((plan) => {
    const entries = yearEntries
      .filter((row) => row.plan === plan)
      .map((row) => ({
        id: row.id,
        date: row.date,
        plan: row.plan,
        account: row.account,
        accountName: row.account_name || row.account,
        taxYear: row.tax_year,
        amountCents: row.amount_cents,
      }))
      .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));

    const contributedCents = entries.reduce((sum, row) => sum + row.amountCents, 0);
    const roomCents = rooms.get(plan) ?? null;
    const remainingCents = roomCents === null ? null : roomCents - contributedCents;
    const percentUsed = roomCents !== null && roomCents > 0 ? (contributedCents * 100) / roomCents : null;

    const accounts = groupAccounts(entries);

    return {
      plan,
      taxYear,
      roomCents,
      contributedCents,
      remainingCents,
      percentUsed,
      over: remainingCents !== null && remainingCents < 0,
      count: entries.length,
      accounts,
      entries,
    };
  });
}

export function contributionTotals(
  plans: Pick<ContributionPlan, "plan" | "contributedCents" | "count" | "roomCents" | "remainingCents">[],
) {
  const contributedCents = plans.reduce((sum, plan) => sum + plan.contributedCents, 0);
  const count = plans.reduce((sum, plan) => sum + plan.count, 0);
  const missingRoomPlans = plans.filter((plan) => plan.roomCents === null).map((plan) => plan.plan);
  const allHaveRoom = plans.length > 0 && missingRoomPlans.length === 0;
  const roomCents = allHaveRoom ? plans.reduce((sum, plan) => sum + plan.roomCents!, 0) : null;
  const remainingCents = allHaveRoom ? plans.reduce((sum, plan) => sum + plan.remainingCents!, 0) : null;
  return { contributedCents, roomCents, remainingCents, count, missingRoomPlans };
}

// Every loaded deposit, grouped by plan. Room and remaining stay null because
// contribution room is annual; the per-plan total is split by tax year instead.
export function allContributionPlans(contributions: Contributions | null | undefined): AllContributionPlan[] {
  if (!contributions) return [];
  const plans = new Map<string, Omit<AllContributionPlan, "accounts">>();
  for (const taxYear of contributionYears(contributions)) {
    for (const planData of contributionPlans(contributions, taxYear)) {
      const current: Omit<AllContributionPlan, "accounts"> = plans.get(planData.plan) ?? {
        plan: planData.plan, roomCents: null, remainingCents: null, percentUsed: null, over: false,
        contributedCents: 0, count: 0, years: [], entries: [],
      };
      current.contributedCents += planData.contributedCents;
      current.count += planData.count;
      if (planData.count > 0) {
        current.years.push({ taxYear, amountCents: planData.contributedCents, count: planData.count });
      }
      current.entries.push(...planData.entries);
      plans.set(planData.plan, current);
    }
  }
  return [...plans.values()]
    .sort((a, b) => comparePlans(a.plan, b.plan))
    .map((planData) => {
      const entries = planData.entries.sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));
      return {
        ...planData,
        years: planData.years.sort((a, b) => b.taxYear - a.taxYear),
        entries,
        accounts: groupAccounts(entries),
      };
    });
}

// Yearly totals across all loaded tax years, for the "All years" chart.
export function yearlyContributions(contributions: Contributions | null | undefined) {
  const entries = contributions?.entries ?? [];
  const years = [...new Set(entries.map((row) => row.tax_year))].sort((a, b) => a - b);
  const plans = [...new Set(entries.map((row) => row.plan))].sort(comparePlans);
  const sums = new Map<string, number>();
  for (const row of entries) {
    const key = `${row.plan}/${row.tax_year}`;
    sums.set(key, (sums.get(key) ?? 0) + row.amount_cents);
  }
  const series = plans.map((plan) => ({
    plan,
    values: years.map((year) => sums.get(`${plan}/${year}`) ?? 0),
  }));
  const totals = years.map((_, index) => series.reduce((sum, item) => sum + item.values[index]!, 0));
  return { years, series, totals };
}

export function monthlyContributions(contributions: Contributions | null | undefined, taxYear: number | null | undefined) {
  if (!contributions || taxYear === null || taxYear === undefined) {
    return { months: [] as string[], series: [] as { plan: string; values: number[] }[], totals: [] as number[] };
  }
  const yearEntries = (contributions.entries ?? []).filter((row) => row.tax_year === taxYear);
  const monthSet = new Set(Array.from({ length: 12 }, (_, index) => `${taxYear}-${pad(index + 1)}`));
  for (const row of yearEntries) monthSet.add(row.date.slice(0, 7));
  const months = [...monthSet].sort();

  const plans = [...new Set([
    ...(contributions.rooms ?? []).filter((row) => row.tax_year === taxYear).map((row) => row.plan),
    ...yearEntries.map((row) => row.plan),
  ])].sort(comparePlans);

  const sums = new Map<string, number>();
  for (const row of yearEntries) {
    const key = `${row.plan}/${row.date.slice(0, 7)}`;
    sums.set(key, (sums.get(key) ?? 0) + row.amount_cents);
  }
  const series = plans.map((plan) => ({
    plan,
    values: months.map((month) => sums.get(`${plan}/${month}`) ?? 0),
  }));
  const totals = months.map((_, index) => series.reduce((sum, item) => sum + item.values[index]!, 0));
  return { months, series, totals };
}
