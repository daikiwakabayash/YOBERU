/**
 * 依存ライブラリ無しの最小 XLSX (Office Open XML) ライター。
 *
 * SalonOne 取込テンプレート形式など「複数シート = 1 ブック」を Node 上で
 * 生成するために使用する。xlsx は実体が ZIP + XML なので、既存の
 * `createZip` を使って必要な XML パーツを詰めるだけで作れる。
 *
 * 対応:
 *   - 複数シート / 文字列 (inlineStr) / 数値
 *   - 改行・特殊文字を含むセル (XML エスケープ + xml:space="preserve")
 * 非対応:
 *   - 書式 / 数式 / 結合セル (取込用途では不要)
 *
 * Node.js runtime 専用。
 */

import { createZip, type ZipEntry } from "./zip";

export type CellValue = string | number | null | undefined;

export interface Sheet {
  /** シート名 (Excel の制約: 31 文字以内 / : \ / ? * [ ] 不可) */
  name: string;
  /** 行 × 列のセル値 (先頭行を見出しにする運用) */
  rows: CellValue[][];
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    // 制御文字は XML 1.0 で不正なので除去 (タブ 0x09 / 改行 0x0A / 復帰 0x0D は許可)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

/** 0-based 列番号を Excel の列文字 (A, B, ..., Z, AA...) に変換 */
function colLetter(index: number): string {
  let n = index;
  let s = "";
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** Excel シート名の禁止文字を除去し 31 文字に丸める */
function sanitizeSheetName(name: string): string {
  return name.replace(/[:\\/?*[\]]/g, " ").slice(0, 31) || "Sheet";
}

function buildSheetXml(rows: CellValue[][]): string {
  const parts: string[] = [];
  parts.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
  parts.push(
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
  );
  parts.push("<sheetData>");
  rows.forEach((row, r) => {
    const rowNum = r + 1;
    const cells: string[] = [];
    row.forEach((val, c) => {
      if (val == null || val === "") return; // 空セルは省略 (スパース)
      const ref = `${colLetter(c)}${rowNum}`;
      if (typeof val === "number" && Number.isFinite(val)) {
        cells.push(`<c r="${ref}"><v>${val}</v></c>`);
      } else {
        cells.push(
          `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(
            String(val)
          )}</t></is></c>`
        );
      }
    });
    parts.push(`<row r="${rowNum}">${cells.join("")}</row>`);
  });
  parts.push("</sheetData>");
  parts.push("</worksheet>");
  return parts.join("");
}

/**
 * シート配列を 1 つの .xlsx (Buffer) にする。
 */
export function createXlsx(sheets: Sheet[]): Buffer {
  const safeSheets = sheets.map((s) => ({
    name: sanitizeSheetName(s.name),
    rows: s.rows,
  }));

  const entries: ZipEntry[] = [];

  // [Content_Types].xml
  const overrides = safeSheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${
          i + 1
        }.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join("");
  entries.push({
    name: "[Content_Types].xml",
    content:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      overrides +
      "</Types>",
  });

  // _rels/.rels
  entries.push({
    name: "_rels/.rels",
    content:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      "</Relationships>",
  });

  // xl/workbook.xml
  const sheetTags = safeSheets
    .map(
      (s, i) =>
        `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${
          i + 1
        }"/>`
    )
    .join("");
  entries.push({
    name: "xl/workbook.xml",
    content:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      `<sheets>${sheetTags}</sheets>` +
      "</workbook>",
  });

  // xl/_rels/workbook.xml.rels (worksheets + styles)
  const sheetRels = safeSheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${
          i + 1
        }" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${
          i + 1
        }.xml"/>`
    )
    .join("");
  const stylesRelId = `rId${safeSheets.length + 1}`;
  entries.push({
    name: "xl/_rels/workbook.xml.rels",
    content:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheetRels +
      `<Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      "</Relationships>",
  });

  // xl/styles.xml (最小)
  entries.push({
    name: "xl/styles.xml",
    content:
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>' +
      '<borders count="1"><border/></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      "</styleSheet>",
  });

  // xl/worksheets/sheetN.xml
  safeSheets.forEach((s, i) => {
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: buildSheetXml(s.rows),
    });
  });

  return createZip(entries);
}
