import { PageHeader } from "@/components/layout/PageHeader";
import { DataExportPanel } from "@/feature/data-export/components/DataExportPanel";
import { getActiveBrandId, getActiveShopId } from "@/helper/lib/shop-context";
import { createClient } from "@/helper/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function DataExportPage() {
  const brandId = await getActiveBrandId();
  const shopId = await getActiveShopId();

  let brandName = `ブランドID ${brandId}`;
  let shopName = `店舗ID ${shopId}`;
  try {
    const supabase = await createClient();
    const [{ data: brand }, { data: shop }] = await Promise.all([
      supabase.from("brands").select("name").eq("id", brandId).maybeSingle(),
      supabase.from("shops").select("name").eq("id", shopId).maybeSingle(),
    ]);
    if (brand?.name) brandName = brand.name as string;
    if (shop?.name) shopName = shop.name as string;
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
        <DataExportPanel brandLabel={brandName} shopLabel={shopName} />
      </div>
    </div>
  );
}
