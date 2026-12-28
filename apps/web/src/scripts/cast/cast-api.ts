/** Cast の画面から本体の API を呼ぶ (#1213)。断られた理由を、画面で出し分けられる形に分ける。 */

import type { AssetUrls, SketchFiles } from "@p5stage/shared";

import type {
  KeptMapping,
  MappingInput,
  MappingSummary,
  StoredMapping,
} from "../../lib/cast/mappings";
import {
  COLLECTION_PARAM,
  type CastCollection,
  type RehearsalInput,
  type ShowingChange,
} from "../../lib/cast/collection";
import type { CastWork } from "../../lib/cast/work-access";
import { castMessages } from "../../lib/i18n/cast";
import { splitLocale } from "../../lib/i18n/locale";
import { isSketchId } from "../../lib/sketches/id";
import type { Sketch } from "../../lib/sketches/sketch";
import { fitsKeepalive } from "../autosave/save-request";
import { apiMessage, pageLocale } from "../ui/page-locale";
import type { Notice } from "./stage-notice";

export type { CastWork };

/**
 * 断られた理由。取り違えない (ADR 0081 の追記)。
 *
 * - `login` ログインが要る
 * - `closed` この環境では Cast を使えない (公開段階)
 * - `work` 作品を映せない (見つからない・公開されていない・中身が無い)
 * - `mapping` マッピングを開けない・保存できない
 * - `conflict` マッピングが、別の画面で先に変わっている
 * - `offline` 通信できず分からない
 */
export type RefusalKind =
  "login" | "closed" | "work" | "mapping" | "conflict" | "offline";

/** マッピングの API が断る符号 (#1349)。 */
const MAPPING_ERRORS: ReadonlySet<unknown> = new Set([
  "creation_limit",
  "daily_create_limit",
  "invalid_input",
  "mapping_unreadable",
  "needs_beta",
  "not_found",
  "production_only",
  "rehearsal_changed",
  "terms_required",
  "too_large",
]);

export interface Refusal {
  readonly kind: RefusalKind;
  readonly message: string;
}

export type Answer<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly refusal: Refusal };

/** 映す作品と、その中身。 */
export interface Program {
  readonly work: CastWork;
  readonly revision: string;
  readonly files: SketchFiles;
  readonly assets: AssetUrls;
}

const OFFLINE: Refusal = {
  kind: "offline",
  message: castMessages(pageLocale()).offline,
};

function refusalOf(status: number, body: unknown): Refusal {
  const { error } = (body ?? {}) as { error?: unknown };
  const message = apiMessage(body);
  const kind: RefusalKind | null =
    status === 401
      ? "login"
      : error === "cast_unavailable"
        ? "closed"
        : error === "work_unavailable" || error === "work_not_ready"
          ? "work"
          : error === "conflict"
            ? "conflict"
            : MAPPING_ERRORS.has(error)
              ? "mapping"
              : null;
  return kind === null || message === null ? OFFLINE : { kind, message };
}

/** 答えを待つ上限。回線が半端に切れると、エラーも返らずに待ち続ける (#835)。 */
export const API_TIMEOUT_MS = 20_000;

const collectionQuery = (from: string | null): string =>
  from === null ? "" : `?${COLLECTION_PARAM}=${encodeURIComponent(from)}`;

export class CastApi {
  readonly #web: string;

  constructor(web: string) {
    this.#web = web;
  }

  /** 自分の作品。中身がまだ無いものは映せないので外す。 */
  async ownWorks(): Promise<
    Answer<readonly Pick<Sketch, "id" | "title" | "visibility">[]>
  > {
    const answer = await this.#call<{ sketches: Sketch[] }>("/api/sketches");
    return answer.ok
      ? {
          ok: true,
          value: answer.value.sketches.filter(
            (sketch) => sketch.currentRevision !== null
          ),
        }
      : answer;
  }

  /** 作品を映せるか確かめる。`from` があれば、そのコレクションでまだ映す作品かも見る。 */
  async select(
    id: string,
    from: string | null = null
  ): Promise<Answer<CastWork>> {
    const answer = await this.#call<{ work: CastWork }>(
      `/api/cast/works/${encodeURIComponent(id)}${collectionQuery(from)}`
    );
    return answer.ok ? { ok: true, value: answer.value.work } : answer;
  }

  /** 順に映すコレクションの作品 (#1437)。 */
  collection(ref: string): Promise<Answer<CastCollection>> {
    return this.#call(`/api/cast/collections/${encodeURIComponent(ref)}`);
  }

  /** 映し始める直前に確かめ、中身を受け取る。`from` があれば、そこに出された版。 */
  perform(
    id: string,
    signal: AbortSignal,
    from: string | null
  ): Promise<Answer<Program>> {
    const path = `/api/cast/works/${encodeURIComponent(id)}/perform${collectionQuery(from)}`;
    return this.#call(path, {
      method: "POST",
      // 種類の無い要求は、Astro の CSRF の検査 (`checkOrigin`) が別オリジンのフォームとみなして断る。
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal,
    });
  }

  /** 自分の作品の保存を受け取る WebSocket の URL (#1422)。 */
  followUrl(id: string): string {
    const url = new URL(
      `/api/cast/works/${encodeURIComponent(id)}/follow`,
      this.#web
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.href;
  }

  /** そのステージに自分が保存したマッピング。新しい順。 */
  async ownMappings(stage: string): Promise<Answer<readonly MappingSummary[]>> {
    const answer = await this.#call<{ mappings: MappingSummary[] }>(
      `/api/cast/mappings?stage=${encodeURIComponent(stage)}`
    );
    return answer.ok ? { ok: true, value: answer.value.mappings } : answer;
  }

  /** 主催が、作品ごとの映し方を変える (#1439)。変えた後の一覧を返す。 */
  chooseShowings(
    ref: string,
    works: ShowingChange["works"]
  ): Promise<Answer<CastCollection>> {
    const path = `/api/cast/collections/${encodeURIComponent(ref)}`;
    return this.#send("PUT", path, { works } satisfies ShowingChange);
  }

  /** 主催が、映して確かめたことを残す (#1113)。残した後の一覧を返す。 */
  recordRehearsal(
    ref: string,
    input: RehearsalInput
  ): Promise<Answer<CastCollection>> {
    const path = `/api/cast/collections/${encodeURIComponent(ref)}`;
    return this.#send("POST", path, input);
  }

  /** 上演していることを、ステージのページに出す (#1508)。`notice` が null なら下げる。 */
  notePerformance(
    stage: string,
    notice: Pick<Notice, "work" | "mapping"> | null
  ): Promise<Answer<unknown>> {
    const path = `/api/cast/performances?stage=${encodeURIComponent(stage)}`;
    return this.#call(path, {
      method: notice === null ? "DELETE" : "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(notice ?? {}),
      // 窓を閉じるときにも届くようにする。
      keepalive: true,
    });
  }

  mapping(id: string, signal?: AbortSignal): Promise<Answer<StoredMapping>> {
    return this.#call(`/api/cast/mappings/${encodeURIComponent(id)}`, {
      signal,
    });
  }

  /** 前の状態に戻すための控え。新しい順。 */
  async keptMappings(id: string): Promise<Answer<readonly KeptMapping[]>> {
    const answer = await this.#call<{ versions: KeptMapping[] }>(
      `/api/cast/mappings/${encodeURIComponent(id)}/versions`
    );
    return answer.ok ? { ok: true, value: answer.value.versions } : answer;
  }

  createMapping(
    stage: string,
    input: MappingInput
  ): Promise<Answer<StoredMapping>> {
    return this.#send(
      "POST",
      `/api/cast/mappings?stage=${encodeURIComponent(stage)}`,
      input
    );
  }

  /** `revision` は読んだときの番号。先に別の保存があれば断られる。 */
  updateMapping(
    id: string,
    revision: number,
    input: MappingInput
  ): Promise<Answer<StoredMapping>> {
    return this.#send("PUT", `/api/cast/mappings/${encodeURIComponent(id)}`, {
      ...input,
      revision,
    });
  }

  #send<T>(method: string, path: string, body: unknown): Promise<Answer<T>> {
    const text = JSON.stringify(body);
    return this.#call(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: text,
      keepalive: fitsKeepalive(text),
    });
  }

  async #call<T>(path: string, init: RequestInit = {}): Promise<Answer<T>> {
    try {
      const response = await fetch(new URL(path, this.#web), {
        ...init,
        credentials: "include",
        signal: AbortSignal.any([
          AbortSignal.timeout(API_TIMEOUT_MS),
          ...(init.signal ? [init.signal] : []),
        ]),
      });
      const body: unknown =
        response.status === 204 ? null : await response.json();
      return response.ok
        ? { ok: true, value: body as T }
        : { ok: false, refusal: refusalOf(response.status, body) };
    } catch {
      return { ok: false, refusal: OFFLINE };
    }
  }
}

/** 入力から作品の ID を読む。ID そのものか、本体の作品ページの URL。読めなければ null。 */
export function readWorkReference(text: string, web: string): string | null {
  const value = text.trim();
  if (isSketchId(value)) return value;
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.origin !== web) return null;
  const [, owner = "", id = ""] =
    splitLocale(url.pathname)?.pathname.split("/") ?? [];
  return owner.startsWith("@") && isSketchId(id) ? id : null;
}
