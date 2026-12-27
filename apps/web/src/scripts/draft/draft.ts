/**
 * ドラフト (保存前の編集内容) の形と検証。
 *
 * ドラフトは**まだ保存できていない変更**だけを表す (#168)。保存は再実行のたびに
 * 走るので、普段は保存が通った時点で消える。残るのは保存できなかった分 — 凍結した
 * 作品・オフライン・保存の失敗 — と、まだ一度も保存していない新規の作品。
 * **正本ではない** (正本は Gist)。だから復元できない値に出会っても投げず、扱える形へ
 * 倒すか捨てる。
 *
 * 作品ごとに 1 つずつ持つ (`draftKey`)。まだ保存していない新規の作品も、新規ごとに
 * 手元だけの ID を振って 1 つずつ持つ (ADR 0113 決定 1)。
 *
 * 検証を設定 (settings.ts) と同じく「壊れているところだけ倒す」方針に揃えてある。
 * ただしファイルの中身だけは倒しようがないので、構造が壊れていれば
 * ドラフト全体を捨てて既定のテンプレートで始める。
 */

import { parseSketchFiles, type SketchFiles } from "@p5stage/shared";

import { isVisibility, type Visibility } from "../../lib/sketches/sketch";

export interface SketchDraft {
  /** 編集中のファイル一式。 */
  readonly files: SketchFiles;
  /** 最後に開いていたファイル。必ず files に含まれる。 */
  readonly activeFile: string;
  /** 書き込んだ時刻 (エポックミリ秒)。復元したことを人に伝えるために持つ。 */
  readonly savedAt: number;
  /**
   * どの作品の下書きか。まだ保存していなければ null。
   *
   * 置き場のキーも作品で分ける (`draftKey`) が、中身にも持たせておく。キーと中身が
   * 食い違うもの (手で書き換えた・古い形から移した) を、別の作品の中身として
   * 復元しないため (Phase 2-3)。
   */
  readonly sketchId: string | null;
  /**
   * 書き始めたときの版 (Gist のリビジョン)。保存していない作品・古い形の下書きは null。
   *
   * 開いた作品の今の版と違えば、下書きは古い版の上に書いたもの (別の端末やライブ同期の
   * 先で進んだ)。黙って上書きも捨てもせず、作品の新しい版で開いて選ばせる (#168)。
   */
  readonly baseRevision: string | null;
  /**
   * 作品の名前 (#41 の 3)。読めなければ null。
   *
   * 保存前から名前を持つので (`sketch/project-name.ts` が自動生成する)、下書きにも
   * 入れる。ここに無いと、リロードのたびに別の名前が振られて別の作品に見える。
   */
  readonly title: string | null;
  /**
   * 教材を書き換えている下書きなら、元の作品 (#1425 / ADR 1425)。初めて保存するときに、
   * その作品の派生として作る。ふつうの下書き・保存済みの作品では null。
   */
  readonly derivedFrom: DerivedFrom | null;
}

/** 書き換えている元の作品。`collectionId` は、どの回で開いたか。 */
export interface DerivedFrom {
  readonly sketchId: string;
  readonly revision: string;
  readonly sourceVisibility: Visibility;
  readonly collectionId: string;
}

/** 形が違えば null。中身は残し、ふつうの新しい作品の下書きとして扱う。 */
function parseDerivedFrom(value: unknown): DerivedFrom | null {
  if (typeof value !== "object" || value === null) return null;
  const { sketchId, revision, sourceVisibility, collectionId } =
    value as Record<string, unknown>;
  return typeof sketchId === "string" &&
    typeof revision === "string" &&
    typeof collectionId === "string" &&
    isVisibility(sourceVisibility)
    ? { sketchId, revision, sourceVisibility, collectionId }
    : null;
}

/**
 * 素性の知れない値をドラフトとして読み取る。読めなければ null。
 *
 * ファイル構成の検証は `parseSketchFiles` に任せる (エディタ・ランナー・
 * ドラフトで判断が割れないよう、正本は `@p5stage/shared`)。サイズ超過は
 * ここでは弾かない。上限は Gist の制約で、手元の下書きを捨てる理由にはならない。
 */
export function parseDraft(value: unknown): SketchDraft | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  const source = value as Record<string, unknown>;

  const files = parseSketchFiles(source.files);
  if (files === null) return null;

  // 開いていたファイルが消えている (別タブで消した・手で書き換えた) ことは
  // ありうる。ドラフト全体を捨てる理由にはならないので先頭のファイルへ倒す。
  const names = Object.keys(files);
  const activeFile =
    typeof source.activeFile === "string" && names.includes(source.activeFile)
      ? source.activeFile
      : (names[0] as string);

  const savedAt =
    typeof source.savedAt === "number" && Number.isFinite(source.savedAt)
      ? source.savedAt
      : 0;

  // 作品 ID が読めないものは「まだ保存していない下書き」として扱う。保存済みの
  // 作品の中身として復元するより、行き場の無い下書きにしておく方が害が小さい。
  const sketchId =
    typeof source.sketchId === "string" && source.sketchId !== ""
      ? source.sketchId
      : null;

  // 名前が読めないものは「まだ付いていない」として扱う。呼び出し側が自動生成で
  // 埋めるので、下書き全体を捨てる理由にはならない。
  const title =
    typeof source.title === "string" && source.title.trim() !== ""
      ? source.title
      : null;

  const baseRevision =
    typeof source.baseRevision === "string" && source.baseRevision !== ""
      ? source.baseRevision
      : null;

  return {
    files,
    activeFile,
    savedAt,
    sketchId,
    title,
    baseRevision,
    derivedFrom:
      sketchId === null ? parseDerivedFrom(source.derivedFrom) : null,
  };
}

/**
 * 下書きの置き場。保存済みの作品は作品 ID で、保存前の新規は新規ごとに振った手元だけの
 * ID で分ける (ADR 0113 決定 1)。
 */
export type DraftSlot =
  { readonly sketchId: string } | { readonly newId: string };

/** 置き場の作品 ID。保存前の新規なら null (下書きの中身の `sketchId` と揃う)。 */
export function slotSketchId(slot: DraftSlot): string | null {
  return "sketchId" in slot ? slot.sketchId : null;
}

/**
 * ADR 0113 より前の、保存前の新規の 1 枚のキー。読み込み時に新規ごとのキーへ移す
 * (`draft-store.ts`)。
 */
export const LEGACY_NEW_DRAFT_KEY = "new";

/** 保存前の新規の下書きのキーの接頭辞。 */
const NEW_DRAFT_PREFIX = "new:";

/** 作品の下書きのキーの接頭辞。 */
const SKETCH_DRAFT_PREFIX = "sketch:";

/** 保存前の新規に振る手元だけの ID。URL (`?draft=`) にも載る。 */
export function createNewDraftId(): string {
  return crypto.randomUUID();
}

/** 下書きの置き場のキー。 */
export function draftKey(slot: DraftSlot): string {
  return "sketchId" in slot
    ? `${SKETCH_DRAFT_PREFIX}${slot.sketchId}`
    : `${NEW_DRAFT_PREFIX}${slot.newId}`;
}

/** 保存前の新規の下書きのキーなら、その ID。違えば null。 */
export function newDraftIdFromKey(key: string): string | null {
  if (!key.startsWith(NEW_DRAFT_PREFIX)) return null;
  const id = key.slice(NEW_DRAFT_PREFIX.length);
  return id === "" ? null : id;
}

/** 下書きの置き場のキーか (古い形の `current` / `new` は含めない — 移す側が扱う)。 */
export function isDraftKey(key: string): boolean {
  return newDraftIdFromKey(key) !== null || key.startsWith(SKETCH_DRAFT_PREFIX);
}

/** 下書きを持ち続ける期間。凍結した作品の変更は下書きにしか残らないので長めに取る。 */
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** 持ち続ける下書きの数。超えたら古いものから消す。 */
export const DRAFT_MAX_COUNT = 20;

export interface DraftEntry {
  readonly key: string;
  /** 読めなかった下書きは null (消す側へ倒す)。 */
  readonly savedAt: number | null;
}

/**
 * 掃除で消すキーを決める。
 *
 * 消すのは (1) 読めないもの、(2) `maxAgeMs` より古いもの、(3) 残りのうち新しい方から
 * 数えて `maxCount` 件を超えた分。どこかのタブが開いている下書き (`keep`) は数には
 * 入れるが消さない — 開いている間に消えると、そこでの変更の置き場が無くなる。自分の
 * タブの分だけでなく、他のタブが握っている分も渡す (ADR 0113 決定 2)。
 */
export function planDraftCleanup(
  entries: readonly DraftEntry[],
  now: number,
  options: {
    readonly maxAgeMs?: number;
    readonly maxCount?: number;
    readonly keep?: ReadonlySet<string>;
  } = {}
): string[] {
  const maxAgeMs = options.maxAgeMs ?? DRAFT_MAX_AGE_MS;
  const maxCount = options.maxCount ?? DRAFT_MAX_COUNT;
  const keep = options.keep ?? new Set<string>();

  const doomed = new Set<string>();
  const alive: { key: string; savedAt: number }[] = [];
  for (const entry of entries) {
    if (keep.has(entry.key)) {
      alive.push({ key: entry.key, savedAt: entry.savedAt ?? now });
      continue;
    }
    if (entry.savedAt === null || now - entry.savedAt > maxAgeMs) {
      doomed.add(entry.key);
      continue;
    }
    alive.push({ key: entry.key, savedAt: entry.savedAt });
  }

  // 新しい順に並べ、上限を超えた分を消す。同じ時刻ならキーで決める (順序を安定させる)。
  alive.sort((a, b) => b.savedAt - a.savedAt || a.key.localeCompare(b.key));
  for (const entry of alive.slice(maxCount)) {
    if (!keep.has(entry.key)) doomed.add(entry.key);
  }
  return [...doomed];
}
