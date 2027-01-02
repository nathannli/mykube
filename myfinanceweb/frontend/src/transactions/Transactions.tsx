import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { changesFor, formatCents, isChanged, parseCents, splitStatus, totals } from "../domain/logic";
import type { Change, DraftPart, EditValues, Filters, Named, Row, SplitPart, Taxonomy } from "../domain/logic";
import { transactionsXlsx } from "../domain/xlsx";

const MAX_PARTS = 20;
const ROWS_KEY = "myfinanceweb.rows";
const PAGE_SIZES = [20, 50, 100, 200];
const EMPTY_TEXT = {
  non_capital: "No non-capital transactions match these filters.",
  capital: "No capital transactions match these filters.",
  all: "No transactions match these filters.",
};

export interface TransactionsProps {
  state: {
    book: string | null;
    capital: string;
    // A new object means new filters: the table goes back to the first page.
    filters: Filters;
    allRows: Row[];
    taxonomy: Taxonomy | null;
  };
  /** The rows that match `state.filters`. */
  rows: Row[];
  /** Resolves when the save has ended and its result is in `state`. */
  save: (changes: Change[], openerId: string) => unknown;
  /** A save or an undo is running. */
  disabled: boolean;
  /** The save status has text. */
  hasStatus: boolean;
  /** The filter fields, shown between the card header and the count. */
  filters: ReactNode;
  /** The save status and undo, shown in the bar below the table. */
  children?: ReactNode;
}

const byName = (a: Named, b: Named) => a.name.localeCompare(b.name);
const byId = (id: string) => document.getElementById(id);

// One group per category. `first(category)` can add an option on top of its subcategories.
export function SubcategoryGroups({ taxonomy: { categories, subcategories }, first }: {
  taxonomy: Taxonomy;
  first?: (category: Named) => ReactNode;
}) {
  return [...categories].sort(byName).map((category) => (
    <optgroup key={category.id} label={category.name}>
      {first?.(category)}
      {subcategories.filter((item) => item.category_id === category.id).sort(byName).map((item) => (
        <option key={item.id} value={`subcategory-${item.id}`}>{`${category.name} / ${item.name}`}</option>
      ))}
    </optgroup>
  ));
}

function useEditorFocus<E extends HTMLElement>() {
  const ref = useRef<E>(null);
  useEffect(() => {
    const input = ref.current?.querySelector("input");
    input?.select();
    input?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return ref;
}

function CategoryEditor({ taxonomy: { categories, subcategories }, onChoose, onCancel, onSplit, capitalLabel, onCapital }: {
  taxonomy: Taxonomy;
  onChoose: (choice: { id: number; label: string }) => void;
  onCancel: () => void;
  onSplit?: (() => void) | undefined;
  capitalLabel?: string;
  onCapital?: () => void;
}) {
  const ref = useEditorFocus<HTMLDivElement>();
  const [query, setQuery] = useState("");
  // Nothing is active before typing, so a second Enter on the cell does not change the category.
  const [active, setActive] = useState(-1);
  const names = new Map(categories.map((category) => [category.id, category.name]));
  const matching = (text: string) => {
    const words = text.toLowerCase().split(/\s+/);
    return subcategories
      .map((item) => ({ id: item.id, label: `${names.get(item.category_id)} / ${item.name}` }))
      .filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)))
      .sort((a, b) => a.label.localeCompare(b.label));
  };
  const found = matching(query);
  const activeId = found[active] ? `choice-${found[active].id}` : "";

  useEffect(() => {
    if (activeId) byId(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <div className="editor" ref={ref}>
      <input
        type="text" role="combobox" aria-label="New category" aria-autocomplete="list" aria-expanded="true"
        aria-controls="category-choices" aria-activedescendant={activeId} placeholder="Find a category" autoComplete="off"
        value={query}
        onChange={({ target: { value } }) => {
          setQuery(value);
          setActive(value.trim() && matching(value).length > 0 ? 0 : -1);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") setActive(Math.min(active + 1, found.length - 1));
          else if (event.key === "ArrowUp") setActive(Math.max(active - 1, 0));
          else if (event.key === "Enter") {
            const choice = found[active];
            if (choice && !event.repeat) onChoose(choice);
          } else return;
          event.preventDefault();
        }}
      />
      {/* preventDefault keeps the focus in the input */}
      <div className="choices" id="category-choices" role="listbox" aria-label="Categories" onMouseDown={(event) => event.preventDefault()}>
        {found.map((choice, index) => (
          <button
            key={choice.id} type="button" role="option" tabIndex={-1} aria-selected={index === active}
            id={`choice-${choice.id}`} onClick={() => onChoose(choice)}
          >{choice.label}</button>
        ))}
      </div>
      <p className="muted" role="status">{found.length === 0 ? "No category matches." : ""}</p>
      <button type="button" className="button cancel" onClick={onCancel}>Close</button>
      {onSplit && <button type="button" className="button" onClick={onSplit}>Split</button>}
      {onCapital && <button type="button" className="button" onClick={onCapital}>{capitalLabel}</button>}
    </div>
  );
}

function AmountEditor({ row, onAmount, onCancel }: {
  row: Row;
  onAmount: (cents: number | null) => void;
  onCancel: () => void;
}) {
  const ref = useEditorFocus<HTMLFormElement>();
  const [text, setText] = useState(() => formatCents(row.cents));
  const [invalid, setInvalid] = useState<boolean>();
  return (
    <form
      className="editor" ref={ref}
      onSubmit={(event) => {
        event.preventDefault();
        const cents = parseCents(text);
        setInvalid(cents === null);
        if (cents === null) ref.current?.querySelector("input")?.focus();
        else onAmount(cents);
      }}
    >
      <input
        type="text" aria-label="Amount" aria-describedby="amount-error" aria-invalid={invalid} autoComplete="off"
        value={text} onChange={(event) => setText(event.target.value)}
      />
      <p className="error" id="amount-error" role="alert">{invalid ? "Enter an amount like 45.00" : ""}</p>
      <button type="submit" className="button">Save</button>
      <button type="button" className="button cancel" onClick={onCancel}>Cancel</button>
      {row.adjustedCents !== null && (
        <button type="button" className="button" onClick={() => onAmount(null)}>Restore original</button>
      )}
    </form>
  );
}

function SplitEditor({ row, taxonomy, onSplits, onCancel }: {
  row: Row;
  taxonomy: Taxonomy;
  onSplits: (splits: SplitPart[] | null) => void;
  onCancel: () => void;
}) {
  const ref = useEditorFocus<HTMLFormElement>();
  const nextKey = useRef(0);
  const newPart = (cents: number | null, subcategoryId: number | null) => ({
    key: nextKey.current++,
    amount: cents === null ? "" : formatCents(cents),
    category: subcategoryId === null ? "" : `subcategory-${subcategoryId}`,
  });
  const [parts, setParts] = useState(() => (
    row.splits?.map((part) => newPart(part.cents, part.subcategory_id))
      ?? [newPart(row.totalCents, row.ownSubcategoryId), newPart(null, null)]
  ));
  const [error, setError] = useState("");
  const focusNext = useRef<number | null>(null); // the index of the amount that gets the focus

  useEffect(() => {
    if (focusNext.current === null) return;
    ref.current?.querySelectorAll<HTMLInputElement>(".part input")[focusNext.current]?.focus();
    focusNext.current = null;
  }, [parts.length, ref]);

  const read = (): DraftPart[] => parts.map(({ amount, category }) => ({
    cents: parseCents(amount),
    subcategory_id: category ? Number(category.split("-")[1]) : null,
  }));
  const change = (key: number, values: { amount?: string; category?: string }) => {
    setParts(parts.map((part) => (part.key === key ? { ...part, ...values } : part)));
    setError("");
  };
  const total = formatCents(row.totalCents);

  return (
    <form
      className="editor split" aria-label={`Split ${total}`} ref={ref}
      onSubmit={(event) => {
        event.preventDefault();
        const draft = read();
        const { problem } = splitStatus(draft, row.totalCents);
        setError(problem);
        if (!problem) onSplits(draft as SplitPart[]); // splitStatus refuses a null
      }}
    >
      <p><strong>Split {total}</strong>{row.adjustedCents !== null && ` (was ${formatCents(row.costCents)})`}</p>
      <div className="parts">
        {parts.map((part, index) => (
          <div className="part" key={part.key}>
            <input
              type="text" autoComplete="off" aria-label={`Amount of part ${index + 1}`} value={part.amount}
              onChange={(event) => change(part.key, { amount: event.target.value })}
            />
            <select
              autoComplete="off" aria-label={`Category of part ${index + 1}`} value={part.category}
              onChange={(event) => change(part.key, { category: event.target.value })}
            >
              <option value="">Category</option>
              <SubcategoryGroups taxonomy={taxonomy} />
            </select>
            <button
              type="button" className="button" aria-label={`Remove part ${index + 1}`} disabled={parts.length <= 2}
              onClick={() => {
                focusNext.current = 0;
                setParts(parts.filter(({ key }) => key !== part.key));
                setError("");
              }}
            >Remove</button>
          </div>
        ))}
      </div>
      <button
        type="button" className="button" disabled={parts.length >= MAX_PARTS}
        onClick={() => {
          focusNext.current = parts.length;
          setParts([...parts, newPart(null, null)]);
          setError("");
        }}
      >Add part</button>
      <p className="muted" role="status">Left: {formatCents(splitStatus(read(), row.totalCents).left)}</p>
      <p className="error" role="alert">{error}</p>
      <div className="split-actions">
        <button type="submit" className="button">Save</button>
        <button type="button" className="button cancel" onClick={onCancel}>Cancel</button>
        {row.splits !== null && <button type="button" className="button" onClick={() => onSplits(null)}>Remove split</button>}
      </div>
    </form>
  );
}

function CommentEditor({ row, onComment, onCancel }: {
  row: Row;
  onComment: (comment: string | null) => void;
  onCancel: () => void;
}) {
  const ref = useEditorFocus<HTMLFormElement>();
  const [text, setText] = useState(row.comments ?? "");
  return (
    <form
      className="editor" ref={ref}
      onSubmit={(event) => {
        event.preventDefault();
        onComment(text.trim() || null);
      }}
    >
      <input
        type="text" aria-label="Comment" placeholder="Comment" autoComplete="off" maxLength={1000}
        value={text} onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="button">Save</button>
      <button type="button" className="button cancel" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function Cell({ id, label, open, onOpen, className = "cell", children }: {
  id: string;
  label: string;
  open: boolean;
  onOpen: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button" className={className} id={id} aria-label={label} aria-expanded={open}
      // After a quick save, the second half of a double click on a choice lands on a cell.
      onClick={(event) => { if (event.detail < 2) onOpen(); }}
    >{children}</button>
  );
}

function download(rows: Row[], name: string) {
  const url = URL.createObjectURL(transactionsXlsx(rows));
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // some browsers read the file only after the click returns
}

// Storage throws when the browser blocks site data. The choice then lasts until a reload.
function savedPageSize() {
  try {
    const saved = Number(localStorage.getItem(ROWS_KEY));
    if (PAGE_SIZES.includes(saved)) return saved;
  } catch (error) {
    console.warn(error);
  }
  return 20;
}

// Outlives the component, which the Contributions section unmounts.
const kept: { filters: Filters | null; page: number; size: number } = { filters: null, page: 0, size: 0 };

export default function Transactions({ state, rows, save, disabled, hasStatus, filters, children }: TransactionsProps) {
  const [pageSize, setPageSize] = useState(() => kept.size || savedPageSize());
  const [page, setPage] = useState(() => (kept.filters === state.filters ? kept.page : 0));
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // The one open editor. `opener` is the id of its button, and `n` makes a second click start a fresh draft.
  const [editor, setEditor] = useState<{ opener: string; split: boolean; n: number } | null>(null);
  const [drawn, setDrawn] = useState({ filters: state.filters, capital: state.capital, allRows: state.allRows });
  const [saving, setSaving] = useState(false);
  const pending = useRef<{ openerId: string; focused: HTMLElement | null; allRows: Row[] } | null>(null);
  const turned = useRef(false);

  const closeAll = () => {
    setEditor(null);
    setTicked(new Set()); // so a row that is no longer shown is never changed
  };
  // New filters, expense class or book payload. A failed save changes none of them, so the draft stays.
  const refiltered = drawn.filters !== state.filters || drawn.capital !== state.capital;
  if (refiltered || drawn.allRows !== state.allRows) {
    setDrawn({ filters: state.filters, capital: state.capital, allRows: state.allRows });
    closeAll();
    if (refiltered) setPage(0);
  }

  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const current = Math.min(page, lastPage);
  if (current !== page) setPage(current);
  useEffect(() => { Object.assign(kept, { filters: state.filters, page: current, size: pageSize }); });
  const first = current * pageSize;
  const shown = rows.slice(first, first + pageSize);
  const chosen = shown.filter((row) => ticked.has(row.key));
  const count = new Set(rows.map((row) => row.id)).size; // the parts of a split are one transaction

  const cancel = () => {
    if (!editor) return;
    setEditor(null);
    byId(editor.opener)?.focus();
  };
  const open = (opener: string, split = false) => setEditor({ opener, split, n: (editor?.n ?? 0) + 1 });

  // On the document, because a click beside the fields moves the focus out of the editor.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") cancel(); };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  });

  useEffect(() => {
    if (!turned.current) return;
    turned.current = false;
    byId("transactions-title")?.focus({ preventScroll: true });
    byId("transactions")?.scrollIntoView();
  }, [current]);

  // Disabling the fieldset drops the focus. Focus that moved somewhere else during the save stays there.
  useEffect(() => {
    if (saving || !pending.current) return;
    const { openerId, focused, allRows } = pending.current;
    pending.current = null;
    if (document.activeElement !== document.body && !byId("editing")?.contains(document.activeElement)) return;
    // Restore the draft on failure. After a save, focus the first visible part of the transaction.
    const target = allRows === state.allRows && focused?.isConnected && focused !== document.body
      ? focused
      : byId(openerId) ?? document.querySelector<HTMLElement>(`[id^="${openerId}-"]`);
    target?.focus({ preventScroll: true });
    if (document.activeElement !== target) byId("transactions-title")?.focus({ preventScroll: true });
  }, [saving]);

  const edit = async (openerId: string, editedRows: Row[], values: EditValues) => {
    if (pending.current) return;
    const changes = changesFor(editedRows, values).filter(isChanged);
    if (changes.length === 0) {
      setEditor(null);
      byId(openerId)?.focus();
      return;
    }
    pending.current = { openerId, allRows: state.allRows, focused: document.activeElement as HTMLElement | null };
    const result = save(changes, openerId);
    setSaving(true);
    try {
      await result;
    } finally {
      setSaving(false);
    }
  };

  const bulkCapital = (isCapital: boolean, openerId: string) => () => {
    const changed = chosen.filter((row) => row.isCapital !== isCapital);
    const txCount = new Set(changed.map((row) => row.id)).size;
    if (txCount > 1 && !confirm(`Mark ${txCount} transactions as ${isCapital ? "capital" : "non-capital"}?`)) return;
    edit(openerId, changed, { isCapital });
  };
  const turn = (by: number) => () => {
    turned.current = true;
    setPage(current + by);
    closeAll();
  };
  const changePageSize = (size: number) => {
    setPageSize(size);
    setPage(Math.floor(first / size)); // the page that has the row now at the top
    closeAll();
    try {
      localStorage.setItem(ROWS_KEY, String(size));
    } catch (error) {
      console.warn(error);
    }
  };

  const splitEditor = (row: Row, openerId: string) => (
    <SplitEditor
      key={editor?.n} row={row} taxonomy={state.taxonomy!} onCancel={cancel}
      onSplits={(splits) => edit(openerId, [row], { splits })}
    />
  );

  return (
    <>
      <div className="card-head">
        <h2 id="transactions-title" tabIndex={-1}>Transactions</h2>
        <div className="card-tools">
          <label className="pivot-filter">
            <span>Rows</span>
            {/* One edit takes at most 500 changes, and "Select all shown" can tick every row. */}
            <select id="page-size" autoComplete="off" value={pageSize} onChange={(event) => changePageSize(Number(event.target.value))}>
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label>
          <button
            type="button" className="button" id="download-filtered" disabled={rows.length === 0}
            title="Excel file with every transaction that matches the filters, on all pages"
            onClick={() => download(rows, `${state.book}-transactions-filtered.xlsx`)}
          >Download filtered</button>
          <button
            type="button" className="button" id="download-all"
            title="Excel file with every transaction in this book, ignoring the filters"
            onClick={() => download(state.allRows, `${state.book}-transactions.xlsx`)}
          >Download all</button>
          <button type="button" className="button card-expand" aria-label="Expand Transactions" aria-expanded="false">Expand</button>
        </div>
      </div>
      {filters}
      <p className="muted" id="transactions-count" role="status">
        {rows.length === 0
          ? EMPTY_TEXT[state.capital as keyof typeof EMPTY_TEXT]
          : `${count.toLocaleString("en-US")} ${count === 1 ? "transaction" : "transactions"}, total ${formatCents(totals(rows, {}).total)}`}
      </p>
      <fieldset className="editing" id="editing" disabled={disabled || saving}>
        <table className="transactions" id="transactions-table" hidden={rows.length === 0}>
          <thead>
            <tr>
              <th className="tick">
                <label className="check">
                  <input
                    type="checkbox" id="tick-all" autoComplete="off" aria-label="Select all shown"
                    checked={ticked.size > 0 && ticked.size === shown.length}
                    ref={(input) => { if (input) input.indeterminate = ticked.size > 0 && ticked.size < shown.length; }}
                    onChange={(event) => setTicked(new Set(event.target.checked ? shown.map((row) => row.key) : []))}
                  />
                  <span>Select all shown</span>
                </label>
              </th>
              <th scope="col">Date</th><th scope="col">Merchant</th><th scope="col" className="number">Amount</th>
              <th scope="col">Category</th><th scope="col">Source Account</th><th scope="col">Class</th>
            </tr>
          </thead>
          <tbody id="transactions-rows">
            {shown.map((row) => {
              const name = `${row.date} ${row.merchant ?? ""}${row.part === null ? "" : `, part ${row.part + 1}`}`;
              const notes: string[] = [];
              if (row.part !== null) notes.push(`(part of ${formatCents(row.totalCents)})`);
              else if (row.adjustedCents !== null) notes.push(`(was ${formatCents(row.costCents)})`);
              if (row.badSplit) notes.push("split does not add up");
              const amountId = `edit-amount-${row.key}`;
              const commentId = `edit-comment-${row.key}`;
              const categoryId = `edit-category-${row.key}`;
              const capital = row.isCapital ? "Capital" : "Non-capital";
              return (
                <tr key={row.key}>
                  <td className="tick">
                    <label className="check">
                      <input
                        type="checkbox" autoComplete="off" aria-label={`Select ${name}`} checked={ticked.has(row.key)}
                        onChange={(event) => {
                          const next = new Set(ticked);
                          if (event.target.checked) next.add(row.key);
                          else next.delete(row.key);
                          setTicked(next);
                        }}
                      />
                    </label>
                  </td>
                  <td className="date">{row.date}</td>
                  <td className="merchant">
                    {row.merchant}{" "}
                    <Cell
                      id={commentId} className={`cell muted ${row.comments ? "comment" : "add-comment"}`}
                      label={`${row.comments ? `Edit comment ${row.comments}` : "Add comment"}, ${name}`}
                      open={editor?.opener === commentId} onOpen={() => open(commentId)}
                    >{row.comments || "Add comment"}</Cell>
                    {editor?.opener === commentId && (
                      <CommentEditor
                        key={editor.n} row={row} onCancel={cancel}
                        onComment={(comments) => edit(commentId, [row], { comments })}
                      />
                    )}
                  </td>
                  <td className="number amount">
                    <Cell
                      id={amountId} label={`Edit amount ${[formatCents(row.cents), ...notes].join(" ")}, ${name}`}
                      open={editor?.opener === amountId} onOpen={() => open(amountId)}
                    >
                      {formatCents(row.cents)}
                      {notes.map((note) => <span key={note}> <span className="muted">{note}</span></span>)}
                    </Cell>
                    {editor?.opener === amountId && (row.splits !== null
                      ? splitEditor(row, `edit-amount-${row.id}`)
                      : (
                        <AmountEditor
                          key={editor.n} row={row} onCancel={cancel}
                          onAmount={(adjustedCents) => edit(amountId, [row], { adjustedCents })}
                        />
                      ))}
                  </td>
                  <td className="category">
                    <Cell
                      id={categoryId} label={`Edit category ${row.label}, ${name}`}
                      open={editor?.opener === categoryId} onOpen={() => open(categoryId)}
                    >{row.label}</Cell>
                    {editor?.opener === categoryId && (editor.split
                      ? splitEditor(row, `edit-category-${row.id}`)
                      : (
                        <CategoryEditor
                          key={editor.n} taxonomy={state.taxonomy!} onCancel={cancel}
                          onChoose={(choice) => edit(categoryId, [row], { subcategoryId: choice.id })}
                          onSplit={row.totalCents === 0 && row.splits === null ? undefined : () => open(categoryId, true)}
                          capitalLabel={row.isCapital ? "Mark non-capital" : "Mark capital"}
                          onCapital={() => edit(`edit-category-${row.id}`, [row], { isCapital: !row.isCapital })}
                        />
                      ))}
                  </td>
                  <td className="source">{row.sourceAccountLabel}</td>
                  <td className="capital">
                    <button
                      type="button" className={`cell${row.isCapital ? "" : " muted"}`} id={`edit-capital-${row.key}`}
                      aria-label={`${capital}, click to mark ${row.isCapital ? "non-capital" : "capital"}, ${name}`}
                      onClick={(event) => {
                        if (event.detail < 2) edit(`edit-capital-${row.id}`, [row], { isCapital: !row.isCapital });
                      }}
                    >{capital}</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className={`edit-bar${hasStatus ? " has-status" : ""}`} id="edit-bar">
          <div className="edit-group" id="selection" hidden={ticked.size === 0}>
            <span id="selection-count">{ticked.size} selected</span>
            <button
              type="button" className="button" id="change-category" aria-expanded={editor?.opener === "change-category"}
              onClick={() => open("change-category")}
            >Change category</button>
            {editor?.opener === "change-category" && (
              <CategoryEditor
                key={editor.n} taxonomy={state.taxonomy!} onCancel={cancel}
                onChoose={(choice) => {
                  if (chosen.length > 1 && !confirm(`Change category of ${chosen.length} rows to ${choice.label}?`)) return;
                  edit("change-category", chosen, { subcategoryId: choice.id });
                }}
              />
            )}
            <button
              type="button" className="button" id="mark-capital" hidden={!chosen.some((row) => !row.isCapital)}
              onClick={bulkCapital(true, "mark-capital")}
            >Mark capital</button>
            <button
              type="button" className="button" id="mark-non-capital" hidden={!chosen.some((row) => row.isCapital)}
              onClick={bulkCapital(false, "mark-non-capital")}
            >Mark non-capital</button>
          </div>
          {children && <div className="edit-group">{children}</div>}
        </div>
      </fieldset>
      <div className="pager" id="pager" hidden={lastPage === 0}>
        <button type="button" className="button" id="page-newer" disabled={current === 0} onClick={turn(-1)}>Newer</button>
        <span className="muted" id="page-text">{`${first + 1} to ${first + shown.length} of ${rows.length.toLocaleString("en-US")}`}</span>
        <button type="button" className="button" id="page-older" disabled={current === lastPage} onClick={turn(1)}>Older</button>
      </div>
    </>
  );
}
