import test from "node:test";
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { buildRows } from "../frontend/src/domain/logic.ts";
import { transactionsXlsx } from "../frontend/src/domain/xlsx.ts";

const tx = (id, date, cost_cents, extra = {}) => ({
  id, date, merchant: "Example Shop", cost_cents, adjusted_cents: null, subcategory_id: 1, comments: null, splits: null,
  is_capital: false, source_account: null, ...extra,
});

const rowsOf = (...transactions) => buildRows({
  expense_types: [{ id: 1, type: "Variable" }],
  categories: [{ id: 1, name: "Food & Drink" }],
  subcategories: [{ id: 1, name: "Grocery", category_id: 1, expense_type_id: 1 }, { id: 2, name: "Other", category_id: 1, expense_type_id: 1 }],
  transactions,
});

// Reads the files back through the central directory, and checks every checksum.
async function unzip(blob) {
  const bytes = Buffer.from(await blob.arrayBuffer());
  const end = bytes.length - 22;
  assert.equal(bytes.readUInt32LE(end), 0x06054b50);
  const files = {};
  let at = bytes.readUInt32LE(end + 16);
  for (let left = bytes.readUInt16LE(end + 10); left > 0; left--) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50);
    const [size, nameLength, start] = [bytes.readUInt32LE(at + 24), bytes.readUInt16LE(at + 28), bytes.readUInt32LE(at + 42)];
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    assert.equal(bytes.readUInt32LE(start), 0x04034b50);
    const data = bytes.subarray(start + 30 + nameLength, start + 30 + nameLength + size);
    assert.equal(crc32(data), bytes.readUInt32LE(at + 16), name);
    files[name] = data.toString("utf8");
    at += 46 + nameLength;
  }
  assert.equal(at, end);
  return files;
}

async function sheetOf(...transactions) {
  const xml = (await unzip(transactionsXlsx(rowsOf(...transactions))))["xl/worksheets/sheet1.xml"];
  const [header, ...rows] = [...xml.matchAll(/<row>(.*?)<\/row>/gs)].map(([, row]) =>
    [...row.matchAll(/<c\/>|<c s="(\d)"(?: t="inlineStr")?>(.*?)<\/c>/gs)].map(([, style, content]) => {
      if (content === undefined) return null;
      const number = /^<v>(.*)<\/v>$/.exec(content);
      return number ? { style, number: Number(number[1]) } : content.replace(/^<is><t xml:space="preserve">(.*)<\/t><\/is>$/s, "$1");
    }));
  return { xml, rows: rows.map((row) => Object.fromEntries(row.map((cell, index) => [header[index], cell]))) };
}

test("transactionsXlsx: dates and amounts are numbers, everything else is text", async () => {
  const { rows } = await sheetOf(tx(7, "2024-02-29", 4500, { adjusted_cents: 29, comments: "note", source_account: "amex", is_capital: true }));
  assert.deepEqual(rows, [{
    Date: { style: "2", number: 45351 }, Merchant: "Example Shop", Comment: "note", Amount: { style: "3", number: 0.29 },
    Category: "Food &amp; Drink", Subcategory: "Grocery", Type: "variable", "Source Account": "Amex", Class: "Capital",
    "Split part": null, "Original amount": { style: "3", number: 45 }, ID: { style: "0", number: 7 },
  }]);
});

test("transactionsXlsx: splits add up once, in the amount and in the original amount", async () => {
  const splits = [{ cents: 6000, subcategory_id: 1 }, { cents: 2000, subcategory_id: 2 }];
  const { rows } = await sheetOf(
    tx(1, "2026-12-01", -500),
    tx(2, "2026-12-02", 10000, { adjusted_cents: 8000, splits }),
    tx(3, "2026-12-03", 700, { splits }),
  );
  assert.deepEqual(rows.map((row) => [row.ID.number, row["Split part"], row.Amount.number, row["Original amount"]?.number]), [
    [3, "split does not add up", 7, 7],
    [2, "1 of 2", 60, 100],
    [2, "2 of 2", 20, undefined],
    [1, null, -5, -5],
  ]);
});

test("transactionsXlsx: untrusted text stays text and cannot break the XML", async () => {
  const { xml, rows } = await sheetOf(
    tx(4, "2026-12-01", 1, { merchant: "=1+1", comments: "+1" }),
    tx(3, "2026-12-01", 1, { merchant: "-1", comments: "@SUM(A1)" }),
    tx(2, "2026-12-01", 1, { merchant: "</t></is></c><c><f>1</f></c>", comments: " a\u0000\u001f\uffffb " }),
    tx(1, "2026-12-01", 1, { merchant: "Café 🍞 007", comments: "" }),
  );
  assert.deepEqual(rows.map((row) => [row.Merchant, row.Comment]), [
    ["=1+1", "+1"], ["-1", "@SUM(A1)"],
    ["&lt;/t&gt;&lt;/is&gt;&lt;/c&gt;&lt;c&gt;&lt;f&gt;1&lt;/f&gt;&lt;/c&gt;", " ab "], ["Café 🍞 007", ""],
  ]);
  assert.doesNotMatch(xml, /<f>/);
});
