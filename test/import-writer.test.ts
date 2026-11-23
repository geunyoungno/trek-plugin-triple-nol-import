import { createMockHost } from 'trek-plugin-sdk/testing';
import type { PluginContext } from 'trek-plugin-sdk';
import { describe, expect, test } from 'vitest';
import { META_PLACE_DETAILS, RateLimitedError, trekWriterFrom } from '../src/import/writer';
import { IMPORT_GRANTS } from './helpers/grants';

// TREK 쓰기 창구를 가짜 호스트로 돌려 본다. 가짜 호스트는 호출 이름만 기록하므로
// 인자는 호스트가 붙잡고 있는 여행 데이터(trips 고정값)로 확인한다.

const USER = 1;
const TRIP = 7;
const DAY = 70;
const PLACE = 1;
const SORT_ORDER = -0.5;
const DAY_COUNT = 3;
const LAT = 1;
const LNG = 2;
const FIRST_DAY_ID = 20;
const SECOND_DAY_ID = 21;
const SECOND_DAY = 2;
/** 진행 저장(db)도 같은 호출 제한을 받으므로, 쓰기 하나 + 저장 하나가 초당 20회를 넘지 않게 */
const MIN_DEFAULT_GAP_MS = 100;
const EXISTING_TAG_ID = 1;
const RATE_LIMIT_MESSAGE = 'HOST_ERROR: rate limit exceeded — slow down ctx.* calls';

interface TripFixture {
  members: number[];
  days?: unknown[];
  daynotes?: unknown[];
  places?: unknown[];
  accommodations?: unknown[];
  data?: unknown;
}

const hostWith = (trip: TripFixture): { readonly ctx: PluginContext; readonly trips: Record<number, TripFixture> } => {
  const trips: Record<number, TripFixture> = { [TRIP]: trip };
  const host = createMockHost({ grants: [...IMPORT_GRANTS], actingUserId: USER, trips });
  return { ctx: host.ctx, trips };
};

describe('trekWriterFrom', () => {
  test('createNote 는 본문을 TREK 의 time 필드로 보낸다', async () => {
    const { ctx, trips } = hostWith({ members: [USER] });
    await trekWriterFrom(ctx, { minGapMs: 0 }).createNote(TRIP, DAY, { text: '제목', body: '본문', sortOrder: SORT_ORDER });
    expect(trips[TRIP]?.daynotes).toEqual([
      expect.objectContaining({ day_id: DAY, text: '제목', time: '본문', sort_order: SORT_ORDER }),
    ]);
  });

  test('날짜가 없으면 날짜 대신 day_count 를 보낸다', async () => {
    const { ctx, trips } = hostWith({ members: [USER] });
    const tripId = await trekWriterFrom(ctx, { minGapMs: 0 }).createTrip(
      { title: '여행', description: '설명', start_date: null, end_date: null },
      DAY_COUNT,
    );
    const created = trips[tripId]?.data;
    expect(created).toMatchObject({ title: '여행', day_count: DAY_COUNT });
    expect(created).not.toHaveProperty('start_date');
  });

  test('날짜가 있으면 day_count 없이 날짜를 보낸다', async () => {
    const { ctx, trips } = hostWith({ members: [USER] });
    const tripId = await trekWriterFrom(ctx, { minGapMs: 0 }).createTrip(
      { title: '여행', description: '설명', start_date: '2030-01-01', end_date: '2030-01-03' },
      DAY_COUNT,
    );
    expect(trips[tripId]?.data).toMatchObject({ start_date: '2030-01-01', end_date: '2030-01-03' });
    expect(trips[tripId]?.data).not.toHaveProperty('day_count');
  });

  test('createPlace 는 null 필드를 빼고 분류 id 를 붙인다', async () => {
    const { ctx, trips } = hostWith({ members: [USER] });
    const input = { name: '한시장', description: null, lat: LAT, lng: LNG, website: null, opening_hours: null };
    const id = await trekWriterFrom(ctx, { minGapMs: 0 }).createPlace(TRIP, input, PLACE);
    expect(id).toBe(PLACE);
    expect(trips[TRIP]?.places).toEqual([{ id: PLACE, trip_id: TRIP, name: '한시장', lat: LAT, lng: LNG, category_id: PLACE }]);
  });

  test.each([
    {
      name: 'day_number 가 있으면 그것으로',
      days: [{ id: SECOND_DAY_ID, day_number: SECOND_DAY }, { id: FIRST_DAY_ID, day_number: PLACE }],
      expected: { '1': FIRST_DAY_ID, '2': SECOND_DAY_ID },
    },
    {
      name: 'day_number 가 없으면 배열 순서로',
      days: [{ id: FIRST_DAY_ID }, { id: SECOND_DAY_ID }],
      expected: { '1': FIRST_DAY_ID, '2': SECOND_DAY_ID },
    },
  ])('dayIds: $name', async ({ days, expected }) => {
    const { ctx } = hostWith({ members: [USER], days });
    expect(await trekWriterFrom(ctx, { minGapMs: 0 }).dayIds(TRIP)).toEqual(expected);
  });

  test('호출 제한 오류는 RateLimitedError 로 바뀐다', async () => {
    const { ctx } = hostWith({ members: [USER] });
    const limited: PluginContext = {
      ...ctx,
      places: {
        ...ctx.places,
        create: async () => {
          throw new Error(RATE_LIMIT_MESSAGE);
        },
      },
    };
    const input = { name: '한시장', description: null, lat: LAT, lng: LNG, website: null, opening_hours: null };
    await expect(trekWriterFrom(limited, { minGapMs: 0 }).createPlace(TRIP, input, null)).rejects.toBeInstanceOf(
      RateLimitedError,
    );
  });

  test('createStay 는 장소와 시작·끝 날짜로 숙박 구간을 만든다', async () => {
    const { ctx, trips } = hostWith({ members: [USER], places: [{ id: PLACE, trip_id: TRIP, name: '호텔' }] });
    await trekWriterFrom(ctx, { minGapMs: 0 }).createStay(TRIP, PLACE, FIRST_DAY_ID, SECOND_DAY_ID);
    expect(trips[TRIP]?.accommodations).toEqual([
      expect.objectContaining({ place_id: PLACE, start_day_id: FIRST_DAY_ID, end_day_id: SECOND_DAY_ID }),
    ]);
  });

  test('tagIds 는 같은 이름의 내 태그를 다시 쓰고, 없는 이름만 만든다', async () => {
    const tags: { id: number; name: string }[] = [{ id: EXISTING_TAG_ID, name: '출처:트리플/NOL' }];
    const host = createMockHost({ grants: [...IMPORT_GRANTS], actingUserId: USER, tags });
    const ids = await trekWriterFrom(host.ctx, { minGapMs: 0 }).tagIds(['출처:트리플/NOL', '지역:다낭 시내']);
    expect(ids).toEqual({ '출처:트리플/NOL': EXISTING_TAG_ID, '지역:다낭 시내': EXISTING_TAG_ID + 1 });
    expect(tags.map((tag) => tag.name)).toEqual(['출처:트리플/NOL', '지역:다낭 시내']);
  });

  test('setPlaceDetails 는 장소의 플러그인 메타에 상세 줄을 둔다', async () => {
    const { ctx } = hostWith({ members: [USER], places: [{ id: PLACE, trip_id: TRIP, name: '한시장' }] });
    const details = [{ label: '출처', value: '트리플/NOL' }];
    await trekWriterFrom(ctx, { minGapMs: 0 }).setPlaceDetails(PLACE, details);
    expect(await ctx.meta.get('place', PLACE, META_PLACE_DETAILS)).toEqual(details);
  });

  test('createPlace 는 태그 id 를 함께 보낸다', async () => {
    const { ctx, trips } = hostWith({ members: [USER] });
    const input = { name: '한시장', description: null, lat: LAT, lng: LNG, website: null, opening_hours: null };
    await trekWriterFrom(ctx, { minGapMs: 0 }).createPlace(TRIP, input, null, [EXISTING_TAG_ID]);
    expect(trips[TRIP]?.places).toEqual([expect.objectContaining({ tags: [EXISTING_TAG_ID] })]);
  });

  test('tripExists 는 일시적인 오류를 "여행 없음" 으로 보지 않고 그대로 던진다', async () => {
    const { ctx } = hostWith({ members: [USER], data: { id: TRIP } });
    const flaky: PluginContext = {
      ...ctx,
      trips: {
        ...ctx.trips,
        getById: async () => {
          throw new Error('HOST_ERROR: database is locked');
        },
      },
    };
    await expect(trekWriterFrom(flaky, { minGapMs: 0 }).tripExists(TRIP)).rejects.toThrow('database is locked');
  });

  test('기본 호출 간격은 초당 10회 아래로 둔다 (쓰기 + 진행 저장이 함께 초당 20회 제한 안에)', async () => {
    const { ctx } = hostWith({ members: [USER] });
    const writer = trekWriterFrom(ctx);
    const startedAt = Date.now();
    await writer.createNote(TRIP, DAY, { text: '하나', body: null, sortOrder: 0 });
    await writer.createNote(TRIP, DAY, { text: '둘', body: null, sortOrder: 1 });
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(MIN_DEFAULT_GAP_MS);
  });

  test('tripExists 는 접근할 수 없는 여행이면 false', async () => {
    const { ctx } = hostWith({ members: [USER], data: { id: TRIP, title: '여행' } });
    const writer = trekWriterFrom(ctx, { minGapMs: 0 });
    expect(await writer.tripExists(TRIP)).toBe(true);
    expect(await writer.tripExists(TRIP + 1)).toBe(false);
  });
});
