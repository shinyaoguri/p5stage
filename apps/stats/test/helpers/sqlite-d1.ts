/**
 * Node 同梱の SQLite を D1 の形で見せる (`apps/web/test/helpers/sqlite-d1.ts` と同じ形)。
 */

import { DatabaseSync, type SQLInputValue } from "node:sqlite";

export function sqliteWith(migrations: readonly string[]): DatabaseSync {
  const sqlite = new DatabaseSync(":memory:");
  for (const migration of migrations) sqlite.exec(migration);
  return sqlite;
}

interface Statement {
  readonly sql: string;
  readonly args: SQLInputValue[];
}

export function asD1(sqlite: DatabaseSync): D1Database {
  const execute = ({ sql, args }: Statement) => {
    const prepared = sqlite.prepare(sql);
    if (prepared.columns().length > 0) {
      return { results: prepared.all(...args), meta: { changes: 0 } };
    }
    const info = prepared.run(...args);
    return { results: [], meta: { changes: Number(info.changes) } };
  };
  const statement = (sql: string, args: SQLInputValue[]): unknown => ({
    sql,
    args,
    bind: (...next: SQLInputValue[]) => statement(sql, next),
    all: async () => execute({ sql, args }),
    run: async () => execute({ sql, args }),
    first: async () => sqlite.prepare(sql).get(...args) ?? null,
  });
  return {
    prepare: (sql: string) => statement(sql, []),
    batch: async (statements: Statement[]) => {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map(execute);
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}
