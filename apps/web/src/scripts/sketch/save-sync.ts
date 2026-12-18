/**
 * Gist へ後から送る作品の、同期の様子 (#1041 / ADR 0153)。エディタの側の読み取りと、
 * 確かめ直す間隔。
 *
 * 版は p5stage が受け取った時点で保存済みになり、Gist へは作者ごとの送り手が後から送る。
 * 作者には保存のボタンの説明で「未同期 n 版」「確定待ち」「止めた理由」「ログインし直す案内」を
 * 言う (`save-panel.ts` の `describeSync`)。元はサーバーの応答の `sync` (保存・開く・確かめ直し)。
 *
 * 応答の形は本番の更新をまたぐ (ADR 0158)。**読めない・無い `sync` は「分からない」(null)** と読み、
 * 今までの表示のまま保存を続ける。止めた理由は知らない値もそのまま持ち、文言の側で受ける。
 */

/** サーバーが返す同期の様子 (`SyncView`)。 */
export interface SyncView {
  /** 控えにある (Gist に届いていない) 版の数。 */
  readonly pending: number;
  /**
   * 送るのを止めた理由 (サーバーの `SyncStop`)。止めていなければ null。後の版のサーバーが
   * 足した理由も、知らないまま持つ。
   */
  readonly stopped: string | null;
  /** トークンが無い・GitHub が認証を断ったので、ログインし直すまで送れずにいる。 */
  readonly signedOut: boolean;
}

/** エディタが持つ同期の様子。 */
export interface SaveSync extends SyncView {
  /**
   * 最後の保存が手動保存なら、その版が Gist に届いたか (#908 の決定 2 の「確定」)。最後が
   * 自動保存・開いただけなら null。
   */
  readonly confirmed: boolean | null;
}

/** 応答の `sync` を読む。無い・形が違えば null (同期していない・分からない)。 */
export function readSyncView(value: unknown): SyncView | null {
  if (typeof value !== "object" || value === null) return null;
  const { pending, stopped, signedOut } = value as Record<string, unknown>;
  if (
    typeof pending !== "number" ||
    !Number.isInteger(pending) ||
    pending < 0
  ) {
    return null;
  }
  return {
    pending,
    stopped: typeof stopped === "string" && stopped !== "" ? stopped : null,
    signedOut: signedOut === true,
  };
}

/**
 * 届いたかを確かめ直すか。未同期の版が残っていて、待てば届くとき (止めていない・トークンを
 * 断られていない) だけ。止めた・断られたなら、作者が手を打つまで変わらない。
 */
export function watchesSync(sync: SaveSync | null): boolean {
  return (
    sync !== null &&
    sync.pending > 0 &&
    sync.stopped === null &&
    !sync.signedOut
  );
}

/**
 * 最初に確かめ直すまで。手動保存の版は送り手が待たずに送るので、ふつうはこれで届いている。
 */
export const SYNC_CHECK_FIRST_MS = 5_000;

/**
 * 確かめ直す間隔の上限。自動保存の版は作者ごとに最短 1 分おきに送られ、GitHub の障害や
 * 制限では最長 1 時間待つ (`gist-sync.ts`)。開いたままのタブが待ちの間ずっと引き続けないよう、
 * 間隔は倍々に延ばしてここで止める。
 */
export const SYNC_CHECK_MAX_MS = 5 * 60_000;

/** 次に確かめ直すまで。 */
export function nextSyncCheckDelay(previous: number): number {
  return Math.min(previous * 2, SYNC_CHECK_MAX_MS);
}
