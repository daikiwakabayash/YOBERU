import { NextResponse } from "next/server";
import { createClient } from "@/helper/lib/supabase/server";
import { getActiveBrandId } from "@/helper/lib/shop-context";
import { buildSalonOneExport } from "@/feature/data-export/services/buildSalonOneExport";
import { createXlsx } from "@/helper/utils/xlsx";
import { toLocalDateString } from "@/helper/utils/time";

/**
 * SalonOne データ取込テンプレート (v4) 形式で、現在アクティブなブランドの
 * 全データを .xlsx として書き出す。別システムへの移行を想定した
 * 「取込テンプレートそのまま」エクスポート。
 *
 * ブランド単位スコープ (getActiveBrandId は limited ユーザーを自ブランドに
 * 固定するため他ブランドは漏れない)。
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "認証が必要です" }, { status: 401 });
  }

  const brandId = await getActiveBrandId();
  const generatedAtIso = new Date().toISOString();

  const { sheets } = await buildSalonOneExport(
    supabase,
    brandId,
    generatedAtIso
  );

  const xlsx = createXlsx(sheets);
  const filename = `SalonOne_import_brand${brandId}_${toLocalDateString(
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
