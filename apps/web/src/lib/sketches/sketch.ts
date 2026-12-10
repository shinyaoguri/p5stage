/**
 * 作品 (スケッチ) のメタデータと、外から来る値の検証。
 *
 * コードそのものは作者自身の Gist が正本で、ここには出てこない (ADR 0002)。
 * この層は D1 にも DOM にも触らない純ロジックにしてある。
 */

import type { MotionRef, ThumbnailLayout } from "@p5stage/shared";

import { isAiInvolvement, type AiInvolvement } from "./ai-involvement";
import type { ModerationHold } from "../moderation/report";

import type { ListingHold } from "./fingerprint";
import { DEFAULT_LICENSE, isLicense, type License } from "./license";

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
   * 配信するリビジョン (Gist の SHA)。R2 のキーになる (ADR 0011)。
   * まだ書き出していない間は null。
   */
  readonly currentRevision: string | null;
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
   * サムネイルが撮れている版 (Phase 4-4 / ADR 0019)。
   *
   * `currentRevision` と同じとは限らない — 撮れないスケッチもあるので、最後に
   * 撮れた版を指したままになる。実体は `thumbs/<gistId>/<revision>.png`。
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
   * 動くサムネイル (#268 / ADR 0042) の版と形式。撮れていなければ null。
   *
   * `thumbnailRevision` と同じとは限らない — 動画は公開作品だけ・間引いて撮るので、
   * 静止画より古い版を指していることがある。実体は
   * `thumbs/<gistId>/<revision>.<mp4|webm>`。
   */
  readonly motionThumbnail: MotionRef | null;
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
   * ライブ中に閲覧者からのリアクションを受け付けるか (#206 / ADR 0039)。作品ごとの設定で、
   * 既定は false。ライブでない間も値は残る (ライブをまたいで覚える)。
   */
  readonly liveReactions: boolean;
  /**
   * 外向きのライセンス (#289 / ADR 0044)。null は「未指定」で、この列より前に保存された
   * 作品と、作者自身の `LICENSE` を持つ Gist を取り込んだ作品がこれになる (決定 5)。
   * Gist の `LICENSE` はこの値のコピー (決定 3)。
   */
  readonly license: License | null;
  /**
   * 派生した時点で親が持っていたライセンス。派生でない作品と、親が未指定だった派生は
   * null。派生の縛り (決定 4 — `licenseOptions`) の根拠で、`LICENSE` の「元の
   * ライセンス」にも書く。
   */
  readonly forkedFromLicense: License | null;
  /**
   * AI の関与の度合い (#458 / ADR 0071)。作者の自己申告で、null は「未申告」。
   * 派生・取り込みでは引き継がず null から始まる。Gist のタイトルファイルに 1 行で写す。
   */
  readonly aiInvolvement: AiInvolvement | null;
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
}

/** 一覧に載せない理由として読める値か。 */
export function isListingHold(value: unknown): value is ListingHold {
  return value === "template" || value === "unchanged_fork";
}

/** 派生の出どころ。作品を作るときに一緒に刻む。 */
export interface SketchLineage {
  readonly sketchId: string;
  readonly revision: string;
  /** その時点で親が持っていたライセンス (`forked_from_license`)。 */
  readonly license: License | null;
  /**
   * 派生してできた子の最初の版の中身の指紋 (`forked_from_digest` — #450 / ADR 0084)。
   * 子の版がこれと同じ間は「何も変えていない派生」として一覧に載せない。
   */
  readonly digest: string;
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

/** タイトルが空のときに使う名前。名前を付けずに保存できるようにするため。 */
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
export function normalizeDescription(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new SketchInputError("説明は文字列で指定してください");
  }

  const trimmed = value.trim();
  if (trimmed.length > DESCRIPTION_MAX_LENGTH) {
    throw new SketchInputError(
      `説明は ${DESCRIPTION_MAX_LENGTH} 文字以内にしてください`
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

/**
 * 新しく作る作品のライセンスを読む (#289 / ADR 0044)。
 *
 * 既定は CC BY-SA 4.0 (決定 2)。**未指定 (null) は受け付けない** — 新しく保存する作品に
 * 未指定を選ばせない (決定 5)。null を「既定に戻す」と読む `normalizeVisibility` とは
 * そこが違う。
 */
export function normalizeLicense(value: unknown): License {
  if (value === undefined) return DEFAULT_LICENSE;
  if (!isLicense(value)) {
    throw new SketchInputError("ライセンスの指定が不正です");
  }
  return value;
}

/** 新規作成で受け取る値。 */
export interface SketchInput {
  readonly title: string;
  readonly description: string;
  readonly visibility: Visibility;
  /**
   * 外向きのライセンス。null (未指定) になるのは、作者自身の `LICENSE` を持つ Gist を
   * 取り込んだときと、未指定の親から他人が派生させたときだけ。
   */
  readonly license: License | null;
}

/** 外から来た JSON を、作成に使える形へ整える。 */
export function parseSketchInput(body: unknown): SketchInput {
  if (typeof body !== "object" || body === null) {
    throw new SketchInputError("本文が不正です");
  }

  const source = body as Record<string, unknown>;
  return {
    title: normalizeTitle(source.title),
    description: normalizeDescription(source.description),
    visibility: normalizeVisibility(source.visibility),
    license: normalizeLicense(source.license),
  };
}

/**
 * 更新で受け取る値。指定されたものだけを差し替える。
 *
 * ライセンスはここに入れない。変えると Gist の `LICENSE` も書き換えることになり、
 * 派生の縛りも確かめる要があるので、専用のエンドポイント
 * (`PUT /api/sketches/:id/license`) が持つ。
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
  } = {};

  if ("title" in source) patch.title = normalizeTitle(source.title);
  if ("description" in source) {
    patch.description = normalizeDescription(source.description);
  }
  if ("visibility" in source) {
    patch.visibility = normalizeVisibility(source.visibility);
  }
  if ("aiInvolvement" in source) {
    patch.aiInvolvement = normalizeAiInvolvement(source.aiInvolvement);
  }

  if (Object.keys(patch).length === 0) {
    throw new SketchInputError("変更する項目がありません");
  }
  return patch;
}
