/**
 * 利用者が持つコレクション (#1526 / ADR 1526) の形と、送られた値の読み取り。
 *
 * 題と説明の決まりはスタジオのコレクションと同じ (`lib/studios/input.ts`)。締切・賞・見せ合いなど、
 * 集団のための設定は持たない (ADR 0132 決定 2)。
 */

import { isSketchId } from "../sketches/id";
import { userPath } from "../sketches/content";
import type { ModerationHold } from "../moderation/report";
import type { Visibility } from "../sketches/sketch";
import {
  asObject,
  multiLine,
  oneLine,
  parseSketchReference,
  STUDIO_TITLE_MAX_LENGTH,
  StudioInputError,
} from "../studios/input";

/** 1 つのコレクションに置ける作品の数。 */
export const COLLECTION_ITEMS_MAX = 200;

export interface UserCollection {
  readonly id: string;
  readonly ownerId: number;
  readonly ownerLogin: string;
  readonly title: string;
  readonly description: string;
  readonly visibility: Visibility;
  /** 運営の処分 (#1540)。`hidden` は持ち主にしか返らない。 */
  readonly moderationHold: ModerationHold | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/** 書き換える項目。送られていないものは変えない。 */
export interface UserCollectionChanges {
  readonly title?: string;
  readonly description?: string;
  readonly visibility?: Visibility;
  /** 並べる順。ここに無い作品は、今の順のまま後ろに続く。 */
  readonly order?: readonly string[];
  /** 外す作品。 */
  readonly remove?: readonly string[];
}

export function userCollectionsPath(login: string): string {
  return `${userPath(login)}/collections`;
}

export function userCollectionPath(login: string, id: string): string {
  return `${userCollectionsPath(login)}/${encodeURIComponent(id)}`;
}

function readTitle(value: unknown): string {
  const title = oneLine(value, "タイトル", STUDIO_TITLE_MAX_LENGTH);
  if (title === "") throw new StudioInputError("タイトルを入れてください");
  return title;
}

function readSketchIds(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length > COLLECTION_ITEMS_MAX ||
    !value.every((id) => typeof id === "string" && isSketchId(id)) ||
    new Set(value).size !== value.length
  ) {
    throw new StudioInputError("作品の ID を重なりなく並べてください");
  }
  return value as string[];
}

export function parseNewCollection(body: unknown): { readonly title: string } {
  return { title: readTitle(asObject(body).title) };
}

export function parseCollectionChanges(body: unknown): UserCollectionChanges {
  const { title, description, visibility, order, remove } = asObject(body);
  if (
    visibility !== undefined &&
    visibility !== "public" &&
    visibility !== "unlisted"
  ) {
    throw new StudioInputError("公開範囲を確かめてください");
  }
  return {
    ...(title === undefined ? {} : { title: readTitle(title) }),
    ...(description === undefined
      ? {}
      : { description: multiLine(description) }),
    ...(visibility === undefined ? {} : { visibility }),
    ...(order === undefined ? {} : { order: readSketchIds(order) }),
    ...(remove === undefined ? {} : { remove: readSketchIds(remove) }),
  };
}

/** 足す作品。選んだ作品の ID か、貼った URL の作品。 */
export function parseAddedSketches(
  body: unknown,
  origin: string
): readonly string[] {
  const { sketches, reference } = asObject(body);
  const chosen = sketches === undefined ? [] : readSketchIds(sketches);
  const pasted =
    reference === undefined ? [] : [parseSketchReference(reference, origin)];
  const all = [...new Set([...chosen, ...pasted])];
  if (all.length === 0) throw new StudioInputError("作品を選んでください");
  return all;
}
