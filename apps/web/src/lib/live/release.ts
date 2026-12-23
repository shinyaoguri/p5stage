/**
 * ライブを、この環境のこの人に提供しているか (#1182 / ADR 1135・1145)。
 *
 * 所有権・公開範囲・スタジオの所属の検査に**足す**条件で、置き換えない。サーバだけが使う。
 *
 * 見せてよくない相手には「ライブを隠した応答」を作らず、**ライブでない作品として渡す**
 * (`withoutLive`)。D1 の旗は長く立ったままになりうる (作者が次に操作するまで終わらない) ので、
 * 旗を読む所それぞれに条件を足すと漏れる。旗を外しておけば、印・編集中の版・リアクションの判断が
 * どれもふだんの「ライブでないとき」の答えになる。
 *
 * スタジオの所属を理由に見せるもの (接続・画像・編集中の版・自動の回) には、スタジオの閲覧の
 * 段階も要る。公開作品の外へのライブはスタジオに頼らないので、スタジオを閉じても続く。
 */

import { env } from "cloudflare:workers";

import { jsonError } from "../http/api";
import {
  canUseOperation,
  canUseOperationAs,
  type Operation,
  type ReleaseSession,
} from "../release/access";
import { currentSession } from "../session/context";
import { withoutLive, type LiveFlags } from "../sketches/edit-visibility";

export interface LiveAccess {
  /** ライブを見てよいか。 */
  readonly view: boolean;
  /** スタジオの所属を理由に見てよいか (所属は別に確かめる)。 */
  readonly studioView: boolean;
  /** 外へのライブを始めてよいか。 */
  readonly broadcast: boolean;
  /** スタジオの所属者に見せてよいか。 */
  readonly studioBroadcast: boolean;
}

function accessWith(can: (operation: Operation) => boolean): LiveAccess {
  const view = can({ kind: "live.view" });
  const broadcast = can({ kind: "live.broadcast" });
  const studio = can({ kind: "studio.view" });
  return {
    view,
    studioView: view && studio,
    broadcast,
    studioBroadcast: broadcast && studio,
  };
}

/** この要求の人の判定。`session` は `currentSession` から渡す (未ログインは null)。 */
export function liveAccess(
  request: Request,
  session: ReleaseSession | null
): LiveAccess {
  return accessWith((operation) =>
    canUseOperation(request, session, operation)
  );
}

/** 要求を持たない Durable Object からの判定。`userId` は接続を開いたときに確かめた利用者。 */
export function liveAccessOf(userId: number): LiveAccess {
  return accessWith((operation) => canUseOperationAs(userId, operation));
}

/**
 * この Worker の環境名。接続を Durable Object へ渡すときに、判定した環境として宛先に載せる。
 * 手元も本番と同じ名前になるが、渡す側と受ける側が同じ Worker なので見分けなくてよい。
 */
export function judgingEnvironment(): string {
  const name = (env as unknown as Record<string, unknown>).P5STAGE_ENVIRONMENT;
  return typeof name === "string" ? name : "production";
}

/**
 * その接続の段階を、この Worker で判定し直してよいか。
 *
 * Beta は本番の Worker の Durable Object を使う (ADR 1214)。DO から見えるのは本番の環境と本番の版の
 * 段階の表なので、判定し直すと Beta だけの機能を断ってしまう。別の環境から来た接続は、繋いだときに
 * その環境の Worker が下した判定に従い、段階の変更は繋ぎ直したときから効く。環境名の無い接続
 * (前の版の Worker から) は、断る側に倒れるよう今までどおり判定する。
 */
export function judgedHere(environment: string | undefined): boolean {
  return environment === undefined || environment === judgingEnvironment();
}

/**
 * セッションを引いて判定する。誰にでも見せる環境では引かない。セッションを確かめられなければ
 * 未ログインとして扱う (見せない側に倒す)。
 */
export async function liveViewerAccess(request: Request): Promise<LiveAccess> {
  const anyone = liveAccess(request, null);
  if (anyone.studioView) return anyone;
  try {
    const session = await currentSession(request, Date.now());
    return session === null ? anyone : liveAccess(request, session);
  } catch (error) {
    console.error("live: セッションを確かめられませんでした", error);
    return anyone;
  }
}

/** この要求の人に見せる作品。旗が立っていなければ、何も引かずにそのまま返す。 */
export async function liveSeenBy<T extends LiveFlags>(
  request: Request,
  sketch: T
): Promise<T> {
  if (sketch.liveSince === null && sketch.studioLiveSince === null) {
    return sketch;
  }
  return withoutLive(sketch, await liveViewerAccess(request));
}

/** 配信の操作を提供していないときの応答。 */
export function liveUnavailable(): Response {
  return jsonError(
    403,
    "live_unavailable",
    "この環境ではライブを始められません。編集と保存は続けられます"
  );
}
