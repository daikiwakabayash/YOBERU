"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Download, FileSpreadsheet, FileArchive, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * データエクスポート画面のダウンロードボタン群。
 *
 * - SalonOne 取込形式 (.xlsx): 別システム移行用のメイン導線
 * - 全テーブル生データ (.zip / CSV): 参考用のまるごとダンプ
 */
export function DataExportPanel({
  brandLabel,
  shopLabel,
}: {
  brandLabel: string;
  shopLabel: string;
}) {
  const [loading, setLoading] = useState<
    null | "salonone-shop" | "salonone-brand" | "raw"
  >(null);

  async function download(
    kind: "salonone-shop" | "salonone-brand" | "raw",
    url: string,
    fallbackName: string
  ) {
    setLoading(kind);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        let msg = "ダウンロードに失敗しました";
        try {
          const j = await res.json();
          if (j?.error) msg = j.error;
        } catch {
          /* バイナリ応答 */
        }
        throw new Error(msg);
      }
      // Content-Disposition のファイル名を優先
      const cd = res.headers.get("Content-Disposition") ?? "";
      const m = cd.match(/filename="?([^"]+)"?/);
      const name = m?.[1] ?? fallbackName;

      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objUrl;
      link.download = name;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objUrl);
      toast.success("ダウンロードを開始しました");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "ダウンロードに失敗しました"
      );
    } finally {
      setLoading(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm text-blue-900">
        <div className="font-bold">
          現在の店舗: {shopLabel}
          <span className="ml-2 font-normal text-blue-700">
            / ブランド: {brandLabel}
          </span>
        </div>
        <p className="mt-1 leading-relaxed">
          特定の店舗 (例: YOBERU 池袋) だけを移行する場合は、右上の店舗切替で
          その店舗を選んでから「この店舗のみ」でダウンロードしてください。
          他ブランドのデータは含まれません。
        </p>
      </div>

      {/* SalonOne 形式 */}
      <div className="rounded-lg border bg-white p-5">
        <div className="flex items-start gap-3">
          <div className="rounded-md bg-emerald-100 p-2 text-emerald-700">
            <FileSpreadsheet className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-gray-900">
              SalonOne 取込形式 (.xlsx)
            </h2>
            <p className="mt-1 text-sm text-gray-600 leading-relaxed">
              SalonOne データ取込テンプレート (v4) と同じ形式の Excel を
              出力します。店舗・スタッフ・メニュー・顧客・予約・カルテ・
              問診票の各シートを、名前ベース (店舗名 / 顧客キー等) で
              埋めた状態でダウンロードできます。そのまま SalonOne の
              「データ取込」へアップロードできます。
            </p>
            <ul className="mt-2 list-disc pl-5 text-xs text-gray-500 leading-relaxed">
              <li>
                カルテ本文は「カルテ」シートに含まれます (会計完了 or
                施術記録ありの来院)。
              </li>
              <li>
                スタッフのパスワードはハッシュのため書き出せません。取込後に
                再設定してください。
              </li>
            </ul>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                onClick={() =>
                  download(
                    "salonone-shop",
                    "/api/export/salonone?scope=shop",
                    "SalonOne_import_shop.xlsx"
                  )
                }
                disabled={loading !== null}
              >
                {loading === "salonone-shop" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Download />
                )}
                この店舗のみ ({shopLabel})
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  download(
                    "salonone-brand",
                    "/api/export/salonone?scope=brand",
                    "SalonOne_import_brand.xlsx"
                  )
                }
                disabled={loading !== null}
              >
                {loading === "salonone-brand" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Download />
                )}
                ブランド全店舗
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* 生データ */}
      <div className="rounded-lg border bg-white p-5">
        <div className="flex items-start gap-3">
          <div className="rounded-md bg-slate-100 p-2 text-slate-700">
            <FileArchive className="size-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-bold text-gray-900">
              全テーブル生データ (.zip / CSV)
            </h2>
            <p className="mt-1 text-sm text-gray-600 leading-relaxed">
              データベースの全テーブルを 1 テーブル = 1 CSV として ZIP に
              まとめて出力します。SalonOne 形式に含まれない詳細データ (予約
              変更ログ / 顧客プラン / 広告費 / LINE / 勤怠・給与など) まで
              まるごと控えを取りたい場合に使用します。UTF-8 (BOM 付き)。
            </p>
            <p className="mt-2 text-xs text-gray-500">
              ※ パスワードハッシュや API
              トークン等の秘匿情報は伏字にしています。
            </p>
            <div className="mt-4">
              <Button
                variant="outline"
                onClick={() =>
                  download("raw", "/api/export/all", "yoberu-export.zip")
                }
                disabled={loading !== null}
              >
                {loading === "raw" ? (
                  <Loader2 className="animate-spin" />
                ) : (
                  <Download />
                )}
                全データ (CSV/ZIP) をダウンロード
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
