import type { Environment } from "@p5stage/shared";

import { env } from "cloudflare:workers";
import type { ActiveSession } from "../session/store";
import { releaseContext } from "./context";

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

export type Operation =
  | {
      kind:
        | "stage.entry"
        | "stage.view"
        | "stage.create"
        | "stage.copy"
        | "stage.uploadModel"
        | StudioOperation;
    }
  | {
      kind: "stage.edit" | "stage.save" | "own.view" | "own.export";
      ownerId: number;
    };

function offered(environment: Environment | "local", phase: Environment) {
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

function isDeveloper(raw: unknown, id: number | undefined) {
  if (typeof raw !== "string" || id === undefined) return false;
  const ids = raw.split(",").map((value) => value.trim());
  return (
    ids.every(
      (value) =>
        /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value))
    ) && ids.includes(String(id))
  );
}

/**
 * 本体の画面・API 共通の追加条件。session はこの要求の currentSession から、
 * ownerId は保存済みの対象から渡す。要求のパラメータを信用しない。
 * 公開範囲、規約同意、Origin など各操作の検査は呼び出し側に残す。
 * 個人に依存する応答は private, no-store とし、判定を使い回さない。
 */
export function canUseOperation(
  request: Request,
  session: ActiveSession | null,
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
    default:
      return false;
  }
}
