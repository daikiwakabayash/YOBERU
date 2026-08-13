import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Sheet, CellValue } from "@/helper/utils/xlsx";
import type { Question } from "@/feature/questionnaire/types";
import { toLocalDateString, toLocalDateTimeString } from "@/helper/utils/time";

/**
 * SalonOne データ取込テンプレート (v4) 形式でブランド全データを組み立てる。
 *
 * 別システム (SalonOne) へ移行できるよう、YOBERU の内部 ID ではなく
 * **名前ベース** (店舗名 / 顧客キー / スタッフ名 / メニュー名) でシートを
 * 構成する。返り値の `sheets` をそのまま `createXlsx` に渡すと取込用
 * .xlsx になる。
 *
 * テンプレートの見出し行・シート順・_meta は原本と完全一致させている
 * (取込時のバージョン/スキーマ検証を通すため)。
 */

// テンプレート原本の _meta より (取込側の検証に使われる)
const TEMPLATE_VERSION = "4";
const SCHEMA_HASH = "56bc2a6377d5dc85";

// 見出し行 (原本と 1 文字も違えてはいけない)
const HEADERS = {
  shop: [
    "店舗名 *",
    "郵便番号",
    "住所",
    "電話番号",
    "メールアドレス",
    "店舗ログインID(新規店舗のみ)",
    "店舗パスワード(新規店舗のみ・8文字以上)",
  ],
  staff: [
    "店舗名 *",
    "氏名 *",
    "ログインID *",
    "パスワード(8文字以上) *",
    "権限 *",
    "電話番号",
  ],
  menuCategory: ["店舗名 *", "カテゴリ名 *", "並び順"],
  menu: [
    "店舗名 *",
    "カテゴリ名",
    "メニュー名 *",
    "価格(税込) *",
    "所要時間(分)",
    "税率",
  ],
  facility: ["店舗名 *", "設備名 *", "同時予約可能数"],
  customer: [
    "顧客キー(取込内の識別用) *",
    "店舗名 *",
    "姓 *",
    "名",
    "姓カナ",
    "名カナ",
    "電話番号",
    "性別",
    "生年月日(例:1990-01-31)",
    "郵便番号",
    "住所",
    "メールアドレス",
  ],
  appointment: [
    "店舗名 *",
    "顧客キー",
    "担当スタッフ",
    "メニュー",
    "開始日時(例:2026-08-01 14:00) *",
    "終了日時(例:2026-08-01 15:00) *",
    "金額(税込)",
    "メモ",
  ],
  karte: [
    "顧客キー *",
    "店舗名 *",
    "来院日(例:2026-08-01) *",
    "担当スタッフ",
    "来院種別",
    "プラン/コース名",
    "支払金額",
    "カルテ本文(施術内容など)",
  ],
  qQuestion: [
    "問診票タイトル *",
    "店舗名(空欄=ブランド共通)",
    "設問 *",
    "回答形式 *",
    "選択肢(radio/checkbox/select・カンマ区切り)",
    "必須",
    "並び順",
  ],
  qResponseFixed: [
    "顧客キー",
    "電話番号(顧客キー無い場合の照合用)",
    "問診票タイトル *",
    "回答日時(例:2026-08-01 10:00)",
  ],
} as const;

const PAGE = 1000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

/** 全件ページング取得。テーブル未作成時は空配列を返す。 */
async function fetchAll(
  supabase: SupabaseClient,
  table: string,
  columns: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  apply: (q: any) => any
): Promise<Row[]> {
  const all: Row[] = [];
  let from = 0;
  for (;;) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let q: any = supabase.from(table).select(columns);
    q = apply(q).range(from, from + PAGE - 1);
    const { data, error } = await q;
    if (error || !data) break;
    all.push(...(data as Row[]));
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return all;
}

/** 性別コード → 表示文字列 */
function genderLabel(g: unknown): string {
  if (g === 1 || g === "1") return "男性";
  if (g === 2 || g === "2") return "女性";
  return "";
}

/** YOBERU の質問タイプ → SalonOne 回答形式 */
function answerFormat(type: string): string {
  switch (type) {
    case "radio":
      return "radio";
    case "checkbox":
      return "checkbox";
    case "textarea":
      return "textarea";
    case "date":
      return "date";
    case "number":
      return "number";
    default:
      return "text";
  }
}

export interface SalonOneExport {
  sheets: Sheet[];
  counts: Record<string, number>;
  /** スコープ対象の店舗名 (店舗単位エクスポート時のみ) */
  shopName: string | null;
}

export interface BuildSalonOneOptions {
  /**
   * 指定すると、その店舗 1 店だけにスコープを絞る (例: YOBERU 池袋)。
   * null / 未指定ならブランド配下の全店舗。
   */
  shopId?: number | null;
}

export async function buildSalonOneExport(
  supabase: SupabaseClient,
  brandId: number,
  generatedAtIso: string,
  options: BuildSalonOneOptions = {}
): Promise<SalonOneExport> {
  const shopId = options.shopId ?? null;
  const scopeShop = shopId != null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Q = any;
  // shops テーブル (PK=id) のスコープ
  const scopeShops = (q: Q) =>
    scopeShop ? q.eq("brand_id", brandId).eq("id", shopId) : q.eq("brand_id", brandId);
  // 店舗限定テーブル (shop_id NOT NULL) のスコープ
  const scopeByShop = (q: Q) =>
    scopeShop
      ? q.eq("brand_id", brandId).eq("shop_id", shopId)
      : q.eq("brand_id", brandId);
  // ハイブリッドテーブル (shop_id 任意, NULL=ブランド共通) のスコープ:
  // 対象店舗 + ブランド共通の両方を含める
  const scopeHybrid = (q: Q) =>
    scopeShop
      ? q.eq("brand_id", brandId).or(`shop_id.eq.${shopId},shop_id.is.null`)
      : q.eq("brand_id", brandId);
  const byBrand = (q: Q) => q.eq("brand_id", brandId);

  // ---- マスタ取得 ----
  const shops = await fetchAll(
    supabase,
    "shops",
    "id, name, zip_code, address, phone_number, email1, sort_number",
    scopeShops
  );
  const staffs = await fetchAll(
    supabase,
    "staffs",
    "id, shop_id, name, phone_number, user_id",
    scopeByShop
  );
  const users = await fetchAll(supabase, "users", "id, email", byBrand);
  const categories = await fetchAll(
    supabase,
    "menu_categories",
    "id, shop_id, name, sort_number",
    scopeHybrid
  );
  const menus = await fetchAll(
    supabase,
    "menus",
    "id, shop_id, category_id, menu_manage_id, name, price, duration, sort_number",
    scopeHybrid
  );
  const facilities = await fetchAll(
    supabase,
    "facilities",
    "id, shop_id, name, max_book_count, allocate_order",
    scopeByShop
  );
  const customers = await fetchAll(
    supabase,
    "customers",
    "id, code, shop_id, last_name, first_name, last_name_kana, first_name_kana, phone_number_1, gender, birth_date, zip_code, address, email",
    scopeByShop
  );
  const appointments = await fetchAll(
    supabase,
    "appointments",
    "id, shop_id, customer_id, staff_id, menu_manage_id, start_at, end_at, sales, memo, customer_record, status",
    scopeByShop
  );
  const questionnaires = await fetchAll(
    supabase,
    "questionnaires",
    "id, shop_id, title, questions",
    scopeHybrid
  );
  const questionnaireIds = questionnaires.map((q) => q.id);
  const responses =
    questionnaireIds.length > 0
      ? await fetchAll(
          supabase,
          "questionnaire_responses",
          "id, questionnaire_id, customer_id, answers, created_at",
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (q: any) => q.in("questionnaire_id", questionnaireIds)
        )
      : [];

  // ---- lookup マップ ----
  const shopName = new Map<number, string>();
  for (const s of shops) shopName.set(s.id, s.name ?? "");
  // 店舗単位エクスポート時の対象店舗名。ブランド共通 (shop_id=null) の
  // メニュー/カテゴリを、その店舗に取り込めるよう店舗名で補完するのに使う。
  const targetShopName: string =
    scopeShop && shopId != null ? shopName.get(shopId) ?? "" : "";
  const staffName = new Map<number, string>();
  for (const s of staffs) staffName.set(s.id, s.name ?? "");
  const userEmail = new Map<number, string>();
  for (const u of users) userEmail.set(u.id, u.email ?? "");
  const categoryName = new Map<number, string>();
  for (const c of categories) categoryName.set(c.id, c.name ?? "");
  const menuName = new Map<string, string>();
  for (const m of menus)
    if (!menuName.has(m.menu_manage_id))
      menuName.set(m.menu_manage_id, m.name ?? "");
  const custKey = new Map<number, string>();
  const custPhone = new Map<number, string>();
  for (const c of customers) {
    custKey.set(c.id, c.code || `C${c.id}`);
    custPhone.set(c.id, c.phone_number_1 ?? "");
  }
  const qTitle = new Map<number, string>();
  const qQuestions = new Map<number, Question[]>();
  for (const q of questionnaires) {
    qTitle.set(q.id, q.title ?? "");
    qQuestions.set(q.id, (q.questions as Question[]) ?? []);
  }

  // ============================================================
  // シート組み立て
  // ============================================================

  // 1. 店舗
  const shopRows: CellValue[][] = [HEADERS.shop.slice()];
  for (const s of [...shops].sort(
    (a, b) => (a.sort_number ?? 0) - (b.sort_number ?? 0)
  )) {
    shopRows.push([
      s.name ?? "",
      s.zip_code ?? "",
      s.address ?? "",
      s.phone_number ?? "",
      s.email1 ?? "",
      "", // 店舗ログインID (新規のみ・エクスポート対象外)
      "", // 店舗パスワード (エクスポート不可)
    ]);
  }

  // 2. スタッフ
  const staffRows: CellValue[][] = [HEADERS.staff.slice()];
  for (const s of staffs) {
    staffRows.push([
      shopName.get(s.shop_id) ?? "",
      s.name ?? "",
      s.user_id ? userEmail.get(s.user_id) ?? "" : "", // ログインID = メール
      "", // パスワード (ハッシュのためエクスポート不可 → 取込時に再設定)
      "スタッフ", // 権限 (既定)
      s.phone_number ?? "",
    ]);
  }

  // 3. メニューカテゴリ
  const catRows: CellValue[][] = [HEADERS.menuCategory.slice()];
  for (const c of categories) {
    catRows.push([
      // null = ブランド共通。店舗単位出力時は対象店舗名で補完 (必須列のため)
      c.shop_id ? shopName.get(c.shop_id) ?? "" : targetShopName,
      c.name ?? "",
      c.sort_number ?? "",
    ]);
  }

  // 4. メニュー
  const menuRows: CellValue[][] = [HEADERS.menu.slice()];
  for (const m of menus) {
    menuRows.push([
      m.shop_id ? shopName.get(m.shop_id) ?? "" : targetShopName,
      m.category_id ? categoryName.get(m.category_id) ?? "" : "",
      m.name ?? "",
      typeof m.price === "number" ? m.price : m.price ?? "",
      typeof m.duration === "number" ? m.duration : m.duration ?? "",
      "", // 税率 (YOBERU 未管理)
    ]);
  }

  // 5. 設備
  const facRows: CellValue[][] = [HEADERS.facility.slice()];
  for (const f of facilities) {
    facRows.push([
      shopName.get(f.shop_id) ?? "",
      f.name ?? "",
      f.max_book_count ?? "",
    ]);
  }

  // 6. 顧客
  const custRows: CellValue[][] = [HEADERS.customer.slice()];
  for (const c of customers) {
    custRows.push([
      c.code || `C${c.id}`,
      shopName.get(c.shop_id) ?? "",
      c.last_name ?? "",
      c.first_name ?? "",
      c.last_name_kana ?? "",
      c.first_name_kana ?? "",
      c.phone_number_1 ?? "",
      genderLabel(c.gender),
      c.birth_date ?? "",
      c.zip_code ?? "",
      c.address ?? "",
      c.email ?? "",
    ]);
  }

  // 7. 予約
  const apptRows: CellValue[][] = [HEADERS.appointment.slice()];
  for (const a of appointments) {
    apptRows.push([
      shopName.get(a.shop_id) ?? "",
      a.customer_id ? custKey.get(a.customer_id) ?? "" : "",
      a.staff_id ? staffName.get(a.staff_id) ?? "" : "",
      menuName.get(a.menu_manage_id) ?? "",
      a.start_at ? toLocalDateTimeString(new Date(a.start_at)) : "",
      a.end_at ? toLocalDateTimeString(new Date(a.end_at)) : "",
      typeof a.sales === "number" ? a.sales : a.sales ?? "",
      a.memo ?? "",
    ]);
  }

  // 8. カルテ (カルテ本文あり or 会計完了 status=2)
  const karteRows: CellValue[][] = [HEADERS.karte.slice()];
  for (const a of appointments) {
    const hasNote =
      typeof a.customer_record === "string" &&
      a.customer_record.trim().length > 0;
    if (!hasNote && a.status !== 2) continue;
    karteRows.push([
      a.customer_id ? custKey.get(a.customer_id) ?? "" : "",
      shopName.get(a.shop_id) ?? "",
      a.start_at ? toLocalDateString(new Date(a.start_at)) : "",
      a.staff_id ? staffName.get(a.staff_id) ?? "" : "",
      "", // 来院種別 (YOBERU 未管理)
      menuName.get(a.menu_manage_id) ?? "",
      typeof a.sales === "number" ? a.sales : a.sales ?? "",
      a.customer_record ?? "",
    ]);
  }

  // 9. 問診票設問
  const qqRows: CellValue[][] = [HEADERS.qQuestion.slice()];
  for (const q of questionnaires) {
    const questions = qQuestions.get(q.id) ?? [];
    questions.forEach((question, idx) => {
      qqRows.push([
        q.title ?? "",
        q.shop_id ? shopName.get(q.shop_id) ?? "" : "",
        question.label ?? "",
        answerFormat(question.type),
        (question.options ?? []).join(","),
        question.required ? "○" : "",
        idx + 1,
      ]);
    });
  }

  // 10. 問診票回答 (設問ラベルを動的列に)
  //     全問診票の設問ラベルを重複排除して列にする。回答は question.id で引く。
  const labelOrder: string[] = [];
  const labelSeen = new Set<string>();
  for (const q of questionnaires) {
    for (const question of qQuestions.get(q.id) ?? []) {
      const label = question.label ?? "";
      if (label && !labelSeen.has(label)) {
        labelSeen.add(label);
        labelOrder.push(label);
      }
    }
  }
  const qrHeader: CellValue[] = [...HEADERS.qResponseFixed, ...labelOrder];
  const qrRows: CellValue[][] = [qrHeader];
  // 店舗単位出力時: ブランド共通問診票の回答には他店舗顧客の回答も
  // 混ざり得るため、対象店舗の顧客に紐づく回答だけに絞る。
  const scopedCustIds = new Set<number>(customers.map((c) => c.id));
  let qrCount = 0;
  for (const r of responses) {
    if (scopeShop) {
      if (r.customer_id == null || !scopedCustIds.has(r.customer_id)) continue;
    }
    qrCount++;
    const questions = qQuestions.get(r.questionnaire_id) ?? [];
    const answers = (r.answers as Record<string, string | string[]>) ?? {};
    // label -> value (この回答の問診票の設問だけ埋める)
    const labelValue = new Map<string, string>();
    for (const question of questions) {
      const raw = answers[question.id];
      if (raw == null) continue;
      labelValue.set(
        question.label ?? "",
        Array.isArray(raw) ? raw.join(",") : String(raw)
      );
    }
    const row: CellValue[] = [
      r.customer_id ? custKey.get(r.customer_id) ?? "" : "",
      r.customer_id ? custPhone.get(r.customer_id) ?? "" : "",
      qTitle.get(r.questionnaire_id) ?? "",
      r.created_at ? toLocalDateTimeString(new Date(r.created_at)) : "",
    ];
    for (const label of labelOrder) row.push(labelValue.get(label) ?? "");
    qrRows.push(row);
  }

  // 0. はじめにお読みください (原本再現)
  const introRows: CellValue[][] = [
    ["SalonOne データ取込テンプレート"],
    ["テンプレートバージョン: v4"],
    ["■ 使い方"],
    ["1. 下部のシートタブ（店舗・スタッフ・メニュー等）に、1行=1件でデータを入力してください。"],
    ["2. 見出し行（1行目）は変更しないでください。列を追加・削除・並べ替えないでください。"],
    ["3. 「*」付きの列は必須です。プルダウンのある列は候補から選んでください。"],
    ["4. 参照列（例: メニューの「カテゴリ名」）は、対応するシートに存在する名前を入力してください。"],
    ["5. 入力後、システムの「データ取込」画面からこのファイルをアップロードしてください。"],
    ["■ 注意"],
    ["・「_meta」シートはシステムが使用します。編集しないでください。"],
    ["・システム更新でテンプレートが新しくなることがあります。取込時に古い版は自動で弾かれます。"],
    ["　その場合は最新テンプレートをダウンロードし直してください。"],
  ];

  // 11. _meta (原本再現。generated_at のみ更新)
  const metaRows: CellValue[][] = [
    ["template_version", TEMPLATE_VERSION],
    ["schema_hash", SCHEMA_HASH],
    ["generated_at", generatedAtIso],
    ["note", "このシートはシステム用です。編集しないでください。"],
  ];

  const sheets: Sheet[] = [
    { name: "はじめにお読みください", rows: introRows },
    { name: "店舗", rows: shopRows },
    { name: "スタッフ", rows: staffRows },
    { name: "メニューカテゴリ", rows: catRows },
    { name: "メニュー", rows: menuRows },
    { name: "設備", rows: facRows },
    { name: "顧客", rows: custRows },
    { name: "予約", rows: apptRows },
    { name: "カルテ", rows: karteRows },
    { name: "問診票設問", rows: qqRows },
    { name: "問診票回答", rows: qrRows },
    { name: "_meta", rows: metaRows },
  ];

  const counts: Record<string, number> = {
    店舗: shops.length,
    スタッフ: staffs.length,
    メニューカテゴリ: categories.length,
    メニュー: menus.length,
    設備: facilities.length,
    顧客: customers.length,
    予約: appointments.length,
    カルテ: karteRows.length - 1,
    問診票設問: qqRows.length - 1,
    問診票回答: qrCount,
  };

  return { sheets, counts, shopName: scopeShop ? targetShopName : null };
}
