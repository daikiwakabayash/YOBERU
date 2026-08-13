/**
 * 依存ライブラリ無しの最小 ZIP エンコーダ (store / 無圧縮)。
 *
 * 全データ CSV エクスポート (`/api/export/all`) で「1 テーブル = 1 CSV」を
 * 1 つの .zip にまとめるために使用する。jszip 等を追加せずに済むよう、
 * ZIP (PKZIP) の Local File Header / Central Directory / End Of Central
 * Directory を手書きで組み立てる。
 *
 * 制約:
 *   - 無圧縮 (compression method = 0)。CSV は十分小さいので許容。
 *   - ZIP64 非対応 (合計 4GB 未満前提)。サロン規模のデータでは十分。
 *   - ファイル名は UTF-8 (general purpose bit 11 を立てる)。
 *
 * Node.js runtime 専用 (Buffer を使う)。
 */

// CRC-32 テーブル (IEEE 802.3 多項式 0xEDB88320)
const CRC_TABLE: number[] = (() => {
  const table = new Array<number>(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntry {
  /** ZIP 内のファイル名 (例: "customers.csv") */
  name: string;
  /** ファイル内容 (文字列は UTF-8 として符号化) */
  content: string | Buffer;
}

/**
 * エントリ配列を 1 つの ZIP (Buffer) にまとめる。
 */
export function createZip(entries: ZipEntry[]): Buffer {
  const fileParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // 固定の日時 (1980-01-01 00:00)。DOS 形式。
  const dosTime = 0;
  const dosDate = 0x0021;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf-8");
    const dataBuf =
      typeof entry.content === "string"
        ? Buffer.from(entry.content, "utf-8")
        : entry.content;
    const crc = crc32(dataBuf);
    const size = dataBuf.length;

    // --- Local File Header ---
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flags: bit 11 = UTF-8
    local.writeUInt16LE(0, 8); // compression method = store
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18); // compressed size
    local.writeUInt32LE(size, 22); // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra field length
    fileParts.push(local, nameBuf, dataBuf);

    // --- Central Directory Header ---
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // signature
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // flags: UTF-8
    central.writeUInt16LE(0, 10); // compression method
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20); // compressed size
    central.writeUInt32LE(size, 24); // uncompressed size
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30); // extra field length
    central.writeUInt16LE(0, 32); // comment length
    central.writeUInt16LE(0, 34); // disk number start
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(0, 38); // external attributes
    central.writeUInt32LE(offset, 42); // local header offset
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const centralSize = centralBuf.length;
  const centralOffset = offset;

  // --- End Of Central Directory ---
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // signature
  end.writeUInt16LE(0, 4); // disk number
  end.writeUInt16LE(0, 6); // disk with central directory
  end.writeUInt16LE(entries.length, 8); // entries this disk
  end.writeUInt16LE(entries.length, 10); // total entries
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(centralOffset, 16);
  end.writeUInt16LE(0, 20); // comment length

  return Buffer.concat([...fileParts, centralBuf, end]);
}
