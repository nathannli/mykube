// The Excel download. An .xlsx file is a ZIP of XML files. This writes the few parts that one sheet needs,
// stored without compression, so the page needs no spreadsheet library.

import type { Row } from "./logic.ts";

const encoder = new TextEncoder();

// Indexes into cellXfs in STYLES.
const TEXT = 1, DATE = 2, MONEY = 3;

const splitNote = ({ part, splits, badSplit }: Row) => {
  if (badSplit) return "split does not add up";
  return part === null ? null : `${part + 1} of ${splits!.length}`;
};

// One sheet row per table row, so the parts of a split add up to the transaction. The original amount belongs to
// the whole transaction, so only its first row holds it and that column adds up too.
type Value = string | number | null;
const COLUMNS: { name: string; width: number; style?: number; value: (row: Row) => Value }[] = [
  { name: "Date", width: 12, style: DATE, value: (row) => dateSerial(row.date) },
  { name: "Merchant", width: 36, value: (row) => row.merchant },
  { name: "Comment", width: 30, value: (row) => row.comments },
  { name: "Amount", width: 14, style: MONEY, value: (row) => row.cents / 100 },
  { name: "Category", width: 18, value: (row) => row.category },
  { name: "Subcategory", width: 18, value: (row) => row.subcategory },
  { name: "Type", width: 10, value: (row) => row.type },
  { name: "Source Account", width: 22, value: (row) => row.sourceAccountLabel },
  { name: "Class", width: 13, value: (row) => (row.isCapital ? "Capital" : "Non-capital") },
  { name: "Split part", width: 20, value: splitNote },
  { name: "Original amount", width: 16, style: MONEY, value: (row) => (row.part ? null : row.costCents / 100) },
  { name: "ID", width: 10, style: 0, value: (row) => row.id },
];

// Excel counts days, and 1970-01-01 is day 25569. Date.UTC keeps time zones out.
function dateSerial(date: string) {
  const [year, month, day] = date.split("-").map(Number) as [number, number, number];
  return Date.UTC(year, month - 1, day) / 86_400_000 + 25_569;
}

// One character that XML 1.0 forbids would make Excel refuse the whole file.
const escapeXml = (text: string) => text
  // oxlint-disable-next-line no-control-regex
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function cellXml(value: Value, style: number = TEXT) {
  if (value === null) return "<c/>";
  if (typeof value === "number") return `<c s="${style}"><v>${value}</v></c>`;
  // Never <f>, so text that starts with "=" is not a formula.
  return `<c s="${TEXT}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

const rowXml = (cells: string[]) => `<row>${cells.join("")}</row>`;

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE_RELS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const SHEET_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml";

const relationships = (...items: [type: string, target: string][]) => `${XML}<Relationships xmlns="${PACKAGE_RELS}">${items.map(([type, target], index) =>
  `<Relationship Id="rId${index + 1}" Type="${OFFICE_RELS}/${type}" Target="${target}"/>`).join("")}</Relationships>`;

// quotePrefix keeps text as text when someone edits the cell in Excel.
const STYLES = `${XML}<styleSheet xmlns="${MAIN}">
<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>
<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

const PARTS = {
  "[Content_Types].xml": `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="${SHEET_TYPE}.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="${SHEET_TYPE}.styles+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SHEET_TYPE}.worksheet+xml"/>
</Types>`,
  "_rels/.rels": relationships(["officeDocument", "xl/workbook.xml"]),
  "xl/workbook.xml": `${XML}<workbook xmlns="${MAIN}" xmlns:r="${OFFICE_RELS}">
<sheets><sheet name="Transactions" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
  "xl/_rels/workbook.xml.rels": relationships(["worksheet", "worksheets/sheet1.xml"], ["styles", "styles.xml"]),
  "xl/styles.xml": STYLES,
};

function crc32(bytes: Uint8Array) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}

// `fields` are [size in bytes, value] pairs, little-endian as ZIP wants.
function record(...fields: [size: number, value: number][]) {
  const view = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
  let offset = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
    offset += size;
  }
  return new Uint8Array(view.buffer);
}

function zip(files: Record<string, string>) {
  const local: Uint8Array<ArrayBuffer>[] = [], central: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const [path, text] of Object.entries(files)) {
    const name = encoder.encode(path);
    const data = encoder.encode(text);
    // Version 2.0, no flags, stored, 00:00 on 1980-01-01, checksum, both sizes, name length, no extra field.
    const common: [number, number][] = [[2, 20], [2, 0], [2, 0], [2, 0], [2, 0x21], [4, crc32(data)], [4, data.length], [4, data.length],
      [2, name.length], [2, 0]];
    const header = record([4, 0x04034b50], ...common);
    central.push(record([4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), name);
    local.push(header, name, data);
    offset += header.length + name.length + data.length;
  }
  const count = Object.keys(files).length;
  const size = central.reduce((sum, bytes) => sum + bytes.length, 0);
  return [...local, ...central,
    record([4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, offset], [2, 0])];
}

// `rows` come from buildRows.
export function transactionsXlsx(rows: Row[]): Blob {
  const cols = COLUMNS.map(({ width }, index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`);
  const sheet = `${XML}<worksheet xmlns="${MAIN}"><cols>${cols.join("")}</cols><sheetData>${[
    rowXml(COLUMNS.map(({ name }) => cellXml(name))),
    ...rows.map((row) => rowXml(COLUMNS.map(({ value, style }) => cellXml(value(row), style)))),
  ].join("\n")}</sheetData></worksheet>`;
  return new Blob(zip({ ...PARTS, "xl/worksheets/sheet1.xml": sheet }), { type: `${SHEET_TYPE}.sheet` });
}
