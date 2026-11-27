import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockHost } from 'trek-plugin-sdk/testing';
import type { PluginContext, PluginResponse } from 'trek-plugin-sdk';
import { beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { claimJob, recordOp, startJob } from '../src/import/store';
import { createPlugin } from '../src/server/index';
import { IMPORT_GRANTS } from './helpers/grants';
import { sqliteDb } from './helpers/sqlite-db';

// 가져오기 경로를 TREK 없이 끝까지 돌려 본다.
// - 야놀자는 가짜 fetch 가 다낭 가짜 샘플(1일차)을 준다.
// - TREK 은 가짜 호스트이고, 자체 DB 는 node:sqlite, 날짜·분류 목록은 채워 준다 (가짜 호스트는 만들지 않는다).

const ME = 1;
const SECRET_VALUE = 'super-secret-session-value';
const COOKIE = `nol_platform=Web; yanolja_sid=${SECRET_VALUE}`;
const NOL_TRIP_ID = '11111111-1111-7111-8111-111111111111';
const BUILD_ID = 'BUILD1';
const DAY_ID = 10;
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const MAX_STEPS = 50;
const DANANG_PLACES = 8;
/** 숙소가 하루에 두 번 나와 배치가 장소보다 하나 많다 */
const DANANG_ASSIGNS = 9;
const DANANG_PHOTOS = 5;
const START = 1_000_000;
const UNKNOWN_PLACE_ID = 9_999;
/** 시계를 볼 때마다 이만큼 지나 야놀자 조회 뒤 시작 시간이 모자라게 한다 */
const SLOW_TICK = 15_000;
/** creating 줄이 버려지는 시간(40초)보다 길게 */
const STALE_AFTER = 60_000;
const CHECK_DELAY_MS = 5;
const EXTRA_TRIP_BASE = 100;
const EXTRA_TRIPS = ['nol-a', 'nol-b', 'nol-c'];
const DEFAULT_CATEGORIES = ['Hotel', 'Restaurant', 'Attraction', 'Shopping', 'Transport', 'Activity', 'Bar/Cafe', 'Beach', 'Nature', 'Other'];

const danangText = readFileSync(path.join(__dirname, 'fixtures', 'fake', 'danang-day1.json'), 'utf8');
const danangProps = (JSON.parse(danangText) as { pageProps: unknown }).pageProps;

/** 하루짜리 요약. 가짜 샘플에는 1일차만 있다. */
const SUMMARY = { id: NOL_TRIP_ID, title: '다낭 여행', localStartDate: '2030-10-19', localEndDate: '2030-10-19' } as const;

const fakeFetch: typeof fetch = async (input) => {
  const url = new URL(String(input));
  if (url.pathname === `/plan/trips/${NOL_TRIP_ID}`) {
    const nextData = JSON.stringify({ buildId: BUILD_ID, props: { pageProps: danangProps } });
    return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${nextData}</script></html>`);
  }
  if (url.pathname === `/plan/_next/data/${BUILD_ID}/trips/${NOL_TRIP_ID}.json`) return new Response(danangText);
  if (url.hostname !== 'tour.yanolja.com') {
    return new Response(new TextEncoder().encode('jpeg'), { status: HTTP_OK, headers: { 'content-type': 'image/jpeg' } });
  }
  return new Response('not found', { status: HTTP_NOT_FOUND });
};

const BodySchema = z.looseObject({
  ok: z.boolean(),
  code: z.string().optional(),
  job: z
    .looseObject({ id: z.string(), status: z.string(), done: z.number(), total: z.number(), tripId: z.number().nullable() })
    .optional(),
  jobs: z.array(z.looseObject({ id: z.string(), status: z.string(), tripId: z.number().nullable() })).optional(),
  skipped: z.array(z.looseObject({ type: z.string(), reason: z.string() })).optional(),
});
type Body = z.infer<typeof BodySchema>;

interface TripFixture {
  members: number[];
  data?: unknown;
  places?: unknown[];
  assignments?: unknown[];
  reservations?: unknown[];
  accommodations?: unknown[];
  files?: unknown[];
}

describe('가져오기 경로', () => {
  const state: {
    trips: Record<number, TripFixture>;
    route: (path: string, method: string, body?: unknown) => Promise<{ readonly raw: string; readonly body: Body }>;
    load: () => Promise<void>;
    ctx: PluginContext;
    tags: { id: number; name: string }[];
    hook: (name: string, fn: string, ...args: unknown[]) => Promise<unknown>;
  } = { trips: {}, route: async () => ({ raw: '', body: { ok: false } }), load: async () => undefined, ctx: createMockHost().ctx, tags: [], hook: async () => undefined };

  interface BuildOptions {
    readonly now?: () => number;
    readonly settings?: Readonly<Record<string, unknown>>;
    readonly tweakCtx?: (ctx: PluginContext) => PluginContext;
  }

  const build = async (options: BuildOptions = {}): Promise<void> => {
    const trips: Record<number, TripFixture> = {};
    const db = sqliteDb();
    const wrapCtx = (ctx: PluginContext): PluginContext => {
      const wrapped: PluginContext = {
        ...ctx,
        db,
        trips: { ...ctx.trips, getDays: async () => [{ id: DAY_ID, day_number: 1 }] },
        categories: { list: async () => DEFAULT_CATEGORIES.map((name, index) => ({ id: index + 1, name })) },
      };
      return options.tweakCtx ? options.tweakCtx(wrapped) : wrapped;
    };
    const tags: { id: number; name: string }[] = [];
    const host = createMockHost({
      grants: [...IMPORT_GRANTS],
      userSettings: { nol_cookie: COOKIE, ...options.settings },
      actingUserId: ME,
      trips,
      tags,
    });
    state.tags = tags;
    const driver = host.run(
      createPlugin({ fetch: fakeFetch, nolDelayMs: 0, minGapMs: 0, wrapCtx, ...(options.now ? { now: options.now } : {}) }),
    );
    state.trips = trips;
    state.ctx = wrapCtx(host.ctx);
    state.load = async () => driver.load();
    state.hook = async (name, fn, ...args) => driver.hook(name, fn, ...args);
    state.route = async (routePath, method, body) => {
      const response: PluginResponse = await driver.route({ method, path: routePath }, { body: body ?? null });
      const raw = String(response.body);
      expect(response.status).toBe(HTTP_OK);
      return { raw, body: BodySchema.parse(JSON.parse(raw)) };
    };
    await state.load();
  };

  beforeEach(async () => {
    await build();
  });

  const start = async (): Promise<Body> => (await state.route('/import/start', 'POST', { trip: SUMMARY })).body;

  /** 끝날 때까지 step 을 부른다. */
  const stepUntilDone = async (jobId: string, left = MAX_STEPS): Promise<Body> => {
    const { body } = await state.route('/import/step', 'POST', { jobId });
    if (body.job?.status === 'done' || left <= 1) return body;
    return stepUntilDone(jobId, left - 1);
  };

  const onlyTrip = (): TripFixture => {
    const [trip] = Object.values(state.trips);
    if (!trip) throw new Error('TREK 에 여행이 만들어지지 않았다');
    return trip;
  };

  test('start → step 반복으로 done, 장소·배치·항공편·사진이 TREK 에 쓰인다', async () => {
    const started = await start();
    expect(started).toMatchObject({ ok: true, job: { status: 'running', done: 0 } });
    const finished = await stepUntilDone(started.job?.id ?? '');
    expect(finished).toMatchObject({ ok: true, job: { status: 'done' } });

    const trip = onlyTrip();
    expect(trip.places).toHaveLength(DANANG_PLACES);
    expect(trip.assignments).toHaveLength(DANANG_ASSIGNS);
    expect(trip.reservations).toHaveLength(1);
    expect(trip.accommodations).toHaveLength(1);
    expect(trip.places?.every((place) => Array.isArray((place as { tags?: unknown }).tags))).toBe(true);
    expect(state.tags.map((tag) => tag.name)).toContain('출처:트리플/NOL');
    const firstPlace = (trip.places?.[0] ?? {}) as { id?: number };
    expect(await state.hook('placeDetailProvider', 'getDetails', firstPlace.id)).toEqual(
      expect.arrayContaining([{ label: '출처', value: '트리플/NOL' }]),
    );
    // 이 플러그인이 만들지 않은 장소에는 줄을 보태지 않는다.
    expect(await state.hook('placeDetailProvider', 'getDetails', UNKNOWN_PLACE_ID)).toEqual([]);
    const skippedPhotos = finished.skipped?.filter((item) => item.type === 'PHOTO') ?? [];
    expect((trip.files?.length ?? 0) + skippedPhotos.length).toBe(DANANG_PHOTOS);
  });

  /** 가져온 뒤 한시장의 설명과 패널 줄 */
  const marketAfterImport = async (): Promise<{ readonly description: string; readonly rows: unknown }> => {
    const started = await start();
    await stepUntilDone(started.job?.id ?? '');
    const market = (onlyTrip().places ?? []).find((place) => (place as { name?: string }).name === '한시장') as {
      id: number;
      description?: string;
    };
    return { description: market.description ?? '', rows: await state.hook('placeDetailProvider', 'getDetails', market.id) };
  };

  test.each([
    { name: '기본값', settings: {}, inDescription: true, inPanel: false },
    { name: '패널에도 보이기', settings: { names_in_panel: true }, inDescription: true, inPanel: true },
    { name: '설명에서 빼고 패널에만', settings: { names_in_description: false, names_in_panel: true }, inDescription: false, inPanel: true },
  ])('이름 표시 설정 $name: 설명 $inDescription, 패널 $inPanel', async ({ settings, inDescription, inPanel }) => {
    await build({ settings });
    const { description, rows } = await marketAfterImport();
    expect(description.includes('영어 이름: Han Market')).toBe(inDescription);
    const panelHasName = JSON.stringify(rows).includes('Han Market');
    expect(panelHasName).toBe(inPanel);
    expect(rows).toEqual(expect.arrayContaining([{ label: '출처', value: '트리플/NOL' }]));
  });

  test('같은 여행을 다시 start 하면 ok:false already_imported 이고 여행은 하나', async () => {
    await start();
    expect(await start()).toMatchObject({ ok: false, code: 'already_imported' });
    expect(Object.keys(state.trips)).toHaveLength(1);
  });

  test('/imports 가 진행 중 job 을 돌려준다', async () => {
    const started = await start();
    const { body } = await state.route('/imports', 'GET');
    expect(body.jobs).toEqual([expect.objectContaining({ id: started.job?.id, status: 'running' })]);
  });

  test('TREK 에서 지운 여행의 끝난 job 은 /imports 에서 빠지고 다시 start 할 수 있다', async () => {
    const started = await start();
    await stepUntilDone(started.job?.id ?? '');
    const tripId = started.job?.tripId ?? 0;
    delete state.trips[tripId];
    expect((await state.route('/imports', 'GET')).body.jobs).toEqual([]);
    expect(await start()).toMatchObject({ ok: true });
  });

  test('야놀자 조회에 시간이 많이 걸려 시작 시간이 모자라면 여행을 만들지 않고 too_slow', async () => {
    const clock = { now: START };
    await build({ now: () => (clock.now += SLOW_TICK) });
    expect(await start()).toMatchObject({ ok: false, code: 'too_slow' });
    expect(Object.keys(state.trips)).toHaveLength(0);
    expect((await state.route('/imports', 'GET')).body.jobs).toEqual([]);
  });

  test('TREK 에서 지운 여행의 진행 중 job 은 /imports 에서 빠지고 다시 start 할 수 있다', async () => {
    const started = await start();
    delete state.trips[started.job?.tripId ?? 0];
    expect((await state.route('/imports', 'GET')).body.jobs).toEqual([]);
    expect(await start()).toMatchObject({ ok: true });
  });

  test('오래 멈춘 creating 줄은 /imports 에서 정리된다', async () => {
    const clock = { now: START };
    await build({ now: () => clock.now });
    await claimJob(state.ctx, ME, 'nol-stuck', '멈춘 여행', START);
    clock.now = START + STALE_AFTER;
    expect((await state.route('/imports', 'GET')).body.jobs).toEqual([]);
  });

  test('/imports 는 여행이 남아 있는지 하나씩 확인한다 (동시 호출 제한)', async () => {
    const flight = { now: 0, max: 0 };
    await build({
      tweakCtx: (ctx) => ({
        ...ctx,
        trips: {
          ...ctx.trips,
          getById: async (tripId: number) => {
            flight.now += 1;
            flight.max = Math.max(flight.max, flight.now);
            await new Promise((resolve) => setTimeout(resolve, CHECK_DELAY_MS));
            flight.now -= 1;
            return ctx.trips.getById(tripId);
          },
        },
      }),
    });
    await Promise.all(
      EXTRA_TRIPS.map(async (nolTripId, index) => {
        const tripId = index + EXTRA_TRIP_BASE;
        state.trips[tripId] = { members: [ME], data: { id: tripId } };
        const { job } = await claimJob(state.ctx, ME, nolTripId, nolTripId, START);
        await startJob(state.ctx, job.id, { tripId, ops: [], skipped: [], dayIds: {}, categoryIds: {}, now: START });
        await recordOp(state.ctx, job.id, { cursor: 0, status: 'done', now: START });
      }),
    );
    await state.route('/imports', 'GET');
    expect(flight.max).toBe(1);
  });

  test('여행 확인이 일시적으로 실패하면 /imports 는 job 을 지우지 않고 그대로 보여 준다', async () => {
    await build({
      tweakCtx: (ctx) => ({
        ...ctx,
        trips: {
          ...ctx.trips,
          getById: async () => {
            throw new Error('HOST_ERROR: database is locked');
          },
        },
      }),
    });
    const started = await start();
    expect((await state.route('/imports', 'GET')).body.jobs).toEqual([expect.objectContaining({ id: started.job?.id })]);
  });

  test('없는 jobId 는 ok:false no_job', async () => {
    expect((await state.route('/import/step', 'POST', { jobId: 'missing' })).body).toMatchObject({
      ok: false,
      code: 'no_job',
    });
  });

  test('응답 어디에도 쿠키 값이 없다', async () => {
    const started = await state.route('/import/start', 'POST', { trip: SUMMARY });
    const step = await state.route('/import/step', 'POST', { jobId: started.body.job?.id });
    const list = await state.route('/imports', 'GET');
    expect([started.raw, step.raw, list.raw].join('\n')).not.toContain(SECRET_VALUE);
  });

  test('start 도중 호출 제한에 걸리고 첫 정리(dropJob)까지 막혀도, 다시 지워 creating 줄을 남기지 않는다', async () => {
    const attempts = { create: 0, drop: 0 };
    await build({
      tweakCtx: (ctx) => ({
        ...ctx,
        trips: {
          ...ctx.trips,
          create: async (input) => {
            attempts.create += 1;
            if (attempts.create === 1) throw new Error('HOST_ERROR: rate limit exceeded — slow down ctx.* calls');
            return ctx.trips.create(input);
          },
        },
        db: {
          ...ctx.db,
          tx: async (ops) => {
            if (ops[0]?.sql.startsWith('DELETE FROM import_places WHERE job_id')) {
              attempts.drop += 1;
              if (attempts.drop === 1) throw new Error('HOST_ERROR: rate limit exceeded — slow down ctx.* calls');
            }
            return ctx.db.tx(ops);
          },
        },
      }),
    });
    expect(await start()).toMatchObject({ ok: false, code: 'busy' });
    expect((await state.route('/imports', 'GET')).body.jobs).toEqual([]);
    expect(await start()).toMatchObject({ ok: true, job: { status: 'running' } });
  });
});
