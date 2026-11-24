import type { PluginContext } from 'trek-plugin-sdk';

// TREK 은 플러그인의 ctx 호출을 순간 60회·초당 20회로 막고, 넘으면 기다리지 않고 바로 거부한다 (HANDOFF 4.3).
// zip 을 올리는 동안은 조각마다 db 를 부르고, 다 올리면 finish 가 조각을 읽고 사진을 넣느라 수십 번을 한꺼번에 부른다.
// 그래서 플러그인 하나가 문을 하나 두고, 올리기 경로의 db 호출은 모두 그 문을 지나며 간격을 둔다.

export interface CallGate {
  /** 앞 호출에서 간격만큼 지날 때까지 기다린다 */
  wait(): Promise<void>;
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

export function callGate(minGapMs: number): CallGate {
  // 다음 호출이 나갈 수 있는 시각. 기다리는 호출이 여럿이어도 차례로 한 칸씩 뒤로 잡는다.
  const gate = { nextAt: 0 };
  return {
    async wait() {
      const now = Date.now();
      const at = Math.max(now, gate.nextAt);
      gate.nextAt = at + minGapMs;
      if (at > now) await sleep(at - now);
    },
  };
}

/** db 호출만 문을 지나게 한 ctx. 나머지는 원래 ctx 그대로다. */
export function pacedDb(ctx: PluginContext, gate: CallGate): PluginContext {
  const db = ctx.db;
  const paced: PluginContext['db'] = {
    query: async (sql, ...args) => {
      await gate.wait();
      return db.query(sql, ...args);
    },
    exec: async (sql, ...args) => {
      await gate.wait();
      return db.exec(sql, ...args);
    },
    tx: async (ops) => {
      await gate.wait();
      return db.tx(ops);
    },
    migrate: async (id, sql) => db.migrate(id, sql),
  };
  // ctx 의 다른 필드(getter 포함)를 복사하지 않고 그대로 물려받는다.
  return Object.assign(Object.create(ctx) as PluginContext, { db: paced });
}
