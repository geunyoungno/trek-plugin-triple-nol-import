import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockHost } from 'trek-plugin-sdk/testing';
import type { PluginContext } from 'trek-plugin-sdk';
import { beforeEach, describe, expect, test } from 'vitest';
import { toOperations, type ImportOp } from '../src/import/ops';
import { PhotoSkipError, type PhotoFile } from '../src/import/photo';
import { runStep, STEP_BUDGET, type StepBudget } from '../src/import/step';
import { claimJob, loadJob, migrateJobs, startJob } from '../src/import/store';
import { META_IMPORT_STATUS, RateLimitedError, type TrekWriter } from '../src/import/writer';
import { plansOfDay, tripHeader } from '../src/nol/parse';
import { buildImportPlan } from '../src/trek/plan';
import { IMPORT_GRANTS } from './helpers/grants';
import { withSqlite } from './helpers/sqlite-db';

// 가짜 TREK 쓰기 창구와 조작할 수 있는 시계로 step 을 돌려 본다.

const ME = 1;
const TRIP_ID = 7;
const DAY_ID = 10;
const FIRST_PLACE_ID = 100;
const START = 1_000_000;
/** 시계를 한 번 볼 때마다 지나는 시간 */
const TICK_SMALL = 1;
const TICK_BIG = 15_000;
const SMALL_MAX_OPS = 2;
const THIRD_OP = 2;

const fukuokaOps = (): readonly ImportOp[] => {
  const pageProps = (JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'fake', 'fukuoka-day1.json'), 'utf8')) as {
    pageProps: { tripId: string };
  }).pageProps;
  const { tripId } = pageProps;
  const trip = { ...tripHeader(pageProps, tripId), days: [{ day: 1, date: null, plans: plansOfDay(pageProps, tripId, 1) ?? [] }] };
  return toOperations(buildImportPlan(trip));
};

interface FakeWriter {
  readonly writer: TrekWriter;
  /** 쓰기 호출 순서 (작업 종류 이름) */
  readonly calls: string[];
  /** n 번째 쓰기 호출(0부터)에서 던질 오류 */
  readonly failAt: Map<number, Error>;
  /** 붙인 사진의 파일 이름 */
  readonly fileNames: string[];
}

const fakeWriter = (): FakeWriter => {
  const calls: string[] = [];
  const fileNames: string[] = [];
  const failAt = new Map<number, Error>();
  const counter = { places: 0 };
  const write = async (name: string): Promise<void> => {
    const index = calls.length;
    calls.push(name);
    const error = failAt.get(index);
    if (error) {
      failAt.delete(index);
      throw error;
    }
  };
  const writer: TrekWriter = {
    createTrip: async () => TRIP_ID,
    tripExists: async () => true,
    dayIds: async () => ({ '1': DAY_ID }),
    categoryIds: async () => ({}),
    tagIds: async () => ({}),
    createPlace: async () => {
      await write('place');
      counter.places += 1;
      return FIRST_PLACE_ID + counter.places - 1;
    },
    assign: async () => write('assign'),
    createNote: async () => write('note'),
    createFlight: async () => write('flight'),
    createStay: async () => write('stay'),
    setPlaceDetails: async () => write('details'),
    attachFile: async (_trip, file) => {
      fileNames.push(file.name);
      await write('photo');
    },
    setMeta: async (_trip, key, value) => write(`meta:${key}=${value}`),
  };
  return { writer, calls, failAt, fileNames };
};

const clock = (tick: number): (() => number) => {
  const state = { now: START };
  return () => {
    state.now += tick;
    return state.now;
  };
};

const photo: PhotoFile = { name: 'photo-0.jpg', mimetype: 'image/jpeg', contentBase64: 'AA==' };
const okPhoto = async (): Promise<PhotoFile> => photo;

const budget = (now: () => number, overrides: Partial<StepBudget> = {}): StepBudget => ({ ...STEP_BUDGET, now, ...overrides });

describe('runStep', () => {
  const state: { ctx: PluginContext; jobId: string } = { ctx: createMockHost().ctx, jobId: '' };

  const setUp = async (dayIds: Record<string, number> = { '1': DAY_ID }): Promise<void> => {
    state.ctx = withSqlite(createMockHost({ grants: [...IMPORT_GRANTS], actingUserId: ME }).ctx);
    await migrateJobs(state.ctx);
    const { job } = await claimJob(state.ctx, ME, 'nol-fukuoka', '후쿠오카 여행', START);
    await startJob(state.ctx, job.id, { tripId: TRIP_ID, ops: fukuokaOps(), skipped: [], dayIds, categoryIds: {}, now: START });
    state.jobId = job.id;
  };

  beforeEach(async () => {
    await setUp();
  });

  const step = async (fake: FakeWriter, now: () => number, overrides: Partial<StepBudget> = {}, getPhoto = okPhoto) =>
    runStep(state.ctx, fake.writer, state.jobId, ME, budget(now, overrides), getPhoto);

  /** 끝날 때까지 step 을 되풀이하고 횟수를 돌려준다. */
  const untilDone = async (fake: FakeWriter, now: () => number, overrides: Partial<StepBudget> = {}, count = 1): Promise<number> => {
    const outcome = await step(fake, now, overrides);
    return outcome.kind === 'ran' && outcome.job.status === 'done' ? count : untilDone(fake, now, overrides, count + 1);
  };

  const expectedCalls = (): string[] =>
    fukuokaOps().map((op) => (op.kind === 'finish' ? `meta:${META_IMPORT_STATUS}=done` : op.kind));

  test('사진 파일 이름은 받은 사진의 확장자를 살려 "시작일_여행_일차_메모n" 으로 붙인다', async () => {
    const fake = fakeWriter();
    await step(fake, clock(TICK_SMALL));
    expect(fake.fileNames).toEqual(['2034-03-08_후쿠오카 여행_1일차_메모1.jpg']);
  });

  test('예산이 넉넉하면 한 번에 끝나고 done, 작업 목록이 비워진다', async () => {
    const fake = fakeWriter();
    const outcome = await step(fake, clock(TICK_SMALL));
    expect(outcome).toMatchObject({ kind: 'ran', job: { status: 'done', done: fukuokaOps().length } });
    expect(fake.calls).toEqual(expectedCalls());
    expect((await loadJob(state.ctx, state.jobId, ME))?.ops).toEqual([]);
  });

  test('시간 예산을 넘으면 멈추고 다음 step 이 이어서 끝낸다 — 각 작업은 정확히 한 번', async () => {
    const fake = fakeWriter();
    expect(await untilDone(fake, clock(TICK_BIG))).toBeGreaterThan(1);
    expect(fake.calls).toEqual(expectedCalls());
  });

  test('한 step 에 maxOps 보다 많이 하지 않는다', async () => {
    const fake = fakeWriter();
    const outcome = await step(fake, clock(TICK_SMALL), { maxOps: SMALL_MAX_OPS });
    expect(outcome).toMatchObject({ kind: 'ran', job: { status: 'running', done: SMALL_MAX_OPS } });
    expect(fake.calls).toHaveLength(SMALL_MAX_OPS);
  });

  test('호출 제한에 걸린 작업은 다음 step 에서 다시 한다', async () => {
    const fake = fakeWriter();
    fake.failAt.set(THIRD_OP, new RateLimitedError('rate limit exceeded'));
    const first = await step(fake, clock(TICK_SMALL));
    expect(first).toMatchObject({ kind: 'ran', job: { status: 'running', done: THIRD_OP } });
    await untilDone(fake, clock(TICK_SMALL));
    const expected = expectedCalls();
    expect(fake.calls).toEqual([...expected.slice(0, THIRD_OP + 1), ...expected.slice(THIRD_OP)]);
  });

  test('사진 받기 실패와 파일 저장 거부는 건너뛴 목록에 남고 done 까지 간다', async () => {
    const fake = fakeWriter();
    const failing = async (): Promise<PhotoFile> => {
      throw new PhotoSkipError('HTTP 404');
    };
    const outcome = await step(fake, clock(TICK_SMALL), {}, failing);
    expect(outcome).toMatchObject({ kind: 'ran', job: { status: 'done' } });
    const job = await loadJob(state.ctx, state.jobId, ME);
    expect(job?.skipped).toEqual([expect.objectContaining({ type: 'PHOTO', reason: '사진: HTTP 404' })]);
  });

  test('TREK 에 없는 일차의 항목은 건너뛴다', async () => {
    await setUp({});
    const fake = fakeWriter();
    await step(fake, clock(TICK_SMALL));
    const job = await loadJob(state.ctx, state.jobId, ME);
    expect(fake.calls.filter((call) => call === 'assign' || call === 'note')).toEqual([]);
    expect(job?.skipped.map((item) => item.reason)).toEqual(Array(job?.skipped.length).fill('TREK 에 그 일차가 없음'));
    expect(job?.skipped.length).toBeGreaterThan(0);
  });

  test('그 밖의 오류는 failed 로 멈추고, 다시 step 하면 그 작업부터 이어서 done', async () => {
    const fake = fakeWriter();
    fake.failAt.set(THIRD_OP, new Error('BAD_PARAMS: invalid place'));
    expect(await step(fake, clock(TICK_SMALL))).toMatchObject({
      kind: 'ran',
      job: { status: 'failed', done: THIRD_OP, error: 'BAD_PARAMS: invalid place' },
    });
    expect(await step(fake, clock(TICK_SMALL))).toMatchObject({ kind: 'ran', job: { status: 'done', error: null } });
  });

  test('다른 step 이 잠금을 잡고 있으면 busy', async () => {
    const fake = fakeWriter();
    const slow: TrekWriter = {
      ...fake.writer,
      createPlace: async (...args) => {
        const inner = await runStep(state.ctx, fake.writer, state.jobId, ME, budget(clock(TICK_SMALL)), okPhoto);
        expect(inner).toEqual({ kind: 'busy' });
        return fake.writer.createPlace(...args);
      },
    };
    await runStep(state.ctx, slow, state.jobId, ME, budget(clock(TICK_SMALL), { maxOps: 1 }), okPhoto);
  });

  test('잠금을 잡기 전에 읽은 낡은 진행 위치로 작업을 다시 하지 않는다', async () => {
    // 탭 B 가 job 을 읽는 사이에 탭 A 가 끝까지 가져오고 잠금을 푼 경우.
    const fake = fakeWriter();
    const base = state.ctx;
    const gate = { tabARan: false };
    const tabB: PluginContext = {
      ...base,
      db: {
        ...base.db,
        query: async (sql: string, ...args: unknown[]) => {
          const rows = await base.db.query(sql, ...args);
          if (!gate.tabARan && sql.startsWith('SELECT * FROM import_jobs')) {
            gate.tabARan = true;
            await runStep(base, fake.writer, state.jobId, ME, budget(clock(TICK_SMALL)), okPhoto);
          }
          return rows as never;
        },
      },
    };
    await runStep(tabB, fake.writer, state.jobId, ME, budget(clock(TICK_SMALL)), okPhoto);
    await untilDone(fake, clock(TICK_SMALL));
    expect(fake.calls).toEqual(expectedCalls());
  });

  test('없는 job 이면 no_job', async () => {
    expect(await runStep(state.ctx, fakeWriter().writer, 'missing', ME, budget(clock(TICK_SMALL)), okPhoto)).toEqual({
      kind: 'no_job',
    });
  });
});
