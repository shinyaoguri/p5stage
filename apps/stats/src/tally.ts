/**
 * 月ごとの累計を持つ Durable Object (#824 / ADR 0126 決定 6)。
 *
 * 受け口が `idFromName(<JST の月>)` で引く。加算は SQLite に、D1 への書き出しはアラームで
 * まとめて行う。アラームは加算のときに無ければ張るだけなので、加算が止まれば最後の 1 回を
 * 書き出して止まる (月が明けた DO も、そのまま静かになる)。アラームが失敗したときは
 * Workers が再実行する。書き出しは累計の上書きなので、再実行で二重に数えない。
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
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + FLUSH_DELAY_MS);
    }
  }

  override async alarm(): Promise<void> {
    const month = await this.ctx.storage.get<string>(MONTH_KEY);
    if (month === undefined) return;
    const rows = this.ctx.storage.sql
      .exec<Record<keyof TallyRow, SqlStorageValue>>(TALLY_SELECT)
      .toArray() as unknown as TallyRow[];
    await flushTally(this.env.STATS_DB, month, rows, new Date());
  }
}
