/**
 * 作品 (スケッチ) のメタデータと、外から来る値の検証。
 *
 * コードそのものは作者自身の Gist が正本で、ここには出てこない (ADR 0002)。
 * この層は D1 にも DOM にも触らない純ロジックにしてある。
 */

import type { MotionRef, ThumbnailLayout } from "@p5stage/shared";

import { isAiInvolvement, type AiInvolvement } from "./ai-involvement";
import type { Locale } from "../i18n/locale";
import { savingMessages } from "../i18n/saving";
import type { ModerationHold } from "../moderation/report";

import type { ListingHold } from "./fingerprint";

/**
 * 公開範囲 (要件 3.4)。
 *
 * `unlisted` は **secret gist** であって private ではない。「URL を知る人は誰でも
 * 見られる」ことを画面でも明示する必要がある。
 */
export const VISIBILITIES = ["public", "unlisted"] as const;

export type Visibility = (typeof VISIBILITIES)[number];

/** 作品 1 件。 */
export interface Sketch {
  readonly id: string;
  readonly ownerId: number;
  /** Gist の ID。器だけ作って中身をまだ書き出していない間は null。 */
  readonly gistId: string | null;
  readonly title: string;
  readonly description: string;
  readonly visibility: Visibility;
  readonly createdAt: number;
  readonly updatedAt: number;
  /**
   * 作者の最新のリビジョン (Gist の SHA)。R2 のキーになる (ADR 0011)。保存のたびに進む。
   * まだ書き出していない間は null。
   *
   * **作者以外に見せる版ではない** (#679 / ADR 0108)。編集の回に区切りが付くまで、
   * その回の版は作者以外に見せない。作者以外に見せる版は `publishedRevision` で、
   * 作者以外の経路は {@link faceOf} を通して読む。
   */
  readonly currentRevision: string | null;
  /**
   * 作者以外に見せる版 (作品の顔 — 最後に編集の回の区切りが付いた版。#679 / ADR 0108)。
   * まだ一度も区切りが付いていなければ null (作者以外にはまだ中身が無い)。
   */
  readonly publishedRevision: string | null;
  /**
   * この時刻 (ミリ秒) までに台帳 (`gist_revisions.created_at`) へ載った版は、作者以外にも
   * 見せる (#679)。区切った版の `created_at` を写したもの。null なら作者以外に見せる版は無い。
   */
  readonly sealedThrough: number | null;
  /** 最後に GitHub と突き合わせたときの ETag。条件付き GET に使う。 */
  readonly revisionEtag: string | null;
  /** 最後に突き合わせた時刻。 */
  readonly revisionCheckedAt: number | null;
  /** 作者が GitHub 側で Gist を消した時刻 (要件 6 の tombstone)。 */
  readonly gistDeletedAt: number | null;
  /**
   * 配信が断った版を検出した時刻 (#70)。断りが解けていなければ非 null。
   *
   * 断るのは「所有していない blob を参照する `assets.json`」で、断り方は
   * **版を進めない**こと。閲覧者は直前の版を見続けるので、このフラグが立っている間は
   * `currentRevision` が GitHub 側の最新より古い。
   */
  readonly deliveryBlockedAt: number | null;
  /** 断った版の SHA。作者に「どの編集が反映されていないか」を示すために持つ。 */
  readonly deliveryBlockedRevision: string | null;
  /**
   * 派生元の作品 (Phase 4-3 / #44)。フォークで作られた作品だけが持つ。
   *
   * GitHub の `Forked from` は経路によって付かない (自分の Gist は fork できない)
   * ので、**系譜はこちらが正本**。
   */
  readonly forkedFromSketchId: string | null;
  /** 派生した時点で親が配っていたリビジョン。新しい Gist 自身の SHA ではない。 */
  readonly forkedFromRevision: string | null;
  /**
   * 今のサムネイルの識別子 (Phase 4-4 / ADR 0019、識別子は ADR 0134)。
   *
   * 形は `<revision>~<撮影の印>` (印の無い古い形 `<revision>` も読める)。版は
   * `currentRevision` と同じとは限らない — 作者が選んだ 1 枚は、版が進んでも撮り直すまで
   * 指したままになる。実体は `thumbs/<sketchId>/<識別子>.png`。
   */
  readonly thumbnailRevision: string | null;
  /**
   * サムネイルを撮ったときの見え方 (UI 刷新 U-3 / ADR 0040)。測れていなければ null。
   *
   * `thumbnailRevision` のサムネイルのもので、一覧のホバー再生が「静止画と同じ見え方」で
   * 動かすのに使う。
   */
  readonly thumbnailLayout: ThumbnailLayout | null;
  /**
   * 動くサムネイル (#268 / ADR 0042) の識別子と形式。撮れていなければ null。
   *
   * `thumbnailRevision` と同じとは限らない — 動画は自動では公開作品の最初の 1 本しか撮らず、
   * 作者が長押しで撮ったときだけ差し替わる (ADR 0134)。実体は
   * `thumbs/<sketchId>/<識別子>.<mp4|webm>`。
   */
  readonly motionThumbnail: MotionRef | null;
  /**
   * 作品の顔のサムネイル (#679 / ADR 0108)。`thumbnailRevision` などは作者の最新の版の
   * もので編集中の保存で進むので、作者以外に見せるカードはこちらを読む ({@link faceOf})。
   * 区切りでコピーし、区切りの後に届いた顔の版のサムネイルは書くときに一緒に進める。
   */
  readonly publishedThumbnailRevision: string | null;
  readonly publishedThumbnailLayout: ThumbnailLayout | null;
  readonly publishedMotionThumbnail: MotionRef | null;
  /**
   * 正本の Gist が公開 (public) か。Gist がまだ無ければ null (#165)。
   *
   * 公開範囲 (`visibility`) とは別の値。新しい Gist は常に secret で作るが、取り込んだ
   * Gist・他人の公開 Gist のフォーク・以前に作った公開の Gist は公開のまま (GitHub は
   * 後から secret に戻せない)。限定公開の作品でもこれが true なら、GitHub 上では誰でも見られる。
   */
  readonly gistPublic: boolean | null;
  /**
   * いいねの件数 (#201 / ADR 0033)。行から数え直して持つキャッシュ列で、最大 60 秒古い
   * HTML に載る。「自分が押したか」はここに無い (人ごとに違う値をキャッシュに載せない)。
   */
  readonly likeCount: number;
  /**
   * ライブが始まった時刻 (#205 / ADR 0037)。ライブでなければ null。
   *
   * 「ライブ」は**作者が公開作品をエディタで開いている間** (= 作者として同期チャネルに
   * 繋いでいる間)。繋いでいるかを知っているのは Durable Object だけなので、始まりと
   * 終わりだけをここへ書き戻してある。限定公開・未保存・凍結した作品では立たない
   * (`lib/live/presence.ts` の `canBroadcast`)。
   */
  readonly liveSince: number | null;
  /**
   * スタジオの所属者にだけ見せるライブが始まった時刻 (#858 / ADR 0131)。見せていなければ null。
   *
   * 公開のライブ (`liveSince`) とは別の旗。限定公開でスタジオに結び付いた作品
   * (ADR 0090 決定 2) を、作者がライブにしている間だけ立つ。公開の一覧・棚・ライブの印
   * (`showsLiveMark`) はこの旗を見ない。
   */
  readonly studioLiveSince: number | null;
  /**
   * スタジオのライブが、コレクションの「作業中を見せ合う」で自動で立った回か (#859)。
   * 旗 (`studioLiveSince`) が立っていなければ意味を持たない。自動の回は公開作品にも立ち、
   * 見せる相手は見せ合うコレクションで結び付いた所属者だけ (`live-tie.ts` の `seesStudioLive`)。
   */
  readonly studioLiveAuto: boolean;
  /**
   * ライブ中に閲覧者からのリアクションを受け付けるか (#206 / ADR 0039)。作品ごとの設定で、
   * 既定は false。ライブでない間も値は残る (ライブをまたいで覚える)。
   */
  readonly liveReactions: boolean;
  /**
   * AI の関与の度合い (#458 / ADR 0071)。作者の自己申告で、null は「未申告」。
   * 派生・取り込みでは引き継がず null から始まる。Gist のタイトルファイルに 1 行で写す。
   */
  readonly aiInvolvement: AiInvolvement | null;
  /**
   * 派生した人が書く「何を変えたか」の一言 (#1386 / ADR 0146)。系譜の線に添える。空文字は
   * 書いていない。派生でない作品は持てず、さらに派生しても引き継がない。
   */
  readonly remixNote: string;
  /**
   * 一覧に載せない理由 (`listing_hold` — #450 / ADR 0084)。中身が既定のテンプレートのまま
   * (`template`)・派生した時点から変えていない (`unchanged_fork`) なら値を持ち、公開でも
   * 一覧・検索・ライブの棚に出ない。null は載せてよい。
   *
   * **持ち主にだけ返す** (#551)。他人に返すと「派生しただけ」が外から分かる
   * (`sketchForViewer` が落とす)。
   */
  readonly listingHold: ListingHold | null;
  /**
   * 運営の処分 (`moderation_hold` — #451 / ADR 0085)。通報がたまって仮に外している
   * (`pending`)・運営が外すと決めた (`hidden`) なら値を持ち、公開でも一覧に出ない。
   * 保存では動かない。
   *
   * **持ち主にだけ返す**。他人に返すと、通報を受けていることが外から分かる
   * (`sketchForViewer` が落とす)。
   */
  readonly moderationHold: ModerationHold | null;
  /**
   * 中身を開くのに要る機能 (#1237 / ADR 1214)。印が無ければ null。扱えるかは
   * `lib/release/required-feature.ts` が決める。
   */
  readonly requiredFeature: string | null;
}

/**
 * 作者以外に見せる姿 (作品の顔 — #679 / ADR 0108)。
 *
 * 作者の最新 (`currentRevision`・サムネイル) を、最後に区切りが付いた時点のものに
 * 差し替える。作品ページ・一覧のカード・作者以外への API の応答など、**作者以外に
 * 見せる経路はこれを通す**。作者向けの経路 (エディタ・保存・サムネイルの照合) は通さない。
 */
export function faceOf<T extends Sketch>(sketch: T): T {
  return {
    ...sketch,
    currentRevision: sketch.publishedRevision,
    thumbnailRevision: sketch.publishedThumbnailRevision,
    thumbnailLayout: sketch.publishedThumbnailLayout,
    motionThumbnail: sketch.publishedMotionThumbnail,
  };
}

/**
 * 作者の最新を作品の顔として扱う形 (ライブ中の作品ページ — #679 / ADR 0108)。
 *
 * ライブは作者が作業中を見せると選んだ状態なので、編集の回の途中の版も見せる。顔を
 * 読む経路 ({@link faceOf}・`planDelivery`) にそのまま渡せるよう、顔の列を最新で埋める。
 */
export function latestAsFace<T extends Sketch>(sketch: T): T {
  return {
    ...sketch,
    publishedRevision: sketch.currentRevision,
    publishedThumbnailRevision: sketch.thumbnailRevision,
    publishedThumbnailLayout: sketch.thumbnailLayout,
    publishedMotionThumbnail: sketch.motionThumbnail,
  };
}

/**
 * 作者以外に見せてよい版か (台帳の時刻で決める — #679)。区切りの時刻までに台帳へ
 * 載った版だけ。区切りが一度も付いていなければ見せない。
 */
export function isSealedAt(
  sketch: Pick<Sketch, "sealedThrough">,
  createdAt: number
): boolean {
  return sketch.sealedThrough !== null && createdAt <= sketch.sealedThrough;
}

/** 一覧に載せない理由として読める値か。 */
export function isListingHold(value: unknown): value is ListingHold {
  return value === "template" || value === "unchanged_fork";
}

/** 派生の出どころ。作品を作るときに一緒に刻む。 */
export interface SketchLineage {
  readonly sketchId: string;
  readonly revision: string;
  /**
   * 派生してできた子の最初の版の中身の指紋 (`forked_from_digest` — #450 / ADR 0084)。
   * 子の版がこれと同じ間は「何も変えていない派生」として一覧に載せない。
   */
  readonly digest: string;
  /** 写した中身を開くのに要る機能 (#1237)。元の作品の印を引き継ぐ。 */
  readonly requiredFeature?: string | null;
  /** 同じ作者が同じ版から作った作品があれば、作らない (#1230)。 */
  readonly once?: boolean;
}

/** 作品と、その作者の見せる情報。作品ページが要るのはこの形。 */
export interface SketchWithOwner extends Sketch {
  readonly ownerLogin: string;
  readonly ownerAvatarUrl: string | null;
}

/** タイトルの上限。Gist のファイル名にも使うので、極端に長い値を持ち込ませない。 */
export const TITLE_MAX_LENGTH = 100;

/** 説明の上限。作品ページに出る程度の長さに留める。 */
export const DESCRIPTION_MAX_LENGTH = 2000;

/** 「何を変えたか」の上限。系譜の線の上に、数行で収まる長さ。 */
export const REMIX_NOTE_MAX_LENGTH = 40;

/** タイトルが空のときに使う名前。名前を付けずに保存できるようにするため。 */
// eslint-disable-next-line p5stage/both-languages -- 画面は空の題を送らない。API を直に呼んだときだけの控え
export const DEFAULT_TITLE = "無題のスケッチ";

/** 入力が受け付けられなかった理由。利用者に見せる文言にする。 */
export class SketchInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SketchInputError";
  }
}

export function isVisibility(value: unknown): value is Visibility {
  return (
    typeof value === "string" && VISIBILITIES.includes(value as Visibility)
  );
}

/**
 * タイトルを整える。
 *
 * 前後の空白を落とし、空なら既定の名前にする。改行は 1 行の表示を崩すので空白に潰す
 * (弾くのではなく直す — 貼り付けで改行が混ざるのは普通のことなので)。
 */
export function normalizeTitle(value: unknown): string {
  if (value === undefined || value === null) return DEFAULT_TITLE;
  if (typeof value !== "string") {
    throw new SketchInputError("タイトルは文字列で指定してください");
  }

  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed === "") return DEFAULT_TITLE;
  if (collapsed.length > TITLE_MAX_LENGTH) {
    throw new SketchInputError(
      `タイトルは ${TITLE_MAX_LENGTH} 文字以内にしてください`
    );
  }
  return collapsed;
}

/** 説明を整える。改行は意味を持つので残し、前後の空白だけ落とす。 */
export function normalizeDescription(value: unknown, locale: Locale): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new SketchInputError("説明は文字列で指定してください");
  }

  const trimmed = value.trim();
  if (trimmed.length > DESCRIPTION_MAX_LENGTH) {
    throw new SketchInputError(
      savingMessages(locale).descriptionTooLong(DESCRIPTION_MAX_LENGTH)
    );
  }
  return trimmed;
}

/**
 * 公開範囲を読む。
 *
 * 既定は `unlisted`。**公開は明示的な選択でなければならない** (黙って公開になる方向へ
 * 倒さない)。
 */
export function normalizeVisibility(value: unknown): Visibility {
  if (value === undefined || value === null) return "unlisted";
  if (!isVisibility(value)) {
    throw new SketchInputError("公開範囲の指定が不正です");
  }
  return value;
}

/** 新規作成で受け取る値。 */
export interface SketchInput {
  readonly title: string;
  readonly description: string;
  readonly visibility: Visibility;
}

/** 外から来た JSON を、作成に使える形へ整える。 */
export function parseSketchInput(body: unknown): SketchInput {
  if (typeof body !== "object" || body === null) {
    throw new SketchInputError("本文が不正です");
  }

  const source = body as Record<string, unknown>;
  return {
    title: normalizeTitle(source.title),
    description: normalizeDescription(source.description, "ja"),
    visibility: normalizeVisibility(source.visibility),
  };
}

/**
 * 更新で受け取る値。指定されたものだけを差し替える。
 *
 * ライセンスはここに入れない。すべての作品が CC BY 4.0 で、変えられない (ADR 0098)。
 */
export interface SketchPatch {
  readonly title?: string;
  readonly description?: string;
  readonly visibility?: Visibility;
  /**
   * AI の関与の度合い。null は「未申告へ戻す」。Gist のタイトルファイルへの書き出しは
   * 作品名と同じく、エディタが後から呼ぶ `POST .../gist-title` が持つ (ADR 0071)。
   */
  readonly aiInvolvement?: AiInvolvement | null;
  /** 「何を変えたか」。派生でない作品に書こうとしたら、受け取った側が断る。 */
  readonly remixNote?: string;
}

/** 「何を変えたか」を 1 行に整える。空にすれば消える。 */
export function normalizeRemixNote(value: unknown, locale: Locale): string {
  if (value === null) return "";
  if (typeof value !== "string") {
    throw new SketchInputError("何を変えたかは文字列で指定してください");
  }
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length > REMIX_NOTE_MAX_LENGTH) {
    throw new SketchInputError(
      savingMessages(locale).remixNoteTooLong(REMIX_NOTE_MAX_LENGTH)
    );
  }
  return line;
}

/** AI の関与の度合い。null (未申告) か、選べる値だけを受け付ける。 */
export function normalizeAiInvolvement(value: unknown): AiInvolvement | null {
  if (value === null) return null;
  if (!isAiInvolvement(value)) {
    throw new SketchInputError("AI の関与の度合いが不正です");
  }
  return value;
}

/**
 * 外から来た JSON を、更新に使える形へ整える。
 *
 * **キーが無いこと**と **null が入っていること**を区別する。前者は「触らない」、
 * 後者は「既定に戻す」の意味になる。
 */
export function parseSketchPatch(body: unknown): SketchPatch {
  if (typeof body !== "object" || body === null) {
    throw new SketchInputError("本文が不正です");
  }

  const source = body as Record<string, unknown>;
  const patch: {
    title?: string;
    description?: string;
    visibility?: Visibility;
    aiInvolvement?: AiInvolvement | null;
    remixNote?: string;
  } = {};

  if ("title" in source) patch.title = normalizeTitle(source.title);
  if ("description" in source) {
    patch.description = normalizeDescription(source.description, "ja");
  }
  if ("visibility" in source) {
    patch.visibility = normalizeVisibility(source.visibility);
  }
  if ("aiInvolvement" in source) {
    patch.aiInvolvement = normalizeAiInvolvement(source.aiInvolvement);
  }
  if ("remixNote" in source) {
    patch.remixNote = normalizeRemixNote(source.remixNote, "ja");
  }

  if (Object.keys(patch).length === 0) {
    throw new SketchInputError("変更する項目がありません");
  }
  return patch;
}
