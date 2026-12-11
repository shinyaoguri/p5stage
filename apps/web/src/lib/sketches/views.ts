/**
 * 閲覧を数えるかどうかの線引き (#201 / ADR 0033 の決定 3)。
 *
 * 数えるのは「**作品ページで、作品が数秒動いた**」こと。サーバの配信では数えない
 * (作品ページは共有キャッシュに載るので、描くときに数える作りは数え漏れる)。作品
 * ページが beacon を送り、受けた Worker が Analytics Engine に 1 点書く。
 *
 * D1 にも DOM にも触らない純ロジックだけを置く。サーバ (`pages/api/sketches/[id]/view.ts`) と
 * クライアント (`scripts/sketch/view-beacon.ts`) の両方が読む — 「今日」の切り方と
 * 送り先を 1 か所で決めるため。
 */

import { jstDayKey } from "../admin/time";

import {
  hasViewerRevision,
  type ViewerRevisionSubject,
} from "./edit-visibility";

/**
 * 「動いた」と見なすまでの長さ。作品が画面に出てから、**見えている状態で続けて**
 * これだけ経ったら 1 回数える。
 *
 * 開いてすぐ閉じた人・裏のタブで開いただけの人を数えないための長さで、作品を
 * 眺めたと言える短さに留める。E2E (`e2e/views.spec.ts`) の待ち時間と組。
 */
export const VIEW_DWELL_MS = 5000;

/**
 * 閲覧を数える日の切り方。**JST の日付** (`YYYY-MM-DD`)。
 *
 * 管理画面の日次の記録 (`daily_stats` — ADR 0025) と同じ切り方に揃える。「今日この
 * 作品を数えた」(クライアント)・重複を見分けるハッシュに混ぜる日 (サーバ)・
 * 集計の 1 日 (`view-fold-plan.ts`) が同じ境界で切り替わる。
 */
export function viewDayKey(now: number): string {
  return jstDayKey(now);
}

/** beacon の送り先。 */
export function viewBeaconPath(sketchId: string): string {
  return `/api/sketches/${encodeURIComponent(sketchId)}/view`;
}

/** 「今日この作品を数えた」を残す sessionStorage のキー。 */
export function viewedStorageKey(sketchId: string): string {
  return `p5stage:viewed:${sketchId}`;
}

/**
 * このタブはもう今日の分を送ったか。
 *
 * 残してあるのは送った日 (`viewDayKey`)。日付が変われば、開いたままのタブからも
 * もう 1 回送る。
 */
export function alreadyViewed(stored: string | null, today: string): boolean {
  return stored === today;
}

/**
 * 自分から名乗っているクローラか。
 *
 * JS を実行しないクローラはそもそも beacon を送らない。ここで落とすのは、ページを
 * 描画して数秒待つ類 (検索エンジンの描画・リンクのプレビュー) のうち、User-Agent で
 * 名乗っているものだけ。名乗らない相手までは追わない — 閲覧数は作者に見せる目安で、
 * 厳密な数は約束していない (ADR 0033 の決定 4)。
 *
 * User-Agent が無い要求も数えない。ブラウザは必ず付ける。
 */
export function isLikelyBot(userAgent: string | null): boolean {
  if (userAgent === null || userAgent.trim() === "") return true;
  return /bot|crawl|spider|headless/i.test(userAgent);
}

/** 判断に要る作品の状態。tombstone (削除済み) と無い作品は `null` として渡す。 */
export interface ViewSubject extends ViewerRevisionSubject {
  readonly ownerId: number;
}

export type ViewPlan =
  /** 1 点書く。 */
  | { readonly kind: "count" }
  /** 受け取るが数えない。応答は数えたときと同じにする。 */
  | { readonly kind: "ignore"; readonly reason: "own" | "unsaved" | "bot" }
  /** そんな作品は無い。 */
  | { readonly kind: "not_found" };

/**
 * beacon を数えるか決める。
 *
 * - **作者本人の閲覧は数えない** (決定 3)。クライアントも送らないが、ログインの
 *   確認が失敗したまま送ってきた場合に備えてここでも落とす
 * - 作者以外に見える版がまだ無い作品 (未保存・最初の編集の回の途中 — #704) は動くものが無い
 * - **限定公開・凍結した作品は数える。** どちらも URL を知る人が開けば作品が動く。
 *   数は作者にしか見せない (決定 6) ので、数えても URL は漏れない。凍結した作品に
 *   新しいいいねを断るのは「消えるかもしれない作品に反応を積ませない」ためだが、
 *   閲覧は起きた事実で、押した人が取り消せなくなる類の話が無い
 *
 * `viewerId` はログインしていなければ `null`。
 */
export function planView(
  sketch: ViewSubject | null,
  viewerId: number | null,
  userAgent: string | null
): ViewPlan {
  if (sketch === null) return { kind: "not_found" };
  if (isLikelyBot(userAgent)) return { kind: "ignore", reason: "bot" };
  if (viewerId !== null && sketch.ownerId === viewerId) {
    return { kind: "ignore", reason: "own" };
  }
  if (!hasViewerRevision(sketch)) {
    return { kind: "ignore", reason: "unsaved" };
  }
  return { kind: "count" };
}

/** `ViewDwell` が外に頼るもの。DOM を持ち込まず、テストから時計を動かせるようにする。 */
export interface ViewDwellDeps {
  /** 見えている状態で続けて経つべき長さ (ミリ秒)。 */
  readonly dwellMs: number;
  /** 作った時点でページが見えているか。 */
  readonly visible: boolean;
  /** `ms` 後に `fn` を呼ぶ予約。返り値は取り消し。 */
  schedule(fn: () => void, ms: number): () => void;
  /** beacon を送る。呼ばれるのは多くて 1 回。 */
  send(): void;
}

/**
 * 「作品が数秒動いた」を見張る。
 *
 * 送るのは次の 3 つが揃ったとき、1 回だけ。
 *
 * 1. 作品が画面に出た (`rendered` — ランナーの返事)
 * 2. そこから**見えている状態で続けて** `dwellMs` 経った。裏のタブへ回ったら数え直す
 *    (裏では描画が止まるので、動いているのを見たことにならない)
 * 3. 数えてよい相手だと分かった (`allow` — 作者本人ではない)。ログインの確認は
 *    実行と独立に走るので、どちらが先に済んでもよい
 */
export class ViewDwell {
  readonly #deps: ViewDwellDeps;
  #rendered = false;
  #allowed = false;
  #visible: boolean;
  #dwelled = false;
  #sent = false;
  #cancel: (() => void) | null = null;

  constructor(deps: ViewDwellDeps) {
    this.#deps = deps;
    this.#visible = deps.visible;
  }

  /** 作品が画面に出た。追従 (4-2) で何度呼ばれても、数え始めるのは最初の 1 回だけ。 */
  rendered(): void {
    if (this.#rendered) return;
    this.#rendered = true;
    this.#arm();
  }

  /** 数えてよい相手だと分かった。 */
  allow(): void {
    this.#allowed = true;
    this.#flush();
  }

  /** ページの見え方が変わった。 */
  setVisible(visible: boolean): void {
    this.#visible = visible;
    if (visible) {
      this.#arm();
    } else {
      this.#cancel?.();
      this.#cancel = null;
    }
  }

  #arm(): void {
    if (!this.#rendered || !this.#visible || this.#dwelled) return;
    if (this.#cancel !== null) return;
    this.#cancel = this.#deps.schedule(() => {
      this.#cancel = null;
      this.#dwelled = true;
      this.#flush();
    }, this.#deps.dwellMs);
  }

  #flush(): void {
    if (!this.#dwelled || !this.#allowed || this.#sent) return;
    this.#sent = true;
    this.#deps.send();
  }
}
