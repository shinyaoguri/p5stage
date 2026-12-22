/**
 * Gist へ後から送る作品の、同期の様子 (#1041 / ADR 0153)。エディタの側の読み取りと、
 * 確かめ直す間隔。
 *
 * 版は p5stage が受け取った時点で保存済みになり、Gist へは作者ごとの送り手が後から送る。
 * 作者に言うのは操作が要るとき (止めた・ログインし直す) だけで、待てば届く間は何も言わない
 * (`save-panel.ts` の `describeSync` — #1188)。元はサーバーの応答の `sync` (保存・開く・確かめ直し)。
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
 * 確かめ直すか。未同期の版が残っていて、待てば届くとき (止めていない・トークンを断られて
 * いない) だけ。止めた・断られたなら、作者が手を打つまで変わらない。
 *
 * 届いたことは作者に言わないが、確かめ直しは要る。保存の応答は送り手が送る前に返るので、
 * **最後の保存の後に止まった・断られたことは、これでしか気付けない** (#1188)。
 */
export function watchesSync(sync: SyncView | null): boolean {
  return (
    sync !== null &&
    sync.pending > 0 &&
    sync.stopped === null &&
    !sync.signedOut
  );
}

/**
 * 最初に確かめ直すまで。手動保存の版は送り手が待たずに送るので、ふつうはこの 1 回で届いていて
 * 終わる。届いたことを急いで知らせるものではないので、引く回数が増えない長さにする (#1188)。
 */
export const SYNC_CHECK_FIRST_MS = 15_000;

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
