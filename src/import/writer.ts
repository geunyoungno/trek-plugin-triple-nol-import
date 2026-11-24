import type { PluginContext } from 'trek-plugin-sdk';
import { z } from 'zod';
import type { TrekFlightInput } from '../trek/flight';
import type { PlaceDetail, TrekPlaceInput } from '../trek/place';
import type { TrekTripInput } from '../trek/plan';
import type { PhotoFile } from './photo';

// TREK 에 쓰는 창구. 가져오기 로직은 이 인터페이스만 보고, 실제 ctx 호출은 여기 모은다.
// TREK 은 ctx 호출을 순간 60회·초당 20회로 막고 넘으면 기다리지 않고 바로 거부한다 (HANDOFF 4.3).
// 그래서 호출 사이에 간격을 두고, 거부되면 RateLimitedError 로 바꿔 부르는 쪽이 그 작업을 다음에 다시 하게 한다.

export interface TrekWriter {
  createTrip(input: TrekTripInput, dayCount: number): Promise<number>;
  tripExists(tripId: number): Promise<boolean>;
  /** "1" → day id */
  dayIds(tripId: number): Promise<Readonly<Record<string, number>>>;
  /** 분류 이름 → id */
  categoryIds(): Promise<Readonly<Record<string, number>>>;
  /** 태그 이름 → id. 같은 이름의 내 태그가 있으면 다시 쓰고, 없을 때만 만든다 (TREK 은 같은 이름을 막지 않는다). */
  tagIds(names: readonly string[]): Promise<Readonly<Record<string, number>>>;
  createPlace(tripId: number, input: TrekPlaceInput, categoryId: number | null, tagIds?: readonly number[]): Promise<number>;
  assign(tripId: number, dayId: number, placeId: number, notes: string | null): Promise<void>;
  createNote(tripId: number, dayId: number, note: NoteInput): Promise<void>;
  createFlight(tripId: number, input: TrekFlightInput): Promise<void>;
  /** 숙박 구간. TREK 이 짝이 되는 호텔 예약과 (그날 배치가 없으면) 첫날 배치를 함께 만든다. */
  createStay(tripId: number, placeId: number, startDayId: number, endDayId: number): Promise<void>;
  attachFile(tripId: number, file: PhotoFile, placeId: number | null, description: string | null): Promise<void>;
  setMeta(tripId: number, key: string, value: string): Promise<void>;
  /** 장소 패널에 보일 상세 줄 (placeDetailProvider 훅이 읽는다) */
  setPlaceDetails(placeId: number, details: readonly PlaceDetail[]): Promise<void>;
}

export interface NoteInput {
  readonly text: string;
  readonly body: string | null;
  readonly sortOrder: number;
}

export class RateLimitedError extends Error {
  override readonly name = 'RateLimitedError';
}

export const META_NOL_TRIP_ID = 'nol_trip_id';
export const META_IMPORT_STATUS = 'nol_import_status';
/** 장소의 플러그인 메타 열쇠: 출처·지역·분류 상세 줄 (placeDetailProvider 가 읽는다) */
export const META_PLACE_DETAILS = 'nol_details';

/**
 * 초당 20회 제한 아래로. 작업 하나가 TREK 쓰기 1번 + 진행 저장(db) 1번이고 db 도 같은 제한을 받으므로
 * 쓰기 사이를 100ms 로 둬 둘을 합쳐도 초당 20회를 넘지 않게 한다.
 */
export const DEFAULT_MIN_GAP_MS = 100;
/** 지워졌거나 접근할 수 없는 여행에 대해 TREK 이 주는 오류 코드 (server host/rpc-host.ts) */
const FORBIDDEN_CODE = 'RESOURCE_FORBIDDEN';
const RATE_LIMIT_TEXT = 'rate limit exceeded';
const FIRST_DAY_NUMBER = 1;

const IdSchema = z.looseObject({ id: z.number() });
const DaySchema = z.looseObject({ id: z.number(), day_number: z.number().nullish() });
const CategorySchema = z.looseObject({ id: z.number(), name: z.string() });
const TagSchema = z.looseObject({ id: z.number(), name: z.string() });

/** 값이 null·undefined 인 필드는 빼고 보낸다 (TREK 이 null 을 받지 않는 필드가 있다). */
const withoutEmpty = (input: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(input).filter((entry) => entry[1] !== null && entry[1] !== undefined));

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

/** TREK 이 ctx 호출을 호출 제한으로 거부한 오류인지 (db 호출도 같은 제한을 받는다). */
export const isRateLimitError = (error: unknown): boolean =>
  error instanceof Error && error.message.toLowerCase().includes(RATE_LIMIT_TEXT);

export function trekWriterFrom(ctx: PluginContext, opts: { readonly minGapMs?: number } = {}): TrekWriter {
  const minGapMs = opts.minGapMs ?? DEFAULT_MIN_GAP_MS;
  // 마지막 호출 시각. 이 창구 하나가 한 요청 안의 ctx 호출을 모두 거치므로 여기서 간격을 잰다.
  const gate = { lastAt: 0 };

  const call = async <T>(run: () => Promise<T>): Promise<T> => {
    const wait = gate.lastAt + minGapMs - Date.now();
    if (wait > 0) await sleep(wait);
    gate.lastAt = Date.now();
    try {
      return await run();
    } catch (error) {
      throw isRateLimitError(error) ? new RateLimitedError(error instanceof Error ? error.message : String(error)) : error;
    }
  };

  return {
    async createTrip(input, dayCount) {
      const dated = input.start_date !== null && input.end_date !== null;
      const trip = await call(() =>
        ctx.trips.create({
          title: input.title,
          description: input.description,
          ...(dated ? { start_date: input.start_date ?? undefined, end_date: input.end_date ?? undefined } : { day_count: dayCount }),
        }),
      );
      return IdSchema.parse(trip).id;
    },

    async tripExists(tripId) {
      try {
        return (await call(() => ctx.trips.getById(tripId))) !== null;
      } catch (error) {
        // 지워졌거나 접근할 수 없는 여행만 "없음" 이다. 일시적인 오류까지 없음으로 보면
        // 가져오기 기록이 지워져 같은 여행을 두 번 가져오게 된다.
        if (error instanceof Error && error.message.includes(FORBIDDEN_CODE)) return false;
        throw error;
      }
    },

    async dayIds(tripId) {
      const days = z.array(DaySchema).parse(await call(() => ctx.trips.getDays(tripId)));
      return Object.fromEntries(days.map((day, index) => [String(day.day_number ?? index + FIRST_DAY_NUMBER), day.id]));
    },

    async categoryIds() {
      const categories = z.array(CategorySchema).parse(await call(() => ctx.categories.list()));
      return Object.fromEntries(categories.map((category) => [category.name, category.id]));
    },

    async tagIds(names) {
      const existing = z.array(TagSchema).parse(await call(() => ctx.tags.list()));
      const known = Object.fromEntries(existing.map((tag) => [tag.name, tag.id]));
      const missing = [...new Set(names)].filter((name) => known[name] === undefined);
      // 하나씩 만든다 (호출 제한·순서).
      return missing.reduce<Promise<Record<string, number>>>(async (previous, name) => {
        const ids = await previous;
        const created = IdSchema.parse(await call(() => ctx.tags.create({ name })));
        return { ...ids, [name]: created.id };
      }, Promise.resolve(known));
    },

    async createPlace(tripId, input, categoryId, tagIds = []) {
      const place = await call(() =>
        ctx.places.create(tripId, withoutEmpty({ ...input, category_id: categoryId, tags: tagIds.length ? [...tagIds] : null })),
      );
      return IdSchema.parse(place).id;
    },

    async assign(tripId, dayId, placeId, notes) {
      await call(() => ctx.itinerary.assign(tripId, dayId, placeId, notes));
    },

    async createNote(tripId, dayId, note) {
      // TREK 날짜 메모는 text 가 제목, time 이 본문이다.
      await call(() =>
        ctx.daynotes.create(tripId, dayId, withoutEmpty({ text: note.text, time: note.body, sort_order: note.sortOrder })),
      );
    },

    async createFlight(tripId, input) {
      await call(() => ctx.reservations.create(tripId, withoutEmpty({ ...input })));
    },

    async createStay(tripId, placeId, startDayId, endDayId) {
      await call(() => ctx.accommodations.create(tripId, { place_id: placeId, start_day_id: startDayId, end_day_id: endDayId }));
    },

    async attachFile(tripId, file, placeId, description) {
      await call(() =>
        ctx.files.create(tripId, {
          name: file.name,
          content_base64: file.contentBase64,
          mimetype: file.mimetype,
          ...(description ? { description } : {}),
          ...(placeId !== null ? { place_id: placeId } : {}),
        }),
      );
    },

    async setMeta(tripId, key, value) {
      await call(() => ctx.meta.set('trip', tripId, key, value));
    },

    async setPlaceDetails(placeId, details) {
      await call(() => ctx.meta.set('place', placeId, META_PLACE_DETAILS, details.map((detail) => ({ ...detail }))));
    },
  };
}
