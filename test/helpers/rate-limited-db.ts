import type { PluginContext } from 'trek-plugin-sdk';

// TREK 은 플러그인의 ctx 호출을 "순간 몇 번, 그 뒤로는 일정 간격마다 한 번" 으로 막고, 넘으면 기다리지 않고
// 'rate limit exceeded' 로 거부한다 (server host/rpc-host.ts). 그 모양을 작은 수로 흉내 낸 db.

type PluginDb = PluginContext['db'];

export interface RateLimit {
  /** 쉬지 않고 바로 할 수 있는 호출 수 */
  readonly burst: number;
  /** 이만큼(ms) 지날 때마다 호출 하나를 다시 할 수 있다 */
  readonly refillMs: number;
}

export function rateLimitedDb(db: PluginDb, limit: RateLimit): PluginDb {
  const bucket = { tokens: limit.burst, at: Date.now() };
  const take = (): void => {
    const now = Date.now();
    bucket.tokens = Math.min(limit.burst, bucket.tokens + (now - bucket.at) / limit.refillMs);
    bucket.at = now;
    if (bucket.tokens < 1) throw new Error('HOST_ERROR: rate limit exceeded — slow down ctx.* calls');
    bucket.tokens -= 1;
  };
  return {
    query: async (sql, ...args) => {
      take();
      return db.query(sql, ...args);
    },
    exec: async (sql, ...args) => {
      take();
      return db.exec(sql, ...args);
    },
    tx: async (ops) => {
      take();
      return db.tx(ops);
    },
    migrate: async (id, sql) => db.migrate(id, sql),
  };
}
