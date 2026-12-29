/**
 * 保存済みの作品を開き直す (Phase 2-3)。
 *
 * エディタが起動時に見るものは 3 つある — URL の作品 ID、手元の下書き
 * (IndexedDB)、Gist に保存された中身。**どれを採るか**の判断だけを純ロジックに
 * 切り出してあり (`chooseStartingPoint`)、取得はその外側。
 */

import { editorMessages } from "../../lib/i18n/editor";
import { apiMessage, pageLocale } from "../ui/page-locale";
import {
  DEFAULT_SKETCH_FILES,
  parseThumbnailId,
  type SketchFiles,
} from "@p5stage/shared";

import { SKETCH_PARAM } from "../../lib/sketches/content";
import type { SketchDraft } from "../draft/draft";
import type { DraftRequest } from "../draft/open-draft";
import type { RunLane } from "./run-journal";
import { readSyncView, type SyncView } from "./save-sync";
import type { SavedGist } from "./sketch-saver";
import {
  isAiInvolvement,
  type AiInvolvement,
} from "../../lib/sketches/ai-involvement";
import type { ModerationHold } from "../../lib/moderation/report";
import type { ListingHold } from "../../lib/sketches/fingerprint";
import {
  readAboutParent,
  type SketchAboutParent,
} from "../../lib/sketches/sketch-about";
import {
  readListingHold,
  readModerationHold,
  readPublicity,
  type Publicity,
} from "./visibility-change";

const t = editorMessages(pageLocale());

/** 開き直すときに最初に見せるファイル。 */
const PREFERRED_ACTIVE_FILE = "sketch.js";

/** 保存前の新規の置き場の ID を載せる URL の欄 (ADR 0113 決定 1)。 */
const DRAFT_PARAM = "draft";

/** 置き場の ID として受け付ける形 (`crypto.randomUUID()` が振る形を含む)。 */
const DRAFT_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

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
  // 保存前の新規の印は外す。作品の置き場へ移ったので、もう指す先が無い (ADR 0113 決定 1)。
  url.searchParams.delete(DRAFT_PARAM);
  url.searchParams.delete(NEW_PARAM);
  url.searchParams.delete(BACKSTAGE_PARAM);
  window.history.replaceState(null, "", url.href);
}

/**
 * URL を保存前の新規の置き場 (`?draft=<ID>`) にする (ADR 0113 決定 1)。読み直すと、
 * そのタブの中身が戻る。
 *
 * 作品 ID と新規の印は外す。新規の印を残すと、書き始めた後の読み直しでも下書きを
 * 戻さずにテンプレートから始まる。履歴は積まない。
 */
export function showDraftIdInUrl(newId: string): void {
  const url = new URL(window.location.href);
  url.searchParams.set(DRAFT_PARAM, newId);
  url.searchParams.delete(SKETCH_PARAM);
  url.searchParams.delete(NEW_PARAM);
  window.history.replaceState(null, "", url.href);
}

/** 保存前の下書きを戻さず、テンプレートから書き始める URL の印 (ADR 0115 決定 4)。 */
const NEW_PARAM = "new";

/**
 * 下書きを戻さずにテンプレートから書き始める入口。
 *
 * 人に見せる入口は置かない。保存前の新規の下書きを捨てた後に移る先で、何も付けない
 * `/edit` は書きかけを黙って戻す (閉じたタブの書きかけの受け皿 — ADR 0113 決定 5)。
 */
export const NEW_SKETCH_PATH = `/edit?${NEW_PARAM}`;

/** 保存前の新規が、エディタに当てる初めてのスケッチである印 (#491)。作品にすると外れる。 */
const BACKSTAGE_PARAM = "backstage";

/** 開いたら見せるファイルの名前 (#1585)。開いた後は外す。 */
const FILE_PARAM = "file";

/** 開いたら `fileName` を見せる URL にする。 */
export function withFile(path: string, fileName: string): string {
  return `${path}${path.includes("?") ? "&" : "?"}${FILE_PARAM}=${encodeURIComponent(fileName)}`;
}

/** 見せてほしいファイルの名前を受け取り、URL から外す。無ければ null。 */
export function takeFileFromUrl(): string | null {
  const url = new URL(window.location.href);
  const name = url.searchParams.get(FILE_PARAM);
  if (name === null) return null;
  url.searchParams.delete(FILE_PARAM);
  window.history.replaceState(window.history.state, "", url.href);
  return name;
}

/** エディタに当てる初めてのスケッチを書き始める URL。 */
export const NEW_BACKSTAGE_PATH = `/edit?${NEW_PARAM}&${BACKSTAGE_PARAM}`;

export function isNewBackstage(search: string): boolean {
  return new URLSearchParams(search).has(BACKSTAGE_PARAM);
}

/**
 * URL が保存前の新規について何を求めているか (ADR 0113)。作品を指していれば (`?sketch=`)
 * そちらを開くので、ここは作品を開けなかったときと作品を指していないときに使う。
 *
 * 新規の印 (`?new`) は置き場の ID より強い。下書きを捨てて移ってきた印だから。
 * 形の崩れた ID は付いていないものとして扱う (置き場のキーに素性の知れない値を混ぜない)。
 */
export function draftRequestFromUrl(search: string): DraftRequest {
  const params = new URLSearchParams(search);
  if (params.has(NEW_PARAM)) return { kind: "fresh" };
  const newId = params.get(DRAFT_PARAM);
  if (newId !== null && DRAFT_ID_PATTERN.test(newId)) {
    return { kind: "draft", newId };
  }
  return { kind: "latest" };
}

/**
 * 中身が既定のテンプレートのままか。
 *
 * 保存前の新規の下書きを捨てる前に確認が要るかの判断 (ADR 0113 決定 4 と同じ基準)。
 * 名前は自動で振られるので比べない。
 */
export function isDefaultSketch(files: SketchFiles): boolean {
  const names = Object.keys(files);
  const defaults = Object.keys(DEFAULT_SKETCH_FILES);
  return (
    names.length === defaults.length &&
    defaults.every((name) => files[name] === DEFAULT_SKETCH_FILES[name])
  );
}

export interface OpenedSketch {
  readonly gist: SavedGist | null;
  /** Gist から読んだ中身。まだ一度も保存していなければ null。 */
  readonly files: SketchFiles | null;
  /** 中身を読めなかったファイル名 (大きすぎるか、テキストでないもの)。 */
  readonly truncated: readonly string[];
  /** Gist のファイルが 300 を超え、読み込めたのがその一部か (#1192)。読めなければ false。 */
  readonly fileListIncomplete: boolean;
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
  /** AI の関与の申告 (#458 / ADR 0071)。未申告・読めなければ null。 */
  readonly aiInvolvement: AiInvolvement | null;
  /** 派生の「何を変えたか」(#1386)。派生でない作品は null (欄を出さない)。 */
  readonly remixNote: string | null;
  /**
   * 「情報」の行の元 (#541 / ADR 0083)。最後に中身へ手を入れた時刻
   * (エポックミリ秒)。読めなければ null (行を出さない)。
   */
  readonly updatedAt: number | null;
  /** 作者の login (開いている本人)。読めなければ null。 */
  readonly ownerLogin: string | null;
  /**
   * スタジオに結び付いた作品か (#858 / ADR 0131)。限定公開の作品で、所属者にだけ見せる
   * ライブを始められるかに使う。読めなければ false (始められない側に倒す)。
   */
  readonly studioTied: boolean;
  /**
   * 「作業中を見せ合う」コレクションで結び付いた作品か (#859)。読めなければ false
   * (「この回はスタジオに見せない」を出さない — サーバは結び付きを確かめて立てる)。
   */
  readonly studioShared: boolean;
  /** 派生元。派生でない・読めなければ null。出し分けはサーバが済ませている。 */
  readonly parent: SketchAboutParent | null;
  /** 一覧に載せない理由 (#551 / ADR 0084)。載せてよい・読めなければ null。 */
  readonly listingHold: ListingHold | null;
  /** 運営の処分 (#451 / ADR 0085)。外していない・読めなければ null。 */
  readonly moderationHold: ModerationHold | null;
  /**
   * 今のサムネイルの識別子 (#891 / ADR 0134)。無い・読めなければ null。作品情報の
   * 「サムネイル」の行に出し、保存の着地で自動で撮るか (無いときだけ) を決める。
   */
  readonly thumbnailId: string | null;
  /** 動くサムネイルがあるか (#891)。無いときだけ、公開作品の保存の着地で自動で撮る。 */
  readonly hasMotion: boolean;
  /**
   * Gist へ後から送る作品の、開いた時点の同期の様子 (#1041)。未同期の版の数と止めた理由。
   * 同期していない・読めなければ null。
   */
  readonly sync: SyncView | null;
}

/**
 * 作品を開けなかった理由の種類 (#546)。
 *
 * - `unauthorized`: ログインしていない (401)
 * - `not_found`: 無い作品か、他人の作品 (404 — 持ち主でなければ有無も明かさない)
 * - `needs_beta`: この版では扱えない機能を使っている (#1237)。保存しても断られる
 * - `unavailable`: 届かなかった・サーバが失敗した。自分の作品が一時的に読めないだけかもしれない
 */
export type SketchLoadFailure =
  "unauthorized" | "not_found" | "needs_beta" | "unavailable";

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
    throw new SketchLoadError(t.loadOffline);
  }

  if (response.status === 401) {
    throw new SketchLoadError(t.loadNeedsLogin, "unauthorized");
  }
  if (response.status === 404) {
    throw new SketchLoadError(t.loadNotFound, "not_found");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new SketchLoadError(
      apiMessage(body) ?? t.loadFailed,
      body?.error === "needs_beta" ? "needs_beta" : "unavailable"
    );
  }

  const body = (await response.json()) as {
    gist?: SavedGist | null;
    files?: SketchFiles | null;
    truncated?: string[];
    fileListIncomplete?: unknown;
    sketch?: {
      title?: string;
      description?: string;
      currentRevision?: string | null;
      deliveryBlockedAt?: number | null;
      deliveryBlockedRevision?: string | null;
      gistDeletedAt?: number | null;
      liveReactions?: unknown;
      aiInvolvement?: unknown;
      forkedFromSketchId?: unknown;
      remixNote?: unknown;
      updatedAt?: unknown;
      thumbnailRevision?: unknown;
      motionThumbnail?: unknown;
    } | null;
    tags?: unknown;
    sync?: unknown;
    about?: {
      ownerLogin?: unknown;
      parent?: unknown;
      studioTied?: unknown;
      studioShared?: unknown;
    } | null;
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
    fileListIncomplete: body.fileListIncomplete === true,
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
    aiInvolvement: isAiInvolvement(body.sketch?.aiInvolvement)
      ? body.sketch.aiInvolvement
      : null,
    remixNote: readRemixNote(body.sketch),
    updatedAt:
      typeof body.sketch?.updatedAt === "number" ? body.sketch.updatedAt : null,
    ownerLogin:
      typeof body.about?.ownerLogin === "string" ? body.about.ownerLogin : null,
    parent: readAboutParent(body.about?.parent),
    studioTied: body.about?.studioTied === true,
    studioShared: body.about?.studioShared === true,
    listingHold: readListingHold(body.sketch),
    moderationHold: readModerationHold(body.sketch),
    thumbnailId: readThumbnailId(body.sketch?.thumbnailRevision),
    hasMotion:
      typeof body.sketch?.motionThumbnail === "object" &&
      body.sketch.motionThumbnail !== null,
    sync: readSyncView(body.sync),
  };
}

/** 派生の「何を変えたか」。派生でない作品と、読めない応答では null。 */
function readRemixNote(
  sketch:
    | { readonly forkedFromSketchId?: unknown; readonly remixNote?: unknown }
    | null
    | undefined
): string | null {
  if (typeof sketch?.forkedFromSketchId !== "string") return null;
  return typeof sketch.remixNote === "string" ? sketch.remixNote : null;
}

/** 今のサムネイルの識別子。形の合わない値は無いものとして扱う (自動で撮り直す側に倒す)。 */
function readThumbnailId(value: unknown): string | null {
  return typeof value === "string" && parseThumbnailId(value) !== null
    ? value
    : null;
}

export interface StartingPointInput {
  /** URL が指している作品。無ければ新規。 */
  readonly sketchId: string | null;
  readonly draft: SketchDraft | null;
  /**
   * Gist から読んだ中身。読めなかった・保存前なら null。保存前でも、教材を書き換えるとき
   * (#1425) は元の作品の中身。
   */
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
 * 前に開いたタブが送り切れなかった列 (#1228) がある作品の、手元の最新の中身。
 *
 * ふつうは下書きの方が新しい (打つたびに書き、列があるうちは消さない)。下書きを書く前に落ちた・
 * 別のタブが下書きを書き換えたときに備えて、列の最後の版と比べて新しい方を採る。どちらでも
 * 編集元はその列の編集元にする — 続きはその上に送られていく。
 */
export function draftFromLeftRuns(
  left: RunLane,
  draft: SketchDraft | null
): SketchDraft | null {
  const baseRevision = left.gist.revision;
  const last = left.runs.at(-1);
  if (last === undefined) return draft;
  if (draft !== null && draft.savedAt >= last.ranAt) {
    return { ...draft, baseRevision };
  }
  const { files } = last;
  return {
    files,
    activeFile:
      draft !== null && Object.hasOwn(files, draft.activeFile)
        ? draft.activeFile
        : preferredActiveFile(files),
    savedAt: last.ranAt,
    sketchId: left.sketchId,
    baseRevision,
    title: draft?.title ?? null,
    derivedFrom: null,
  };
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
