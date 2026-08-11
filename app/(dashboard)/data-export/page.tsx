import { PageHeader } from "@/components/layout/PageHeader";
import { DataExportPanel } from "@/feature/data-export/components/DataExportPanel";
import { getActiveBrandId } from "@/helper/lib/shop-context";
import { createClient } from "@/helper/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function DataExportPage() {
  const brandId = await getActiveBrandId();

  let brandName = `ブランドID ${brandId}`;
  try {
    const supabase = await createClient();
    const { data } = await supabase
      .from("brands")
      .select("name")
      .eq("id", brandId)
      .maybeSingle();
    if (data?.name) brandName = data.name as string;
  } catch {
    /* フォールバックのまま */
  }

  return (
    <div>
      <PageHeader
        title="データエクスポート"
        description="全データを CSV / SalonOne 取込形式で書き出し、別システムへ移行できます"
      />
      <div className="p-4 sm:p-6">
        <DataExportPanel brandLabel={brandName} />
      </div>
    </div>
  );
}
