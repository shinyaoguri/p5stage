/**
 * 提出状況 (#1333 / ADR 1333)。主催が、誰がどのコレクションにまだ出していないかを 1 つの表で
 * 確かめ、CSV で手元に取る。
 *
 * D1 にも DOM にも触らない純ロジック。数えるのはメンバーが出した作品 (`kind = 'entry'`) だけで、
 * 締切後かは進み具合の画面と同じ規則 (`isAfterDeadline` — 受け付けた時刻) で決める。
 */

import type { Locale } from "../i18n/locale";
import { studioSubmissionsMessages } from "../i18n/studio-submissions";
import { sketchPath } from "../sketches/content";
import { SERVER_TIME_ZONE } from "../time/date-time";
import { isAfterDeadline } from "./access";

/** 表に入れる提出の数の上限。40 人 × 15 回の 8 倍あまり。超えたことは画面と CSV の両方で伝える。 */
export const SUBMISSION_LIMIT = 5000;

export interface SubmissionCollection {
  readonly id: string;
  readonly title: string;
  readonly deadlineAt: number | null;
}

export interface SubmissionPerson {
  readonly userId: number;
  readonly login: string;
  /** スタジオの中だけの名前 (ADR 0082)。名乗っていない・外れた人は null。 */
  readonly name: string | null;
  /** 今もスタジオにいるか (主催になった人を含む)。 */
  readonly belongs: boolean;
}

export interface Submission {
  readonly collectionId: string;
  readonly person: SubmissionPerson;
  readonly sketchId: string;
  readonly title: string;
  readonly addedAt: number;
}

export interface SubmissionCell {
  /** 出した古い順。 */
  readonly entries: readonly (Submission & { readonly late: boolean })[];
  /** 締切までに 1 つも出していない。 */
  readonly late: boolean;
}

export interface SubmissionRow extends SubmissionPerson {
  /** 今のメンバーか。外れた人と、主催になった人は、出したものがあるときだけ行に出す。 */
  readonly member: boolean;
  /** コレクションと同じ順。出していなければ null。 */
  readonly cells: readonly (SubmissionCell | null)[];
  readonly submitted: number;
}

export interface SubmissionTable {
  readonly collections: readonly (SubmissionCollection & {
    /** 出した今のメンバーの数。分母 (`members`) と同じ人だけを数える。 */
    readonly submitted: number;
  })[];
  readonly rows: readonly SubmissionRow[];
  /** 今のメンバーの数。 */
  readonly members: number;
}

/** 名前の順 (学籍番号を付けた名前は番号の順)。名乗っていない人は後ろに login の順。 */
function byName(a: SubmissionPerson, b: SubmissionPerson): number {
  if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
  return (
    (a.name ?? "").localeCompare(b.name ?? "", "ja", { numeric: true }) ||
    a.login.localeCompare(b.login, "en", { numeric: true })
  );
}

export function submissionTable(
  collections: readonly SubmissionCollection[],
  members: readonly SubmissionPerson[],
  submissions: readonly Submission[]
): SubmissionTable {
  const current = new Set(members.map(({ userId }) => userId));
  const people = new Map(members.map((person) => [person.userId, person]));
  const entries = new Map<string, Submission[]>();
  for (const submission of submissions) {
    const { person, collectionId } = submission;
    if (!people.has(person.userId)) people.set(person.userId, person);
    const key = `${String(person.userId)}:${collectionId}`;
    const own = entries.get(key);
    if (own === undefined) entries.set(key, [submission]);
    else own.push(submission);
  }

  const rows = [...people.values()]
    .map((person): SubmissionRow => {
      const cells = collections.map(({ id, deadlineAt }) => {
        const own = entries.get(`${String(person.userId)}:${id}`);
        if (own === undefined) return null;
        const dated = own
          .map((entry) => ({
            ...entry,
            late: isAfterDeadline(entry.addedAt, deadlineAt),
          }))
          .sort((a, b) => a.addedAt - b.addedAt);
        return { entries: dated, late: dated.every(({ late }) => late) };
      });
      return {
        ...person,
        member: current.has(person.userId),
        cells,
        submitted: cells.filter((cell) => cell !== null).length,
      };
    })
    .sort((a, b) => Number(b.member) - Number(a.member) || byName(a, b));

  return {
    collections: collections.map((collection, index) => ({
      ...collection,
      submitted: rows.filter((row) => row.member && row.cells[index] !== null)
        .length,
    })),
    rows,
    members: members.length,
  };
}

/**
 * CSV の 1 つの値。表計算が式として実行する頭の文字 (`=` `+` `-` `@` とタブ・改行) には `'` を
 * 付けて、文字として読ませる。名前も題もメンバーが自由に書けるので、どの列にも通す。
 */
export function csvValue(value: string): string {
  const text = /^[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** `2026-04-12 14:03` (JST)。表計算が日時として読める形にする。 */
function csvTime(epochMs: number): string {
  return new Date(epochMs).toLocaleString("sv-SE", {
    timeZone: SERVER_TIME_ZONE,
    dateStyle: "short",
    timeStyle: "short",
  });
}

/**
 * 1 行に 1 つの提出。まだの人は、時刻と URL の無い行にする (今のメンバーだけ)。
 * 日本語が化けないよう、先頭に BOM を付ける。
 */
export function submissionCsv(
  table: SubmissionTable,
  options: {
    readonly locale: Locale;
    /** 作品の URL の頭 (`https://p5stage.org` + 言語の頭)。 */
    readonly base: string;
    readonly truncated: boolean;
  }
): string {
  const t = studioSubmissionsMessages(options.locale);
  const lines: string[][] = [
    [
      t.csvName,
      "GitHub",
      t.csvCollection,
      t.csvStatus,
      t.csvTime,
      t.csvSketch,
      "URL",
    ],
  ];
  if (options.truncated) lines.push([t.truncated(SUBMISSION_LIMIT)]);
  for (const row of table.rows) {
    table.collections.forEach((collection, index) => {
      const person = [row.name ?? "", row.login, collection.title];
      const cell = row.cells[index] ?? null;
      if (cell === null) {
        if (row.member) lines.push([...person, t.missing, "", "", ""]);
        return;
      }
      for (const entry of cell.entries) {
        lines.push([
          ...person,
          entry.late ? t.late : t.submitted,
          csvTime(entry.addedAt),
          entry.title,
          options.base + sketchPath(row.login, entry.sketchId),
        ]);
      }
    });
  }
  return `\ufeff${lines.map((line) => line.map(csvValue).join(",")).join("\r\n")}\r\n`;
}
