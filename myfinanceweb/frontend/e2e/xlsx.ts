import { crc32 } from "node:zlib";

export type XlsxCell = null | string | { style: string; number: number };

export interface ParsedXlsx {
  files: Record<string, string>;
  sheetXml: string;
  headers: string[];
  rows: Array<Record<string, XlsxCell>>;
}

function unzipStored(bytes: Buffer): Record<string, string> {
  const end = bytes.length - 22;
  if (bytes.readUInt32LE(end) !== 0x06054b50) {
    throw new Error("Invalid XLSX: missing end of central directory signature");
  }
  const files: Record<string, string> = {};
  let at = bytes.readUInt32LE(end + 16);
  const count = bytes.readUInt16LE(end + 10);
  for (let i = 0; i < count; i += 1) {
    if (bytes.readUInt32LE(at) !== 0x02014b50) {
      throw new Error("Invalid XLSX: bad central directory header");
    }
    const expectedCrc = bytes.readUInt32LE(at + 16);
    const size = bytes.readUInt32LE(at + 24);
    const nameLength = bytes.readUInt16LE(at + 28);
    const localOffset = bytes.readUInt32LE(at + 42);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    if (bytes.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`Invalid XLSX: bad local file header for ${name}`);
    }
    const data = bytes.subarray(localOffset + 30 + nameLength, localOffset + 30 + nameLength + size);
    if (crc32(data) !== expectedCrc) {
      throw new Error(`Invalid XLSX: CRC mismatch for ${name}`);
    }
    files[name] = data.toString("utf8");
    at += 46 + nameLength;
  }
  return files;
}

function decodeXml(value: string): string {
  return value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

export function parseXlsx(bytes: Buffer): ParsedXlsx {
  const files = unzipStored(bytes);
  const sheetXml = files["xl/worksheets/sheet1.xml"];
  if (!sheetXml) {
    throw new Error("Invalid XLSX: missing xl/worksheets/sheet1.xml");
  }
  const rawRows = [...sheetXml.matchAll(/<row>(.*?)<\/row>/gs)].map(([, row]) =>
    [...row.matchAll(/<c\/>|<c s="(\d)"(?: t="inlineStr")?>(.*?)<\/c>/gs)].map(([, style, content]): XlsxCell => {
      if (content === undefined) return null;
      const numMatch = /^<v>(.*)<\/v>$/.exec(content);
      if (numMatch) {
        return { style, number: Number(numMatch[1]) };
      }
      const textMatch = /^<is><t xml:space="preserve">(.*)<\/t><\/is>$/s.exec(content);
      return textMatch ? decodeXml(textMatch[1]) : content;
    }),
  );
  const [headerRow, ...dataRows] = rawRows;
  const headers = headerRow.map((cell) => {
    if (typeof cell !== "string") {
      throw new Error(`Expected header string, got ${JSON.stringify(cell)}`);
    }
    return cell;
  });
  const rows = dataRows.map((row) =>
    Object.fromEntries(headers.map((header, index) => [header, row[index] ?? null])),
  );
  return { files, sheetXml, headers, rows };
}
