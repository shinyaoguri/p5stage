/**
 * 閲覧数を日次で D1 へ集計する (#201 / ADR 0033 の決定 4)。
 *
 * 閲覧の点は Workers Analytics Engine (AE) にある (`pages/api/sketches/[id]/view.ts` が
 * 書く)。表示は D1 だけを読むので、Cron (`worker.ts`) が 1 日 1 回、終わった日の分を
 * AE の SQL API で作品ごとに数えて `sketch_daily_views` と `sketches.view_count` へ写す。
 *
 * 1 回の起動の流れ。
 *
 * 1. 設定 (アカウント ID と API トークン) を読む。**無ければ何もせずに返す** — ローカルや、
 *    秘密を入れる前の本番で Cron のほかのジョブを巻き込まない。点は AE に溜まり続けるので、
 *    秘密を入れた後の起動がさかのぼって回収する
 * 2. 集計する日を決める (`planViewFold`)。進捗 (`gc_state` — 最後まで集計した日) の翌日から
 *    昨日までと、集計し直す直近の日
 * 3. 古い日から順に、SQL API に聞いて D1 へ書き、進捗を進める
 *
 * **二重に数えない。** 1 日の行は置き換えで書き、合計は行から数え直す (`views-store.ts`)。
 * 途中で切れても、同じ日をもう一度集計すれば同じ結果になる。
 *
 * **失敗した日で止まる。** 後の日へ進むと進捗がその日を飛び越え、集計されないまま残る。
 * 止まった日は次の起動がやり直す。失敗は投げずにログへ残す (D1 の書き込みが投げた
 * ときだけは外へ出るが、呼び出し側の `worker.ts` が受け止めてほかのジョブを続ける)。
 */

import { env } from "cloudflare:workers";

import { readGcState, writeGcState } from "../assets/store";

import {
  buildViewQuery,
  dayRange,
  isAccountId,
  isDayKey,
  MAX_QUERIES_PER_RUN,
  parseViewRows,
  planViewFold,
  QUERY_PAGE_SIZE,
  resolveSqlApiOrigin,
  sqlApiUrl,
  toDailyViews,
  type ViewRow,
  type ViewRows,
} from "./view-fold-plan";
import { foldDailyViews } from "./views-store";

/** 最後まで集計した日 (`gc_state`)。JST の `YYYY-MM-DD`。 */
const FOLDED_DAY_KEY = "sketch_views_folded_day";

/** SQL API の 1 回の問い合わせを待つ上限。返らない API に Cron の持ち時間を渡さない。 */
const QUERY_TIMEOUT_MS = 10_000;

/** ログに残す応答の本文の長さ。 */
const ERROR_BODY_LIMIT = 300;

interface ViewFoldConfig {
  readonly url: string;
  readonly token: string;
}

/**
 * SQL API の設定を読む。足りなければ `null`。
 *
 * - `ANALYTICS_ACCOUNT_ID` — Cloudflare のアカウント ID
 * - `ANALYTICS_API_TOKEN` — Account Analytics の Read を持つ API トークン
 * - `ANALYTICS_TEST_ORIGIN` — **E2E 専用**の宛先の差し替え (ループバックだけ)
 *
 * どれも Worker の secret (`wrangler secret put`) で、`wrangler.jsonc` には書かない
 * (= `wrangler types` の生成物に現れない) ので、型を通さずに読む
 * (`session/context.ts` の `readOAuthConfig` と同じ)。
 */
function readConfig(): ViewFoldConfig | null {
  const values = env as unknown as Record<string, string | undefined>;
  const accountId = values.ANALYTICS_ACCOUNT_ID;
  const token = values.ANALYTICS_API_TOKEN;
  if (!accountId || !token || !isAccountId(accountId)) return null;

  return {
    url: sqlApiUrl(
      resolveSqlApiOrigin(values.ANALYTICS_TEST_ORIGIN),
      accountId
    ),
    token,
  };
}

/** SQL API に 1 回聞く。失敗 (通信・ステータス・読めない応答) はログに残して `null`。 */
async function query(
  config: ViewFoldConfig,
  sql: string
): Promise<ViewRows | null> {
  let response: Response;
  try {
    response = await fetch(config.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}` },
      body: sql,
      signal: AbortSignal.timeout(QUERY_TIMEOUT_MS),
    });
  } catch (error) {
    console.error("view-fold: SQL API に繋がりませんでした", error);
    return null;
  }

  if (!response.ok) {
    // 本文は Cloudflare のエラー (権限・SQL の誤り)。こちらが送ったトークンは入らない。
    const text = await response.text().catch(() => "");
    console.error(
      `view-fold: SQL API が ${response.status} を返しました: ${text.slice(0, ERROR_BODY_LIMIT)}`
    );
    return null;
  }

  const body: unknown = await response.json().catch(() => null);
  const parsed = parseViewRows(body);
  if (parsed === null) {
    console.error("view-fold: SQL API の応答を読めませんでした");
  }
  return parsed;
}

export interface ViewFoldReport {
  /** 設定が無くて走らなかった。 */
  readonly skipped: boolean;
  /** 集計し終えた日。 */
  readonly days: readonly string[];
  /** 書いた行の数 (作品 × 日)。 */
  readonly rows: number;
  /** SQL API を叩いた回数。 */
  readonly queries: number;
  /** 集計できずに止まった日。次の起動がやり直す。 */
  readonly failedDay: string | null;
}

/** 集計を 1 回分走らせる (Cron)。 */
export async function runViewFold(now: number): Promise<ViewFoldReport> {
  const config = readConfig();
  if (config === null) {
    // 黙って飛ばすと「数が増えない」理由が外から分からない。毎回 1 行だけ残す。
    console.log(
      "view-fold skipped: ANALYTICS_ACCOUNT_ID / ANALYTICS_API_TOKEN が未設定です (閲覧数は集計されません)"
    );
    return { skipped: true, days: [], rows: 0, queries: 0, failedDay: null };
  }

  const stored = await readGcState(env.DB, FOLDED_DAY_KEY);
  // 読めない進捗は無いものとして扱う (下で正しい値に書き直される)。
  let folded = stored !== null && isDayKey(stored) ? stored : null;

  const days: string[] = [];
  let rows = 0;
  let queries = 0;
  let failedDay: string | null = null;

  for (const day of planViewFold(folded, now)) {
    const range = dayRange(day);
    if (range === null) continue;

    // 1 日分を、作品 ID の順にページをめくって集める。問い合わせの上限に届いたら、
    // その日は集計せずに止まる (半分だけ集計しない)。
    const collected: ViewRow[] = [];
    let offset = 0;
    let complete = false;
    while (!complete && queries < MAX_QUERIES_PER_RUN) {
      queries += 1;
      const page = await query(
        config,
        buildViewQuery(range, offset, QUERY_PAGE_SIZE)
      );
      if (page === null) break;
      collected.push(...page.rows);
      offset += page.received;
      complete = page.received < QUERY_PAGE_SIZE;
    }
    if (!complete) {
      failedDay = day;
      break;
    }

    rows += await foldDailyViews(env.DB, day, toDailyViews(collected));
    days.push(day);
    // 進捗は進めるだけ。集計し直した日 (進捗より前) では動かさない。
    if (folded === null || day > folded) {
      await writeGcState(env.DB, FOLDED_DAY_KEY, day, now);
      folded = day;
    }
  }

  const report = { skipped: false, days, rows, queries, failedDay };
  console.log(`view-fold ${JSON.stringify(report)}`);
  return report;
}
