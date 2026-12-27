/**
 * 作品を Gist へ保存する側の段取り (Phase 2-3)。
 *
 * GitHub を叩くのはサーバ (ADR 0010)。ここが相手にするのは自分のオリジンの API だけで、
 * 持つのは「今どういう状態か」と「いつ送るか」。
 *
 * 保存の起点は 2 つある。
 *
 * - **明示の保存** (`saveNow`) … 初回はここでしか通らない。まだ Gist が無い作品を
 *   自動保存で勝手に作らない。利用者の GitHub に物を作る操作なので、最初の 1 回は
 *   必ず本人の意思で行う
 * - **自動保存** (`scheduleSave`) … 実行のたびに送る (要件 3.2)。打鍵ごとではなく
 *   実行ごとにするのは、リビジョンが「動かした形」の履歴になるため。
 *   送るのは**実行した中身** (#665)。送るのを待つ間に打った分は、まだ動かしていない
 *   ので送らない (ライブの観覧者が、作者の画面で動いていないコードを受け取らないため)。
 *   実行と関係の無い解説 (`README.md`) だけは、書く手が止まったら送る (ADR 1461)
 *
 * どちらも**受け取られるまでの列** (`run-queue.ts`) に並べ、実行した順に 1 版ずつ送る
 * (#1228 / ADR 1228)。送信中・通信が切れている間・制限の待ちの間に続けて実行しても、
 * 途中の版は欠けない。列は端末にも残し (`journal`)、タブを閉じた後は次に開いたタブが
 * 引き継ぐ (`restoreRuns`)。版ごとの ID を添えて送るので、応答だけが失われた版を送り直しても
 * 重ならない。
 *
 * Gist へ後から送る作品では、続けて実行した分を 30 秒ごとに 1 組で送る (`run-group.ts` — #913 /
 * ADR 0913)。明示の保存・離れるとき・ライブを見ている人がいるときは待たない。
 *
 * GitHub のレート制限で断られたら、明けるまで**どちらも送らない** (#705)。制限中に
 * 送り続けると、その人だけでなく連携 (OAuth App) ごと締め出されうる。p5stage の
 * 利用者ごとの保存の上限 (`save-quota.ts` — #960) で断られたときも同じように待つ。
 * Gist へ直接書く作品では、待つ間の実行は最後の 1 つにまとめる (ADR 0148 決定 4)。
 *
 * Gist へ後から送る作品 (#1014) では、保存は p5stage が受け取った時点で答え、Gist へは
 * 作者ごとの送り手が後から送る。応答に載る同期の様子 (`SaveState.sync` — #1041) を持ち、
 * 未同期の版が残る間は、止まっていないかを間を空けて確かめ直す (`save-sync.ts`)。
 */

import { savingMessages } from "../../lib/i18n/saving";
import { pageLocale } from "../ui/page-locale";
import { fileByteLength, type SketchFiles } from "@p5stage/shared";

import type { DerivedFrom } from "../draft/draft";
import { enqueueRun, type QueuedRun } from "./run-queue";
import type { RunLane } from "./run-journal";
import { sameSketchFiles } from "./same-files";
import {
  nextSyncCheckDelay,
  readSyncView,
  SYNC_CHECK_FIRST_MS,
  watchesSync,
  type SyncView,
} from "./save-sync";

import type { ListingHold } from "../../lib/sketches/fingerprint";
import { mergeSketchFiles } from "../../lib/sketches/merge-files";
import {
  encodeRunGroup,
  groupSize,
  MAX_GROUP_RUNS,
} from "../../lib/sketches/run-group";
import {
  GIST_SAVE_LIMIT,
  PUSH_SAVE_LIMIT,
} from "../../lib/sketches/save-quota";
import { readmeName } from "../../lib/sketches/readme";
import { isVisibility, type Visibility } from "../../lib/sketches/sketch";
import { readApiFailure } from "../legal/terms-required";
import { formatSavedAt } from "../ui/format-saved-at";
import { readListingHold } from "./visibility-change";

const t = savingMessages(pageLocale());

/** 実行してから送り始めるまで。続けて実行しても延ばさない。 */
const AUTO_SAVE_DELAY_MS = 1500;

/**
 * まとめて送る間隔 (#913)。前に送り始めてからこれだけたてば、続けて実行していても送る。
 */
const GROUP_INTERVAL_MS = 30_000;

/**
 * ページを離れるときに `keepalive` を付ける本文の大きさの上限 (バイト)。ブラウザは飛んでいる分の合計が
 * 64 KiB を超えると断る。超える分は普通に送り、間に合わなければ次に開いたときに送り直す。
 */
const KEEPALIVE_MAX_BYTES = 60_000;

/** 通信の失敗とサーバーの不調の後、送り直すまでの間隔。続けて失敗したら倍々に延ばす (#1228)。 */
const RETRY_FIRST_MS = 5000;
const RETRY_MAX_MS = 5 * 60 * 1000;

/** 着地を待つ上限 (`settled`)。列が長くても、読み直しをその間だけしか待たせない。 */
const SETTLE_TIMEOUT_MS = 10_000;

/**
 * 実行した中身に構文エラーがあるかの答えを待つ上限 (#959)。過ぎたら、今までどおり
 * 保存する側に倒す。言語サービスが答えないせいで自動保存が止まり続けるよりよい。
 */
const SYNTAX_CHECK_TIMEOUT_MS = 5000;

/**
 * 解説を書く手が止まってから送るまで (ADR 1461)。1 回ごとに版が残るので、ほかの欄 (0.8 秒) より
 * 長く待つ。
 */
export const DOC_IDLE_MS = 5000;

/** レート制限で断られ、待つ秒数を読めなかったときに待つ秒数 (#705)。 */
const RATE_LIMIT_DEFAULT_SECONDS = 60;

/** 続けて断られて待ちを延ばすときの上限の秒数 (#705)。 */
const RATE_LIMIT_MAX_BACKOFF_SECONDS = 60 * 60;

const MINUTE_MS = 60_000;

/**
 * 保存を待たせる制限の種類。
 *
 * - `github` … GitHub のレート制限で断られた (#705)。空く時刻は GitHub の言う目安で、
 *   待ったのにまた断られたら待ちを延ばす
 * - `quota` … p5stage の、利用者ごとの保存の上限 (`save-quota.ts` — #960 / ADR 0148) に
 *   達した。空く時刻はサーバーが数えて分かっているので、延ばさない
 */
type SaveLimit = "github" | "quota";

/** 断られた応答の種類から、待たせる制限の種類を引く。待たせない失敗は null。 */
function saveLimitOf(code: string | null): SaveLimit | null {
  if (code === "github_rate_limit") return "github";
  if (code === "save_rate_limit") return "quota";
  return null;
}

/**
 * 送り直しても通らない断り方か (#1228)。中身そのものが受け取れない (ファイル名・大きさ・壊れた
 * マニフェストなど) ときで、列に残すと後ろの版が永遠に送れない。版の欠け (`revision_required`) は
 * 画面が古いだけなので、読み直した後に送れるよう残す。
 */
function refusesContent(status: number, code: string | null): boolean {
  return (
    status === 413 ||
    status === 422 ||
    (status === 400 && code !== "revision_required")
  );
}

/**
 * まとめて送ったのを断られ、1 版ずつ送り直すか (#913)。口の無い古いサーバー・まとめて受け取れない
 * 作品・大きすぎる組と、中身を受け取れないがどの版かを言わなかったとき。本当に作品が無い・権限が
 * 無いなら、1 版ずつでも同じ答えが返る。
 */
function refusesGroup(status: number, failure: SaveFailure): boolean {
  return (
    status === 404 ||
    status === 405 ||
    failure.code === "batch_unavailable" ||
    (failure.runId === null && refusesContent(status, failure.code))
  );
}

/**
 * まとめて送った版のうち、受け取られたもの (先頭から続く分だけ — #913)。送り直しで、前の要求が
 * 途中の版までを受け取り済みのときは一部になる。読めなければ空。
 */
function receivedRuns(
  group: readonly QueuedRun[],
  revisions: unknown
): readonly QueuedRun[] {
  if (!Array.isArray(revisions)) return [];
  const ids = revisions.map(
    (item: unknown) => (item as { id?: unknown } | null)?.id
  );
  const end = group.findIndex((run, index) => ids[index] !== run.id);
  return end === -1 ? group : group.slice(0, end);
}

export type SaveStatus =
  /** 一度も保存していない (Gist がまだ無い)。 */
  | "unsaved"
  /** 保存済みだが、その後に変更がある。 */
  | "dirty"
  | "saving"
  | "saved"
  | "error"
  /**
   * GitHub 上で Gist が消え、作品が凍結された (ADR 0026)。**もう保存しない**。
   *
   * 手元の変更は下書きに残り、新しいスケッチとして持ち出すことだけができる
   * (`detach` してから `saveNow`)。
   */
  | "frozen";

/**
 * 最後の実行を自動保存から外した理由 (#959)。外していなければ null。
 *
 * - `syntax-error` … 実行した中身に構文エラーがあった (エディタの赤線と同じ診断)
 */
export type SkippedRun = "syntax-error";

/**
 * 保存できなかった理由の種類 (ADR 1461)。画面はこれで、次に起きることとできることを言い分ける。
 *
 * - `offline` / `server` … Gist のある作品は、間を空けて自動で送り直す
 * - `limited` … 回数の上限。明ける時刻は `message` が言う
 * - `loggedOut` / `terms` / `conflict` … 作者がすることがある (ログイン・同意・最新の版と合わせる)
 * - `rejected` … 受け取れないと言われた。理由は `message` が言う
 */
export type SaveFailureKind =
  | "offline"
  | "server"
  | "limited"
  | "loggedOut"
  | "terms"
  | "conflict"
  | "rejected";

/**
 * 送っていない変更が、次にいつ送られるか (ADR 1461)。Gist がまだ無い・送る変更が無いなら null。
 *
 * - `soon` … 待っていれば送る (実行した後・解説を書いた後)
 * - `run` … 次に実行したら送る
 * - `manual` … 下書きから戻したままの中身。編集するか、本人が送ると決めるまで送らない (#1057)
 */
export type PendingSave = "soon" | "run" | "manual";

export interface SavedGist {
  readonly id: string;
  readonly url: string;
  readonly revision: string;
  /**
   * その版が Gist でできた時刻 (ミリ秒)。分からなければ無い・null。
   *
   * 着いた版が今の編集元より古い世代かを、これで比べる (#778。`newerGist`)。
   */
  readonly committedAt?: number | null;
}

/**
 * 着いた版 (`next`) を編集元にするか。今の版 (`current`) より古い世代と分かるときだけ退ける。
 *
 * #778 では、保存の応答が同じタブの名前の書き戻しで進めた版より古いことに備えた。
 * 名前の書き戻しは編集元を進めなくなったので (#777)、今その行き違いは起きない。
 * 編集元が保存の通信中に別の経路で進んだときに古い応答で戻さないための守りとして残す。
 * 世代が分からないときは今までどおり着いた方を採る。
 */
export function newerGist(
  current: SavedGist | null,
  next: SavedGist
): SavedGist {
  if (current === null || current.id !== next.id) return next;
  const before = current.committedAt ?? null;
  const after = next.committedAt ?? null;
  if (before !== null && after !== null && after < before) return current;
  return next;
}

export interface SaveState {
  readonly status: SaveStatus;
  /** 作品 ID。器を作った時点で決まる。 */
  readonly sketchId: string | null;
  readonly gist: SavedGist | null;
  /** 最後に保存できた時刻。 */
  readonly savedAt: number | null;
  /** 失敗の理由 (status が error のときだけ)。 */
  readonly message: string | null;
  /** 失敗の種類 (status が error のときだけ)。 */
  readonly failure: SaveFailureKind | null;
  /** 回数の制限が明ける時刻 (failure が limited のときだけ)。言えるよう、分に切り上げてある。 */
  readonly limitedUntil: number | null;
  /** 送っていない変更が次にいつ送られるか (status が dirty のときだけ意味がある)。 */
  readonly pending: PendingSave | null;
  /**
   * 最後に保存できたときに**その保存が送った中身** (#334)。保存で送っていない
   * (開いただけ・切り離した・凍結した) なら null。
   *
   * 着地でサムネイルを撮るかの判定に使う — 撮れるのは最後に実行した中身の描画なので、
   * これと違えばその版の顔にならない。通信の間に書き換えた分 (`hasUnsentChanges`) は
   * 含まない。比べる相手は画面の今の中身ではなく、この版に入った中身。
   */
  readonly savedFiles: SketchFiles | null;
  /**
   * 最後の実行を自動保存から外した理由 (#959)。外していなければ null。
   *
   * status とは別の軸。外した実行は送らないので、status は今までどおり未保存の変更が
   * あること (`dirty`) や、その前の実行の保存の行方 (`saving` / `saved`) を言う。
   * 下ろすのは次の実行 (`scheduleSave`) と明示の保存、作品の切り替え。
   */
  readonly skippedRun: SkippedRun | null;
  /**
   * Gist へ後から送る作品の同期の様子 (#1041)。未同期の版の数・止めた理由・トークンを
   * 断られて送れずにいるか。PATCH の経路 (保存が Gist に書いてから
   * 答える)・まだ Gist が無い・分からないときは null。
   *
   * status とは別の軸。保存は p5stage が受け取った時点で `saved` になる。作者に見せるのは
   * 操作が要るときだけ (`describeSync` — #1188)。
   */
  readonly sync: SyncView | null;
}

/**
 * 初回保存で決める値。公開範囲は後から「共有」でも変えられる (#165)。
 * ライセンスは送らない — すべての作品が CC BY 4.0 (ADR 0098)。
 */
export interface SketchMeta {
  readonly title: string;
  readonly visibility: "public" | "unlisted";
}

/** サーバが作った作品の値 (POST の応答)。 */
export interface CreatedSketch {
  /**
   * 作られた公開範囲 (#302)。応答から読めなければ送った値、それも無ければ null。
   * 送った後で設定を変えられても、作られた値を言うために応答を先に見る。
   */
  readonly visibility: Visibility | null;
  /**
   * 作られた名前 (#780)。応答から読めなければ送った値、それも無ければ null。
   * エディタはこれを「正本に載っている名前」として覚え、作っている間に付け替えた
   * 名前だけを改めて送る。
   */
  readonly title: string | null;
}

export interface SketchSaverOptions {
  /** 保存する内容を取りに行く。予約が確定した時点の中身を送るため関数で持つ。 */
  getFiles(): SketchFiles;
  /** 状態が変わった。表示はこれを受けて描く。 */
  onState(state: SaveState): void;
  /** 既に開いている作品の ID (URL の `?sketch=`)。 */
  sketchId?: string | null;
  /** 初めて保存する作品が、教材を書き換えたものなら元の作品 (#1425)。派生として作る。 */
  getDerivedFrom?(): DerivedFrom | null;
  /**
   * 器ができた。URL に載せ直すために使う。
   *
   * `created` はサーバが作った値 (#289)。送った値ではなくこちらを見せる — 送り損ねた
   * ・サーバが補った値を、送ったつもりの値として言わないため。
   */
  onCreated?(sketchId: string, created: CreatedSketch): void;
  /** 保存しようとして、作品が凍結されていると分かった (ADR 0026)。 */
  onFrozen?(): void;
  /**
   * 保存が着地した後の、一覧に載せない理由 (#551 / ADR 0084)。判定は版が進むときに
   * サーバが書き直すので、保存のたびに応答から受け取る。応答から読めなければ呼ばない。
   */
  onListingHold?(hold: ListingHold | null): void;
  /**
   * 保存しようとして、利用規約への同意が要ると断られた (#290)。`version` は同意を
   * 求めている規約の版。
   *
   * 呼ぶ前に状態は `error` (理由は「利用規約への同意が必要です」) にしてある。同意して
   * もらえたら、呼び出し側が `saveNow` でやり直す。それまで自動保存は止める (実行の
   * たびに断られに行かない)。
   */
  onTermsRequired?(version: string): void;
  /**
   * 保存しようとして、ログインが切れたと断られた (#1264)。p5stage のセッションが切れたときと、
   * セッションは生きたまま GitHub のトークンだけが無効になったとき。後者は画面がログイン中の
   * ままなので、作者には言わないと分からない。
   *
   * 呼ぶ前に状態は `error` (理由は `message`) にしてある。`explicit` は、作者が保存を押した後か。
   * 押したときは毎回、自動保存では次に保存できるまで 1 回だけ呼ぶ。
   */
  onLoginRequired?(message: string, explicit: boolean): void;
  /**
   * 保存しようとして、編集元の版が今の版と違うと断られた (#664)。`currentRevision` は
   * 今の版。
   *
   * 別のタブや GitHub で先に保存されている。手元の変更は未送信のまま残し、状態は
   * `error` にしてある。最新の版と合わせて `rebase` するまで自動保存は止める (同じ版を
   * 何度送っても断られる)。
   */
  onConflict?(currentRevision: string): void;
  /**
   * 受け取られるまでの列を端末に残す先 (#1228)。列か編集元が変わるたびに今の姿を渡し、
   * 空になったら null を渡す。`leave` は、列を残したまま別の作品へ移るとき。
   */
  journal?: {
    record(lane: RunLane | null): void;
    leave(): void;
  };
}

/**
 * 2xx の応答から保存できた版を読めなかったときの理由 (#833)。本番の更新で画面が古くなった
 * ときに起きうるので、読み直しを勧める。
 */
export const UNCONFIRMED_SAVE_MESSAGE = t.saveUnconfirmed;

export class SketchSaver {
  readonly #getFiles: SketchSaverOptions["getFiles"];
  readonly #onState: SketchSaverOptions["onState"];
  readonly #getDerivedFrom: SketchSaverOptions["getDerivedFrom"];
  readonly #onCreated: SketchSaverOptions["onCreated"];
  readonly #onFrozen: SketchSaverOptions["onFrozen"];
  readonly #onListingHold: SketchSaverOptions["onListingHold"];
  readonly #onTermsRequired: SketchSaverOptions["onTermsRequired"];
  readonly #onLoginRequired: SketchSaverOptions["onLoginRequired"];
  readonly #onConflict: SketchSaverOptions["onConflict"];
  readonly #journal: SketchSaverOptions["journal"];

  #sketchId: string | null;
  #gist: SavedGist | null = null;
  #status: SaveStatus = "unsaved";
  #savedAt: number | null = null;
  #message: string | null = null;
  #failure: SaveFailureKind | null = null;
  #pending: PendingSave | null = null;
  /** 書いている解説のファイルと、手が止まったら送る予約 (ADR 1461)。無ければ null。 */
  #doc: {
    readonly name: string;
    readonly timer: ReturnType<typeof setTimeout>;
  } | null = null;
  /** 最後に保存できたときに送った中身 (#334)。`SaveState.savedFiles`。 */
  #savedFiles: SketchFiles | null = null;
  /** 最後の実行を自動保存から外した理由 (#959)。`SaveState.skippedRun`。 */
  #skippedRun: SkippedRun | null = null;
  /** 同期の様子 (#1041)。`SaveState.sync`。 */
  #sync: SyncView | null = null;
  /** 同期の様子を確かめ直すタイマー (#1041)。 */
  #syncTimer: ReturnType<typeof setTimeout> | null = null;
  /** 次に確かめ直すまでの間隔。 */
  #syncDelay = SYNC_CHECK_FIRST_MS;
  /**
   * 同期の様子を書き直した世代 (#1041)。保存の応答と開き直しで進む。確かめ直しの答えは、
   * 引いている間に進んでいたら捨てる (後から書いた方が新しい)。
   */
  #syncEpoch = 0;
  /**
   * 構文の答えを待っている実行を、実行した順に当てるための列 (#959。`scheduleCheckedSave`)。
   */
  #checkedRuns: Promise<void> = Promise.resolve();
  /**
   * 答えを待っている実行がまだ有効かの世代 (#959)。明示の保存と作品の切り替えで進む。
   * 進んだ後に着いた答えは捨てる — 明示の保存がその時点の中身を送り、別の作品へ
   * 切り替えたなら前の作品の実行は送り先が無い。
   */
  #runToken = 0;
  /**
   * 編集元の版 (`#gist.revision`) の中身 (#664)。開いた中身か、最後に保存が送った中身。
   * 競合したときに、最新の版と手元を突き合わせる基準になる。分からなければ null。
   */
  #baseFiles: SketchFiles | null = null;
  /**
   * 編集元の版が今の版と違うと断られ、まだ最新の版に合わせていない (#664)。
   * 立っている間は自動保存を送らない。下ろすのは `rebase` だけ。
   */
  #conflicted = false;
  #dirty = false;
  /**
   * 画面の中身が、開いたときに下書きから戻したままか (#1057)。立っている間の実行は
   * 自動保存に回さない。下ろすのは編集 (`markDirty`)・明示の保存・作品の切り替え。
   */
  #restoredOnly = false;
  #timer: ReturnType<typeof setTimeout> | null = null;
  /** `#timer` が鳴る時刻。 */
  #timerAt = 0;
  #inFlight: Promise<void> | null = null;
  /**
   * 受け取られるまでの版 (#1228)。先頭から順に送り、受け取られたら外す。先頭の版の編集元が
   * `#gist.revision`。
   */
  #queue: readonly QueuedRun[] = [];
  /** 送っている版 (まとめて送るときは、その最後の版) の ID。送っていなければ null。 */
  #sendingId: string | null = null;
  /**
   * ここまでは間隔を待たずに送る、と決めた版の ID (#913。`#flush`)。列に残っている間だけ効く。
   */
  #flushId: string | null = null;
  /** 前に送り始めた時刻 (#913)。今の作品でまだ送っていなければ null。 */
  #lastSentAt: number | null = null;
  /** ライブを見ている人がいるか (#913)。いる間は溜めない。 */
  #watched = false;
  /** サーバーがまとめて受け取れないと答えた (#913)。この作品を開いている間は 1 版ずつ送る。 */
  #oneByOne = false;
  /** ページを離れようとしているか (#913)。送る要求を、ページが消えても続くようにする。 */
  #leaving = false;
  /**
   * 最初の保存 (Gist を作る) を本人が頼んだときの値。立っている間だけ、Gist の無い作品の列を
   * 送る。済むか失敗したら下ろす — 自動では作らない (ADR 0010 決定 5)。
   */
  #creating: { readonly meta: SketchMeta | null } | null = null;
  /**
   * 列の版を最新の版と合わせた後、本人が次に実行するか保存するまで送らない (#664)。
   * 合わせた中身が最新の版の変更を上書きしうることを、先に見てもらうため。
   */
  #held = false;
  /** 通信の失敗の後に送り直すタイマーと、次の間隔 (#1228)。 */
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #retryDelay = RETRY_FIRST_MS;
  /**
   * 「今どの作品を編集しているか」の世代。開き直し・別の作品への切り替え・凍結で進む。
   *
   * 飛んでいる保存の応答が、その間に切り替わった別の作品の状態を上書きしないため。
   */
  #generation = 0;
  /**
   * 利用規約への同意が要ると断られ、まだ明示の保存で試し直していない (#290)。
   *
   * 立っている間は自動保存を送らない。同意するまで何度送っても断られるだけで、
   * 実行のたびに同意のダイアログが出直すことになる。下ろすのは `saveNow` だけ。
   */
  #termsBlocked = false;
  /** 作者が保存を押して、まだ答えが返っていないか (#1264)。 */
  #saveAsked = false;
  /** ログインが切れたと知らせてから、まだ保存できていないか (#1264)。 */
  #loginNotified = false;
  /**
   * GitHub のレート制限 (#705) か保存の上限 (#960) が明ける時刻。制限されていなければ null。
   *
   * どちらも作品ではなく利用者に掛かるので、別の作品へ切り替えても下ろさない。
   */
  #limitedUntil: number | null = null;
  /** 待っている制限の種類。知らせる文言を分ける。 */
  #limitKind: SaveLimit = "github";
  /** 明けたら送り直すためのタイマー。送り始める前の待ち (`#timer`) とは別に持つ。 */
  #limitTimer: ReturnType<typeof setTimeout> | null = null;
  /** レート制限で続けて断られた回数。保存が通ったら 0 に戻す。 */
  #limitStreak = 0;

  constructor(options: SketchSaverOptions) {
    this.#getFiles = options.getFiles;
    this.#onState = options.onState;
    this.#getDerivedFrom = options.getDerivedFrom;
    this.#onCreated = options.onCreated;
    this.#onFrozen = options.onFrozen;
    this.#onListingHold = options.onListingHold;
    this.#onTermsRequired = options.onTermsRequired;
    this.#onLoginRequired = options.onLoginRequired;
    this.#onConflict = options.onConflict;
    this.#journal = options.journal;
    this.#sketchId = options.sketchId ?? null;
  }

  get state(): SaveState {
    return {
      status: this.#status,
      sketchId: this.#sketchId,
      gist: this.#gist,
      savedAt: this.#savedAt,
      message: this.#message,
      failure: this.#failure,
      limitedUntil:
        this.#failure === "limited" ? this.#limitedUntilMinute() : null,
      pending: this.#pending,
      savedFiles: this.#savedFiles,
      skippedRun: this.#skippedRun,
      sync: this.#sync,
    };
  }

  /**
   * 保存済みの作品を開いたことを伝える (再開時)。
   *
   * `files` は開いた版 (`gist.revision`) の中身 (#664)。下書きから始めたときも、
   * 下書きの中身ではなく作品の版の中身を渡す。分からなければ省く。`sync` は開いた時点の
   * 同期の様子 (#1041)。Gist へ後から送る作品でなければ省く。
   */
  adopt(
    sketchId: string,
    gist: SavedGist | null,
    files: SketchFiles | null = null,
    sync: SyncView | null = null
  ): void {
    this.#generation += 1;
    this.#sketchId = sketchId;
    this.#restoredOnly = false;
    this.#gist = gist;
    this.#baseFiles = gist === null ? null : files;
    this.#runToken += 1;
    this.#conflicted = false;
    this.#leaveQueue();
    // 開いた中身は送っていない。前の作品で送った中身と比べさせない (#334)。
    this.#savedFiles = null;
    this.#skippedRun = null;
    this.#dirty = false;
    this.#setSync(gist === null ? null : sync);
    this.#emit(gist === null ? "unsaved" : "saved");
  }

  /**
   * 前に開いたタブが送り切れなかった版を引き継いで、送り始める (#1228)。`adopt` の後に呼ぶ。
   * `adopt` には、今の最新の版ではなく**その列の編集元** (`RunLane.gist` / `baseFiles`) を渡す。
   * 先に進んでいたら、送ったときに版の食い違いと分かって `onConflict` に渡る。
   *
   * 最新の版と合わせただけで閉じていた列は、本人が次に実行するか保存するまで送らない。
   */
  restoreRuns({ runs, held }: Pick<RunLane, "runs" | "held">): void {
    if (this.#gist === null || runs.length === 0) return;
    this.#held = held;
    this.#setQueue(runs);
    this.#emit("dirty");
    void this.#flush();
  }

  /**
   * 今の作品から切り離す (新規に始めるとき)。凍結もここで解ける。
   *
   * 予約中の自動保存も捨てる。これをやらないと、新しく書き始めた内容が**前の作品の
   * Gist へ**書き込まれる。
   */
  detach(): void {
    this.#clearTimer();
    this.#generation += 1;
    this.#sketchId = null;
    this.#restoredOnly = false;
    this.#runToken += 1;
    this.#gist = null;
    this.#savedAt = null;
    this.#savedFiles = null;
    this.#baseFiles = null;
    this.#conflicted = false;
    this.#leaveQueue();
    this.#skippedRun = null;
    this.#setSync(null);
    this.#dirty = false;
    this.#emit("unsaved");
  }

  /**
   * 作品が凍結された (ADR 0026)。以後は自動保存も明示の保存も送らない。
   *
   * 予約中の自動保存を捨て、飛んでいる保存の応答も世代で無効にする — 凍結の後に
   * 着地した保存が「保存しました」と出すと、編集できない作品に書けたように見える。
   * 抜け出すのは `detach` (新しいスケッチとして始める) だけ。
   */
  freeze(): void {
    this.#clearTimer();
    this.#generation += 1;
    this.#gist = null;
    this.#runToken += 1;
    this.#savedFiles = null;
    this.#baseFiles = null;
    this.#conflicted = false;
    // 送り先が無くなった。最新の中身は下書きにある。
    this.#clearRetry();
    this.#clearDoc();
    this.#setQueue([]);
    this.#skippedRun = null;
    // 凍結した作品にはもう送らない。止めた理由 (`gone`) を重ねて言わない。
    this.#setSync(null);
    this.#emit("frozen");
  }

  get frozen(): boolean {
    return this.#status === "frozen";
  }

  /** 編集元の版の中身 (#664)。分からなければ null。 */
  get baseFiles(): SketchFiles | null {
    return this.#baseFiles;
  }

  /** 版の食い違いで断られ、まだ最新の版に合わせていないか (#664)。 */
  get conflicted(): boolean {
    return this.#conflicted;
  }

  /**
   * 最新の版に合わせた (#664)。呼び出し側が最新の版 (`revision` / `files`) と手元を
   * 混ぜてエディタへ戻した後に呼ぶ。以後はその版を編集元として送る。
   *
   * 列に残る版も、1 つずつ同じ決まりで最新の版と合わせる (#1228)。中身が変わるので ID を
   * 振り直す。合わせた中身はどれもまだ送っていない — 次の実行か明示の保存で送る。合わせるものが
   * 無かった (最新の版の中身が編集元と同じ) なら、`unchanged` で列をそのまま残し、`resend` で
   * 送り直す。
   */
  rebase(revision: string, files: SketchFiles, unchanged = false): void {
    if (this.#gist === null || this.#status === "frozen") return;
    const base = this.#baseFiles;
    this.#gist = { ...this.#gist, revision };
    this.#baseFiles = files;
    this.#conflicted = false;
    this.#dirty = true;
    if (unchanged) {
      this.#setQueue(this.#queue);
    } else {
      this.#held = true;
      let merged: readonly QueuedRun[] = [];
      for (const run of this.#queue) {
        const next = mergeSketchFiles({
          base,
          local: run.files,
          remote: files,
        });
        // 最新の版にすべて含まれていた版は、もう一度残すことになるので送らない。
        if (merged.length === 0 && sameSketchFiles(next.files, files)) continue;
        merged = enqueueRun(merged, {
          ...run,
          id: crypto.randomUUID(),
          files: next.files,
        });
      }
      this.#setQueue(merged);
    }
    this.#emit("dirty");
  }

  /**
   * 断られた保存を送り直す (#664 で、合わせるものが無かったとき)。列の先頭から、実行した
   * (押した) ときの中身のまま送る (#665 — 後から打った分を混ぜない)。
   */
  resend(): Promise<void> {
    if (this.#status === "frozen" || this.#conflicted) return Promise.resolve();
    if (this.#queue.length === 0) return this.saveNow();
    return this.#flush();
  }

  /**
   * 版の食い違いで断られたが、最新の版の中身が送ろうとした版と同じだった (#1228)。届いていて
   * 応答だけが失われたとみなし、最新の版を編集元にして続きを送る。違えば false で、何もしない。
   *
   * サーバーが ID で見分けられなかったとき (GitHub に書けた直後に途切れた) の備え。
   */
  acceptLatest(revision: string, files: SketchFiles): boolean {
    const head = this.#queue[0];
    if (this.#gist === null || !this.#conflicted || head === undefined) {
      return false;
    }
    if (!sameSketchFiles(head.files, files)) return false;
    this.#conflicted = false;
    this.#land([head], { ...this.#gist, revision, committedAt: null });
    void this.#flush();
    return true;
  }

  /**
   * 送っていない変更があるか。
   *
   * 状態が `saved` でも真のことがある — 自動保存が送るのは実行した中身で、実行の
   * 後や保存の通信の間に書き替えた分は送っていない (#665)。下書きを消してよいのは、
   * これが偽のときだけ (#168)。
   */
  get hasUnsentChanges(): boolean {
    return this.#dirty || this.#queue.length > 0;
  }

  /**
   * 走っている保存が (列の続きも含めて) 着地するまで待つ (#854 — 更新の札で読み直す前)。
   * 失敗しても投げない。送り始める前と制限の待ちは待たない — どちらも送っていない変更として
   * 残り、`hasUnsentChanges` が言う。長い列は途中で待つのをやめる。残りは端末にあり、読み直した
   * 後に続きから送る (#1228)。
   *
   * まとめて送る作品では、溜めている版があればここで送り始める (#913)。溜める間は長く、送って
   * いない変更として扱うと、読み直すたびに確かめることになる。
   */
  async settled(): Promise<void> {
    if (this.#sync !== null) void this.#flush();
    if (this.#inFlight === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, SETTLE_TIMEOUT_MS);
    });
    await Promise.race([this.#inFlight, deadline]);
    clearTimeout(timer);
  }

  /**
   * 開いた作品を、手元の下書きから始めた (#1057 / ADR 0113 の追記)。`adopt` の後に呼ぶ。
   *
   * 未送信の変更として扱うが、**本人が編集するまで実行しても自動保存しない**。下書きは
   * 同じブラウザのタブの間で共有なので、別のタブの書きかけのことがある。開いただけで
   * Gist へ送らない。明示の保存は編集の前でも送る。
   */
  markRestored(): void {
    this.#dirty = true;
    this.#restoredOnly = true;
    if (this.#status === "frozen") return;
    this.#emit(this.#gist === null ? "unsaved" : "dirty");
  }

  /**
   * 内容が変わった。送るのは実行か明示の保存。
   *
   * 解説 (`README.md`) だけは実行と関係が無いので、`edited` に渡されたら、手が止まったところで
   * そのファイルだけを送る (ADR 1461)。
   */
  markDirty(edited: string | null = null): void {
    this.#dirty = true;
    this.#restoredOnly = false;
    // 凍結中はフラグだけ持つ。表示は凍結のまま (どこにも保存しないので「未保存」と
    // 言い直す意味が無い)。
    if (this.#status === "frozen") return;
    if (
      edited !== null &&
      readmeName(Object.keys(this.#getFiles())) === edited
    ) {
      this.#awaitDoc(edited);
    }

    // 保存の通信の間に打った分は、着地の後に勝手には送らない。送るのは次の実行か
    // 明示の保存 (#665 — まだ動かしていない中身を履歴とライブに載せない)。
    if (this.#status === "saving") return;
    // 失敗の理由は次の保存まで出したままにする。打鍵で消えると、何が起きて
    // 保存できていないのか分からないまま書き続けることになる。
    if (this.#status === "error") return;

    const next = this.#gist === null ? "unsaved" : "dirty";
    if (this.#status !== next || this.#pending !== this.#nextPending()) {
      this.#emit(next);
    }
  }

  /** 解説を書いている。手が止まったら送る。 */
  #awaitDoc(name: string): void {
    this.#clearDoc();
    if (this.#gist === null) return;
    this.#doc = { name, timer: setTimeout(() => this.#sendDoc(), DOC_IDLE_MS) };
  }

  #clearDoc(): void {
    if (this.#doc === null) return;
    clearTimeout(this.#doc.timer);
    this.#doc = null;
  }

  /**
   * 書いた解説だけを、最後の版に載せて送る (ADR 1461)。まだ実行していないほかのファイルの変更は
   * 混ぜない (#665)。最新の版と合わせるのを待っている間は、合わせた後の実行が解説も送る。
   */
  #sendDoc(): void {
    const name = this.#doc?.name;
    this.#clearDoc();
    if (name === undefined || this.#gist === null) return;
    if (this.#held || this.#conflicted) return;
    const last = this.#queue.at(-1)?.files ?? this.#baseFiles;
    const text = this.#getFiles()[name];
    // 空のファイルは Gist に置けない。消した・改名した解説は、次の実行が送る。
    if (last === null || text === undefined || text.trim() === "") return;
    this.#enqueue({ ...last, [name]: text });
  }

  /** 送っていない変更が、次にいつ送られるか。 */
  #nextPending(): PendingSave | null {
    if (this.#gist === null) return null;
    if (this.#restoredOnly) return "manual";
    const queued = this.#held ? undefined : this.#queue.at(-1)?.files;
    if (queued === undefined && this.#doc === null) return "run";
    const files = this.#getFiles();
    const last = queued ?? this.#baseFiles;
    if (last === null) return "run";
    const doc = this.#doc?.name;
    const text = doc === undefined ? undefined : files[doc];
    const next =
      doc === undefined || text === undefined ? last : { ...last, [doc]: text };
    return sameSketchFiles(files, next) ? "soon" : "run";
  }

  /**
   * 実行のたびに、**実行した中身** (`files`) を渡して呼ぶ (#665)。Gist ができている
   * 作品だけ、列に足して少し後に送る。続けて実行した分も、実行した順に全部送る (#1228)。
   *
   * 前の版から変わっていなければ足さない。同じ内容でリビジョンを増やしても履歴が読みにくく
   * なるだけ。下書きから戻したままの中身も送らない (#1057。`markRestored`)。
   *
   * 版の食い違い・同意・制限を待っている間も列には足す。送るのは、それが済んだ後。
   */
  scheduleSave(files: SketchFiles): void {
    if (this.#status === "frozen" || this.#restoredOnly) return;
    // 外した実行より新しい実行が来た。外したことはもう最後の実行の話ではない (#959)。
    this.#clearSkippedRun();
    if (this.#gist === null && this.#creating === null) return;
    this.#held = false;
    // 書いていた解説も、この実行の中身に入っている。
    const doc = this.#doc?.name;
    if (doc !== undefined && files[doc] === this.#getFiles()[doc]) {
      this.#clearDoc();
    }
    this.#enqueue(files);
  }

  /** 列に足して、少し後に送る。最後の版から変わっていなければ足さない。 */
  #enqueue(files: SketchFiles): void {
    if (this.#queue.length > 0 || !this.#unchanged(files)) {
      this.#append(files, false);
    }
    if (this.#queue.length === 0) {
      this.#settleUnchanged();
      return;
    }
    if (this.#termsBlocked || this.#conflicted) return;
    if (this.#rateLimited()) {
      this.#holdForRateLimit();
      return;
    }
    // 送っている間に足した分は、その流れの続きが送る。
    if (this.#inFlight !== null) return;
    this.#schedule(Math.max(AUTO_SAVE_DELAY_MS, this.#waitMs()));
    if (this.#status === "dirty" || this.#status === "saved") {
      this.#emit("dirty");
    }
  }

  /**
   * 書き換えてから元に戻した中身を実行した。送るものは無く、画面の中身は保存した版と同じなので、
   * 「未保存」を下ろす (ADR 1461。ボタンが無いので、下ろさないと直す手段が無い)。
   */
  #settleUnchanged(): void {
    if (this.#status !== "dirty" || this.#baseFiles === null) return;
    if (!sameSketchFiles(this.#getFiles(), this.#baseFiles)) return;
    this.#clearDoc();
    this.#dirty = false;
    this.#savedFiles = this.#baseFiles;
    this.#emit("saved");
  }

  /** 送り始める予約を入れる。先に入っている予約の方が早ければ、そのままにする。 */
  #schedule(delayMs: number): void {
    const at = Date.now() + delayMs;
    if (this.#timer !== null && this.#timerAt <= at) return;
    this.#clearTimer();
    this.#timerAt = at;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#flush();
    }, delayMs);
  }

  /**
   * 列の先頭を送るまで、あと何ミリ秒溜めるか (#913)。
   *
   * 溜めるのは Gist へ後から送る作品だけ。直接書く作品は 1 版ごとに Gist への書き込みが要り、
   * まとめられない。
   */
  #waitMs(): number {
    if (this.#sync === null || this.#watched || this.#oneByOne) return 0;
    if (this.#lastSentAt === null) return 0;
    if (this.#queue.some((run) => run.explicit || run.id === this.#flushId)) {
      return 0;
    }
    // 1 組に入る分が溜まったら、時間を待たない。
    if (
      this.#queue.length >= MAX_GROUP_RUNS ||
      groupSize(this.#queue) < this.#queue.length
    ) {
      return 0;
    }
    return Math.max(0, this.#lastSentAt + GROUP_INTERVAL_MS - Date.now());
  }

  /**
   * ライブを見ている人がいるかが変わった (#913)。見ている人の画面は保存した版を追っているので、
   * いる間は溜めない。来た時点で、溜まっている分も送る。
   */
  setWatched(watched: boolean): void {
    if (this.#watched === watched) return;
    this.#watched = watched;
    if (watched && !this.#rateLimited()) void this.#flush();
  }

  /**
   * 実行のたびに、実行した中身と、それを自動保存から外す理由の答え (`verdict`) を渡して
   * 呼ぶ (#959)。答えが null なら `scheduleSave`、理由があれば `skipRun` に回す。
   *
   * 答え (言語サービスへの問い合わせ) は非同期なので、2 つの行き違いをここで防ぐ。
   *
   * - **答えは実行した順に当てる**。続けて実行したとき、前の動く版の答えを後の
   *   構文エラーの答えが追い越すと、前の版を予約しないまま外すことになる
   * - **答えを待つ間に明示の保存か作品の切り替えがあれば、その答えは捨てる**。
   *   明示の保存はその時点の中身を送るので、着いてから前の実行を予約し直すと、保存の後に
   *   古い実行の中身を送って上書きしうる
   *
   * 答えが来ない・失敗したときは、今までどおり保存する (`SYNTAX_CHECK_TIMEOUT_MS`)。
   *
   * 下書きから戻したままの中身か (#1057) は、答えが着いた時ではなく**実行した時**に見る。
   * 待つ間に打たれても、実行したのは戻したままの中身なので送らない。
   */
  scheduleCheckedSave(
    files: SketchFiles,
    verdict: Promise<SkippedRun | null>
  ): void {
    const token = this.#runToken;
    const restoredOnly = this.#restoredOnly;
    const answer = new Promise<SkippedRun | null>((resolve) => {
      const timer = setTimeout(() => resolve(null), SYNTAX_CHECK_TIMEOUT_MS);
      verdict.then(
        (reason) => {
          clearTimeout(timer);
          resolve(reason);
        },
        () => {
          clearTimeout(timer);
          resolve(null);
        }
      );
    });
    this.#checkedRuns = this.#checkedRuns
      .then(() => answer)
      .then((reason) => {
        if (token !== this.#runToken) return;
        if (reason !== null) this.skipRun(reason);
        else if (!restoredOnly) this.scheduleSave(files);
      });
  }

  /**
   * 実行した中身を自動保存から外す (#959)。`scheduleSave` の代わりに呼ぶ。
   *
   * 構文エラーのある中身は動かないので、「動かした形」の履歴 (要件 3.2) にも、
   * ライブの観覧者に届ける版にも入れない。ライブは保存を経由するので、観覧者には
   * 直前の動く版が映り続ける。
   *
   * **予約していた前の実行は取り消さない**。前の実行は動いた版で、全版を残す方針
   * (#908 の決定 1) では残す版であり、観覧者に映し続ける「直前の動く版」でもある。
   * 明示の保存 (`saveNow`) は外さない — 作者が送ると決めた中身は、構文エラーがあっても送る。
   *
   * 外したことは `SaveState.skippedRun` で知らせる。Gist がまだ無い作品はそもそも
   * 自動保存しないので、外したとは言わない。
   */
  skipRun(reason: SkippedRun): void {
    if (this.#status === "frozen" || this.#gist === null) return;
    if (this.#skippedRun === reason) return;
    this.#skippedRun = reason;
    this.#onState(this.state);
  }

  #clearSkippedRun(): void {
    if (this.#skippedRun === null) return;
    this.#skippedRun = null;
    this.#onState(this.state);
  }

  /**
   * 実行した中身が保存済みの版と同じか。版の中身が分からなければ、開いてから・最後に
   * 送ってから変更が無いか (`#dirty`) で見る (実行した中身はその時点の編集内容)。
   */
  #unchanged(files: SketchFiles): boolean {
    return this.#baseFiles === null
      ? !this.#dirty
      : sameSketchFiles(files, this.#baseFiles);
  }

  /**
   * 今すぐ保存する。初回は `meta` (タイトルと公開範囲) が要る。
   *
   * その時点の編集内容を列の最後に足して、列の先頭から送る。続けて実行した版が残っていれば、
   * それも先に残る (#1228)。
   *
   * 失敗しても投げない。保存できないことは分岐の一つで、編集を止める理由にはならない。
   */
  saveNow(meta: SketchMeta | null = null): Promise<void> {
    this.#clearTimer();
    this.#clearDoc();
    this.#leaving = false;
    if (this.#status === "frozen") return Promise.resolve();
    // 作者が送ると決めた。外した実行の中身も、変わっていればこの保存に入る (#959)。
    // 答えを待っている実行も、この保存が送る中身より古い。
    this.#runToken += 1;
    this.#clearSkippedRun();
    // 明示の保存は、同意が要ると断られた後でも送る (同意した後のやり直しもここを通る)。
    this.#termsBlocked = false;
    // 戻した下書きを送ると本人が決めた。以後の実行は普段どおり自動保存する (#1057)。
    this.#restoredOnly = false;
    // 変わっていないなら送らない。同じ内容のリビジョンは履歴を読みにくくする。
    if (!this.#dirty && this.#queue.length === 0 && this.#gist !== null) {
      return Promise.resolve();
    }
    if (this.#gist === null) this.#creating ??= { meta };
    this.#held = false;
    this.#append(this.#getFiles(), true);
    this.#saveAsked = true;
    // 食い違いを合わせていなければ、もう一度断られて同じ案内が出る。
    this.#conflicted = false;
    if (this.#rateLimited()) {
      this.#holdForRateLimit();
      return Promise.resolve();
    }
    return this.#flush();
  }

  /**
   * ページを離れる・隠す。
   *
   * Gist へ後から送る作品では、溜めている版をすぐ送る (#913)。受け取られるかを見届けられなくても、
   * 列は端末に残っていて、同じ ID で送り直すので版は重ならない。直接書く作品では、送り始める前の
   * 自動保存を止める。GitHub への書き込みを挟むので、離れる間際に始めても着地しない。どちらも、
   * 残った分は戻ったとき (`resume`) か次に開いたときに送る。
   *
   * レート制限が明けるのを待つ送信 (#705) と、通信の失敗の後の送り直しは止めない。ページを
   * 一度隠しただけで、「自動で保存します」と言った保存が無くなってしまう。
   */
  leave(): void {
    // 書いたばかりの解説も、列に入れてから離れる。
    if (this.#doc !== null) this.#sendDoc();
    this.#clearTimer();
    if (this.#sync === null) return;
    this.#leaving = true;
    void this.#flush();
  }

  /**
   * 残っている列を、待ちの間隔を待たずに送る (#1228)。通信が戻った・ページに戻って来たときに
   * 呼ぶ。送るものが無い・送れない状態なら何もしない。
   */
  resume(): void {
    this.#leaving = false;
    if (this.#gist === null || this.#rateLimited()) return;
    void this.#flush();
  }

  #clearTimer(): void {
    if (this.#timer === null) return;
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  #append(files: SketchFiles, explicit: boolean): void {
    this.#setQueue(
      enqueueRun(
        this.#queue,
        { id: crypto.randomUUID(), files, ranAt: Date.now(), explicit },
        this.#sendingId
      )
    );
  }

  /** 列を替えて、端末の写しも揃える。編集元だけが変わったときも呼ぶ。 */
  #setQueue(queue: readonly QueuedRun[]): void {
    this.#queue = queue;
    const [sketchId, gist] = [this.#sketchId, this.#gist];
    this.#journal?.record(
      sketchId === null || gist === null || queue.length === 0
        ? null
        : {
            sketchId,
            gist,
            baseFiles: this.#baseFiles,
            runs: queue,
            held: this.#held,
          }
    );
  }

  /** 別の作品へ移る。送り切れていない列は端末に残し、次にその作品を開いたときに送る。 */
  #leaveQueue(): void {
    this.#clearRetry();
    this.#clearDoc();
    if (this.#queue.length > 0) this.#journal?.leave();
    this.#queue = [];
    this.#creating = null;
    this.#saveAsked = false;
    this.#held = false;
    this.#flushId = null;
    this.#lastSentAt = null;
    this.#oneByOne = false;
  }

  /** 列を今送ってよいか。 */
  #sendable(): boolean {
    return (
      this.#queue.length > 0 &&
      (this.#gist !== null || this.#creating !== null) &&
      this.#status !== "frozen" &&
      !this.#held &&
      !this.#conflicted &&
      !this.#termsBlocked &&
      !this.#rateLimited()
    );
  }

  /** 今ある列を、溜めずに最後まで送る。 */
  #flush(): Promise<void> {
    this.#clearTimer();
    this.#flushId = this.#queue.at(-1)?.id ?? null;
    return this.#drain();
  }

  /**
   * 列を先頭から順に送る。同時に 2 本は走らせない — 前の答えが、次に送る版の編集元になる。
   * 走っている間に足された版も、同じ流れが続けて送る (溜める間なら予約を入れて終える)。
   */
  #drain(): Promise<void> {
    if (this.#inFlight !== null) return this.#inFlight;
    if (!this.#sendable()) return Promise.resolve();
    this.#clearRetry();
    this.#inFlight = this.#sendAll().finally(() => {
      this.#inFlight = null;
    });
    return this.#inFlight;
  }

  async #sendAll(): Promise<void> {
    while (this.#sendable()) {
      const wait = this.#waitMs();
      if (wait > 0) {
        this.#schedule(wait);
        this.#emit("dirty");
        return;
      }
      const group = this.#nextGroup();
      this.#sendingId = group.at(-1)?.id ?? null;
      this.#lastSentAt = Date.now();
      const next = await this.#send(group);
      this.#sendingId = null;
      if (next === "stop") return;
    }
  }

  /** 次に送る版。Gist へ後から送る作品では、列の先頭から 1 組に入るだけ (#913)。 */
  #nextGroup(): readonly QueuedRun[] {
    const count =
      this.#sync === null || this.#gist === null || this.#oneByOne
        ? 1
        : groupSize(this.#queue);
    return this.#queue.slice(0, count);
  }

  /**
   * 版を送る。1 版だけなら今までの口、2 版以上ならまとめて受け取る口 (#913) へ。
   *
   * 編集元の版 (#664) を添える。初回 (Gist がまだ無い) は比べる版が無い。明示の保存は、Gist へ
   * 後から送る作品で間隔を待たずに送ってもらう (`urgent` — #1017)。ID は送り直しを見分ける (#1228)。
   */
  #request(sketchId: string, group: readonly QueuedRun[]): Promise<Response> {
    const path = `/api/sketches/${encodeURIComponent(sketchId)}`;
    const headers = { "Content-Type": "application/json" };
    const [first] = group as readonly [QueuedRun, ...QueuedRun[]];
    const { files, id, ranAt, explicit } = first;
    if (this.#gist === null) {
      return fetch(`${path}/files`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ files }),
      });
    }
    const baseRevision = this.#gist.revision;
    const now = Date.now();
    const many = group.length > 1;
    const body = JSON.stringify(
      many
        ? encodeRunGroup(
            baseRevision,
            group,
            group.some((run) => run.explicit),
            now
          )
        : {
            files,
            baseRevision,
            saveId: id,
            ageMs: Math.max(0, now - ranAt),
            ...(explicit ? { urgent: true } : {}),
          }
    );
    return fetch(`${path}/${many ? "runs" : "files"}`, {
      method: many ? "POST" : "PUT",
      headers,
      body,
      ...(this.#leaving && fileByteLength(body) <= KEEPALIVE_MAX_BYTES
        ? { keepalive: true }
        : {}),
    });
  }

  /**
   * 1 組を送る。続きを送ってよければ `next`。間に別の作品へ切り替わっていたときも `next` を
   * 返し、切り替えた先の列があれば続けて送る。
   */
  async #send(group: readonly QueuedRun[]): Promise<"next" | "stop"> {
    const generation = this.#generation;
    const last = group.at(-1);
    this.#emit("saving");
    // 列の最後の版まで送るなら、画面の中身と違う分だけが送っていない変更として残る (#665)。
    if (last !== undefined && this.#queue.at(-1) === last) {
      this.#dirty = !sameSketchFiles(last.files, this.#getFiles());
    }

    try {
      let sketchId = this.#sketchId;
      if (sketchId === null) {
        const created = await this.#createSketch(this.#creating?.meta ?? null);
        if (generation !== this.#generation) return "next";
        if (created === null) {
          this.#abandonCreation();
          return "stop";
        }
        sketchId = created.id;
        this.#sketchId = sketchId;
        this.#onCreated?.(sketchId, {
          visibility: created.visibility,
          title: created.title,
        });
      }

      const response = await this.#request(sketchId, group);

      // 通信の間に別の作品へ切り替わっていたら、この結果は今の状態ではない。ただし
      // レート制限と保存の上限は利用者に掛かるので、切り替わっていても覚える
      // (#705 / #960)。
      if (generation !== this.#generation && response.status !== 429) {
        return "next";
      }

      if (!response.ok) {
        const failure = await describeFailure(response);
        const limited = saveLimitOf(failure.code);
        if (limited !== null) {
          this.#startRateLimit(response.headers.get("Retry-After"), limited);
        }
        if (generation !== this.#generation) return "next";
        if (group.length > 1 && refusesGroup(response.status, failure)) {
          this.#oneByOne = true;
          return "next";
        }
        const refused = group.find((run) => run.id === failure.runId);
        const next = this.#refused(
          refused ?? group[0],
          response.status,
          failure,
          limited !== null
        );
        if (response.status === 401) this.#requireLogin(failure.message);
        else this.#saveAsked = false;
        return next;
      }

      const body = (await response.json()) as {
        gist?: unknown;
        sketch?: unknown;
        sync?: unknown;
        revisions?: unknown;
      };
      if (generation !== this.#generation) return "next";
      // 2xx でも、できた版が読めなければ保存できたとは言わない (#833)。言うと下書きが
      // 消え、何も書けていなかったときに手元の変更が画面にしか残らない。本番の更新を
      // またいで応答の形が変わったときや、保存のエンドポイントでないものが答えたときにあたる。
      // 本当は書けていたなら、読み直した後の送り直しが ID で受け取り済みと分かる (#1228)。
      const gist = readSavedGist(body.gist);
      const received =
        group.length > 1 ? receivedRuns(group, body.revisions) : group;
      if (gist === null || received.length === 0) {
        this.#fail(UNCONFIRMED_SAVE_MESSAGE);
        this.#abandonCreation();
        return "stop";
      }
      // Gist へ後から送る作品なら、同期の様子が載る (#1041)。載っていなければ (PATCH の経路・
      // 前の版のサーバー) 確かめ直さない。
      this.#setSync(readSyncView(body.sync));
      if (typeof body.sketch === "object" && body.sketch !== null) {
        this.#onListingHold?.(readListingHold(body.sketch));
      }
      this.#limitStreak = 0;
      this.#land(received, gist);
      return "next";
    } catch {
      if (generation !== this.#generation) return "next";
      this.#failAndRetry(t.saveOffline, "offline");
      return "stop";
    }
  }

  /** 版が受け取られた (列の先頭から。1 つ以上)。列から外し、最後の版を次の編集元にする。 */
  #land(received: readonly QueuedRun[], gist: SavedGist): void {
    const files = received.at(-1)?.files ?? null;
    // 保存の間に同じタブの名前の書き戻しが版を進めていれば、新しい世代の方を残す (#778)。
    this.#gist = newerGist(this.#gist, gist);
    this.#creating = null;
    this.#retryDelay = RETRY_FIRST_MS;
    this.#saveAsked = false;
    this.#loginNotified = false;
    this.#savedAt = Date.now();
    // 着地に渡すのは、この版が送った中身 (#334)。
    this.#savedFiles = files;
    // 送った中身が新しい版の中身。次の競合はここを基準に突き合わせる (#664)。
    this.#baseFiles = files;
    const landed = new Set(received.map((run) => run.id));
    this.#setQueue(this.#queue.filter((run) => !landed.has(run.id)));
    this.#emit("saved");
    // 送っている間に書いた分は、まだ送っていない。「保存済み」のまま見せない (ADR 1461)。
    if (this.#queue.length > 0 || !this.#dirty) return;
    this.#dirty = files === null || !sameSketchFiles(files, this.#getFiles());
    if (this.#dirty) this.#emit("dirty");
  }

  /**
   * 断られた。版を列に残すか外すかを決め、理由を状態に出す。制限・同意・食い違いは、それが
   * 済むまで `#sendable` が止める。`refused` は、中身を受け取れないと言われた版。
   */
  #refused(
    refused: QueuedRun | undefined,
    status: number,
    failure: SaveFailure,
    limited: boolean
  ): "next" | "stop" {
    if (limited) {
      this.#holdForRateLimit();
      return "next";
    }
    if (failure.code === "gist_deleted") {
      // 送れなかった中身は手元 (と下書き) にしか無い。フラグを戻してから凍る。
      this.#dirty = true;
      this.freeze();
      this.#onFrozen?.();
      return "next";
    }
    if (failure.termsVersion !== null) {
      this.#abandonCreation();
      this.#requireTerms(failure.message, failure.termsVersion);
      return "next";
    }
    if (
      failure.code === "revision_conflict" &&
      failure.currentRevision !== null
    ) {
      this.#conflicted = true;
      this.#fail(failure.message, "conflict");
      this.#onConflict?.(failure.currentRevision);
      return "next";
    }
    if (this.#gist === null) {
      this.#fail(failure.message, failureKind(status));
      this.#abandonCreation();
      return "stop";
    }
    if (refusesContent(status, failure.code)) {
      this.#setQueue(this.#queue.filter((run) => run !== refused));
      this.#fail(failure.message);
      return "next";
    }
    if (status >= 500) this.#failAndRetry(failure.message, "server");
    else this.#fail(failure.message, failureKind(status));
    return "stop";
  }

  /** 最初の保存ができなかった。もう一度押してもらう (自動では作らない — ADR 0010 決定 5)。 */
  #abandonCreation(): void {
    if (this.#gist !== null) return;
    this.#creating = null;
    this.#queue = [];
  }

  /**
   * 通信の失敗かサーバーの不調。列はそのままにして、間隔を延ばしながら送り直す (#1228)。
   * 届いていて応答だけが失われていても、同じ ID なので版は重ならない。
   */
  #failAndRetry(message: string, failure: "offline" | "server"): void {
    this.#fail(message, failure);
    this.#abandonCreation();
    if (this.#gist === null) return;
    this.#clearRetry();
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      void this.#flush();
    }, this.#retryDelay);
    this.#retryDelay = Math.min(this.#retryDelay * 2, RETRY_MAX_MS);
  }

  #clearRetry(): void {
    if (this.#retryTimer === null) return;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
  }

  /** 器を作る。失敗したら null を返し、状態には理由を残す。 */
  async #createSketch(
    meta: SketchMeta | null
  ): Promise<(CreatedSketch & { readonly id: string }) | null> {
    const response = await fetch("/api/sketches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...meta,
        derivedFrom: this.#getDerivedFrom?.() ?? undefined,
      }),
    });

    if (!response.ok) {
      const failure = await describeFailure(response);
      if (failure.termsVersion !== null) {
        this.#requireTerms(failure.message, failure.termsVersion);
      } else {
        this.#fail(failure.message, failureKind(response.status));
        if (response.status === 401) this.#requireLogin(failure.message);
      }
      return null;
    }

    const body = (await response.json()) as {
      sketch?: { id?: string; visibility?: unknown; title?: unknown };
    };
    const id = body.sketch?.id;
    if (typeof id !== "string") {
      this.#fail(t.saveUnreadable);
      return null;
    }
    const visibility = body.sketch?.visibility;
    const title = body.sketch?.title;
    return {
      id,
      visibility: isVisibility(visibility)
        ? visibility
        : (meta?.visibility ?? null),
      title:
        typeof title === "string" && title !== ""
          ? title
          : (meta?.title.trim() ?? null),
    };
  }

  /**
   * 利用規約への同意が要ると断られた (#290)。失敗として理由を出し、自動保存を止めてから
   * 呼び出し側に知らせる (同意のダイアログを出すのはあちら)。
   */
  #requireTerms(message: string, version: string): void {
    this.#termsBlocked = true;
    this.#fail(message, "terms");
    this.#onTermsRequired?.(version);
  }

  /** ログインが切れたと断られた (#1264)。状態に理由を出した後に呼ぶ。 */
  #requireLogin(message: string): void {
    const explicit = this.#saveAsked;
    this.#saveAsked = false;
    if (!explicit && this.#loginNotified) return;
    this.#loginNotified = true;
    this.#onLoginRequired?.(message, explicit);
  }

  /** GitHub のレート制限か保存の上限が明けるのを待っているか (#705 / #960)。 */
  #rateLimited(): boolean {
    if (this.#limitedUntil === null) return false;
    if (Date.now() < this.#limitedUntil) return true;
    // 端末が眠っている間に明けると、タイマーより先にここへ来ることがある。
    this.#clearRateLimit();
    return false;
  }

  /**
   * レート制限で断られた。明けるまで送るのを止める (#705)。
   *
   * 待つのは断った側の示す秒数 (`Retry-After`)。GitHub に待ったのにまた断られたら、
   * 倍々に延ばす (1 時間まで。GitHub がそれより長く言えば、そちらに従う)。p5stage の
   * 保存の上限 (`quota`) は、次の枠が空く時刻をサーバーが数えて返すので延ばさない (#960)。
   */
  #startRateLimit(retryAfter: string | null, kind: SaveLimit): void {
    const parsed = Number(retryAfter);
    const base =
      Number.isFinite(parsed) && parsed > 0
        ? parsed
        : RATE_LIMIT_DEFAULT_SECONDS;
    let wait = base;
    if (kind === "github") {
      const backoff = Math.min(
        base * 2 ** this.#limitStreak,
        RATE_LIMIT_MAX_BACKOFF_SECONDS
      );
      this.#limitStreak += 1;
      wait = Math.max(base, backoff);
    }

    this.#clearRateLimit();
    this.#limitKind = kind;
    const waitMs = wait * 1000;
    this.#limitedUntil = Date.now() + waitMs;
    this.#limitTimer = setTimeout(() => this.#resumeAfterRateLimit(), waitMs);
  }

  /** 出すのは分まで。秒を切り捨てると、言った時刻に押しても断られる。 */
  #limitedUntilMinute(): number {
    return (
      Math.ceil((this.#limitedUntil ?? Date.now()) / MINUTE_MS) * MINUTE_MS
    );
  }

  #clearRateLimit(): void {
    this.#limitedUntil = null;
    if (this.#limitTimer === null) return;
    clearTimeout(this.#limitTimer);
    this.#limitTimer = null;
  }

  /**
   * 制限が明けるまで送らずに持っておき、いつ保存するかを理由として出す (#705)。
   *
   * Gist へ後から送る作品では、待つ間の版も全部残して順に送る (#1228)。直接書く作品では
   * 最後の 1 つにまとめる (ADR 0148 決定 4) — 1 時間に送れる数が決まっていて、溜めた分を
   * 全部送ると、最新の中身が届くのが遅れ続ける。
   *
   * 持つのは Gist ができている作品の中身だけ。最初の 1 回は必ず本人の操作で作る
   * (ADR 0010 決定 5) ので、明けてからもう一度押してもらう。
   */
  #holdForRateLimit(): void {
    const saved = this.#gist !== null;
    this.#abandonCreation();
    if (saved && this.#sync === null) {
      const last = this.#queue.at(-1);
      this.#setQueue(
        last === undefined ||
          (this.#baseFiles !== null &&
            sameSketchFiles(last.files, this.#baseFiles))
          ? []
          : [last]
      );
    }
    const until = this.#limitedUntilMinute();
    const limit = this.#sync === null ? GIST_SAVE_LIMIT : PUSH_SAVE_LIMIT;
    const reason =
      this.#limitKind === "quota" ? t.saveLimit(limit) : t.githubLimit;
    const time = formatSavedAt(until);
    this.#fail(
      saved ? t.limitedAuto(reason, time) : t.limitedRetry(reason, time),
      "limited"
    );
  }

  /** 制限が明けた。待つ間に残っていた列を送る (#705)。 */
  #resumeAfterRateLimit(): void {
    this.#clearRateLimit();
    if (this.#sendable()) {
      void this.#flush();
      return;
    }
    // 送るものが無い (保存済みの中身へ戻した・まだ Gist が無い)。待ちの理由だけ下ろす。
    if (this.#status === "error" && this.#queue.length === 0) {
      this.#emit(this.#gist === null ? "unsaved" : "dirty");
    }
  }

  #fail(message: string, failure: SaveFailureKind = "rejected"): void {
    // 送れなかった内容はまだ手元にしか無い。次の保存で送り直せるようフラグを戻す。
    this.#dirty = true;
    this.#message = message;
    this.#failure = failure;
    this.#emit("error");
  }

  #emit(status: SaveStatus): void {
    this.#status = status;
    if (status !== "error") {
      this.#message = null;
      this.#failure = null;
    }
    this.#pending = status === "dirty" ? this.#nextPending() : null;
    this.#onState(this.state);
  }

  /**
   * 同期の様子を書き直し、確かめ直しを最初の間隔からやり直す (#1041)。描くのは呼び出し側
   * (続けて状態を出す)。
   */
  #setSync(view: SyncView | null): void {
    this.#syncEpoch += 1;
    this.#sync = view;
    this.#stopSyncWatch();
    if (!watchesSync(this.#sync)) return;
    this.#syncDelay = SYNC_CHECK_FIRST_MS;
    this.#syncTimer = setTimeout(() => void this.#checkSync(), this.#syncDelay);
  }

  #stopSyncWatch(): void {
    if (this.#syncTimer === null) return;
    clearTimeout(this.#syncTimer);
    this.#syncTimer = null;
  }

  /** 次の確かめ直しを、間隔を延ばして予約する。 */
  #rewatchSync(): void {
    this.#syncDelay = nextSyncCheckDelay(this.#syncDelay);
    this.#syncTimer = setTimeout(() => void this.#checkSync(), this.#syncDelay);
  }

  /**
   * 同期の様子を確かめ直す (#1041)。最後の保存の後に止まった・断られたことに気付くため。
   * まだ待てば届くなら間隔を延ばしてもう一度。**投げない**。
   *
   * 4xx (ログインが切れた・作品が無い・前の版のサーバーで口が無い) ではやめる。何度引いても
   * 同じ答えになる。通信の失敗と 5xx は間隔を延ばして続ける。
   */
  async #checkSync(): Promise<void> {
    this.#syncTimer = null;
    const sketchId = this.#sketchId;
    if (sketchId === null || this.#sync === null) return;
    // 保存が飛んでいるか、溜めている版をこれから送るなら (#913)、その応答が様子を書き直して
    // 確かめ直しもやり直す。着地しなかった (失敗した) ときのために、間隔を延ばして予約だけしておく。
    if (this.#inFlight !== null || this.#timer !== null) {
      this.#rewatchSync();
      return;
    }
    const epoch = this.#syncEpoch;
    let body: { sync?: unknown } | null;
    try {
      const response = await fetch(
        `/api/sketches/${encodeURIComponent(sketchId)}/sync`,
        { headers: { Accept: "application/json" } }
      );
      if (epoch !== this.#syncEpoch) return;
      if (response.status >= 400 && response.status < 500) return;
      if (!response.ok) {
        this.#rewatchSync();
        return;
      }
      body = (await response.json().catch(() => null)) as typeof body;
    } catch {
      if (epoch === this.#syncEpoch) this.#rewatchSync();
      return;
    }
    if (epoch !== this.#syncEpoch) return;

    const previous = this.#sync;
    this.#sync = readSyncView(body?.sync);
    if (!sameNotice(previous, this.#sync)) this.#onState(this.state);
    if (watchesSync(this.#sync)) this.#rewatchSync();
  }
}

/**
 * 作者に言うこと (止めた・ログインし直す) が同じか。同じなら描き直さない。未同期の版が減った
 * だけで描き直すと、読み上げの `status` が同じ文を言い直しうる (#1188)。
 */
function sameNotice(a: SyncView | null, b: SyncView | null): boolean {
  return (
    (a?.stopped ?? null) === (b?.stopped ?? null) &&
    (a?.signedOut ?? false) === (b?.signedOut ?? false)
  );
}

/**
 * 保存の応答の版 (`gist`) を読む。保存できたと言ってよいのは、これが読めたときだけ (#833)。
 * 読むのは画面が使う値 (id・url・revision と、あれば committedAt) だけ。
 */
function readSavedGist(value: unknown): SavedGist | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, url, revision, committedAt } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "") return null;
  if (typeof url !== "string") return null;
  if (typeof revision !== "string" || revision === "") return null;
  return typeof committedAt === "number" || committedAt === null
    ? { id, url, revision, committedAt }
    : { id, url, revision };
}

/** 断られた応答の番号から、理由の種類を引く。 */
function failureKind(status: number): SaveFailureKind {
  if (status === 401) return "loggedOut";
  return status >= 500 ? "server" : "rejected";
}

interface SaveFailure {
  readonly code: string | null;
  readonly message: string;
  readonly termsVersion: string | null;
  /** 版の食い違い (`revision_conflict`) で断られたときの今の版 (#664)。 */
  readonly currentRevision: string | null;
  /** まとめて送った版のうち、断られた原因の版の ID (#913)。 */
  readonly runId: string | null;
}

/**
 * 失敗の応答を、その人が次に何をすればいいか分かる文言にする。
 *
 * 種類 (`code`) も返す。凍結 (`gist_deleted`) と規約への同意 (`terms_required` —
 * `termsVersion`) は文言を出すだけでは済まず、保存の状態そのものが変わるため。
 */
async function describeFailure(response: Response): Promise<SaveFailure> {
  // 本文は 1 度しか読めない。規約の判定と今の版の両方をここから取る。
  const body: unknown = await response.json().catch(() => null);
  const { code, message, termsVersion } = readApiFailure(body);
  const revision = (body as { currentRevision?: unknown } | null)
    ?.currentRevision;
  const currentRevision = typeof revision === "string" ? revision : null;
  const run = (body as { runId?: unknown } | null)?.runId;
  const runId = typeof run === "string" ? run : null;
  const base = { code, termsVersion, currentRevision, runId };
  if (message !== null) return { ...base, message };
  if (termsVersion !== null) {
    return { ...base, message: t.termsRequired };
  }
  if (response.status === 401) {
    return {
      ...base,
      message: t.loggedOut,
    };
  }
  return { ...base, message: t.saveFailedStatus(response.status) };
}
