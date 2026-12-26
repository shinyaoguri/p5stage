/**
 * 帯の「情報」の行 (#541 / ADR 0083)。
 *
 * 作品ページ (SSR — `components/SketchInfoPanel.astro`) とエディタ (クライアント) が
 * **同じ並び・同じ見出し・同じ表記**で作品の情報を出すための、唯一の定義。項目を足す・
 * 並べ替える・言い換えるときはここだけを直す。
 *
 * ここは純ロジックで、DOM にも D1 にも触れない。描き方 (時刻を閲覧者のタイムゾーンで
 * 描き直す・リンクを新しいタブで開く) は描く側が行の種類を見て決める。
 */

import {
  aiInvolvementDescription,
  aiInvolvementLabel,
  type AiInvolvement,
} from "./ai-involvement";
import { sketchPath, userPath } from "./content";
import type { ListingHold } from "./fingerprint";
import { LICENSE_NAME, LICENSE_SHORT_NAME, LICENSE_URL } from "./license";
import type { Visibility } from "./sketch";
import type { Locale } from "../i18n/locale";
import { sketchMessages } from "../i18n/sketch";
import { formatDateTime, SERVER_TIME_ZONE } from "../time/date-time";

type Messages = ReturnType<typeof sketchMessages>;

/** 一覧に載らない理由を、作者に向けて言う短い句 (#551 / ADR 0084)。 */
export function listingHoldReason(
  hold: ListingHold,
  locale: Locale = "ja"
): string {
  const t = sketchMessages(locale);
  return hold === "template" ? t.holdTemplate : t.holdFork;
}

/**
 * 公開なのに一覧に載らない作品の、公開範囲の行に添える注意 (#551)。限定公開の注意
 * (`unlistedNote`) と同じ形で出す。持ち主にしか出さない (判定は持ち主にだけ返る)。
 */
export function listingHoldNote(
  hold: ListingHold,
  locale: Locale = "ja"
): string {
  return sketchMessages(locale).holdNote(listingHoldReason(hold, locale));
}

/**
 * 派生元の見せ方 (Phase 4-3 / #44)。
 *
 * - `public` … 題と作者を出し、作品ページへリンクする
 * - `unlisted` … 限定公開の親。**URL は出さない** — 公開の子のページはエッジキャッシュ越しに
 *   全員へ配られるので、ここで出すと「URL を知る人だけ」(要件 3.4) の前提が崩れる。親の存在
 *   までは隠さない (子から辿れる事実なので)
 * - `deleted` … 親が削除された (tombstone — ADR 0026)。系譜は黙って消さず、消えたことだけ言う
 */
export type SketchAboutParent =
  | {
      readonly kind: "public";
      readonly id: string;
      readonly title: string;
      readonly ownerLogin: string;
    }
  | { readonly kind: "unlisted" }
  | { readonly kind: "deleted" };

/** `describeParent` に渡す親の作品。D1 から引いた行の一部。 */
export interface ParentSketch {
  readonly id: string;
  readonly title: string;
  readonly ownerLogin: string;
  readonly visibility: Visibility;
}

/** 引いた親の作品 (削除されていれば null) を、見せ方に直す。 */
export function describeParent(parent: ParentSketch | null): SketchAboutParent {
  if (parent === null) return { kind: "deleted" };
  if (parent.visibility !== "public") return { kind: "unlisted" };
  return {
    kind: "public",
    id: parent.id,
    title: parent.title,
    ownerLogin: parent.ownerLogin,
  };
}

/** 帯の「情報」に並べる作品のデータ。題・説明・タグはパネルの頭に別に出す。 */
export interface SketchAbout {
  readonly ownerLogin: string;
  /** エポックミリ秒。 */
  readonly updatedAt: number;
  readonly visibility: Visibility;
  /** null は未申告 (ADR 0071)。 */
  readonly aiInvolvement: AiInvolvement | null;
  /** 派生でない作品は null。 */
  readonly parent: SketchAboutParent | null;
}

/** 行の種類。描く側が要素の id と描き方を決める手がかり。 */
export type SketchFactKey =
  "owner" | "updated" | "visibility" | "license" | "ai-involvement" | "parent";

/** 帯の「情報」の 1 行。 */
export interface SketchFact {
  readonly key: SketchFactKey;
  /** 見出し (`<dt>`)。 */
  readonly label: string;
  /** 見せる文字。`time` があるときは描く側が時刻で置き換える (サーバでの姿)。 */
  readonly text: string;
  /** リンク先。無ければ文字だけ。 */
  readonly href?: string;
  /** p5stage の外へ出るリンク (新しいタブで開き、`rel="license"` を添える)。 */
  readonly external?: boolean;
  /** 乗せたときに出す説明。 */
  readonly title?: string;
  /** 未指定・未申告を控えめに見せる。 */
  readonly muted?: boolean;
  /** 時刻の行 (エポックミリ秒)。 */
  readonly time?: number;
  /** リンクの後ろに続ける文字 (派生元の「(作者) から派生」)。 */
  readonly suffix?: string;
}

/** 公開範囲の名前。 */
export function visibilityLabel(
  visibility: Visibility,
  locale: Locale = "ja"
): string {
  return sketchMessages(locale)[visibility];
}

/** 公開範囲の説明 (乗せたときに出す)。 */
export function visibilityDescription(
  visibility: Visibility,
  locale: Locale = "ja"
): string {
  const t = sketchMessages(locale);
  return visibility === "public" ? t.publicNote : t.unlistedNote;
}

/**
 * ライセンスの行。すべての作品が CC BY 4.0 なので、作品ごとの値を読まない (ADR 0098)。
 * 行そのものは残す — 外でどう使ってよいかを、作品を見た人がその場で辿れるように。
 */
const licenseFact = (t: Messages): SketchFact => ({
  key: "license",
  label: t.license,
  text: LICENSE_SHORT_NAME,
  href: LICENSE_URL,
  external: true,
  title: `${LICENSE_NAME} — ${t.licensePlain}`,
});

/** AI の関与の行。作者の自己申告で p5stage は確かめないので、説明で必ずそう断る。 */
function aiInvolvementFact(
  value: AiInvolvement | null,
  locale: Locale
): SketchFact {
  const t = sketchMessages(locale);
  if (value === null) {
    return {
      key: "ai-involvement",
      label: t.ai,
      text: t.aiUndeclared,
      title: t.aiUndeclaredNote,
      muted: true,
    };
  }
  return {
    key: "ai-involvement",
    label: t.ai,
    text: aiInvolvementLabel(value, locale),
    title: t.aiDeclared(aiInvolvementDescription(value, locale)),
  };
}

/** 派生元の行。 */
function parentFact(parent: SketchAboutParent, t: Messages): SketchFact {
  switch (parent.kind) {
    case "public":
      return {
        key: "parent",
        label: t.parent,
        text: parent.title,
        href: sketchPath(parent.ownerLogin, parent.id),
        suffix: t.parentAuthor(parent.ownerLogin),
      };
    case "unlisted":
      return { key: "parent", label: t.parent, text: t.parentUnlisted };
    case "deleted":
      return {
        key: "parent",
        label: t.parent,
        text: t.parentDeleted,
      };
  }
}

/** パネルの頭で題の下に添える 1 行 (作者 · 更新)。 */
export interface SketchByline {
  readonly owner: SketchFact;
  readonly updated: SketchFact;
}

/**
 * 題の下に添える作者と更新 (#549)。行として並べず、題と一緒に「誰がいつ」を 1 行で言う
 * (設定ドロワーと同じ行の形にそろえたとき、作品そのものの名乗りは頭に寄せた)。
 */
export function sketchByline(
  about: SketchAbout,
  locale: Locale = "ja"
): SketchByline {
  const t = sketchMessages(locale);
  return {
    owner: {
      key: "owner",
      label: t.author,
      text: about.ownerLogin,
      href: userPath(about.ownerLogin),
    },
    updated: {
      key: "updated",
      label: t.updatedAt,
      // サーバでの姿 (JST)。描く側が閲覧者のタイムゾーンで描き直す (#230)。
      text: formatDateTime(about.updatedAt, SERVER_TIME_ZONE, locale),
      time: about.updatedAt,
    },
  };
}

/**
 * 帯の「情報」の行を、見せる順に組む。
 *
 * 並びは 公開範囲・ライセンス・AI の関与・派生元 (ADR 0079 決定 2 の並びに ADR 0083 で
 * 公開範囲を足し、#549 で作者と更新を題の下の `sketchByline` へ移した)。派生でない作品には
 * 派生元の行を出さない。
 */
export function sketchFacts(
  about: SketchAbout,
  locale: Locale = "ja"
): SketchFact[] {
  const t = sketchMessages(locale);
  const facts: SketchFact[] = [
    {
      key: "visibility",
      label: t.visibility,
      text: visibilityLabel(about.visibility, locale),
      title: visibilityDescription(about.visibility, locale),
    },
    licenseFact(t),
    aiInvolvementFact(about.aiInvolvement, locale),
  ];
  if (about.parent !== null) facts.push(parentFact(about.parent, t));
  return facts;
}

/**
 * API の応答から派生元を読む (エディタ — `scripts/sketch/open-sketch.ts`)。形が違えば null
 * (派生でない作品と同じく行を出さない)。応答の形を信じ切らない (他の項目と同じ扱い)。
 */
export function readAboutParent(value: unknown): SketchAboutParent | null {
  if (typeof value !== "object" || value === null) return null;
  const source = value as Record<string, unknown>;
  if (source.kind === "unlisted") return { kind: "unlisted" };
  if (source.kind === "deleted") return { kind: "deleted" };
  if (
    source.kind === "public" &&
    typeof source.id === "string" &&
    typeof source.title === "string" &&
    typeof source.ownerLogin === "string"
  ) {
    return {
      kind: "public",
      id: source.id,
      title: source.title,
      ownerLogin: source.ownerLogin,
    };
  }
  return null;
}
