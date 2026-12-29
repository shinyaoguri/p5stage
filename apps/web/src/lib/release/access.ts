import type { Environment } from "@p5stage/shared";

import { env } from "cloudflare:workers";
import type { GuideFeatures } from "../http/markdown-response";
import { releaseContext } from "./context";
import { isDeveloper } from "./developers";
import type { Feature } from "./stages";

/**
 * スタジオの操作 (#1172)。所属・主催の権限は `lib/studios/` が別に確かめる。
 *
 * - `view` 一覧・ページ・感想を見る、通報する (見るだけなら未ログインでも)
 * - `participate` 参加する・名乗る・作品を出す・感想を書く
 * - `close` 取り下げる・外す・閉じる・消すなど、狭めるだけの操作。主催の操作も含む。
 *   主催の段階だけを戻しても、続いているスタジオを主催が止められるように残す
 * - `create` 開設・複製
 * - `host` 開く・広げる・書き換える主催の操作
 */
export type StudioOperation =
  | "studio.view"
  | "studio.participate"
  | "studio.close"
  | "studio.create"
  | "studio.host";

/**
 * ライブの操作 (#1182)。終える・見せない・受付を切る操作は、段階によらず通すので種類を持たない。
 *
 * - `view` ライブ中であることと、その間の編集中の版を見る (未ログインでも)
 * - `broadcast` 配信を始める。見られないライブは始められないので、視聴の段階も要る
 */
export type LiveOperation = "live.view" | "live.broadcast";

/**
 * Cast の操作。`cast.view` は会場の模型に映った様子を見る (未ログインでも。#1114)。`cast.perform` は
 * 上演 (#1203) — 開始・作品の差し替え・設定の保存。Cast の画面を出すかは、本人を
 * 確かめられないホストなので `castOffered` が決める。終了と暗転は、段階によらず通すので
 * 種類を持たない (ADR 0081 の追記)。
 */
export type CastOperation = "cast.view" | "cast.perform";

/** 利用者が持つコレクションの操作 (#1526)。持ち主かどうかは `lib/collections/` が別に確かめる。 */
export type CollectionOperation = "collection.view" | "collection.edit";

/** フォローする・お知らせを読む (#1558)。どちらも本人の操作。 */
export type NoticeOperation = "notice.view" | "notice.use";

/** 画面の入口を出すかを決める、見るだけの操作。 */
export type ViewOperation =
  | "stage.view"
  | "studio.view"
  | "live.view"
  | "collection.view"
  | "notice.view";

/** 判定に使う利用者。確かめ終えたセッションの一部で、`ActiveSession` をそのまま渡せる。 */
export type ReleaseSession = { readonly user: { readonly id: number } };

export type Operation =
  | {
      kind:
        | "stage.entry"
        | "stage.view"
        | "stage.create"
        | "stage.copy"
        | "stage.uploadModel"
        | StudioOperation
        | LiveOperation
        | CastOperation
        | CollectionOperation
        | NoticeOperation;
    }
  | {
      kind: "stage.edit" | "stage.save" | "own.view" | "own.export";
      ownerId: number;
    };

/** その段階の機能を、この環境で提供しているか。 */
export function offered(
  environment: Environment | "local",
  phase: Environment
): boolean {
  switch (phase) {
    case "dev":
      return environment === "dev" || environment === "local";
    case "beta":
      return environment !== "production";
    case "production":
      return true;
    default:
      return false;
  }
}

/**
 * 本体の画面・API 共通の追加条件。session はこの要求の currentSession から、
 * ownerId は保存済みの対象から渡す。要求のパラメータを信用しない。
 * 公開範囲、規約同意、Origin など各操作の検査は呼び出し側に残す。
 * 個人に依存する応答は private, no-store とし、判定を使い回さない。
 */
export function canUseOperation(
  request: Request,
  session: ReleaseSession | null,
  operation: Operation
): boolean {
  const context = releaseContext(
    request,
    env as unknown as Record<string, unknown>
  );
  if (!context) return false;
  const { environment, developerIds, phaseOf } = context;
  const id = session?.user.id;
  if (id !== undefined && (!Number.isSafeInteger(id) || id <= 0)) return false;

  // 専用の自作閲覧・退避にだけ適用する。一般の一覧や制作には使わない。
  if (operation.kind === "own.view" || operation.kind === "own.export") {
    return (
      (request.method === "GET" || request.method === "HEAD") &&
      id !== undefined &&
      id === operation.ownerId
    );
  }

  if (environment === "dev" && !isDeveloper(developerIds, id)) return false;
  switch (operation.kind) {
    case "stage.view":
      return offered(environment, phaseOf("stageViewing"));
    case "stage.entry":
      return offered(environment, phaseOf("stageEditing"));
    case "stage.edit":
    case "stage.save":
      return (
        id !== undefined &&
        id === operation.ownerId &&
        offered(environment, phaseOf("stageEditing"))
      );
    case "stage.create":
    case "stage.copy":
    case "stage.uploadModel":
      return id !== undefined && offered(environment, phaseOf("stageEditing"));
    case "studio.view":
      return offered(environment, phaseOf("studioParticipation"));
    case "studio.participate":
    case "studio.close":
      return (
        id !== undefined && offered(environment, phaseOf("studioParticipation"))
      );
    case "studio.create":
    case "studio.host":
      // 見られないスタジオは主催できない。
      return (
        id !== undefined &&
        offered(environment, phaseOf("studioParticipation")) &&
        offered(environment, phaseOf("studioHosting"))
      );
    case "live.view":
      return offered(environment, phaseOf("liveViewing"));
    case "live.broadcast":
      return (
        id !== undefined &&
        offered(environment, phaseOf("liveViewing")) &&
        offered(environment, phaseOf("liveBroadcasting"))
      );
    case "collection.view":
      return offered(environment, phaseOf("personalCollections"));
    case "collection.edit":
      return (
        id !== undefined && offered(environment, phaseOf("personalCollections"))
      );
    case "notice.view":
      return offered(environment, phaseOf("followNotices"));
    case "notice.use":
      return id !== undefined && offered(environment, phaseOf("followNotices"));
    case "cast.view":
      return offered(environment, phaseOf("castPerforming"));
    case "cast.perform":
      return (
        id !== undefined && offered(environment, phaseOf("castPerforming"))
      );
    default:
      return false;
  }
}

/**
 * 段階の判定が人によって変わるか。名簿を見る Dev だけが変わる。
 *
 * 変わらない環境では、隠した画面も共有キャッシュに載せられ、セッションを引かなくてよい (#1168)。
 * 環境を確かめられないときは、載せない側に倒す。
 */
export function variesByViewer(request: Request): boolean {
  const context = releaseContext(
    request,
    env as unknown as Record<string, unknown>
  );
  return context === null || context.environment === "dev";
}

/**
 * 要求を持たない所 (Durable Object) からの同じ判定 (#1182)。要求先の代わりに、この Worker 自身の
 * 正規の origin を使う。`userId` は、接続を開いたときに Worker がセッションから確かめた値だけを渡す。
 */
export function canUseOperationAs(
  userId: number,
  operation: Operation
): boolean {
  const origin = (env as unknown as Record<string, unknown>).PUBLIC_WEB_ORIGIN;
  if (typeof origin !== "string" || !URL.canParse(origin)) return false;
  return canUseOperation(
    new Request(origin),
    { user: { id: userId } },
    operation
  );
}

/**
 * 環境と段階だけで決めるときの照合。
 *
 * Cast のホストへの要求からも呼ぶので、要求先の代わりにこの Worker の本体の origin で照合する。
 */
function siteContext(request: Request): ReturnType<typeof releaseContext> {
  const values = env as unknown as Record<string, unknown>;
  const origin = values.PUBLIC_WEB_ORIGIN;
  if (typeof origin !== "string" || !URL.canParse(origin)) return null;
  return releaseContext(
    new Request(origin, { headers: request.headers }),
    values
  );
}

/**
 * この環境で、英語を既定にして日本語を `/ja/` に置いているか (#1310)。本体と Cast の画面で使う
 * (#1314)。本人は見ない。
 */
export function englishOffered(request: Request): boolean {
  const context = siteContext(request);
  return (
    context !== null &&
    offered(context.environment, context.phaseOf("englishDefault"))
  );
}

/** エージェント向けの案内 (`siteGuide`) に書く機能。環境だけで決める (#1168)。 */
export function guideFeatures(request: Request): GuideFeatures {
  const context = siteContext(request);
  const has = (feature: Feature) =>
    context !== null && offered(context.environment, context.phaseOf(feature));
  return { live: has("liveViewing"), studios: has("studioParticipation") };
}

/** ここは本番で、その機能をまだ Beta でだけ提供しているか (#1168)。Beta への案内を出すかを決める。 */
export function onlyInBeta(request: Request, feature: Feature): boolean {
  const context = siteContext(request);
  if (context?.environment !== "production") return false;
  const phase = context.phaseOf(feature);
  return offered("beta", phase) && !offered("production", phase);
}

/**
 * この環境で Cast を提供しているか (#1203)。Cast の画面・Cast からの API・Cast への入口で使う。
 *
 * **本人は見ない。** Cast のホストには本体の Cookie が届かないので、環境と段階だけで決める。Dev で
 * 本体の API を使える人は、入口の `dev-gate.ts` が先に確かめている。上演を始めてよいかは、本体の
 * API が `cast.perform` で本人ごとに判定する。
 */
export function castOffered(request: Request): boolean {
  const context = siteContext(request);
  return (
    context !== null &&
    offered(context.environment, context.phaseOf("castPerforming"))
  );
}

/**
 * この環境で、エディタに本人の CSS とスクリプトを当てられるか (#491 / ADR 0491)。画面と CSP を
 * 決めるのに使い、本人は見ない。中身を渡す API は、これとは別にログインを確かめる。
 */
export function editorCustomizationOffered(request: Request): boolean {
  const context = siteContext(request);
  return (
    context !== null &&
    offered(context.environment, context.phaseOf("editorCustomization"))
  );
}

/** この環境で、版にメモを付けられるか (#1566 / ADR 1566)。見せるのも書くのも、これに従う。 */
export function revisionNotesOffered(request: Request): boolean {
  const context = siteContext(request);
  return (
    context !== null &&
    offered(context.environment, context.phaseOf("revisionNotes"))
  );
}
