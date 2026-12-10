/**
 * 保存済みの作品を開き直す (Phase 2-3)。
 *
 * エディタが起動時に見るものは 3 つある — URL の作品 ID、手元の下書き
 * (IndexedDB)、Gist に保存された中身。**どれを採るか**の判断だけを純ロジックに
 * 切り出してあり (`chooseStartingPoint`)、取得はその外側。
 */

import { DEFAULT_SKETCH_FILES, type SketchFiles } from "@p5stage/shared";

import { SKETCH_PARAM } from "../../lib/sketches/content";
import type { SketchDraft } from "../draft/draft";
import type { SavedGist } from "./sketch-saver";
import {
  isAiInvolvement,
  type AiInvolvement,
} from "../../lib/sketches/ai-involvement";
import type { ModerationHold } from "../../lib/moderation/report";
import type { ListingHold } from "../../lib/sketches/fingerprint";
import type { License } from "../../lib/sketches/license";
import {
  readAboutParent,
  type SketchAboutParent,
} from "../../lib/sketches/sketch-about";
import { readLicense, readLicenseOptions } from "./license-change";
import {
  readListingHold,
  readModerationHold,
  readPublicity,
  type Publicity,
} from "./visibility-change";

/** 開き直すときに最初に見せるファイル。 */
const PREFERRED_ACTIVE_FILE = "sketch.js";

export function sketchIdFromUrl(search: string): string | null {
  const id = new URLSearchParams(search).get(SKETCH_PARAM);
  return id === null || id === "" ? null : id;
}

/**
 * URL に作品 ID を載せる。
 *
 * 履歴は積まない。保存は「別のページへ移った」ではないので、戻るで保存前の URL に
 * 戻れてしまうと、同じ作品を新規として二重に保存できてしまう。
 */
export function showSketchIdInUrl(id: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set(SKETCH_PARAM, id);
  window.history.replaceState(null, "", url.href);
}

/** URL から作品 ID を外す (新規に始めるとき)。 */
export function clearSketchIdInUrl(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete(SKETCH_PARAM);
  window.history.replaceState(null, "", url.href);
}

export interface OpenedSketch {
  readonly gist: SavedGist | null;
  /** Gist から読んだ中身。まだ一度も保存していなければ null。 */
  readonly files: SketchFiles | null;
  /** 大きすぎて中身を取れなかったファイル名。 */
  readonly truncated: readonly string[];
  /**
   * 開いた中身の版 (Gist のリビジョン)。まだ一度も保存していなければ null。
   *
   * 凍結した作品は Gist が無い (`gist` は null) ので、D1 に残る最後の版を採る。
   * 下書きがどの版の上に書かれたかと比べるために使う (#168)。
   */
  readonly revision: string | null;
  /** 付いている名前 (#41 の 3)。応答に無ければ null。 */
  readonly title: string | null;
  /** 付いている説明 (#85)。無ければ空。 */
  readonly description: string;
  /** 付いているタグ (Phase 5)。無ければ空。 */
  readonly tags: readonly string[];
  /**
   * 配信が断った版 (#70)。GitHub 側の編集が反映されていないときだけ入る。
   *
   * 断りは背景処理 (再検証) が下すので、**作者はここでしか気付けない**。
   * 作品ページには出せない (エッジキャッシュを閲覧者全員と共有するため)。
   */
  readonly blockedRevision: string | null;
  /**
   * GitHub 上で Gist が消えて凍結した作品か (ADR 0026)。
   *
   * 凍結した作品の `files` は R2 に残る最後の版で、`gist` は null (消えた Gist への
   * リンクを出させない)。エディタは読み取り専用で開き、新しいスケッチへ持ち出させる。
   */
  readonly frozen: boolean;
  /** 公開範囲と、正本の Gist が公開か (#165)。応答から読めなければ null。 */
  readonly publicity: Publicity | null;
  /**
   * ライブのリアクションを受け付ける設定か (#206)。読めなければ false (既定のオフ)。
   * 開いた後は同期チャネルが今の値を送ってくる。
   */
  readonly liveReactions: boolean;
  /**
   * 外向きのライセンス (#289 / ADR 0044)。未指定・読めなければ null。
   *
   * 未指定はこの仕組みより前の作品と、未指定の親からの派生。開いたときに選ぶよう促す。
   */
  readonly license: License | null;
  /**
   * 後から変えられる先 (`licenseOptions`)。系譜をさかのぼって決まるのでサーバが求める。
   * 空なら未指定に固定 (元の作者が選ぶまで)。応答から読めなければ空 (変えさせない —
   * 範囲が分からないのに選ばせると、選んだ後でサーバに断られる)。
   */
  readonly licenseOptions: readonly License[];
  /**
   * 未指定の作品の Gist に、作者自身のライセンスらしいファイルがあるか (#289)。
   * あれば開いたときに促さない (作者のライセンスを上書きしないために未指定にしてある)。
   */
  readonly authorLicenseFile: boolean;
  /** AI の関与の申告 (#458 / ADR 0071)。未申告・読めなければ null。 */
  readonly aiInvolvement: AiInvolvement | null;
  /**
   * 「作品について」の行の元 (#541 / ADR 0083)。最後に中身へ手を入れた時刻
   * (エポックミリ秒)。読めなければ null (行を出さない)。
   */
  readonly updatedAt: number | null;
  /** 作者の login (開いている本人)。読めなければ null。 */
  readonly ownerLogin: string | null;
  /** 派生元。派生でない・読めなければ null。出し分けはサーバが済ませている。 */
  readonly parent: SketchAboutParent | null;
  /** 一覧に載せない理由 (#551 / ADR 0084)。載せてよい・読めなければ null。 */
  readonly listingHold: ListingHold | null;
  /** 運営の処分 (#451 / ADR 0085)。外していない・読めなければ null。 */
  readonly moderationHold: ModerationHold | null;
}

/**
 * 作品を開けなかった理由の種類 (#546)。
 *
 * - `unauthorized`: ログインしていない (401)
 * - `not_found`: 無い作品か、他人の作品 (404 — 持ち主でなければ有無も明かさない)
 * - `unavailable`: 届かなかった・サーバが失敗した。自分の作品が一時的に読めないだけかもしれない
 */
export type SketchLoadFailure = "unauthorized" | "not_found" | "unavailable";

/** 作品を開けなかった理由。文言は利用者に見せる。 */
export class SketchLoadError extends Error {
  readonly reason: SketchLoadFailure;

  constructor(message: string, reason: SketchLoadFailure = "unavailable") {
    super(message);
    this.name = "SketchLoadError";
    this.reason = reason;
  }
}

/**
 * 読めなかった作品の id を、それでも**自分の保存済みの作品**として採るか (#546)。
 *
 * 採るのは一時的に読めなかっただけのとき。手元の下書きにしか無い変更を、その作品の
 * 続きとして保存できるようにする。ログインしていない・他人の作品・無い作品の id を
 * 採ると、作者向けの操作 (公開範囲・削除) が出て、保存は他人の id へ送られて断られる。
 */
export function keepsUnreadSketchId(reason: SketchLoadFailure): boolean {
  return reason === "unavailable";
}

/** 保存済みの中身を読む。読めなければ理由を持って投げる。 */
export async function loadSketch(id: string): Promise<OpenedSketch> {
  let response: Response;
  try {
    response = await fetch(`/api/sketches/${encodeURIComponent(id)}/files`, {
      headers: { Accept: "application/json" },
    });
  } catch {
    throw new SketchLoadError(
      "作品を読み込めませんでした (接続を確認してください)"
    );
  }

  if (response.status === 401) {
    throw new SketchLoadError(
      "この作品を開くにはログインが必要です",
      "unauthorized"
    );
  }
  if (response.status === 404) {
    throw new SketchLoadError("作品が見つかりません", "not_found");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as {
      message?: string;
    };
    throw new SketchLoadError(body.message ?? "作品を読み込めませんでした");
  }

  const body = (await response.json()) as {
    gist?: SavedGist | null;
    files?: SketchFiles | null;
    truncated?: string[];
    sketch?: {
      title?: string;
      description?: string;
      currentRevision?: string | null;
      deliveryBlockedAt?: number | null;
      deliveryBlockedRevision?: string | null;
      gistDeletedAt?: number | null;
      liveReactions?: unknown;
      license?: unknown;
      licenseOptions?: unknown;
      authorLicenseFile?: unknown;
      aiInvolvement?: unknown;
      updatedAt?: unknown;
    } | null;
    tags?: unknown;
    about?: { ownerLogin?: unknown; parent?: unknown } | null;
  };
  const title = body.sketch?.title;
  const description = body.sketch?.description;
  // フラグが立っていない (= null) 間は版も見ない。**時刻の方がフラグ**で、版は
  // その理由を指す添え物なので、片方だけ残った応答を「断られている」と読まない。
  const blocked = body.sketch?.deliveryBlockedAt;
  const blockedRevision =
    typeof blocked === "number" ? body.sketch?.deliveryBlockedRevision : null;
  const revision = body.gist?.revision ?? body.sketch?.currentRevision;
  return {
    gist: body.gist ?? null,
    files: body.files ?? null,
    truncated: body.truncated ?? [],
    revision: typeof revision === "string" && revision !== "" ? revision : null,
    title: typeof title === "string" && title !== "" ? title : null,
    description: typeof description === "string" ? description : "",
    // 応答の形を信じ切らない (他の項目と同じ扱い)。読めなければタグ無しとして開く。
    tags: Array.isArray(body.tags)
      ? body.tags.filter((tag): tag is string => typeof tag === "string")
      : [],
    blockedRevision:
      typeof blockedRevision === "string" && blockedRevision !== ""
        ? blockedRevision
        : null,
    frozen: typeof body.sketch?.gistDeletedAt === "number",
    publicity: readPublicity(body.sketch),
    liveReactions: body.sketch?.liveReactions === true,
    license: readLicense(body.sketch),
    licenseOptions: readLicenseOptions(body.sketch?.licenseOptions) ?? [],
    authorLicenseFile: body.sketch?.authorLicenseFile === true,
    aiInvolvement: isAiInvolvement(body.sketch?.aiInvolvement)
      ? body.sketch.aiInvolvement
      : null,
    updatedAt:
      typeof body.sketch?.updatedAt === "number" ? body.sketch.updatedAt : null,
    ownerLogin:
      typeof body.about?.ownerLogin === "string" ? body.about.ownerLogin : null,
    parent: readAboutParent(body.about?.parent),
    listingHold: readListingHold(body.sketch),
    moderationHold: readModerationHold(body.sketch),
  };
}

export interface StartingPointInput {
  /** URL が指している作品。無ければ新規。 */
  readonly sketchId: string | null;
  readonly draft: SketchDraft | null;
  /** Gist から読んだ中身。読めなかった・保存前なら null。 */
  readonly remoteFiles: SketchFiles | null;
  /** 読んだ中身の版。読めなかった・保存前なら null。 */
  readonly remoteRevision?: string | null;
}

export interface StartingPoint {
  readonly files: SketchFiles;
  readonly activeFile: string;
  /** どこから来た内容か。人への知らせを変えるために持つ。 */
  readonly source: "draft" | "sketch" | "default";
  /**
   * 採らなかった下書き。作品の版が、下書きを書き始めたときの版から進んでいた (#168)。
   *
   * 黙って捨てない。作品の新しい版で開いたうえで、復元するか捨てるかを選ばせる。
   */
  readonly staleDraft: SketchDraft | null;
}

/** 最初に見せるファイル。`sketch.js` があればそれ、無ければ先頭。 */
export function preferredActiveFile(files: SketchFiles): string {
  const names = Object.keys(files);
  return names.includes(PREFERRED_ACTIVE_FILE)
    ? PREFERRED_ACTIVE_FILE
    : (names[0] ?? PREFERRED_ACTIVE_FILE);
}

/**
 * 何から始めるかを決める。
 *
 * 下書きは**その作品のものであるときだけ**採る。別の作品のものを持ち込むと、
 * 開いた作品の中身が黙って別物に置き換わり、そのまま保存すると上書きしてしまう。
 *
 * 同じ作品の下書きでも、**書き始めたときの版が今の版と違えば採らない** (#168)。
 * 別の端末やライブ同期の先で作品が進んでいて、下書きは古い版の上に書いたもの。
 * 作品の新しい版で開き、下書きは `staleDraft` として返して選ばせる。
 * 版が分からないとき (古い形の下書き・読めなかった) は、今までどおり下書きが勝つ —
 * 下書きは保存より新しい可能性がある。
 */
export function chooseStartingPoint(input: StartingPointInput): StartingPoint {
  const { sketchId, draft, remoteFiles } = input;
  const remoteRevision = input.remoteRevision ?? null;

  const ownDraft = draft !== null && draft.sketchId === sketchId ? draft : null;
  const stale =
    ownDraft !== null &&
    remoteFiles !== null &&
    ownDraft.baseRevision !== null &&
    remoteRevision !== null &&
    ownDraft.baseRevision !== remoteRevision;

  if (ownDraft !== null && !stale) {
    return {
      files: ownDraft.files,
      activeFile: ownDraft.activeFile,
      source: "draft",
      staleDraft: null,
    };
  }
  if (remoteFiles !== null) {
    return {
      files: remoteFiles,
      activeFile: preferredActiveFile(remoteFiles),
      source: "sketch",
      staleDraft: stale ? ownDraft : null,
    };
  }
  return {
    files: DEFAULT_SKETCH_FILES,
    activeFile: PREFERRED_ACTIVE_FILE,
    source: "default",
    staleDraft: null,
  };
}
