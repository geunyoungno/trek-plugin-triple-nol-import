import { createMockHost } from 'trek-plugin-sdk/testing';
import type { PluginContext } from 'trek-plugin-sdk';
import { beforeEach, describe, expect, test } from 'vitest';
import { z } from 'zod';
import { buildBundle, photoUrlsOf } from '../src/archive/bundle';
import type { PhotoFile } from '../src/import/photo';
import { claimJob } from '../src/import/store';
import { deleteUploadsOf, MAX_CHUNK_CHARS } from '../src/import/upload';
import { createPlugin } from '../src/server/index';
import { fakeTrip } from './helpers/fake-trips';
import { IMPORT_GRANTS } from './helpers/grants';
import { rateLimitedDb, type RateLimit } from './helpers/rate-limited-db';
import { sqliteDb } from './helpers/sqlite-db';

// 쿠키 없이, 내보내기 zip 을 올려 가져온다.

const ME = 1;
const DAY_ID = 10;
const HTTP_OK = 200;
const MAX_STEPS = 50;
const START = 1_000_000;
/** 시계를 볼 때마다 이만큼 지나 시작 시간이 모자라게 한다 */
const SLOW_TICK = 15_000;
const ID_MAX = 64;
const LONG_ID = 'x'.repeat(ID_MAX + 1);
const UPLOAD_ID = '6fc766a0-d735-479c-800e-f9139cd87213';
const PIECES = 3;
const SECOND = 1;
/** 작은 호출 한도: 순간 3번, 그 뒤로 20ms 마다 1번. finish 는 이보다 많이 부른다. */
const RATE_BURST = 3;
const RATE_REFILL_MS = 20;
const DEFAULT_CATEGORIES = ['Hotel', 'Restaurant', 'Attraction', 'Shopping', 'Transport', 'Activity', 'Bar/Cafe', 'Beach', 'Nature', 'Other'];

const danang = fakeTrip('danang-day1.json');
const urls = photoUrlsOf(danang);
const photo = (index: number): PhotoFile => ({
  name: `photo-${index}.jpg`,
  mimetype: 'image/jpeg',
  contentBase64: Buffer.from(`jpeg-${index}`).toString('base64'),
});

/** 사진은 주어진 주소만 넣는다 */
const zipText = (photoUrls: readonly string[]): string =>
  buildBundle(
    [{ trip: danang, photos: Object.fromEntries(photoUrls.map((url, index) => [url, photo(index)])) }],
    '2026-11-23T00:00:00.000Z',
  ).toString('base64');

const split = (text: string, pieces: number): readonly string[] => {
  const size = Math.ceil(text.length / pieces);
  return Array.from({ length: pieces }, (_, index) => text.slice(index * size, (index + 1) * size));
};

const BodySchema = z.looseObject({
  ok: z.boolean(),
  code: z.string().optional(),
  withPhotos: z.boolean().optional(),
  trips: z.array(z.looseObject({ id: z.string() })).optional(),
  missing: z.array(z.number()).optional(),
  message: z.string().optional(),
  job: z.looseObject({ id: z.string(), status: z.string() }).optional(),
  skipped: z.array(z.looseObject({ type: z.string(), reason: z.string() })).optional(),
});
type Body = z.infer<typeof BodySchema>;

interface TripFixture {
  members: number[];
  data?: unknown;
  places?: unknown[];
  files?: unknown[];
}

describe('파일로 가져오기', () => {
  const state: {
    trips: Record<number, TripFixture>;
    ctx: PluginContext;
    route: (path: string, body?: unknown) => Promise<Body>;
    deleteUserData: (userId: number) => Promise<void>;
  } = { trips: {}, ctx: createMockHost().ctx, route: async () => ({ ok: false }), deleteUserData: async () => undefined };

  interface BuildOptions {
    readonly now?: () => number;
    /** 있으면 db 호출을 TREK 처럼 제한하고, 플러그인은 호출 사이를 minGapMs 만큼 둔다 */
    readonly rateLimit?: RateLimit & { readonly minGapMs: number };
  }

  const build = async ({ now, rateLimit }: BuildOptions = {}): Promise<void> => {
    const trips: Record<number, TripFixture> = {};
    const db = rateLimit ? rateLimitedDb(sqliteDb(), rateLimit) : sqliteDb();
    const wrapCtx = (ctx: PluginContext): PluginContext => ({
      ...ctx,
      db,
      trips: { ...ctx.trips, getDays: async () => [{ id: DAY_ID, day_number: 1 }] },
      categories: { list: async () => DEFAULT_CATEGORIES.map((name, index) => ({ id: index + 1, name })) },
    });
    // 쿠키 설정 없이 (userSettings 비움)
    const host = createMockHost({ grants: [...IMPORT_GRANTS], actingUserId: ME, trips, tags: [] });
    const fetchMustNotRun: typeof fetch = async () => {
      throw new Error('파일로 가져올 때는 바깥에 요청하지 않는다');
    };
    const driver = host.run(createPlugin({ fetch: fetchMustNotRun, minGapMs: rateLimit?.minGapMs ?? 0, wrapCtx, ...(now ? { now } : {}) }));
    await driver.load();
    state.trips = trips;
    state.ctx = wrapCtx(host.ctx);
    state.deleteUserData = async (userId) => driver.deleteUserData(userId);
    state.route = async (routePath, body) => {
      const response = await driver.route({ method: 'POST', path: routePath }, { body: body ?? null });
      expect(response.status).toBe(HTTP_OK);
      return BodySchema.parse(JSON.parse(String(response.body)));
    };
  };

  beforeEach(async () => {
    await build();
  });

  const upload = async (text: string, skip: readonly number[] = []): Promise<void> => {
    const pieces = split(text, PIECES);
    await pieces.reduce(async (previous, data, index) => {
      await previous;
      if (skip.includes(index)) return;
      expect(await state.route('/upload/chunk', { uploadId: UPLOAD_ID, index, total: pieces.length, data })).toEqual({ ok: true });
    }, Promise.resolve());
  };

  const importAll = async (): Promise<Body> => {
    const started = await state.route('/import/start', { source: 'file', uploadId: UPLOAD_ID, tripId: danang.id });
    expect(started).toMatchObject({ ok: true });
    const step = async (left: number): Promise<Body> => {
      const body = await state.route('/import/step', { jobId: started.job?.id });
      return body.job?.status === 'done' || left <= 1 ? body : step(left - 1);
    };
    return step(MAX_STEPS);
  };

  const onlyTrip = (): TripFixture => {
    const [trip] = Object.values(state.trips);
    if (!trip) throw new Error('여행이 만들어지지 않았다');
    return trip;
  };

  test('사진 없는 zip: 올리고 → finish → 가져오기, 사진은 붙지 않는다', async () => {
    await upload(zipText([]));
    expect(await state.route('/upload/finish', { uploadId: UPLOAD_ID })).toMatchObject({
      ok: true,
      withPhotos: false,
      trips: [{ id: danang.id }],
    });
    expect(await importAll()).toMatchObject({ ok: true, job: { status: 'done' } });
    expect(onlyTrip().places?.length).toBeGreaterThan(0);
    expect(onlyTrip().files ?? []).toHaveLength(0);
  });

  test('사진 있는 zip: 올린 사진이 붙는다', async () => {
    await upload(zipText(urls));
    await state.route('/upload/finish', { uploadId: UPLOAD_ID });
    await importAll();
    expect(onlyTrip().files).toHaveLength(urls.length);
  });

  test('TREK 이 호출 수를 막아도 finish 와 사진 포함 가져오기(start → step)는 호출 사이를 두어 끝까지 간다', async () => {
    await build({ rateLimit: { burst: RATE_BURST, refillMs: RATE_REFILL_MS, minGapMs: RATE_REFILL_MS } });
    await upload(zipText(urls));
    expect(await state.route('/upload/finish', { uploadId: UPLOAD_ID })).toMatchObject({ ok: true, withPhotos: true });
    expect(await importAll()).toMatchObject({ ok: true, job: { status: 'done' } });
    expect(onlyTrip().files).toHaveLength(urls.length);
  });

  test('zip 에 없는 사진은 건너뛴 목록으로', async () => {
    await upload(zipText(urls.slice(SECOND)));
    await state.route('/upload/finish', { uploadId: UPLOAD_ID });
    const done = await importAll();
    expect(done.skipped).toEqual([expect.objectContaining({ type: 'PHOTO', reason: '사진: 파일에 없음' })]);
  });

  test('쿠키로 이미 가져온 여행을 파일로 start 하면 already_imported', async () => {
    await upload(zipText([]));
    await state.route('/upload/finish', { uploadId: UPLOAD_ID });
    await claimJob(state.ctx, ME, danang.id, danang.title ?? '', Date.now());
    expect(await state.route('/import/start', { source: 'file', uploadId: UPLOAD_ID, tripId: danang.id })).toMatchObject({
      ok: false,
      code: 'already_imported',
    });
  });

  test('계정을 지우면(deleteUserData) 올린 파일도 함께 지워진다', async () => {
    await upload(zipText([]));
    await state.route('/upload/finish', { uploadId: UPLOAD_ID });
    await state.deleteUserData(ME);
    expect(await state.route('/import/start', { source: 'file', uploadId: UPLOAD_ID, tripId: danang.id })).toMatchObject({
      ok: false,
      code: 'bad_file',
    });
  });

  test('시작이 오래 걸려도 파일로 가져올 때는 야놀자 탓으로 안내하지 않는다', async () => {
    const clock = { now: START };
    await build({ now: () => (clock.now += SLOW_TICK) });
    await upload(zipText([]));
    await state.route('/upload/finish', { uploadId: UPLOAD_ID });
    const started = await state.route('/import/start', { source: 'file', uploadId: UPLOAD_ID, tripId: danang.id });
    expect(started).toMatchObject({ ok: false, code: 'too_slow' });
    expect(started.message).not.toContain('야놀자');
  });

  test('올린 파일이 지워진 뒤 이어 하면, 사진은 파일이 지워졌다는 이유로 건너뛴다', async () => {
    await upload(zipText(urls));
    await state.route('/upload/finish', { uploadId: UPLOAD_ID });
    const started = await state.route('/import/start', { source: 'file', uploadId: UPLOAD_ID, tripId: danang.id });
    await deleteUploadsOf(state.ctx, ME);
    const step = async (left: number): Promise<Body> => {
      const body = await state.route('/import/step', { jobId: started.job?.id });
      return body.job?.status === 'done' || left <= 1 ? body : step(left - 1);
    };
    const done = await step(MAX_STEPS);
    const reasons = (done.skipped ?? []).filter((item) => item.type === 'PHOTO').map((item) => item.reason);
    expect(reasons).toHaveLength(urls.length);
    expect(reasons.every((reason) => reason.includes('올린 파일이 지워졌습니다'))).toBe(true);
  });

  test.each([
    { name: 'uploadId', body: { uploadId: LONG_ID, index: 0, total: 1, data: 'AA==' } },
  ])('$name 이 64자를 넘으면 bad_upload', async ({ body }) => {
    expect(await state.route('/upload/chunk', body)).toMatchObject({ ok: false, code: 'bad_upload' });
  });

  test('조각이 빠진 채 finish 하면 incomplete', async () => {
    await upload(zipText([]), [SECOND]);
    expect(await state.route('/upload/finish', { uploadId: UPLOAD_ID })).toEqual({ ok: false, code: 'incomplete', missing: [SECOND] });
  });

  test('zip 이 아니면 bad_file', async () => {
    await upload(Buffer.from('not a zip').toString('base64'));
    expect(await state.route('/upload/finish', { uploadId: UPLOAD_ID })).toMatchObject({ ok: false, code: 'bad_file' });
  });

  test('조각이 너무 크면 bad_upload', async () => {
    expect(
      await state.route('/upload/chunk', { uploadId: UPLOAD_ID, index: 0, total: 1, data: 'A'.repeat(MAX_CHUNK_CHARS + 1) }),
    ).toMatchObject({ ok: false, code: 'bad_upload' });
  });
});
