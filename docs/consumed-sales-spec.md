# 消化売上 仕様書（YOBERU）

> 整骨院・サロン向け予約管理システム YOBERU における「消化売上（deferred
> revenue recognition）」のロジック仕様。エンジニア向けリファレンス。

---

## 1. 定義

**消化売上 = その日に「実サービス提供価値」として認識すべき金額。**

会計上の入金（`appointments.sales`）とは別軸で、「実際にお客さんへ提供した分」を
**提供した日**に計上する。会計でいう前受金の繰延・実現主義にあたる。

- 集計対象は **`appointments.status = 2`（完了）の予約のみ**。
- 回数券・サブスクは「先にまとめて入金 → サービスは来店ごと提供」なので、
  入金日とサービス提供日がズレる。これを平準化するための指標。

| 指標 | 答える問い |
|---|---|
| 売上（`sales`） | その日いくら **入金** があったか（キャッシュ） |
| 消化売上 | その日いくら分の **サービスを実際に提供したか**（実現した役務） |

---

## 2. 按分額の決め方

実装: `helper/utils/consumedAmount.ts::computePerVisitConsumedAmount`（純粋関数）

### 入力

| 引数 | 意味 |
|---|---|
| `planType` | `ticket`(回数券) / `subscription`(サブスク) |
| `priceSnapshot` | 購入時に固定した総額（円） |
| `totalCount` | 総回数（サブスクは1ヶ月の利用回数。無制限は `null`） |
| `nextUsedCount` | **この来店を消化した後の** `used_count`（= 今回が何回目か） |

### ルール

| プラン種別 | 1回あたり按分額 | 備考 |
|---|---|---|
| 回数券・通常回 | `floor(price / total_count)` | 端数切り捨て |
| 回数券・最終回 | `price − floor(price/total_count) × (total_count−1)` | 端数を吸収し **合計 = price** を保証 |
| サブスク(回数指定) | `floor(price / total_count)` を毎回 | 月次 `used_count=0` リセットのため「最終回」概念なし |
| サブスク(無制限) | `0` | `total_count = null`、機械的に割り出せない |
| `price ≤ 0` / `total_count ≤ 0` | `0` | 早期 return（会員メニュー price=0 等） |

- 最終回判定: `nextUsedCount >= total_count`
- 例) 10,000円 3回券 → **3,333 / 3,333 / 3,334**（合計 10,000）

---

## 3. 集計式（予約1件ごと）

実装: `feature/sales/services/getSales.ts` / `feature/sales/services/getDailyReport.ts`
（両者は同一ロジックで数値一致を保証）

```
消化売上(appt) = max(0,
    sales                 // 当日入金
  + consumed_amount       // §2 の按分額（当日分）
  − planPurchasePrice     // この予約で購入したプラン額（前受金 → 除外）
  − deferredOut           // 追加料金「次回消化」分を当日から控除
  + deferredApplied )     // 過去予約から持ち越された追加料金
```

- 全完了予約を合計 → `consumedSales`、`> 0` の件数 → `consumedCount`
- `planPurchasePrice` = `customer_plans.price_snapshot` を
  `purchased_appointment_id` で合算
- `deferredOut` / `deferredApplied` = 追加料金（`additional_charge`）を
  `additional_charge_consume_timing = "next"` の場合に発生日ではなく
  実消化日へ寄せるキャリーオーバー処理
- 全体は `max(0, …)` でクランプ

### なぜこの式か

1. **前受金の二重計上を防ぐ** — プラン購入日は `sales` に総額が立つが、
   `− planPurchasePrice` で打ち消し、`consumed_amount`（当日1回分）だけ残す。
2. **来店ごとに按分** — 2回目以降は `sales = 0`（会員メニュー）でも
   `consumed_amount` が立つので提供日ごとに計上される。
3. **追加料金のキャリーオーバー** — 「次回支払い」を実提供日へ寄せる。

---

## 4. データソース

| 項目 | カラム / テーブル | migration |
|---|---|---|
| 按分消化額 | `appointments.consumed_amount` | 00029 |
| 消化元プラン | `appointments.consumed_plan_id` | 00020 |
| プラン総額 | `customer_plans.price_snapshot` | 00020 |
| 回数管理 | `customer_plans.total_count / used_count` | 00020 |
| 入会フラグ | `appointments.is_member_join` | 00007 |

---

## 5. `consumed_amount` がスタンプされる箇所

| タイミング | 関数 |
|---|---|
| プラン購入時の1回目消化 | `purchaseCustomerPlan(consumeToday=true, appointmentId)` |
| 予約完了時の自動消化 | `completeAppointment → autoConsumePlanForAppointment` |
| 手動消化 | `consumeCustomerPlan(appointmentId, planId)` |

いずれも `computePerVisitConsumedAmount` を呼んで
`appointments.consumed_amount` に書き込む。

---

## 6. 表示箇所

| 画面 | 表示 |
|---|---|
| 予約パネル `AppointmentDetailSheet` | お会計に「プラン消化額 ¥X」バッジ（既存予約のみ） |
| 売上 `/sales` | 「消化売上」KPI カード ＋ スタッフ別ブレイクダウン列 |
| 日次レポート（`getDailyReport.ts`） | 売上ページと同一ロジックで数値一致 |
| マーケティング `/marketing` | 概要 / 月別推移 / 媒体別内訳に「消化売上」列 |

---

## 7. 計算例：10,000円 3回券

| 来店 | sales | consumed_amount | planPurchasePrice | 消化売上 |
|---|---|---|---|---|
| 1回目（購入） | 10,000 | 3,333 | 10,000 | **3,333** |
| 2回目 | 0 | 3,333 | 0 | **3,333** |
| 3回目 | 0 | 3,334 | 0 | **3,334** |
| **合計** | **10,000** | **10,000** | **10,000** | **10,000** |

> 入金は購入日に集中するが、消化売上は来店ごとに平準化される。合計は一致。

---

## 8. 未対応 / 注意点

- サブスク無制限は消化 0 円 → 消化売上に乗らない。
- **キャンセル時の消化取消**（`used_count` / `consumed_amount` の revert）は
  **未実装**（将来拡張）。
- 最終回の端数調整は **回数券のみ**（サブスクは均等割のまま）。

---

## 9. 関連ファイル

| 役割 | パス |
|---|---|
| 按分額の純粋関数 | `helper/utils/consumedAmount.ts` |
| 売上集計（消化売上） | `feature/sales/services/getSales.ts` |
| 日次レポート集計 | `feature/sales/services/getDailyReport.ts` |
| スタンプ処理 | `feature/customer-plan/actions/customerPlanActions.ts` |
