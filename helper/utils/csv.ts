/**
 * 汎用 CSV 生成ユーティリティ (副作用なし)。
 *
 * 全データエクスポートなど「オブジェクト配列 → CSV 文字列」を作る箇所で
 * 共通利用する。RFC 4180 準拠のクォート処理を行う。
 */

/** 1 セルを CSV 用にエスケープする。 */
export function escapeCsvCell(value: unknown): string {
  if (value == null) return "";
  let s: string;
  if (typeof value === "object") {
    // JSONB カラム (answers / diff / summary 等) は JSON 文字列化する
    s = JSON.stringify(value);
  } else {
    s = String(value);
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * オブジェクト配列を CSV 文字列に変換する。
 *
 * @param rows    行データ (レコードの配列)
 * @param columns ヘッダ列順。省略時は先頭行のキー順。
 * @param withBom UTF-8 BOM を先頭に付ける (Excel の文字化け防止)。デフォルト true。
 */
export function toCsv(
  rows: Record<string, unknown>[],
  columns?: string[],
  withBom = true
): string {
  const cols =
    columns ?? (rows.length > 0 ? Object.keys(rows[0]) : []);

  const lines: string[] = [];
  lines.push(cols.map(escapeCsvCell).join(","));
  for (const row of rows) {
    lines.push(cols.map((c) => escapeCsvCell(row[c])).join(","));
  }

  const body = lines.join("\r\n");
  return withBom ? "﻿" + body : body;
}
