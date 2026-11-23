import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type { PluginContext } from 'trek-plugin-sdk';

// 가짜 호스트(createMockHost)의 db 는 호출만 기록하고 저장하지 않는다.
// 그래서 플러그인 자체 DB(ctx.db)를 node:sqlite 메모리 DB 로 흉내 내 실제 SQL 을 돌린다.

type PluginDb = PluginContext['db'];

/** 읽기 문장이면 rows, 쓰기 문장이면 changes 를 돌려주는 TREK 의 tx 규칙을 따른다. */
const READ_PREFIX = 'SELECT';

const toInputs = (args: readonly unknown[]): SQLInputValue[] =>
  args.map((arg) => (arg === undefined ? null : (arg as SQLInputValue)));

export function sqliteDb(): PluginDb {
  const db = new DatabaseSync(':memory:');
  const migrated = new Set<string>();

  const run = (sql: string, args: readonly unknown[]): { changes?: number; rows?: unknown[] } =>
    sql.trim().toUpperCase().startsWith(READ_PREFIX)
      ? { rows: db.prepare(sql).all(...toInputs(args)) }
      : { changes: Number(db.prepare(sql).run(...toInputs(args)).changes) };

  return {
    async query<T = unknown>(sql: string, ...args: unknown[]): Promise<T[]> {
      return db.prepare(sql).all(...toInputs(args)) as T[];
    },
    async exec(sql: string, ...args: unknown[]): Promise<{ changes: number }> {
      return { changes: Number(db.prepare(sql).run(...toInputs(args)).changes) };
    },
    async migrate(id: string, sql: string): Promise<{ applied: boolean }> {
      if (migrated.has(id)) return { applied: false };
      db.exec(sql);
      migrated.add(id);
      return { applied: true };
    },
    async tx(ops: Array<{ sql: string; args?: unknown[] }>) {
      db.exec('BEGIN');
      try {
        const results = ops.map((op) => run(op.sql, op.args ?? []));
        db.exec('COMMIT');
        return { results };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

/** 가짜 호스트의 ctx 에서 db 만 바꿔 끼운다. */
export const withSqlite = (ctx: PluginContext, db: PluginDb = sqliteDb()): PluginContext => ({ ...ctx, db });
