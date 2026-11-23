import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMockHost } from 'trek-plugin-sdk/testing';
import type { PluginContext, PluginResponse } from 'trek-plugin-sdk';
import { beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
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
  } = { trips: {}, route: async () => ({ raw: '', body: { ok: false } }), load: async () => undefined };

  beforeEach(async () => {
    const trips: Record<number, TripFixture> = {};
    const db = sqliteDb();
    const wrapCtx = (ctx: PluginContext): PluginContext => ({
      ...ctx,
      db,
      trips: { ...ctx.trips, getDays: async () => [{ id: DAY_ID, day_number: 1 }] },
      categories: { list: async () => DEFAULT_CATEGORIES.map((name, index) => ({ id: index + 1, name })) },
    });
    const host = createMockHost({ grants: [...IMPORT_GRANTS], userSettings: { nol_cookie: COOKIE }, actingUserId: ME, trips });
    const driver = host.run(createPlugin({ fetch: fakeFetch, nolDelayMs: 0, minGapMs: 0, wrapCtx }));
    state.trips = trips;
    state.load = async () => driver.load();
    state.route = async (routePath, method, body) => {
      const response: PluginResponse = await driver.route({ method, path: routePath }, { body: body ?? null });
      const raw = String(response.body);
      expect(response.status).toBe(HTTP_OK);
      return { raw, body: BodySchema.parse(JSON.parse(raw)) };
    };
    await state.load();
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
    const skippedPhotos = finished.skipped?.filter((item) => item.type === 'PHOTO') ?? [];
    expect((trip.files?.length ?? 0) + skippedPhotos.length).toBe(DANANG_PHOTOS);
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
});
