import { NextResponse } from "next/server";
import { createClient } from "@/helper/lib/supabase/server";
import { getActiveBrandId } from "@/helper/lib/shop-context";
import { toCsv } from "@/helper/utils/csv";
import { createZip, type ZipEntry } from "@/helper/utils/zip";
import { toLocalDateString } from "@/helper/utils/time";

/**
 * 全データ CSV エクスポート。
 *
 * 現在アクティブなブランド配下の全テーブルを 1 テーブル = 1 CSV として
 * 書き出し、1 つの .zip にまとめてダウンロードさせる。別システムへの
 * 移行 (顧客・カルテ・予約・会計・問診票など) を想定した「まるごと
 * エクスポート」。
 *
 * セキュリティ:
 *   - **ブランド単位で厳密にスコープ**する。limited ユーザーは
 *     getActiveBrandId() が自分の brand_id を強制するため、他ブランドの
 *     データは出力されない。
 *   - パスワードハッシュ / API トークン等の秘匿カラムは伏せる (REDACT_COLUMNS)。
 *
 * カルテ (施術記録) は `appointments.customer_record` に入っているため、
 * appointments テーブルの CSV に含まれる。
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Supabase の 1 リクエスト最大行数。これを超える場合は range でページング。
const PAGE_SIZE = 1000;

type ScopeFilter = (query: PostgrestFilter) => PostgrestFilter;

// Supabase filter builder の最小型 (eq / in / order / range / is を使う)
interface PostgrestFilter {
  eq: (col: string, val: unknown) => PostgrestFilter;
  in: (col: string, vals: readonly unknown[]) => PostgrestFilter;
  order: (col: string, opts?: { ascending?: boolean }) => PostgrestFilter;
  range: (from: number, to: number) => PostgrestFilter;
}

interface TableSpec {
  /** テーブル名 (= 出力 CSV 名の元) */
  table: string;
  /** ブランドスコープの絞り込み */
  scope: ScopeFilter;
  /** ORDER BY するカラム (デフォルト "id") */
  orderBy?: string;
  /** CSV から値を伏せるカラム (パスワード / トークン等) */
  redact?: string[];
  /** 日本語の説明 (manifest 用) */
  label: string;
}

// 値を伏せる際に入れる文字列
const REDACTED = "***";

export async function GET() {
  const supabase = await createClient();

  // --- 認証チェック (ダッシュボードは middleware で保護済みだが二重に) ---
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "認証が必要です" }, { status: 401 });
  }

  const brandId = await getActiveBrandId();

  // ------------------------------------------------------------------
  // 1) 子テーブルのスコープに使う親 ID 群を先に集める
  // ------------------------------------------------------------------
  const collectIds = async (
    table: string,
    col: string,
    apply: ScopeFilter
  ): Promise<unknown[]> => {
    const out: unknown[] = [];
    let from = 0;
    for (;;) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q: any = supabase.from(table).select(col);
      q = apply(q);
      q = q.order(col, { ascending: true }).range(from, from + PAGE_SIZE - 1);
      const { data, error } = await q;
      if (error || !data || data.length === 0) break;
      for (const row of data) {
        const v = (row as Record<string, unknown>)[col];
        if (v != null) out.push(v);
      }
      if (data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }
    return out;
  };

  const byBrand: ScopeFilter = (q) => q.eq("brand_id", brandId);

  const shopIds = await collectIds("shops", "id", byBrand);
  const staffIds = await collectIds("staffs", "id", byBrand);
  const apptIds = await collectIds("appointments", "id", byBrand);
  const questionnaireIds = await collectIds("questionnaires", "id", byBrand);
  const bookingLinkIds = await collectIds("booking_links", "id", byBrand);
  const menuManageIds = await collectIds("menus", "menu_manage_id", byBrand);
  const metaAccountIds = await collectIds("meta_ad_accounts", "id", byBrand);
  const aiRunIds = await collectIds("ai_analysis_runs", "id", byBrand);

  const inShop: ScopeFilter = (q) => q.in("shop_id", shopIds);
  const inStaff: ScopeFilter = (q) => q.in("staff_id", staffIds);
  const inAppt: ScopeFilter = (q) => q.in("appointment_id", apptIds);

  // ------------------------------------------------------------------
  // 2) テーブルごとのスコープ定義
  // ------------------------------------------------------------------
  const TABLES: TableSpec[] = [
    // --- ブランド / 店舗 / 権限 ---
    { table: "brands", label: "ブランド", scope: (q) => q.eq("id", brandId) },
    { table: "shops", label: "店舗", scope: byBrand },
    { table: "areas", label: "エリア", scope: byBrand },
    {
      table: "users",
      label: "ユーザー (ログインアカウント)",
      scope: byBrand,
      redact: ["password", "remember_token"],
    },
    { table: "staffs", label: "スタッフ", scope: byBrand },

    // --- 顧客 / カルテ / 予約 ---
    { table: "customers", label: "顧客", scope: byBrand },
    { table: "customer_tags", label: "顧客タグ", scope: byBrand },
    {
      table: "customer_attachments",
      label: "顧客添付ファイル",
      scope: byBrand,
    },
    {
      table: "customer_plans",
      label: "顧客プラン (回数券/サブスク)",
      scope: byBrand,
    },
    {
      table: "appointments",
      label: "予約 + カルテ (customer_record)",
      scope: byBrand,
    },
    { table: "appointment_logs", label: "予約変更ログ", scope: inAppt },
    { table: "recurring_rules", label: "定期予約設定", scope: byBrand },

    // --- 問診票 ---
    { table: "questionnaires", label: "問診票", scope: byBrand },
    {
      table: "questionnaire_responses",
      label: "問診票回答",
      scope: (q) => q.in("questionnaire_id", questionnaireIds),
    },

    // --- メニュー / 設備 / 支払 ---
    { table: "menu_categories", label: "メニューカテゴリ", scope: byBrand },
    { table: "menus", label: "メニュー", scope: byBrand },
    { table: "facilities", label: "設備", scope: byBrand },
    {
      table: "menu_facilities",
      label: "メニュー設備 (中間)",
      scope: (q) => q.in("menu_manage_id", menuManageIds),
    },
    {
      table: "staff_menus",
      label: "スタッフ対応メニュー (中間)",
      scope: inStaff,
    },
    { table: "payment_methods", label: "支払方法", scope: byBrand },
    { table: "visit_sources", label: "来店経路", scope: byBrand },

    // --- 予約リンク / リマインド ---
    {
      table: "booking_links",
      label: "強制リンク",
      scope: byBrand,
    },
    { table: "reminder_logs", label: "リマインド送信ログ", scope: inAppt },
    {
      table: "remind_schedules",
      label: "リマインドスケジュール",
      scope: (q) => q.in("forced_link_id", bookingLinkIds),
    },
    { table: "reengagement_templates", label: "再来店促進テンプレ", scope: byBrand },
    { table: "reengagement_logs", label: "再来店促進ログ", scope: byBrand },
    { table: "tag_templates", label: "タグテンプレート", scope: byBrand },

    // --- 営業時間 / シフト ---
    { table: "business_hours", label: "営業時間区分", scope: byBrand },
    { table: "shop_hours", label: "営業時間", scope: byBrand },
    { table: "work_patterns", label: "出勤パターン", scope: byBrand },
    { table: "staff_shifts", label: "スタッフシフト", scope: byBrand },
    { table: "slot_block_types", label: "予約ブロック種別", scope: byBrand },
    { table: "staff_actions", label: "スタッフ行動マスタ", scope: byBrand },

    // --- 勤怠 / 給与 ---
    { table: "time_records", label: "勤怠記録", scope: inShop },
    { table: "paid_leaves", label: "有給休暇", scope: inStaff },
    { table: "paid_leave_grants", label: "有給付与", scope: inStaff },
    { table: "allowance_defaults", label: "手当デフォルト", scope: inStaff },
    { table: "allowance_usage", label: "手当実績", scope: inStaff },
    { table: "deduction_defaults", label: "控除デフォルト", scope: inStaff },
    { table: "deduction_usage", label: "控除実績", scope: inStaff },
    { table: "compensation_tiers", label: "報酬階層", scope: byBrand },
    { table: "staff_review_counts", label: "スタッフ口コミ数", scope: byBrand },

    // --- 同意書 ---
    { table: "agreement_templates", label: "同意書テンプレート", scope: byBrand },
    { table: "agreements", label: "同意書", scope: byBrand },

    // --- 広告 / マーケ ---
    { table: "ad_spend", label: "広告費", scope: byBrand },
    {
      table: "meta_ad_accounts",
      label: "Meta 広告アカウント",
      scope: byBrand,
      redact: ["access_token_encrypted"],
    },
    {
      table: "meta_campaigns",
      label: "Meta キャンペーン",
      scope: (q) => q.in("ad_account_id", metaAccountIds),
    },
    {
      table: "meta_ad_insights_daily",
      label: "Meta 広告日次実績",
      scope: (q) => q.in("ad_account_id", metaAccountIds),
    },
    {
      table: "meta_sync_runs",
      label: "Meta 同期ログ",
      scope: (q) => q.in("ad_account_id", metaAccountIds),
    },
    { table: "ai_analysis_runs", label: "AI 分析実行", scope: byBrand },
    {
      table: "ai_analysis_actions",
      label: "AI 分析アクション",
      scope: (q) => q.in("run_id", aiRunIds),
    },

    // --- LINE ---
    { table: "line_messages", label: "LINE メッセージ", scope: inShop },
    { table: "pending_line_links", label: "LINE 紐付けキュー", scope: inShop },

    // --- その他マスタ ---
    {
      table: "hot_paper_login",
      label: "ホットペッパーログイン",
      scope: byBrand,
      redact: ["password"],
    },
  ];

  // ------------------------------------------------------------------
  // 3) 各テーブルを全件取得して CSV 化
  // ------------------------------------------------------------------
  const entries: ZipEntry[] = [];
  const manifest: {
    table: string;
    label: string;
    rows: number;
    status: string;
  }[] = [];

  const fetchAll = async (
    spec: TableSpec
  ): Promise<Record<string, unknown>[] | { missing: true }> => {
    const orderBy = spec.orderBy ?? "id";
    const all: Record<string, unknown>[] = [];
    let from = 0;
    for (;;) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let q: any = supabase.from(spec.table).select("*");
      q = spec.scope(q);
      q = q.order(orderBy, { ascending: true }).range(from, from + PAGE_SIZE - 1);
      const { data, error } = await q;
      if (error) {
        const msg = error.message ?? "";
        // テーブル / カラム未作成 (未適用マイグレーション) はスキップ扱い
        if (
          msg.includes("does not exist") ||
          msg.includes("schema cache") ||
          msg.includes("Could not find")
        ) {
          return { missing: true };
        }
        // order カラムが無い等 → order 無しで 1 回だけ再試行
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let q2: any = supabase.from(spec.table).select("*");
        q2 = spec.scope(q2).range(from, from + PAGE_SIZE - 1);
        const retry = await q2;
        if (retry.error) return { missing: true };
        const rows2 = (retry.data ?? []) as Record<string, unknown>[];
        all.push(...rows2);
        if (rows2.length < PAGE_SIZE) break;
        from += PAGE_SIZE;
        continue;
      }
      const rows = (data ?? []) as Record<string, unknown>[];
      all.push(...rows);
      if (rows.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }
    return all;
  };

  for (const spec of TABLES) {
    const result = await fetchAll(spec);
    if ("missing" in result) {
      manifest.push({
        table: spec.table,
        label: spec.label,
        rows: 0,
        status: "未作成(スキップ)",
      });
      continue;
    }

    // 秘匿カラムを伏せる
    if (spec.redact && spec.redact.length > 0) {
      for (const row of result) {
        for (const col of spec.redact) {
          if (col in row && row[col] != null && row[col] !== "") {
            row[col] = REDACTED;
          }
        }
      }
    }

    manifest.push({
      table: spec.table,
      label: spec.label,
      rows: result.length,
      status: result.length === 0 ? "空" : "OK",
    });

    if (result.length > 0) {
      entries.push({
        table: spec.table,
        content: toCsv(result),
        name: `${spec.table}.csv`,
      } as ZipEntry);
    }
  }

  // ------------------------------------------------------------------
  // 4) manifest (目次) と README を同梱
  // ------------------------------------------------------------------
  const exportedAt = new Date().toISOString();
  const manifestRows = manifest.map((m) => ({
    テーブル: m.table,
    説明: m.label,
    行数: m.rows,
    状態: m.status,
  }));
  entries.unshift({
    name: "_manifest.csv",
    content: toCsv(manifestRows, ["テーブル", "説明", "行数", "状態"]),
  });

  const totalRows = manifest.reduce((s, m) => s + m.rows, 0);
  const readme = [
    "YOBERU 全データエクスポート",
    "==============================",
    "",
    `ブランドID: ${brandId}`,
    `出力日時: ${exportedAt}`,
    `テーブル数: ${manifest.length}`,
    `合計行数: ${totalRows}`,
    "",
    "各 CSV は UTF-8 (BOM 付き) / RFC 4180 形式です。",
    "1 ファイル = 1 テーブル。目次は _manifest.csv を参照してください。",
    "",
    "■ カルテ (施術記録) について",
    "  カルテ本文は appointments.csv の customer_record 列に入っています。",
    "  最終編集者/日時は customer_record_updated_by / customer_record_updated_at 列です。",
    "",
    "■ 伏字カラムについて",
    "  パスワードハッシュ・API トークン等の秘匿情報は *** に置換しています",
    "  (users.password / hot_paper_login.password / meta_ad_accounts.access_token_encrypted 等)。",
    "",
    "■ JSONB カラムについて",
    "  answers / diff / summary 等の JSON カラムは JSON 文字列としてセルに格納されています。",
  ].join("\r\n");
  entries.push({ name: "README.txt", content: "﻿" + readme });

  // ------------------------------------------------------------------
  // 5) ZIP 化して返す
  // ------------------------------------------------------------------
  const zip = createZip(entries);
  const filename = `yoberu-export-brand${brandId}-${toLocalDateString(
    new Date()
  )}.zip`;

  return new NextResponse(new Uint8Array(zip), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
