import { z } from 'zod';

// 야놀자 일정 페이지는 데이터를 "이름표 → 내용" 창고(__APOLLO_CACHE__)에 담아 준다.
// 일정이 장소를 직접 품지 않고 { __ref: "Poi:..." } 로 가리키므로, 이름표를 따라가 풀어서
// "여행 → 날짜 → 일정" 형태로 만드는 것이 이 파일의 일이다.
// 공식 API 가 아니라 구조가 예고 없이 바뀔 수 있어서, 기대는 항목만 스키마로 검증한다.

// ── 정리된 형식 (내보내기 파일의 형식이자 TREK 변환의 입력) ──────────────

export interface NolPlace {
  /** poi: 야놀자 장소 사전의 장소 / externalLink: 숙소처럼 바깥 링크로 붙은 장소 / custom: 사용자가 직접 입력한 장소 */
  readonly source: 'poi' | 'externalLink' | 'custom';
  /** 야놀자 쪽 장소 식별자. 같은 장소가 여러 번 나올 때 하나로 묶는 데 쓴다. */
  readonly nolId: string | null;
  readonly name: string;
  readonly nameEn: string | null;
  readonly nameLocal: string | null;
  readonly lat: number | null;
  readonly lng: number | null;
  /** attraction | restaurant | hotel 등 */
  readonly kind: string | null;
  /** 관광명소, 음식점, 쇼핑, 숙소 … (야놀자의 한글 분류) */
  readonly category: string | null;
  /** 동네 이름. 예: "다낭 시내" */
  readonly area: string | null;
  readonly description: string | null;
  readonly imageUrl: string | null;
  readonly link: string | null;
  readonly businessHours: readonly BusinessHour[] | null;
}

export interface NolFlightLeg {
  readonly iata: string | null;
  readonly airport: string | null;
  readonly city: string | null;
  /** YYYY-MM-DD (현지 날짜) */
  readonly date: string | null;
  /** HH:MM (현지 시각) */
  readonly time: string | null;
  readonly terminal: string | null;
}

export interface NolFlight {
  readonly flightName: string | null;
  readonly airline: string | null;
  readonly from: NolFlightLeg;
  readonly to: NolFlightLeg;
  /** ISO 8601 기간. 예: PT4H45M */
  readonly duration: string | null;
}

/** 일정 메모에 붙인 사진. 주소는 야놀자 서버의 것이다. */
export interface NolMemoImage {
  readonly url: string;
  readonly width: number | null;
  readonly height: number | null;
}

interface PlanBase {
  readonly id: string;
  /** 야놀자가 붙인 원래 종류 이름 */
  readonly type: string;
  readonly order: number | null;
  readonly time: string | null;
  readonly memo: string | null;
  readonly memoImages: readonly NolMemoImage[];
  /** 야놀자에서 예약한 항목이었는지. 예약 번호 자체는 옮기지 않는다. */
  readonly booked: boolean;
}

export type NolPlan =
  | (PlanBase & { readonly kind: 'place'; readonly place: NolPlace | null })
  | (PlanBase & { readonly kind: 'flight'; readonly flight: NolFlight | null })
  /** 장소 없이 메모만 있는 항목. 내용은 PlanBase 의 memo, memoImages 에 있다. */
  | (PlanBase & { readonly kind: 'memo' })
  /** 처음 보는 종류. 잃어버리지 않도록 원본을 통째로 보존한다. */
  | (PlanBase & { readonly kind: 'unknown'; readonly raw: unknown });

export interface NolDay {
  /** 1 부터 시작하는 일차 */
  readonly day: number;
  /** YYYY-MM-DD */
  readonly date: string | null;
  readonly plans: readonly NolPlan[];
}

export interface NolTripHeader {
  readonly id: string;
  readonly title: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
  readonly timezone: string | null;
  readonly countryCode: string | null;
  readonly region: string | null;
  readonly regionNames: readonly string[];
  /** 트리플에서 넘어온 여행인지 */
  readonly fromTriple: boolean;
}

export interface NolTrip extends NolTripHeader {
  readonly days: readonly NolDay[];
}

export class NolParseError extends Error {
  override readonly name = 'NolParseError';
}

// ── 야놀자 원본의 모양 (기대는 항목만) ─────────────────────────────

const text = z.string().nullish();

const RefSchema = z.object({ __ref: z.string() });
const CacheSchema = z.record(z.string(), z.unknown());
const PagePropsSchema = z.looseObject({ __APOLLO_CACHE__: CacheSchema, day: z.number().nullish() });

const BusinessHourSchema = z.object({ dayOfWeek: z.number(), from: z.string(), to: z.string() });
export type BusinessHour = z.infer<typeof BusinessHourSchema>;

const NamedSchema = z.looseObject({ name: text });

const PoiSchema = z.looseObject({
  id: text,
  type: text,
  source: z
    .looseObject({
      // GeoJSON 순서: [경도, 위도]
      geolocation: z.looseObject({ coordinates: z.tuple([z.number(), z.number()]) }).nullish(),
      comment: text,
      names: z.looseObject({ ko: text, primary: text, en: text, local: text }).nullish(),
      image: z
        .looseObject({ sizes: z.looseObject({ large: z.looseObject({ url: text }).nullish() }).nullish() })
        .nullish(),
      readableBusinessHours: z.array(BusinessHourSchema).nullish(),
    })
    .nullish(),
  categories: z.array(NamedSchema).nullish(),
  geoMetadata: z.looseObject({ areas: z.array(NamedSchema).nullish() }).nullish(),
});

const ExternalLinkSchema = z.looseObject({
  type: text,
  title: text,
  category: text,
  link: text,
  point: z.looseObject({ latitude: z.number(), longitude: z.number() }).nullish(),
  thumbnailUrl: text,
  propertyId: text,
});

// 사용자가 직접 입력한 장소 (캐시의 TripCustomPoi). 이름과 좌표만 있고 분류·소개는 없다.
const CustomPoiSchema = z.looseObject({
  id: text,
  type: text,
  title: text,
  source: z
    .looseObject({
      // GeoJSON 순서: [경도, 위도]
      geolocation: z.looseObject({ coordinates: z.tuple([z.number(), z.number()]) }).nullish(),
      names: z.looseObject({ ko: text, en: text, local: text }).nullish(),
    })
    .nullish(),
});

const MemoImageSchema = z.looseObject({ url: z.string(), width: z.number().nullish(), height: z.number().nullish() });

const FlightLegSchema = z.looseObject({
  airport: z.looseObject({ iata: text, nameKo: text, nameEn: text, cityNameKo: text }).nullish(),
  scheduleDate: text,
  scheduleTime: text,
  terminal: text,
});

const FlightSchema = z.looseObject({
  flightName: text,
  flightDuration: text,
  airline: z.looseObject({ nameKo: text, nameEn: text }).nullish(),
  departure: FlightLegSchema.nullish(),
  arrival: FlightLegSchema.nullish(),
});

const PlanSchema = z.looseObject({
  id: z.string(),
  type: z.string(),
  order: z.number().nullish(),
  time: text,
  memo: text,
  memoImages: z.array(z.unknown()).nullish(),
  poi: z.unknown().optional(),
  flightSchedule: z.unknown().optional(),
  externalLink: ExternalLinkSchema.nullish(),
  customPoi: z.unknown().optional(),
  hotelReservationId: text,
  tnaBookingId: text,
  compositeOrderId: text,
});
type RawPlan = z.infer<typeof PlanSchema>;

const PlanListSchema = z.looseObject({ items: z.array(z.unknown()) });
const PlanGroupSchema = z.looseObject({ plans: z.array(z.unknown()) });
const PlanQueryArgsSchema = z.object({ tripId: z.string(), day: z.coerce.number() });

const TripSchema = z.looseObject({
  title: text,
  localStartDate: text,
  localEndDate: text,
  timezone: text,
  isMigrated: z.boolean().nullish(),
  geotagStyles: z.array(z.unknown()).nullish(),
});

const GeotagStyleSchema = z.looseObject({
  countryCode: text,
  featuredNames: z.array(z.string()).nullish(),
  names: z.looseObject({ ko: text }).nullish(),
});

// ── 상수 ──────────────────────────────────────────────

const PLAN_QUERY_PREFIX = 'getGeneralTripPlansByTripIdAndDay(';
const TRIP_KEY_PREFIX = 'GeneralTrip:';
const ROOT_KEY = 'ROOT_QUERY';
const HOTEL_LINK_TYPE = 'HOTEL';
const HOTEL_KIND = 'hotel';
const MS_PER_DAY = 86_400_000;
const ISO_DATE_LENGTH = 'YYYY-MM-DD'.length;
const SINGLE_DAY = 1;

// ── 구현 ──────────────────────────────────────────────

type Cache = z.infer<typeof CacheSchema>;
type Deref = (value: unknown) => unknown;

const readCache = (pageProps: unknown): Cache => {
  const parsed = PagePropsSchema.safeParse(pageProps);
  if (!parsed.success) {
    throw new NolParseError(
      '응답에 일정 데이터(__APOLLO_CACHE__)가 없습니다. 야놀자 페이지 구조가 바뀌었을 수 있습니다.',
    );
  }
  return parsed.data.__APOLLO_CACHE__;
};

const derefIn =
  (cache: Cache): Deref =>
  (value) => {
    const ref = RefSchema.safeParse(value);
    return ref.success ? cache[ref.data.__ref] : value;
  };

/** 스키마에 맞지 않으면 어느 항목이 달라졌는지 알려 주며 멈춘다. */
const parseOr = <TSchema extends z.ZodType>(schema: TSchema, value: unknown, what: string): z.infer<TSchema> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new NolParseError(`${what}의 모양이 예상과 다릅니다: ${issue?.path.join('.')} ${issue?.message}`);
  }
  return parsed.data;
};

const placeFromPoi = (raw: unknown): NolPlace => {
  const poi = parseOr(PoiSchema, raw, '장소');
  const src = poi.source;
  const [lng, lat] = src?.geolocation?.coordinates ?? [null, null];
  return {
    source: 'poi',
    nolId: poi.id ?? null,
    name: (src?.names?.ko || src?.names?.primary || src?.names?.en || '').trim(),
    nameEn: src?.names?.en || null,
    nameLocal: src?.names?.local || null,
    lat,
    lng,
    kind: poi.type ?? null,
    category: poi.categories?.[0]?.name ?? null,
    area: poi.geoMetadata?.areas?.[0]?.name ?? null,
    description: src?.comment ?? null,
    imageUrl: src?.image?.sizes?.large?.url ?? null,
    link: null,
    businessHours: src?.readableBusinessHours ?? null,
  };
};

const placeFromExternalLink = (link: z.infer<typeof ExternalLinkSchema>): NolPlace => ({
  source: 'externalLink',
  nolId: link.propertyId ?? null,
  name: (link.title ?? '').trim(),
  nameEn: null,
  nameLocal: null,
  lat: link.point?.latitude ?? null,
  lng: link.point?.longitude ?? null,
  kind: link.type === HOTEL_LINK_TYPE ? HOTEL_KIND : link.type?.toLowerCase() || null,
  category: link.category ?? null,
  area: null,
  description: null,
  imageUrl: link.thumbnailUrl ?? null,
  link: link.link ?? null,
  businessHours: null,
});

const placeFromCustomPoi = (raw: unknown): NolPlace => {
  const custom = parseOr(CustomPoiSchema, raw, '직접 입력한 장소');
  const names = custom.source?.names;
  const [lng, lat] = custom.source?.geolocation?.coordinates ?? [null, null];
  return {
    source: 'custom',
    nolId: custom.id ?? null,
    name: (custom.title || names?.ko || names?.en || '').trim(),
    nameEn: names?.en || null,
    nameLocal: names?.local || null,
    lat,
    lng,
    kind: custom.type ?? null,
    category: null,
    area: null,
    description: null,
    imageUrl: null,
    link: null,
    businessHours: null,
  };
};

const memoImage = (raw: unknown): NolMemoImage => {
  const image = parseOr(MemoImageSchema, raw, '메모 사진');
  return { url: image.url, width: image.width ?? null, height: image.height ?? null };
};

const flightLeg = (leg: z.infer<typeof FlightLegSchema> | null | undefined): NolFlightLeg => ({
  iata: leg?.airport?.iata ?? null,
  airport: leg?.airport?.nameKo ?? leg?.airport?.nameEn ?? null,
  city: leg?.airport?.cityNameKo ?? null,
  date: leg?.scheduleDate ?? null,
  time: leg?.scheduleTime ?? null,
  terminal: leg?.terminal ?? null,
});

const flightFrom = (raw: unknown): NolFlight => {
  const flight = parseOr(FlightSchema, raw, '항공편');
  return {
    flightName: flight.flightName ?? null,
    airline: flight.airline?.nameKo ?? flight.airline?.nameEn ?? null,
    from: flightLeg(flight.departure),
    to: flightLeg(flight.arrival),
    duration: flight.flightDuration ?? null,
  };
};

const planBase = (raw: RawPlan, deref: Deref): PlanBase => ({
  id: raw.id,
  type: raw.type,
  order: raw.order ?? null,
  time: raw.time ?? null,
  memo: raw.memo ?? null,
  memoImages: (raw.memoImages ?? []).map((ref) => memoImage(deref(ref))),
  booked: Boolean(raw.hotelReservationId || raw.tnaBookingId || raw.compositeOrderId),
});

const placePlan = (raw: RawPlan, deref: Deref): NolPlan => {
  const poi = deref(raw.poi);
  const fromLink = raw.externalLink ? placeFromExternalLink(raw.externalLink) : null;
  return { ...planBase(raw, deref), kind: 'place', place: fromLink ?? (poi ? placeFromPoi(poi) : null) };
};

const customPlacePlan = (raw: RawPlan, deref: Deref): NolPlan => {
  const custom = deref(raw.customPoi);
  return { ...planBase(raw, deref), kind: 'place', place: custom ? placeFromCustomPoi(custom) : null };
};

const flightPlan = (raw: RawPlan, deref: Deref): NolPlan => {
  const flight = deref(raw.flightSchedule);
  return { ...planBase(raw, deref), kind: 'flight', flight: flight ? flightFrom(flight) : null };
};

const memoPlan = (raw: RawPlan, deref: Deref): NolPlan => ({ ...planBase(raw, deref), kind: 'memo' });

/** 야놀자의 일정 종류별 처리. 여기 없는 종류는 원본을 보존한 채 'unknown' 으로 남긴다. */
const PLAN_BUILDERS: Readonly<Record<string, (raw: RawPlan, deref: Deref) => NolPlan>> = {
  POI: placePlan,
  EXTERNAL_LINK: placePlan,
  CUSTOM_POI: customPlacePlan,
  FLIGHT: flightPlan,
  MEMO: memoPlan,
};

const unknownPlan = (raw: RawPlan, deref: Deref): NolPlan => ({ ...planBase(raw, deref), kind: 'unknown', raw });

const normalizePlan = (value: unknown, deref: Deref): NolPlan => {
  const raw = parseOr(PlanSchema, value, '일정 항목');
  const build = PLAN_BUILDERS[raw.type];
  return build ? build(raw, deref) : unknownPlan(raw, deref);
};

/** ROOT_QUERY 의 열쇠가 "이 여행의 이 일차" 를 가리키는지 */
const isPlanKeyFor = (key: string, tripId: string, day: number): boolean => {
  if (!key.startsWith(PLAN_QUERY_PREFIX)) return false;
  const argsText = key.slice(PLAN_QUERY_PREFIX.length, -')'.length);
  try {
    const args = PlanQueryArgsSchema.safeParse(JSON.parse(argsText));
    return args.success && args.data.tripId === tripId && args.data.day === day;
  } catch {
    // 열쇠 안의 인자가 JSON 이 아니면 우리가 찾는 열쇠가 아니다.
    return false;
  }
};

/**
 * 페이지 데이터 한 장에서 해당 일차의 일정 목록을 꺼낸다.
 * 그 일차가 응답에 들어 있지 않으면 null (일정이 없는 날은 빈 배열).
 */
export function plansOfDay(pageProps: unknown, tripId: string, day: number): readonly NolPlan[] | null {
  const cache = readCache(pageProps);
  const deref = derefIn(cache);
  const root = parseOr(CacheSchema, cache[ROOT_KEY] ?? {}, 'ROOT_QUERY');
  const key = Object.keys(root).find((candidate) => isPlanKeyFor(candidate, tripId, day));
  if (!key) return null;

  return parseOr(PlanListSchema, root[key], '일정 목록').items.flatMap((groupRef) =>
    parseOr(PlanGroupSchema, deref(groupRef), '일차별 일정 묶음').plans.map((planRef) =>
      normalizePlan(deref(planRef), deref),
    ),
  );
}

/** 페이지 데이터에서 여행의 기본 정보(제목, 기간, 지역)를 꺼낸다. */
export function tripHeader(pageProps: unknown, tripId: string): NolTripHeader {
  const cache = readCache(pageProps);
  const deref = derefIn(cache);
  const trip = parseOr(TripSchema, cache[`${TRIP_KEY_PREFIX}${tripId}`] ?? {}, '여행 정보');
  const style = GeotagStyleSchema.safeParse(deref(trip.geotagStyles?.[0]));
  return {
    id: tripId,
    title: trip.title ?? null,
    startDate: trip.localStartDate ?? null,
    endDate: trip.localEndDate ?? null,
    timezone: trip.timezone ?? null,
    countryCode: style.data?.countryCode ?? null,
    region: style.data?.names?.ko ?? null,
    regionNames: style.data?.featuredNames ?? [],
    fromTriple: Boolean(trip.isMigrated),
  };
}

/** 서버가 이 응답을 몇 일차로 만들어 줬는지 (오류 안내용) */
export function servedDay(pageProps: unknown): number | null {
  return PagePropsSchema.safeParse(pageProps).data?.day ?? null;
}

/** 여행 기간의 일수 (시작일과 종료일 포함). 날짜가 이상하면 하루로 본다. */
export function dayCount(startDate: string, endDate: string): number {
  const ms = Date.parse(endDate) - Date.parse(startDate);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / MS_PER_DAY) + SINGLE_DAY : SINGLE_DAY;
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * MS_PER_DAY).toISOString().slice(0, ISO_DATE_LENGTH);
}
