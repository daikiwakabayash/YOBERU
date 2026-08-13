import { NextResponse } from "next/server";
import { createClient } from "@/helper/lib/supabase/server";
import { getActiveBrandId, getActiveShopId } from "@/helper/lib/shop-context";
import { buildSalonOneExport } from "@/feature/data-export/services/buildSalonOneExport";
import { createXlsx } from "@/helper/utils/xlsx";
import { toLocalDateString } from "@/helper/utils/time";

/**
 * SalonOne データ取込テンプレート (v4) 形式で全データを .xlsx として書き出す。
 *
 * スコープ (クエリ `scope`):
 *   - "shop" (既定): 現在アクティブな店舗 1 店のみ (例: YOBERU 池袋)。
 *     店舗切替 (右上 ShopSelector) で対象店舗を選んでからダウンロードする。
 *   - "brand": ブランド配下の全店舗。
 *
 * いずれもブランド単位で認可スコープされる (getActiveBrandId は limited
 * ユーザーを自ブランドに固定するため他ブランドは漏れない)。
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "認証が必要です" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const scope = searchParams.get("scope") === "brand" ? "brand" : "shop";

  const brandId = await getActiveBrandId();
  const shopId = scope === "shop" ? await getActiveShopId() : null;
  const generatedAtIso = new Date().toISOString();

  const { sheets } = await buildSalonOneExport(
    supabase,
    brandId,
    generatedAtIso,
    { shopId }
  );

  const xlsx = createXlsx(sheets);

  // ファイル名は ASCII のみ (Content-Disposition ヘッダは非 ASCII 不可)。
  // 店舗名は日本語を含むので id で表す。
  const scopePart =
    scope === "shop" && shopId != null ? `shop${shopId}` : `brand${brandId}`;
  const filename = `SalonOne_import_${scopePart}_${toLocalDateString(
    new Date()
  )}.xlsx`;

  return new NextResponse(new Uint8Array(xlsx), {
    status: 200,
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
