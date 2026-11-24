import { z } from 'zod';
import type { TrekFlightInput } from '../trek/flight';
import type { PlaceDetail, TrekCategoryName, TrekPlaceInput } from '../trek/place';
import type { TrekDayItem, TrekImportPlan } from '../trek/plan';

// 가져오기 계획 → 순서 있는 작업 목록.
// 작업마다 TREK 에 보낼 값을 품어서, 가져오기 작업(job)에는 이 목록만 저장하면 된다 (계획은 따로 두지 않는다).
// 순서: 장소 전부 → 일차 오름차순으로 그날의 배치·날짜 메모 → 숙박 구간 → 항공편 → 사진 → 완료 표시.
// 배치는 장소 id 가 있어야 하므로 장소가 먼저고, 한 날 안의 순서가 곧 TREK 화면 순서다.

export type ImportOp =
  | {
      readonly kind: 'place';
      readonly placeKey: string;
      readonly input: TrekPlaceInput;
      readonly category: TrekCategoryName;
      /** 가져오기 시작 때 이름으로 찾거나 만든 TREK 태그 id */
      readonly tagIds: readonly number[];
    }
  /** 장소 패널에 보일 상세 줄을 장소의 플러그인 메타에 둔다. 장소 만들기와 나눠서, 다시 실행해도 장소가 두 번 생기지 않게. */
  | { readonly kind: 'details'; readonly placeKey: string; readonly details: readonly PlaceDetail[] }
  | { readonly kind: 'assign'; readonly day: number; readonly placeKey: string; readonly notes: string | null }
  | {
      readonly kind: 'note';
      readonly day: number;
      readonly text: string;
      readonly body: string | null;
      readonly sortOrder: number;
    }
  /** 숙박 구간. 배치 뒤에 만든다 — TREK 이 첫날에 숙소를 스스로 배치하는데, 이미 배치돼 있으면 건너뛰기 때문이다. */
  | { readonly kind: 'stay'; readonly placeKey: string; readonly firstDay: number; readonly lastDay: number }
  | { readonly kind: 'flight'; readonly input: TrekFlightInput }
  | {
      readonly kind: 'photo';
      readonly url: string;
      readonly placeKey: string | null;
      readonly description: string | null;
      /** 있으면 사진 주소에서 받지 않고 그 업로드(zip)에 든 사진을 쓴다 */
      readonly uploadId?: string;
      /** 여행 파일 이름 (확장자 없이). 이 필드가 생기기 전에 저장된 작업에는 없어 받은 이름을 그대로 쓴다. */
      readonly fileName?: string;
    }
  | { readonly kind: 'finish' };

const nullableText = z.string().nullable();

const PlaceInputSchema = z.object({
  name: z.string(),
  description: nullableText,
  lat: z.number(),
  lng: z.number(),
  website: nullableText,
  opening_hours: nullableText,
});

const CategorySchema = z.enum(['Hotel', 'Restaurant', 'Attraction', 'Shopping', 'Activity', 'Bar/Cafe', 'Other']);

const EndpointSchema = z.object({
  role: z.enum(['from', 'to']),
  name: z.string(),
  code: z.string(),
  lat: z.number(),
  lng: z.number(),
  timezone: z.string(),
  local_date: nullableText,
  local_time: nullableText,
  sequence: z.number(),
});

const FlightInputSchema = z.object({
  type: z.literal('flight'),
  title: z.string(),
  reservation_time: nullableText,
  reservation_end_time: nullableText,
  notes: nullableText,
  metadata: z.object({
    airline: z.string().optional(),
    flight_number: z.string().optional(),
    departure_airport: z.string().optional(),
    arrival_airport: z.string().optional(),
  }),
  endpoints: z.array(EndpointSchema),
});

/** 저장해 둔 작업을 DB 에서 다시 읽을 때 검증한다. */
export const ImportOpSchema: z.ZodType<ImportOp> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('place'),
    placeKey: z.string(),
    input: PlaceInputSchema,
    category: CategorySchema,
    tagIds: z.array(z.number()),
  }),
  z.object({
    kind: z.literal('details'),
    placeKey: z.string(),
    details: z.array(z.object({ label: z.string(), value: z.string() })),
  }),
  z.object({ kind: z.literal('assign'), day: z.number(), placeKey: z.string(), notes: nullableText }),
  z.object({ kind: z.literal('note'), day: z.number(), text: z.string(), body: nullableText, sortOrder: z.number() }),
  z.object({ kind: z.literal('stay'), placeKey: z.string(), firstDay: z.number(), lastDay: z.number() }),
  z.object({ kind: z.literal('flight'), input: FlightInputSchema }),
  z.object({
    kind: z.literal('photo'),
    url: z.string(),
    placeKey: nullableText,
    description: nullableText,
    uploadId: z.string().optional(),
    fileName: z.string().optional(),
  }),
  z.object({ kind: z.literal('finish') }),
]);

const dayOp =
  (day: number) =>
  (item: TrekDayItem): ImportOp =>
    item.kind === 'assign'
      ? { kind: 'assign', day, placeKey: item.placeKey, notes: item.notes }
      : { kind: 'note', day, text: item.text, body: item.body, sortOrder: item.sortOrder };

/** 사진을 어디서 가져오는지: 사진 주소에서 받기 / 올린 zip 에서 꺼내기 / 붙이지 않기 (사진 없이 만든 zip) */
export type PhotoSource = { readonly kind: 'fetch' } | { readonly kind: 'upload'; readonly uploadId: string } | { readonly kind: 'none' };

const photoOps = (plan: TrekImportPlan, source: PhotoSource): readonly ImportOp[] =>
  source.kind === 'none'
    ? []
    : plan.photos.map((photo): ImportOp => ({
        kind: 'photo',
        url: photo.url,
        placeKey: photo.placeKey,
        description: photo.description,
        fileName: photo.fileName,
        ...(source.kind === 'upload' ? { uploadId: source.uploadId } : {}),
      }));

/** tagIds: 태그 이름 → TREK 태그 id. 없는 이름은 붙이지 않는다. */
export function toOperations(
  plan: TrekImportPlan,
  tagIds: Readonly<Record<string, number>> = {},
  photoSource: PhotoSource = { kind: 'fetch' },
): readonly ImportOp[] {
  return [
    ...plan.places.map((place): ImportOp => ({
      kind: 'place',
      placeKey: place.key,
      input: place.input,
      category: place.category,
      tagIds: place.tags.map((name) => tagIds[name]).filter((id): id is number => id !== undefined),
    })),
    ...plan.places
      // 이름 줄도 함께 저장한다. 패널에 보일지는 볼 때 설정으로 정한다.
      .map((place) => ({ key: place.key, details: [...place.details, ...place.nameDetails] }))
      .filter((place) => place.details.length > 0)
      .map((place): ImportOp => ({ kind: 'details', placeKey: place.key, details: place.details })),
    ...[...plan.days].sort((left, right) => left.day - right.day).flatMap((day) => day.items.map(dayOp(day.day))),
    ...plan.stays.map((stay): ImportOp => ({
      kind: 'stay',
      placeKey: stay.placeKey,
      firstDay: stay.firstDay,
      lastDay: stay.lastDay,
    })),
    ...plan.flights.map((input: TrekFlightInput): ImportOp => ({ kind: 'flight', input })),
    ...photoOps(plan, photoSource),
    { kind: 'finish' },
  ];
}
