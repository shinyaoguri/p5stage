/**
 * 月ごとの累計を持つ Durable Object (#824 / ADR 0126 決定 6)。
 *
 * 受け口が `idFromName(<JST の月>)` で引く。加算は SQLite に、D1 への書き出しはアラームで
 * まとめて行う。加算から `FLUSH_DELAY_MS` 以内に書き出し、書き出しの後は「月が明けて 1 日
 * たった時刻」に片付けのアラームを張り直す。片付けのアラームでは最後の書き出しをしてから
 * 自分の累計を消す (#829 / ADR 0126 決定 7。集計元を月の確定より長く残さない)。
 * アラームが失敗したときは Workers が再実行する。書き出しは累計の上書きなので、再実行で
 * 二重に数えない。累計を消すのは、同じ呼び出しで書き出しが成功した後だけ。
 */

import { DurableObject } from "cloudflare:workers";

import type { StatsBucket } from "./classify";
import {
  FLUSH_DELAY_MS,
  TALLY_INCREMENT,
  TALLY_SCHEMA,
  TALLY_SELECT,
  flushTally,
  incrementArgs,
  type TallyRow,
} from "./tally-store";
import { nextTallyStep } from "./report";

const MONTH_KEY = "month";

export class StatsTally extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(TALLY_SCHEMA);
  }

  /** 区分の列を +1 ずつ数える。 */
  async add(month: string, buckets: readonly StatsBucket[]): Promise<void> {
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      for (const bucket of buckets)
        sql.exec(TALLY_INCREMENT, ...incrementArgs(bucket));
    });
    if ((await this.ctx.storage.get<string>(MONTH_KEY)) === undefined) {
      await this.ctx.storage.put(MONTH_KEY, month);
    }
    // 片付けのアラーム (遠い時刻) が張ってあれば、書き出しの時刻まで早める。
    const flushAt = Date.now() + FLUSH_DELAY_MS;
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > flushAt) {
      await this.ctx.storage.setAlarm(flushAt);
    }
  }

  override async alarm(): Promise<void> {
    const month = await this.ctx.storage.get<string>(MONTH_KEY);
    if (month === undefined) return;
    const rows = this.ctx.storage.sql
      .exec<Record<keyof TallyRow, SqlStorageValue>>(TALLY_SELECT)
      .toArray() as unknown as TallyRow[];
    const now = new Date();
    await flushTally(this.env.STATS_DB, month, rows, now);
    const step = nextTallyStep(month, now);
    if (step.kind === "delete") {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
    } else {
      await this.ctx.storage.setAlarm(step.at);
    }
  }
}
