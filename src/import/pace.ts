import type { PluginContext } from 'trek-plugin-sdk';

// TREK 은 플러그인의 ctx 호출을 순간 60회·초당 20회로 막고, 넘으면 기다리지 않고 바로 거부한다 (HANDOFF 4.3).
// zip 올리기, 사진이 많은 여행 가져오기, 여러 여행 연달아 가져오기는 요청을 넘어 db 와 TREK 쓰기를 몰아서 부른다.
// 그래서 플러그인 하나에 db 문과 쓰기 문을 하나씩(각 100ms = 초당 10회) 두어, 둘을 합쳐도 초당 20회를 넘지 않게 한다.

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
