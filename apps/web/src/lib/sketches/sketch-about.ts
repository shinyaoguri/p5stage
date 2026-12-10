/**
 * 「作品について」の行 (#541 / ADR 0083)。
 *
 * 作品ページ (SSR — `components/SketchAboutDrawer.astro`) とエディタ (クライアント) が
 * **同じ並び・同じ見出し・同じ表記**で作品の情報を出すための、唯一の定義。項目を足す・
 * 並べ替える・言い換えるときはここだけを直す。
 *
 * ここは純ロジックで、DOM にも D1 にも触れない。描き方 (時刻を閲覧者のタイムゾーンで
 * 描き直す・リンクを新しいタブで開く) は描く側が行の種類を見て決める。
 */

import {
  AI_INVOLVEMENT_UNDECLARED_LABEL,
  aiInvolvementDescription,
  aiInvolvementLabel,
  type AiInvolvement,
} from "./ai-involvement";
import { sketchPath, userPath } from "./content";
import type { ListingHold } from "./fingerprint";
import {
  licenseName,
  licenseShortName,
  licenseUrl,
  type License,
} from "./license";
import type { Visibility } from "./sketch";
import { formatDateTime, SERVER_TIME_ZONE } from "../time/date-time";

/** ドロワーの見出し。開くボタンの名前にも使う。 */
export const SKETCH_ABOUT_HEADING = "作品について";

/** 限定公開の意味。帯の札とドロワーの注意書きが同じ言葉を使う。 */
export const UNLISTED_NOTE =
  "この URL を知っている人は誰でも見られます (非公開ではありません)";

/** 一覧に載らない理由を、作者に向けて言う短い句 (#551 / ADR 0084)。 */
export function listingHoldReason(hold: ListingHold): string {
  return hold === "template"
    ? "雛形から変えていません"
    : "派生元から変えていません";
}

/**
 * 公開なのに一覧に載らない作品の、公開範囲の行に添える注意 (#551)。限定公開の注意
 * (`UNLISTED_NOTE`) と同じ形で出す。持ち主にしか出さない (判定は持ち主にだけ返る)。
 */
export function listingHoldNote(hold: ListingHold): string {
  return `このままでは一覧に載りません (${listingHoldReason(hold)})。書き換えて保存すると載ります`;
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

/** 「作品について」に並べる作品のデータ。題・説明・タグはドロワーの頭に別に出す。 */
export interface SketchAbout {
  readonly ownerLogin: string;
  /** エポックミリ秒。 */
  readonly updatedAt: number;
  readonly visibility: Visibility;
  /** null は未指定 (この仕組みより前の作品など — ADR 0044)。 */
  readonly license: License | null;
  /** null は未申告 (ADR 0071)。 */
  readonly aiInvolvement: AiInvolvement | null;
  /** 派生でない作品は null。 */
  readonly parent: SketchAboutParent | null;
}

/** 行の種類。描く側が要素の id と描き方を決める手がかり。 */
export type SketchFactKey =
  "owner" | "updated" | "visibility" | "license" | "ai-involvement" | "parent";

/** 「作品について」の 1 行。 */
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
export function visibilityLabel(visibility: Visibility): string {
  return visibility === "public" ? "公開" : "限定公開";
}

/** 公開範囲の説明 (乗せたときに出す)。 */
export function visibilityDescription(visibility: Visibility): string {
  return visibility === "public"
    ? "一覧・検索・タグのページに並びます"
    : UNLISTED_NOTE;
}

/** ライセンスの行の文字と説明。 */
function licenseFact(license: License | null): SketchFact {
  if (license === null) {
    return {
      key: "license",
      label: "ライセンス",
      text: "未指定",
      title:
        "作者がまだライセンスを選んでいません (p5stage の外で再利用してよい条件が決まっていません)",
      muted: true,
    };
  }
  return {
    key: "license",
    label: "ライセンス",
    text: licenseShortName(license),
    href: licenseUrl(license),
    external: true,
    title: licenseName(license),
  };
}

/** AI の関与の行。作者の自己申告で p5stage は確かめないので、説明で必ずそう断る。 */
function aiInvolvementFact(value: AiInvolvement | null): SketchFact {
  if (value === null) {
    return {
      key: "ai-involvement",
      label: "AI の関与",
      text: AI_INVOLVEMENT_UNDECLARED_LABEL,
      title: "作者は AI の関与を申告していません",
      muted: true,
    };
  }
  return {
    key: "ai-involvement",
    label: "AI の関与",
    text: aiInvolvementLabel(value),
    title: `AI の関与 (作者の申告): ${aiInvolvementDescription(value)}`,
  };
}

/** 派生元の行。 */
function parentFact(parent: SketchAboutParent): SketchFact {
  switch (parent.kind) {
    case "public":
      return {
        key: "parent",
        label: "派生元",
        text: parent.title,
        href: sketchPath(parent.ownerLogin, parent.id),
        suffix: ` (${parent.ownerLogin}) から派生`,
      };
    case "unlisted":
      return { key: "parent", label: "派生元", text: "限定公開の作品から派生" };
    case "deleted":
      return {
        key: "parent",
        label: "派生元",
        text: "派生元の作品は削除されました",
      };
  }
}

/** ドロワーの頭で題の下に添える 1 行 (作者 · 更新)。 */
export interface SketchByline {
  readonly owner: SketchFact;
  readonly updated: SketchFact;
}

/**
 * 題の下に添える作者と更新 (#549)。行として並べず、題と一緒に「誰がいつ」を 1 行で言う
 * (設定ドロワーと同じ行の形にそろえたとき、作品そのものの名乗りは頭に寄せた)。
 */
export function sketchByline(about: SketchAbout): SketchByline {
  return {
    owner: {
      key: "owner",
      label: "作者",
      text: about.ownerLogin,
      href: userPath(about.ownerLogin),
    },
    updated: {
      key: "updated",
      label: "更新",
      // サーバでの姿 (JST)。描く側が閲覧者のタイムゾーンで描き直す (#230)。
      text: formatDateTime(about.updatedAt, SERVER_TIME_ZONE),
      time: about.updatedAt,
    },
  };
}

/**
 * 「作品について」の行を、見せる順に組む。
 *
 * 並びは 公開範囲・ライセンス・AI の関与・派生元 (ADR 0079 決定 2 の並びに ADR 0083 で
 * 公開範囲を足し、#549 で作者と更新を題の下の `sketchByline` へ移した)。派生でない作品には
 * 派生元の行を出さない。
 */
export function sketchFacts(about: SketchAbout): SketchFact[] {
  const facts: SketchFact[] = [
    {
      key: "visibility",
      label: "公開範囲",
      text: visibilityLabel(about.visibility),
      title: visibilityDescription(about.visibility),
    },
    licenseFact(about.license),
    aiInvolvementFact(about.aiInvolvement),
  ];
  if (about.parent !== null) facts.push(parentFact(about.parent));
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
