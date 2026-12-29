/**
 * スタジオ (#207 / #282) の作成・編集で外から来る値の検証。
 *
 * D1 にも DOM にも触らない。作品の検証 (`lib/sketches/sketch.ts`) と同じく、
 * **貼り付けで混ざりがちな揺れは直し、直せないものだけを断る**。断る文言は
 * 利用者にそのまま見せる。
 */

import { splitLocale } from "../i18n/locale";
import { SKETCH_PARAM } from "../sketches/content";
import { isSketchId } from "../sketches/id";
import type { HostChange } from "./access";
import { AWARD_MAX_LENGTH, AWARD_RANK_MAX } from "./award";
import {
  SHOW_STATES,
  SHOW_VENUE_MAX_LENGTH,
  type CollectionShow,
  type ShowState,
} from "./show";
import {
  JOIN_POLICIES,
  STUDIO_VISIBILITIES,
  type CollectionInput,
  type EntryAward,
  type JoinPolicy,
  type StudioAccessInput,
  type StudioInput,
  type StudioVisibility,
} from "./studio";

/** タイトルの上限。一覧の 1 行に収まる程度。作品のタイトルと揃える。 */
export const STUDIO_TITLE_MAX_LENGTH = 100;

/** 説明の上限。作品の説明と揃える。 */
export const STUDIO_DESCRIPTION_MAX_LENGTH = 2000;

/** 入力が受け付けられなかった理由。利用者に見せる文言にする。 */
export class StudioInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudioInputError";
  }
}

/** 1 行の値。改行は空白に潰す (弾かずに直す)。 */
export function oneLine(value: unknown, label: string, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new StudioInputError(`${label}は文字列で指定してください`);
  }
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (collapsed.length > max) {
    throw new StudioInputError(`${label}は ${max} 文字以内にしてください`);
  }
  return collapsed;
}

/**
 * スタジオの作成・編集の本文を読む。
 *
 * - タイトルは必須。作品と違って既定の名前を付けない — メンバーの一覧に「無題のスタジオ」が
 *   並んでも、どの集まりか見分けられない
 * - 説明は改行を残す (ADR 0035 の決定 6 — プレーンテキストで改行だけ保つ)。時期や日付は
 *   ここかタイトルに書く (学期の項目は持たない — ADR 0043 の決定 4)
 */
export function parseStudioInput(body: unknown): StudioInput {
  const record = asObject(body);

  const title = oneLine(record.title, "タイトル", STUDIO_TITLE_MAX_LENGTH);
  if (title === "") {
    throw new StudioInputError("タイトルを入れてください");
  }

  const description = multiLine(record.description);

  return { title, description };
}

/**
 * 見える範囲と参加の仕方の変更の本文を読む (ADR 0043 の決定 6・7)。
 *
 * 2 つは組で受ける。片方だけを変えられる形にすると、「open のまま members へ狭める」
 * のように組として成り立たない状態を作れてしまう。open は members 以外のときだけ
 * (members のページは所属者にしか見えず、誰も「参加する」を押せない — ADR 0116)。
 */
export function parseStudioAccessInput(body: unknown): StudioAccessInput {
  const record = asObject(body);

  const visibility = record.visibility;
  if (!STUDIO_VISIBILITIES.includes(visibility as StudioVisibility)) {
    throw new StudioInputError(
      "見える範囲は members・unlisted・public のどれかで指定してください"
    );
  }
  const joinPolicy = record.joinPolicy;
  if (!JOIN_POLICIES.includes(joinPolicy as JoinPolicy)) {
    throw new StudioInputError(
      "参加の仕方は invite か open で指定してください"
    );
  }
  if (joinPolicy === "open" && visibility === "members") {
    throw new StudioInputError(
      "誰でも参加できるようにするには、見える範囲を「URL を知る人」か「公開」にしてください"
    );
  }
  return {
    visibility: visibility as StudioVisibility,
    joinPolicy: joinPolicy as JoinPolicy,
  };
}

/**
 * 受付を閉じる / 開け直す本文を読む (#272)。`archived` は真偽値だけ — 文字列の
 * "false" を真として読んで閉じてしまわないように。
 */
export function parseStudioArchived(body: unknown): boolean {
  const archived = asObject(body).archived;
  if (typeof archived !== "boolean") {
    throw new StudioInputError("受付の指定は true か false で指定してください");
  }
  return archived;
}

/**
 * 主催がメンバーの作品の Gist をまとめて取得できるか (#446 / ADR 0087) の本文を読む。
 * `gistClone` は true か false だけ。
 */
export function parseStudioGistClone(body: unknown): boolean {
  const gistClone = asObject(body).gistClone;
  if (typeof gistClone !== "boolean") {
    throw new StudioInputError(
      "Gist の取得の設定は true か false で指定してください"
    );
  }
  return gistClone;
}

/**
 * 主催の立場の変更の本文を読む (#271)。`role` が `host` なら主催にする、
 * `member` なら主催から外す (降りるのも同じ — 誰がするかで決まる)。
 */
export function parseHostChange(body: unknown): HostChange {
  const role = asObject(body).role;
  if (role === "host") return "promote";
  if (role === "member") return "demote";
  throw new StudioInputError("役割は host か member で指定してください");
}

/**
 * URL の利用者 ID を読む。正の整数 (先頭の 0 なし・安全な整数の範囲) だけ。
 * 読めなければ null — 呼び出し側は 404 に倒す。
 */
export function parseMemberUserId(value: string | undefined): number | null {
  if (value === undefined || !/^[1-9][0-9]{0,15}$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
}

/** 説明の値。改行を残す (ADR 0035 の決定 6)。 */
export function multiLine(value: unknown): string {
  if (value !== undefined && value !== null && typeof value !== "string") {
    throw new StudioInputError("説明は文字列で指定してください");
  }
  // 改行の揺れ (CRLF) だけ揃え、前後の空白を落とす。
  const description = (value ?? "").replace(/\r\n?/g, "\n").trim();
  if (description.length > STUDIO_DESCRIPTION_MAX_LENGTH) {
    throw new StudioInputError(
      `説明は ${STUDIO_DESCRIPTION_MAX_LENGTH} 文字以内にしてください`
    );
  }
  return description;
}

export function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new StudioInputError("本文はオブジェクトで指定してください");
  }
  return body as Record<string, unknown>;
}

/**
 * 締切として受け付ける最後の時刻 (9999-12-31T23:59:59.999Z)。
 *
 * これより先は `Date` で描けても `<input type="datetime-local">` が扱えない
 * (年が 5 桁になる)。描けない締切を保存させない。
 */
export const DEADLINE_MAX = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/**
 * コレクションの作成・編集の本文を読む。
 *
 * - タイトルは必須 (メンバーの画面で「どのコレクションか」を見分ける唯一の手掛かり)
 * - 説明はスタジオの説明と同じ扱い (改行を残す)
 * - 締切 `deadlineAt` はエポックミリ秒か null (締切なし)。**時刻帯の解釈はブラウザが
 *   済ませてから送る** — `datetime-local` の値は時刻帯を持たないので、サーバで読むと
 *   サーバの時刻帯にずれる (`deadline.ts`)
 * - 準備中 `draft` は真偽値 (省略は false = メンバーに見せる)
 * - 受付の開始 `opensAt` は締切と同じ形 (#530)。締切より前でなければ断る (同じ時刻も断る —
 *   受け付ける時間が無い)
 * - 締切で受付を止める `closeAtDeadline` は真偽値 (省略は false = 今の柔らかい締切)。
 *   締切が無ければ断る
 * - 1 人が出せる作品の数 `entryLimit` は 1〜99 の整数か null (無制限。#531)
 * - 公開作品だけを受け付けるか `publicOnly` は真偽値 (省略は false。#532)
 * - 作業中を見せ合うか `shareWork` は真偽値 (省略は false。#859)
 * - 順に見せるときの間隔 `playSeconds` は 5〜3600 の整数か null (決めない。#1435)
 * - 映すステージ `stage` は URL か ID。空は指定なし、省略は今の指定を保つ (#1432)
 */
export function parseCollectionInput(
  body: unknown,
  origin: string
): CollectionInput {
  const record = asObject(body);

  const title = oneLine(record.title, "タイトル", STUDIO_TITLE_MAX_LENGTH);
  if (title === "") {
    throw new StudioInputError("タイトルを入れてください");
  }

  const description = multiLine(record.description);

  const deadlineAt = moment(record.deadlineAt, "締切の日時が読めません");
  const opensAt = moment(record.opensAt, "受付の開始の日時が読めません");
  if (opensAt !== null && deadlineAt !== null && opensAt >= deadlineAt) {
    throw new StudioInputError("受付の開始は締切より前にしてください");
  }

  const rawClose = record.closeAtDeadline;
  if (rawClose !== undefined && typeof rawClose !== "boolean") {
    throw new StudioInputError(
      "締切で受付を止めるかは true か false で指定してください"
    );
  }
  // 締切が無いと効かない設定を保存させない (画面で「止める」に見えて止まらない)。
  if (rawClose === true && deadlineAt === null) {
    throw new StudioInputError("締切で受付を止めるには締切を入れてください");
  }

  const rawDraft = record.draft;
  if (rawDraft !== undefined && typeof rawDraft !== "boolean") {
    throw new StudioInputError("準備中は true か false で指定してください");
  }

  const rawHostsOnly = record.hostsOnly;
  if (rawHostsOnly !== undefined && typeof rawHostsOnly !== "boolean") {
    throw new StudioInputError(
      "主催だけが見るかは true か false で指定してください"
    );
  }

  // 雛形は作品の URL か ID (ピックと同じ読み方)。空・省略は「雛形なし」。
  const rawTemplate = record.template;
  let templateSketchId: string | null = null;
  if (rawTemplate !== undefined && rawTemplate !== null) {
    if (typeof rawTemplate !== "string") {
      throw new StudioInputError("雛形は作品の URL か ID で指定してください");
    }
    if (rawTemplate.trim() !== "") {
      templateSketchId = parseSketchReference(rawTemplate, origin);
    }
  }

  return {
    title,
    description,
    deadlineAt,
    draft: rawDraft === true,
    hostsOnly: rawHostsOnly === true,
    templateSketchId,
    opensAt,
    closeAtDeadline: rawClose === true,
    entryLimit: parseEntryLimit(record.entryLimit),
    playSeconds: parsePlaySeconds(record.playSeconds),
    publicOnly: flag(
      record.publicOnly,
      "公開作品だけを受け付けるかは true か false で指定してください"
    ),
    shareWork: flag(
      record.shareWork,
      "作業中を見せ合うかは true か false で指定してください"
    ),
    ...(record.stage === undefined
      ? {}
      : { stageId: parseStageReference(record.stage, origin) }),
  };
}

const STAGE_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * 指定するステージを読む (#1432)。ステージの ID か、このサイトのステージのページ
 * (`/stages/<id>`・編集の画面も可) の URL。空と null は「指定なし」。
 */
function parseStageReference(value: unknown, origin: string): string | null {
  if (value === null) return null;
  const unreadable = new StudioInputError(
    "ステージの URL を入れてください (このサイトのステージのページの URL)"
  );
  if (typeof value !== "string") throw unreadable;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (STAGE_ID.test(trimmed)) return trimmed;
  if (!URL.canParse(trimmed, origin)) throw unreadable;
  const url = new URL(trimmed, origin);
  if (url.origin !== new URL(origin).origin) throw unreadable;
  const path = splitLocale(url.pathname)?.pathname ?? "";
  const [head, id = "", ...rest] = path.split("/").filter(Boolean);
  if (
    head !== "stages" ||
    !STAGE_ID.test(id) ||
    !["", "edit"].includes(rest.join("/"))
  ) {
    throw unreadable;
  }
  return id;
}

/** 真偽値の項目。省略は false。 */
function flag(raw: unknown, message: string): boolean {
  if (raw === undefined) return false;
  if (typeof raw !== "boolean") throw new StudioInputError(message);
  return raw;
}

/** 1 人が出せる作品の数の上限の範囲 (#531)。表の CHECK と同じ。 */
export const ENTRY_LIMIT_MAX = 99;

/** 1 人が出せる作品の数 (#531)。1〜99 の整数か、無制限の null (省略も null)。 */
function parseEntryLimit(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < 1 ||
    raw > ENTRY_LIMIT_MAX
  ) {
    throw new StudioInputError(
      `1 人が出せる作品の数は 1 から ${ENTRY_LIMIT_MAX} までの整数で指定してください`
    );
  }
  return raw;
}

/** 順に見せるときの長さの範囲 (秒。#1435)。表の CHECK と同じ。 */
export const PLAY_SECONDS_MIN = 5;
export const PLAY_SECONDS_MAX = 3600;

/** 順に見せるときの長さ (秒)。整数か、決めない null (省略も null)。 */
function parsePlaySeconds(raw: unknown): number | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < PLAY_SECONDS_MIN ||
    raw > PLAY_SECONDS_MAX
  ) {
    throw new StudioInputError(
      `作品を替える間隔は ${PLAY_SECONDS_MIN} から ${PLAY_SECONDS_MAX} 秒までの整数で指定してください`
    );
  }
  return raw;
}

/** コレクションの中の作品の並びと長さ、今回映す作品の変更 (#1417・#1435・#1112)。 */
export interface EntryArrangement {
  /** 並べる作品の ID。空なら元の並びに戻す。null は並びを変えない。 */
  readonly order: readonly string[] | null;
  /** 長さを変える作品だけの、作品の ID と秒数 (null は外す)。 */
  readonly seconds: Readonly<Record<string, number | null>>;
  /** 今回映す作品の ID。null は全部、undefined は変えない。 */
  readonly program?: readonly string[] | null | undefined;
}

/** 1 つのコレクションの作品の数として十分に大きい上限。並べ替えの本文の足切り。 */
const MAX_ENTRIES = 2000;

function isSketchIdList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_ENTRIES &&
    value.every((item) => typeof item === "string" && isSketchId(item)) &&
    new Set(value).size === value.length
  );
}

export function parseEntryArrangement(body: unknown): EntryArrangement {
  const { order, seconds, program } = asObject(body);
  if (order === undefined && seconds === undefined && program === undefined) {
    throw new StudioInputError("並びか長さ、映す作品を指定してください");
  }
  if (program !== undefined && program !== null && !isSketchIdList(program)) {
    throw new StudioInputError(
      "映す作品は ID の重ならない配列で指定してください"
    );
  }
  if (order !== undefined && !isSketchIdList(order)) {
    throw new StudioInputError(
      "並び順は作品の ID の重ならない配列で指定してください"
    );
  }
  const lengths =
    seconds === undefined ? [] : Object.entries(asObject(seconds));
  if (
    lengths.length > MAX_ENTRIES ||
    !lengths.every(([id]) => isSketchId(id))
  ) {
    throw new StudioInputError("長さは作品の ID ごとに指定してください");
  }
  return {
    order: order ?? null,
    program,
    seconds: Object.fromEntries(
      lengths.map(([id, value]) => [id, parsePlaySeconds(value)])
    ),
  };
}

/**
 * 日時 (締切・受付の開始) を読む。エポックミリ秒か null。省略も null。
 * `datetime-local` が描ける範囲 (`DEADLINE_MAX`) を超えるものは断る。
 */
function moment(raw: unknown, message: string): number | null {
  if (raw === undefined || raw === null) return null;
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw < 0 ||
    raw > DEADLINE_MAX
  ) {
    throw new StudioInputError(message);
  }
  return raw;
}

/** 上演の案内の変更 (#1451)。 */
export interface ShowChange {
  /** null は案内をやめる。 */
  readonly show: CollectionShow | null;
  /** 実際に映した作品。上演したとき以外は空。 */
  readonly shown: readonly string[];
}

/** 上演の案内の本文を読む (`PUT /api/studios/[id]/collections/[cid]/show`)。 */
export function parseShowChange(body: unknown): ShowChange {
  const { show, shown } = asObject(body);
  if (show === null) return { show: null, shown: [] };
  const { venue, startsAt, endsAt, state } = asObject(show);
  const badTime = "上演の日時が読めません";
  const start = moment(startsAt, badTime);
  const end = moment(endsAt, badTime);
  if (start === null) {
    throw new StudioInputError("上演の始まりの日時を入れてください");
  }
  if (end !== null && end < start) {
    throw new StudioInputError("上演の終わりは、始まりより後にしてください");
  }
  if (!SHOW_STATES.some((known) => known === state)) {
    throw new StudioInputError("上演の状態が読めません");
  }
  if (state === "held" && !isSketchIdList(shown)) {
    throw new StudioInputError(
      "映した作品は ID の重ならない配列で指定してください"
    );
  }
  return {
    show: {
      venue: oneLine(venue, "会場", SHOW_VENUE_MAX_LENGTH),
      startsAt: start,
      endsAt: end,
      state: state as ShowState,
    },
    shown: state === "held" && isSketchIdList(shown) ? shown : [],
  };
}

/**
 * 作品を出す本文の「コードを隠す」を読む (#273 / ADR 0055 の決定 3)。省けば隠さない。
 * 付けられるか (主催のピックで、作品が限定公開か) は呼び出し側が `canHideCode` で見る。
 */
export function parseHideCode(body: unknown): boolean {
  const value = asObject(body).hideCode;
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new StudioInputError(
      "コードを隠すかは true か false で指定してください"
    );
  }
  return value;
}

/**
 * 出す画面が「主催が Gist をまとめて取得できる」告知を見せたか (#446 / ADR 0087) を読む。
 * 無ければ false (見せていない)。
 */
export function parseGistCloneNotice(body: unknown): boolean {
  const value = asObject(body).gistCloneNotice;
  if (value === undefined) return false;
  if (typeof value !== "boolean") {
    throw new StudioInputError(
      "告知を見せたかは true か false で指定してください"
    );
  }
  return value;
}

/**
 * 主催が「ピック」として置く作品の指定を読む。作品 ID を返す。
 *
 * 作品 ID そのものか、このサイトの作品の URL (作品ページ `/@login/<id>`・恒久リンク
 * `/s/<id>`・エディタ `/edit?sketch=<id>`。過去の版 `?rev=` 付きも可) を受ける。
 * 主催はコミュニティの作品のページを開いて URL を貼るのが自然なため。
 *
 * **別のオリジンの URL は断る**。同じ形のパスを持つ他所の URL から ID を取り出すと、
 * 主催の意図と違う作品を置いてしまう。`origin` はこのサイトのオリジン。
 */
export function parseSketchReference(value: unknown, origin: string): string {
  const unreadable = new StudioInputError(
    "作品の URL か ID を入れてください (このサイトの作品ページの URL)"
  );
  if (typeof value !== "string") throw unreadable;
  const trimmed = value.trim();
  if (isSketchId(trimmed)) return trimmed;

  let url: URL;
  try {
    url = new URL(trimmed, origin);
  } catch {
    throw unreadable;
  }
  if (url.origin !== new URL(origin).origin) {
    throw new StudioInputError("このサイトの作品の URL を入れてください");
  }

  // 言語の付いた URL (`/ja/@login/<id>`) も同じ作品を指す (ADR 0971)。
  const path = splitLocale(url.pathname)?.pathname ?? "";
  const segments = path.split("/").filter((part) => part !== "");
  let candidate: string | null = null;
  if (path === "/edit") {
    candidate = url.searchParams.get(SKETCH_PARAM);
  } else if (
    segments.length === 2 &&
    (segments[0] === "s" || segments[0]?.startsWith("@"))
  ) {
    candidate = decodeURIComponent(segments[1] ?? "");
  }
  if (candidate === null || !isSketchId(candidate)) throw unreadable;
  return candidate;
}

// --- スタジオの中だけの名前 (#538 / ADR 0082) ----------------------------------

/** 名乗る名前と、名前の入力例の上限 (ADR 0082 の決定 1)。 */
export const MEMBER_NAME_MAX_LENGTH = 40;

/**
 * 名前に使わせない文字。C0 / C1 の制御文字 (改行・タブを含む)・行と段落の区切り
 * (U+2028 / U+2029)・表示を入れ替えられる書式の制御文字 (双方向の埋め込み・上書き・分離と
 * LRM / RLM)・幅の無い文字 (ゼロ幅スペース・結合子・BOM など) と、見えない埋め草
 * (ハングルの埋め草)。名前は見て読める 1 行のプレーンテキストに限る — 見えない文字だけの
 * 名前を通すと、名乗っていないように見えて主催の「名乗っていません」にも出ない。
 * 書式の文字は見た目を崩さないよう、エスケープで書く。
 */
const FORBIDDEN_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- 制御文字そのものを断るための範囲
  /[\u0000-\u001f\u007f-\u009f\u115f\u1160\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u2069\u3164\ufeff\uffa0]/u;

/**
 * 1 行のプレーンテキストの名前を読む。前後の空白を落として NFC に正規化し、制御文字を
 * 断り、@ で始まる名前を断り、40 文字 (コードポイント) までにする。空になれば null
 * (未設定に戻す)。
 */
function plainName(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new StudioInputError(`${label}は文字列で指定してください`);
  }
  const name = value.normalize("NFC").trim();
  if (name === "") return null;
  if (FORBIDDEN_CHARACTERS.test(name)) {
    throw new StudioInputError(
      `${label}に改行や制御文字、見えない文字は使えません`
    );
  }
  // 名前はいつも「名前 @login」で出す。名前が @ で始まると login と見分けにくい
  // (他人の login を名乗れてしまう — ADR 0082 の決定 3)。
  if (name.startsWith("@") || name.startsWith("＠")) {
    throw new StudioInputError(`${label}は @ で始めないでください`);
  }
  if ([...name].length > MEMBER_NAME_MAX_LENGTH) {
    throw new StudioInputError(
      `${label}は ${MEMBER_NAME_MAX_LENGTH} 文字以内にしてください`
    );
  }
  return name;
}

/** メンバーが名乗る名前 (`studio_members.display_name`)。空なら null。 */
export function parseMemberName(value: unknown): string | null {
  return plainName(value, "名前");
}

/** 主催が示す名前の入力例 (`studios.name_hint`)。空なら null。 */
export function parseNameHint(value: unknown): string | null {
  return plainName(value, "名前の入力例");
}

/**
 * 主催が付ける印 (#533 / ADR 0093) の本文を読む。`{ award, rank }`。
 *
 * - `award` は前後の空白を落として NFC に正規化した 1〜20 文字 (コードポイント)。改行や
 *   制御文字、見えない文字は断る (名前と同じ規則)。null か空なら「印を外す」で null を返す
 * - `rank` は印の並び順で、1〜99 の整数。小さいほど先に並ぶ。印を付けるときは必須
 */
export function parseAward(body: unknown): EntryAward | null {
  const record = asObject(body);
  const raw = record.award;
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") {
    throw new StudioInputError("印は文字列で指定してください");
  }
  const label = raw.normalize("NFC").trim();
  if (label === "") return null;
  if (FORBIDDEN_CHARACTERS.test(label)) {
    throw new StudioInputError("印に改行や制御文字、見えない文字は使えません");
  }
  if ([...label].length > AWARD_MAX_LENGTH) {
    throw new StudioInputError(
      `印は ${AWARD_MAX_LENGTH} 文字以内にしてください`
    );
  }
  const rank = record.rank;
  if (
    typeof rank !== "number" ||
    !Number.isInteger(rank) ||
    rank < 1 ||
    rank > AWARD_RANK_MAX
  ) {
    throw new StudioInputError(
      `並び順は 1 から ${AWARD_RANK_MAX} までの整数で指定してください`
    );
  }
  return { label, rank };
}
