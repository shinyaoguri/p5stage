/** Cast で順に映すコレクション (#1437) の、本体の API と画面で共有する形。 */

import type { CastFitMode } from "@p5stage/shared";

import type { EntryShowing } from "../studios/store";
import type { MappingSummary } from "./mappings";
import type { CastWork } from "./work-access";

/** Cast の URL と API で、コレクションを指す欄。値は `<スタジオ>.<コレクション>`。 */
export const COLLECTION_PARAM = "collection";

/** Cast を、会場の模型に映した様子から開く欄 (#1441)。値は見ない。 */
export const SIMULATE_PARAM = "simulate";

/** Cast を開いたときに選んでおく作品の欄 (#1110)。値は作品の ID。コレクションもあれば、その中の作品 (#1563)。 */
export const WORK_PARAM = "work";

/** 順に映す作品。 */
export interface CastProgram extends CastWork {
  /** 自動で切り替えるときに映しておく長さ (秒)。 */
  readonly seconds: number;
  /** 開いた時点で映せるか。映す直前にもう一度確かめる。 */
  readonly performable: boolean;
  /** この作品に選んだマッピング (#1439)。null は、操作する人が開いたもので映す。 */
  readonly mapping: Pick<MappingSummary, "id" | "name" | "owner"> | null;
  /** 選んだマッピングが、使えなくなっている。 */
  readonly mappingLost: boolean;
  /** 大きさの合わせ方。null はマッピングの設定に従う。 */
  readonly fit: CastFitMode | null;
  /** 映して確かめた記録 (#1113)。主催にだけ渡す。 */
  readonly rehearsals: readonly Rehearsal[];
}

/** 確かめた所。会場の模型に映した様子か、出力窓か。 */
export const REHEARSAL_PLACES = ["output", "simulated"] as const;
export type RehearsalPlace = (typeof REHEARSAL_PLACES)[number];

/**
 * 確かめた後に変わったもの。
 *
 * - `work` 作品が出し直された
 * - `stage` 別のステージになったか、ステージが無い
 * - `surface` 投影面の形か並び
 * - `mapping` 使うマッピングが違うか、使えない
 * - `assignment` マッピングの、面への割り当て
 * - `fit` 大きさの合わせ方
 */
export type RehearsalChange =
  "work" | "stage" | "surface" | "mapping" | "assignment" | "fit";

export interface Rehearsal {
  readonly place: RehearsalPlace;
  readonly at: number;
  /** 使ったマッピング。保存したものを開いていなければ null。 */
  readonly mapping: string | null;
  readonly changed: readonly RehearsalChange[];
  /** 割り当ては同じで、投影機器やマッピングの微調整だけが変わった。 */
  readonly adjusted: boolean;
}

/** 映して確かめたことを残す要求の本文。画面が映していたものを送る。 */
export interface RehearsalInput {
  readonly work: string;
  readonly place: RehearsalPlace;
  readonly revision: string;
  readonly stageVersion: number;
  readonly mapping: Pick<MappingSummary, "id" | "revision"> | null;
  readonly fit: CastFitMode | null;
}

/** 作品ごとの映し方を変える要求の本文。`works` は、変える作品の ID から引く。 */
export interface ShowingChange {
  readonly works: Readonly<Record<string, EntryShowing>>;
}

export interface CastCollection {
  readonly title: string;
  /** 指定されたステージ。無いか、見えなければ null。 */
  readonly stageId: string | null;
  /** 作品ごとの映し方を変えられる人 (主催) か。 */
  readonly host: boolean;
  /** 映す作品。主催が今回映す作品を選んでいれば、それだけ (#1112)。 */
  readonly works: readonly CastProgram[];
  /** 主催が選んであるときの、選ぶ前の数。選んでいなければ null。 */
  readonly chosenFrom: number | null;
}

export function castCollectionRef(
  studioId: string,
  collectionId: string
): string {
  return `${studioId}.${collectionId}`;
}
