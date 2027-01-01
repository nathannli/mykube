import { el } from "./charts.js";
import { changesFor, formatCents, isChanged, parseCents, splitStatus, totals } from "./logic.js";
import { transactionsXlsx } from "./xlsx.js";

const MAX_PARTS = 20;
const ROWS_KEY = "myfinanceweb.rows";

const $ = (id) => document.getElementById(id);
let page = 0;
let pagedFilters = null;
let closeEditor = null;
const ticked = new Set();

// Storage throws when the browser blocks site data. The choice then lasts until a reload.
try {
  const saved = localStorage.getItem(ROWS_KEY);
  if ([...$("page-size").options].some(({ value }) => value === saved)) $("page-size").value = saved;
} catch (error) {
  console.warn(error);
}

function amount(row) {
  const notes = [];
  if (row.part !== null) notes.push(`(part of ${formatCents(row.totalCents)})`);
  else if (row.adjustedCents !== null) notes.push(`(was ${formatCents(row.costCents)})`);
  if (row.badSplit) notes.push("split does not add up");
  return [formatCents(row.cents), ...notes.flatMap((note) => [" ", el("span", { class: "muted" }, note)])];
}

// One group per category. `first(category)` can add an option on top of its subcategories.
export function subcategoryGroups({ categories, subcategories }, first = () => null) {
  const byName = (a, b) => a.name.localeCompare(b.name);
  return categories.toSorted(byName).map((category) =>
    el("optgroup", { label: category.name },
      first(category),
      ...subcategories.filter((item) => item.category_id === category.id).toSorted(byName)
        .map((item) => el("option", { value: `subcategory-${item.id}` }, `${category.name} / ${item.name}`))));
}

function openEditor(opener, editor) {
  closeEditor?.();
  closeEditor = () => {
    editor.remove();
    opener.setAttribute("aria-expanded", "false");
    closeEditor = null;
  };
  opener.setAttribute("aria-expanded", "true");
  opener.after(editor);
  const cancel = () => {
    closeEditor();
    opener.focus();
  };
  editor.querySelector(".cancel").addEventListener("click", cancel);
  editor.querySelector("input").select();
  editor.querySelector("input").focus({ preventScroll: true });
  editor.scrollIntoView({ block: "nearest" });
}

// On the document, because a click beside the fields moves the focus out of the editor.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") document.querySelector(".editor .cancel")?.click();
});

function categoryEditor({ categories, subcategories }, onChoose, { onSplit = null, capitalLabel = null, onCapital = null } = {}) {
  const names = new Map(categories.map((category) => [category.id, category.name]));
  const choices = subcategories
    .map((item) => ({ id: item.id, label: `${names.get(item.category_id)} / ${item.name}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const list = el("div", { class: "choices", id: "category-choices", role: "listbox", "aria-label": "Categories" });
  const none = el("p", { class: "muted", role: "status" });
  const input = el("input", {
    type: "text", role: "combobox", "aria-label": "New category", "aria-autocomplete": "list", "aria-expanded": "true",
    "aria-controls": "category-choices", placeholder: "Find a category", autocomplete: "off",
  });
  let active = -1;

  const setActive = (index) => {
    list.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    const choice = list.children[active];
    choice?.setAttribute("aria-selected", "true");
    choice?.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", choice?.id ?? "");
  };
  const draw = () => {
    const words = input.value.toLowerCase().split(/\s+/);
    const found = choices.filter(({ label }) => words.every((word) => label.toLowerCase().includes(word)));
    list.replaceChildren(...found.map((choice) => {
      const button = el("button", {
        type: "button", role: "option", tabindex: "-1", "aria-selected": "false", id: `choice-${choice.id}`,
      }, choice.label);
      button.addEventListener("click", () => onChoose(choice));
      return button;
    }));
    none.textContent = found.length === 0 ? "No category matches." : "";
    // Nothing is active before typing, so a second Enter on the cell does not change the category.
    setActive(input.value.trim() && found.length > 0 ? 0 : -1);
  };

  input.addEventListener("input", draw);
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") setActive(Math.min(active + 1, list.children.length - 1));
    else if (event.key === "ArrowUp") setActive(Math.max(active - 1, 0));
    else if (event.key === "Enter" && !event.repeat) list.children[active]?.click();
    else return;
    event.preventDefault();
  });
  list.addEventListener("mousedown", (event) => event.preventDefault()); // keeps the focus in the input
  draw();
  const split = onSplit && el("button", { type: "button", class: "button" }, "Split");
  split?.addEventListener("click", onSplit);
  const capital = onCapital && el("button", { type: "button", class: "button" }, capitalLabel);
  capital?.addEventListener("click", onCapital);
  return el("div", { class: "editor" },
    input, list, none,
    el("button", { type: "button", class: "button cancel" }, "Close"),
    split,
    capital);
}

function amountEditor(row, onAmount) {
  const input = el("input", {
    type: "text", "aria-label": "Amount", "aria-describedby": "amount-error", autocomplete: "off", value: formatCents(row.cents),
  });
  const error = el("p", { class: "error", id: "amount-error", role: "alert" });
  const restore = el("button", { type: "button", class: "button" }, "Restore original");
  restore.addEventListener("click", () => onAmount(null));
  const form = el("form", { class: "editor" },
    input, error,
    el("button", { type: "submit", class: "button" }, "Save"),
    el("button", { type: "button", class: "button cancel" }, "Cancel"),
    row.adjustedCents === null ? null : restore);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const cents = parseCents(input.value);
    input.setAttribute("aria-invalid", cents === null);
    error.textContent = cents === null ? "Enter an amount like 45.00" : "";
    if (cents === null) input.focus();
    else onAmount(cents);
  });
  return form;
}

function splitEditor(row, taxonomy, onSplits) {
  const total = formatCents(row.totalCents);
  const list = el("div", { class: "parts" });
  const left = el("p", { class: "muted", role: "status" });
  const error = el("p", { class: "error", role: "alert" });
  const add = el("button", { type: "button", class: "button" }, "Add part");

  const read = () => [...list.children].map((part) => {
    const subcategory = part.querySelector("select").value;
    return {
      cents: parseCents(part.querySelector("input").value),
      subcategory_id: subcategory ? Number(subcategory.split("-")[1]) : null,
    };
  });
  const update = () => {
    const parts = [...list.children];
    parts.forEach((part, index) => {
      part.querySelector("input").setAttribute("aria-label", `Amount of part ${index + 1}`);
      part.querySelector("select").setAttribute("aria-label", `Category of part ${index + 1}`);
      part.querySelector("button").setAttribute("aria-label", `Remove part ${index + 1}`);
      part.querySelector("button").disabled = parts.length <= 2;
    });
    add.disabled = parts.length >= MAX_PARTS;
    left.textContent = `Left: ${formatCents(splitStatus(read(), row.totalCents).left)}`;
    error.textContent = "";
  };
  const addPart = (cents, subcategoryId) => {
    const input = el("input", { type: "text", autocomplete: "off", value: cents === null ? "" : formatCents(cents) });
    const select = el("select", { autocomplete: "off" }, el("option", { value: "" }, "Category"), ...subcategoryGroups(taxonomy));
    if (subcategoryId !== null) select.value = `subcategory-${subcategoryId}`;
    const remove = el("button", { type: "button", class: "button" }, "Remove");
    const part = el("div", { class: "part" }, input, select, remove);
    remove.addEventListener("click", () => {
      part.remove();
      update();
      list.querySelector("input").focus();
    });
    list.append(part);
    return input;
  };
  const saved = row.splits ?? [{ cents: row.totalCents, subcategory_id: row.ownSubcategoryId }, { cents: null, subcategory_id: null }];
  for (const { cents, subcategory_id: subcategoryId } of saved) addPart(cents, subcategoryId);
  add.addEventListener("click", () => {
    const input = addPart(null, null);
    update();
    input.focus();
  });

  const unsplit = el("button", { type: "button", class: "button" }, "Remove split");
  unsplit.addEventListener("click", () => onSplits(null));
  const form = el("form", { class: "editor split", "aria-label": `Split ${total}` },
    el("p", {}, el("strong", {}, `Split ${total}`), row.adjustedCents === null ? null : ` (was ${formatCents(row.costCents)})`),
    list, add, left, error,
    el("div", { class: "split-actions" },
      el("button", { type: "submit", class: "button" }, "Save"),
      el("button", { type: "button", class: "button cancel" }, "Cancel"),
      row.splits === null ? null : unsplit));
  form.addEventListener("input", update);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const parts = read();
    const { problem } = splitStatus(parts, row.totalCents);
    error.textContent = problem;
    if (!problem) onSplits(parts);
  });
  update();
  return form;
}

function commentEditor(row, onComment) {
  const input = el("input", {
    type: "text", "aria-label": "Comment", placeholder: "Comment", autocomplete: "off", maxlength: 1000, value: row.comments ?? "",
  });
  const form = el("form", { class: "editor" },
    input,
    el("button", { type: "submit", class: "button" }, "Save"),
    el("button", { type: "button", class: "button cancel" }, "Cancel"));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    onComment(input.value.trim() || null);
  });
  return form;
}

function cellButton(id, label, content, createEditor) {
  const button = el("button", { type: "button", class: "cell", id, "aria-label": label, "aria-expanded": "false" }, ...content);
  button.addEventListener("click", (event) => {
    // After a quick save, the second half of a double click on a choice lands on a cell.
    if (event.detail < 2) openEditor(button, createEditor());
  });
  return button;
}

function drawSelection(shown) {
  const chosen = shown.filter((row) => ticked.has(row.key));
  $("selection").hidden = ticked.size === 0;
  $("selection-count").textContent = `${ticked.size} selected`;
  $("mark-capital").hidden = !chosen.some((row) => !row.isCapital);
  $("mark-non-capital").hidden = !chosen.some((row) => row.isCapital);
  $("tick-all").checked = ticked.size > 0 && ticked.size === shown.length;
  $("tick-all").indeterminate = ticked.size > 0 && ticked.size < shown.length;
}

function download(rows, name) {
  const url = URL.createObjectURL(transactionsXlsx(rows));
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000); // some browsers read the file only after the click returns
}

// `rows` are the rows that match state.filters. `save(changes, openerId)` sends changes and redraws.
export function drawTransactions(state, rows, save) {
  closeEditor?.();
  ticked.clear(); // so a row that is no longer shown is never changed
  // setFilters always replaces the object, so a redraw with the same filters stays on its page.
  if (state.filters !== pagedFilters) page = 0;
  pagedFilters = state.filters;
  const pageSize = Number($("page-size").value);
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  page = Math.min(page, lastPage);
  const first = page * pageSize;
  const shown = rows.slice(first, first + pageSize);

  const count = new Set(rows.map((row) => row.id)).size; // the parts of a split are one transaction
  const emptyText = {
    non_capital: "No non-capital transactions match these filters.",
    capital: "No capital transactions match these filters.",
    all: "No transactions match these filters.",
  };
  $("transactions-count").textContent = rows.length === 0
    ? emptyText[state.capital]
    : `${count.toLocaleString("en-US")} ${count === 1 ? "transaction" : "transactions"}, total ${formatCents(totals(rows, {}).total)}`;
  $("transactions-table").hidden = rows.length === 0;

  const edit = (openerId, editedRows, values) => {
    const changes = changesFor(editedRows, values).filter(isChanged);
    if (changes.length > 0) return save(changes, openerId);
    closeEditor?.();
    $(openerId)?.focus();
  };
  const nameOf = (row) => `${row.date} ${row.merchant ?? ""}${row.part === null ? "" : `, part ${row.part + 1}`}`;
  const tick = (row) => {
    const input = el("input", { type: "checkbox", autocomplete: "off", "aria-label": `Select ${nameOf(row)}` });
    input.addEventListener("change", () => {
      if (input.checked) ticked.add(row.key);
      else ticked.delete(row.key);
      drawSelection(shown);
    });
    return el("label", { class: "check" }, input);
  };
  const amountCell = (row) => {
    const id = `edit-amount-${row.key}`;
    const content = amount(row);
    const text = content.map((part) => part.textContent ?? part).join("");
    return cellButton(id, `Edit amount ${text}, ${nameOf(row)}`, content,
      () => (row.splits !== null
        ? splitEditor(row, state.taxonomy, (splits) => edit(`edit-amount-${row.id}`, [row], { splits }))
        : amountEditor(row, (adjustedCents) => edit(id, [row], { adjustedCents }))));
  };
  const commentCell = (row) => {
    const id = `edit-comment-${row.key}`;
    const button = cellButton(id, `${row.comments ? `Edit comment ${row.comments}` : "Add comment"}, ${nameOf(row)}`,
      [row.comments || "Add comment"], () => commentEditor(row, (comments) => edit(id, [row], { comments })));
    button.classList.add("muted", row.comments ? "comment" : "add-comment");
    return button;
  };
  const categoryCell = (row) => {
    const id = `edit-category-${row.key}`;
    const split = () => splitEditor(row, state.taxonomy, (splits) => edit(`edit-category-${row.id}`, [row], { splits }));
    return cellButton(id, `Edit category ${row.label}, ${nameOf(row)}`, [row.label],
      () => categoryEditor(state.taxonomy, (choice) => edit(id, [row], { subcategoryId: choice.id }), {
        onSplit: row.totalCents === 0 && row.splits === null ? null : () => openEditor($(id), split()),
        capitalLabel: row.isCapital ? "Mark non-capital" : "Mark capital",
        onCapital: () => edit(`edit-category-${row.id}`, [row], { isCapital: !row.isCapital }),
      }));
  };
  const capitalCell = (row) => {
    const id = `edit-capital-${row.key}`;
    const label = row.isCapital ? "Capital" : "Non-capital";
    const button = el("button", {
      type: "button", class: `cell${row.isCapital ? "" : " muted"}`, id,
      "aria-label": `${label}, click to mark ${row.isCapital ? "non-capital" : "capital"}, ${nameOf(row)}`,
    }, label);
    button.addEventListener("click", (event) => {
      if (event.detail < 2) edit(`edit-capital-${row.id}`, [row], { isCapital: !row.isCapital });
    });
    return button;
  };

  $("transactions-rows").replaceChildren(...shown.map((row) =>
    el("tr", {},
      el("td", { class: "tick" }, tick(row)),
      el("td", { class: "date" }, row.date),
      el("td", { class: "merchant" }, row.merchant, " ", commentCell(row)),
      el("td", { class: "number amount" }, amountCell(row)),
      el("td", { class: "category" }, categoryCell(row)),
      el("td", { class: "source" }, row.sourceAccountLabel),
      el("td", { class: "capital" }, capitalCell(row)))));

  drawSelection(shown);
  $("tick-all").onchange = (event) => {
    ticked.clear();
    if (event.target.checked) for (const row of shown) ticked.add(row.key);
    for (const input of $("transactions-rows").querySelectorAll(".tick input")) input.checked = event.target.checked;
    drawSelection(shown);
  };
  $("change-category").onclick = ({ currentTarget }) => openEditor(currentTarget, categoryEditor(state.taxonomy, (choice) => {
    const chosen = shown.filter((row) => ticked.has(row.key));
    if (chosen.length > 1 && !confirm(`Change category of ${chosen.length} rows to ${choice.label}?`)) return;
    edit("change-category", chosen, { subcategoryId: choice.id });
  }));
  const bulkCapital = (isCapital, openerId) => () => {
    const chosen = shown.filter((row) => ticked.has(row.key) && row.isCapital !== isCapital);
    const txCount = new Set(chosen.map((row) => row.id)).size;
    if (txCount > 1 && !confirm(`Mark ${txCount} transactions as ${isCapital ? "capital" : "non-capital"}?`)) return;
    edit(openerId, chosen, { isCapital });
  };
  $("mark-capital").onclick = bulkCapital(true, "mark-capital");
  $("mark-non-capital").onclick = bulkCapital(false, "mark-non-capital");

  $("download-filtered").disabled = rows.length === 0;
  $("download-filtered").onclick = () => download(rows, `${state.book}-transactions-filtered.xlsx`);
  $("download-all").onclick = () => download(state.allRows, `${state.book}-transactions.xlsx`);

  $("pager").hidden = lastPage === 0;
  $("page-text").textContent = `${first + 1} to ${first + shown.length} of ${rows.length.toLocaleString("en-US")}`;
  $("page-newer").disabled = page === 0;
  $("page-older").disabled = page === lastPage;
  const turn = (by) => () => {
    page += by;
    drawTransactions(state, rows, save);
    $("transactions-title").focus({ preventScroll: true });
    $("transactions").scrollIntoView();
  };
  $("page-newer").onclick = turn(-1);
  $("page-older").onclick = turn(1);
  $("page-size").onchange = ({ target }) => {
    page = Math.floor(first / Number(target.value)); // the page that has the row now at the top
    drawTransactions(state, rows, save);
    try {
      localStorage.setItem(ROWS_KEY, target.value);
    } catch (error) {
      console.warn(error);
    }
  };
}
