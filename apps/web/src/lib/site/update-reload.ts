/**
 * p5stage の更新の札 (#834 の案 A / #854) を押したときの、再読み込みの前の手当て。
 *
 * 札が出ただけでは何もしない (再読み込み・作品の再実行・ライブの中断のどれも起こさない)。
 * 押されたときだけ、次の順に進めて再読み込みしてよいかを返す。
 *
 * 1. 走っている保存 (Gist への送信) の着地を待つ。途中で読み直すと、送った版が履歴に残ったか
 *    分からないまま画面が変わる
 * 2. 予約中の下書き (IndexedDB) を書き切る。打った直後の数文字を落とさない
 * 3. 送っていない変更があれば確かめる。下書きに残っているので再読み込みの後に戻せることを
 *    言い、取りやめられるようにする。下書きにも書けていないなら、失われることを言う
 * 4. 進めるなら、離脱の確認 (`LeaveGuard`、ADR 0113 決定 4) を外す。札で確かめた後に
 *    ブラウザの確認を重ねない
 *
 * DOM に依らない。手当ての中身 (保存の待ち・下書き・問い) はページが渡す。
 */

/** 再読み込みの前に確かめる問い。`askConfirm` にそのまま渡せる形。 */
export interface ReloadQuestion {
  readonly title: string;
  readonly body: readonly string[];
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly danger: boolean;
}

/** ページが渡す手当て。 */
export interface ReloadPrecautions {
  /** 走っている保存があれば、着地するまで待つ。 */
  waitForSave(): Promise<void>;
  /** 予約中の下書きを書き切る。 */
  flushDraft(): Promise<void>;
  /** 送っていない変更 (正本に無い手元の変更) があるか。 */
  hasUnsentChanges(): boolean;
  /** 手元の変更が下書きに残っているか (書けなかったら false)。 */
  draftKept(): boolean;
  /** 問いを出し、進めるなら true。 */
  confirm(question: ReloadQuestion): Promise<boolean>;
  /** この後の離脱では、ブラウザの確認を出さない。 */
  allowLeave(): void;
}

/** 送っていない変更があるときの問い。 */
export function reloadQuestion(draftKept: boolean): ReloadQuestion {
  return draftKept
    ? {
        title: "保存していない変更があります",
        body: [
          "変更はこの端末の下書きに残っています。再読み込みの後にエディタを開くと戻せます。",
        ],
        confirmLabel: "再読み込みする",
        cancelLabel: "やめる",
        danger: false,
      }
    : {
        title: "保存していない変更が失われます",
        body: [
          "変更を下書きにも残せていません。再読み込みすると、保存していない変更は戻せません。",
          "先に保存してから再読み込みしてください。",
        ],
        confirmLabel: "失って再読み込みする",
        cancelLabel: "やめる",
        danger: true,
      };
}

/** 再読み込みしてよいか。取りやめたら false (何も変えずに戻る)。 */
export async function prepareReload(
  precautions: ReloadPrecautions
): Promise<boolean> {
  await precautions.waitForSave();
  await precautions.flushDraft();
  if (precautions.hasUnsentChanges()) {
    const go = await precautions.confirm(
      reloadQuestion(precautions.draftKept())
    );
    if (!go) return false;
  }
  precautions.allowLeave();
  return true;
}
