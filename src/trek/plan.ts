import type { NolDay, NolMemoImage, NolPlan, NolTrip } from '../nol/parse';
import { toFlightInput, type TrekFlightInput } from './flight';
import { photoFileNames } from './photo-name';
import { clip, toPlaceDraft, type TrekPlaceDraft } from './place';

// NolTrip(정리된 야놀자 여행) → TREK 에 넣을 계획.
// 야놀자도 TREK 도 부르지 않는 순수 함수다. 실제로 쓰는 쪽(가져오기 경로)은 이 계획을
// 순서대로 실행만 한다. TREK 라우트 하나가 30초 안에 끝나야 해서 실행은 여러 번에 나뉘므로,
// 계획은 "무엇을 어떤 순서로" 만 담고 TREK 의 id 는 담지 않는다 (장소는 key 로 가리킨다).

export interface TrekTripInput {
  readonly title: string;
  readonly description: string;
  /** YYYY-MM-DD. TREK 은 형식을 검사하지 않으니 반드시 이 형식으로 보낸다. */
  readonly start_date: string | null;
  readonly end_date: string | null;
}

/** 하루 안의 항목. 배열 순서가 TREK 화면의 순서다. */
export type TrekDayItem =
  | { readonly kind: 'assign'; readonly placeKey: string; readonly notes: string | null }
  | {
      readonly kind: 'note';
      /** 날짜 메모의 제목 (TREK text, 500자) */
      readonly text: string;
      /** 날짜 메모의 본문 (TREK 의 time 필드가 본문이다) */
      readonly body: string | null;
      /**
       * 같은 날 장소 배치와 같은 정렬 공간을 쓴다. 배치 순서 번호가 0 부터라서
       * 장소 k 개 뒤의 메모는 k - 0.5 근처에 둔다 (server assignments.service.ts, day-notes.mcp.ts).
       */
      readonly sortOrder: number;
    };

export interface TrekDayDraft {
  /** 1 부터 시작. TREK 이 여행 기간으로 만든 날짜의 순서와 같다. */
  readonly day: number;
  readonly date: string | null;
  readonly items: readonly TrekDayItem[];
}

/** 받아서 여행 파일로 저장할 사진. placeKey 가 있으면 그 장소에 붙인다. */
export interface TrekPhotoDraft {
  readonly url: string;
  readonly placeKey: string | null;
  readonly description: string | null;
  /** 여행 파일 이름 (확장자 없이). 확장자는 받은 사진에서 정한다. photo-name.ts */
  readonly fileName: string;
}

/** 이름을 정하기 전의 사진. 나온 날과 메모 사진인지를 함께 둔다. */
interface PhotoCandidate {
  readonly url: string;
  readonly placeKey: string | null;
  readonly description: string | null;
  readonly day: number | null;
  readonly memo: boolean;
}

/** 숙박 구간 후보. 같은 숙소가 일정에 나온 첫날~마지막 날. 실제로 만들지는 가져오기 쪽에서 정한다. */
export interface TrekStayCandidate {
  readonly placeKey: string;
  readonly firstDay: number;
  readonly lastDay: number;
}

export interface SkippedItem {
  readonly day: number;
  readonly type: string;
  readonly label: string;
  readonly reason: string;
}

export interface TrekImportPlan {
  readonly nolTripId: string;
  readonly trip: TrekTripInput;
  readonly places: readonly TrekPlaceDraft[];
  readonly days: readonly TrekDayDraft[];
  readonly flights: readonly TrekFlightInput[];
  readonly photos: readonly TrekPhotoDraft[];
  readonly stays: readonly TrekStayCandidate[];
  readonly skipped: readonly SkippedItem[];
}

const TITLE_MAX = 200;
const NOTE_TEXT_MAX = 500;
const UNTITLED_TRIP = '이름 없는 여행';
/** 장소 k 개 뒤의 메모 자리: k - 0.5. 같은 자리에 메모가 여럿이면 조금씩 뒤로 민다. */
const NOTE_GAP_OFFSET = 0.5;
const NOTE_STEP = 0.01;

// ── 하루 단위 ─────────────────────────────────────────

interface DayResult {
  readonly items: readonly TrekDayItem[];
  readonly places: readonly TrekPlaceDraft[];
  readonly flights: readonly TrekFlightInput[];
  readonly photos: readonly PhotoCandidate[];
  readonly skipped: readonly SkippedItem[];
  /** 지금까지 배치한 장소 수 (메모 자리 계산용) */
  readonly assigned: number;
  /** 마지막 배치 뒤에 이어 붙은 메모 수 */
  readonly notesInGap: number;
}

const EMPTY_DAY: DayResult = { items: [], places: [], flights: [], photos: [], skipped: [], assigned: 0, notesInGap: 0 };

const memoPhotos = (images: readonly NolMemoImage[], day: number, placeKey: string | null, memo: string | null): PhotoCandidate[] =>
  images.map((image) => ({ url: image.url, placeKey, description: memo, day, memo: true }));

const skip = (state: DayResult, day: number, plan: NolPlan, label: string, reason: string): DayResult => ({
  ...state,
  skipped: [...state.skipped, { day, type: plan.type, label, reason }],
});

/** 메모의 첫 줄을 제목으로, 나머지(또는 잘린 원문)를 본문으로. */
const noteOf = (memo: string, imageCount: number, sortOrder: number): TrekDayItem => {
  const [firstLine = ''] = memo.split('\n');
  const text = clip(firstLine.trim() || memo.trim(), NOTE_TEXT_MAX);
  const photoLine = imageCount ? `사진 ${imageCount}장은 여행 파일에 있습니다.` : null;
  const rest = memo.trim() === text ? null : memo.trim();
  const body = [rest, photoLine].filter((line): line is string => Boolean(line)).join('\n\n');
  return { kind: 'note', text, body: body || null, sortOrder };
};

type PlanOf<TKind extends NolPlan['kind']> = Extract<NolPlan, { kind: TKind }>;
type PlanHandlers = { readonly [TKind in NolPlan['kind']]: (state: DayResult, day: number, plan: PlanOf<TKind>) => DayResult };

/** 일정 종류별로 하루 결과에 더하는 방법 */
const PLAN_HANDLERS: PlanHandlers = {
  place: (state, day, plan) => {
    const draft = plan.place ? toPlaceDraft(plan.place) : null;
    if (!draft) {
      return skip(state, day, plan, plan.place?.name ?? '(이름 없음)', plan.place ? '좌표 없음' : '장소 정보 없음');
    }
    return {
      ...state,
      items: [...state.items, { kind: 'assign', placeKey: draft.key, notes: plan.memo }],
      places: [...state.places, draft],
      photos: [...state.photos, ...memoPhotos(plan.memoImages, day, draft.key, plan.memo)],
      assigned: state.assigned + 1,
      notesInGap: 0,
    };
  },
  memo: (state, day, plan) => {
    if (!plan.memo && !plan.memoImages.length) return skip(state, day, plan, '(빈 메모)', '내용 없음');
    const sortOrder = state.assigned - NOTE_GAP_OFFSET + state.notesInGap * NOTE_STEP;
    return {
      ...state,
      items: [...state.items, noteOf(plan.memo ?? '사진 메모', plan.memoImages.length, sortOrder)],
      photos: [...state.photos, ...memoPhotos(plan.memoImages, day, null, plan.memo)],
      notesInGap: state.notesInGap + 1,
    };
  },
  flight: (state, day, plan) =>
    plan.flight
      ? { ...state, flights: [...state.flights, toFlightInput(plan.flight, plan.memo)] }
      : skip(state, day, plan, '(항공편)', '항공편 정보 없음'),
  unknown: (state, day, plan) => skip(state, day, plan, plan.type, '처음 보는 일정 종류'),
};

const addPlan =
  (day: number) =>
  (state: DayResult, plan: NolPlan): DayResult => {
    // plan.kind 로 고른 처리기는 그 종류의 plan 만 받는다. TypeScript 가 이 짝을 추론하지 못해 넓혀서 부른다.
    const handler = PLAN_HANDLERS[plan.kind] as (state: DayResult, day: number, plan: NolPlan) => DayResult;
    return handler(state, day, plan);
  };

// ── 여행 단위 ─────────────────────────────────────────

/** 처음 나온 것만 남긴다. */
const uniqueBy = <T>(items: readonly T[], keyOf: (item: T) => string): T[] =>
  items.filter((item, index) => items.findIndex((other) => keyOf(other) === keyOf(item)) === index);

const tripInputOf = (trip: NolTrip): TrekTripInput => {
  const region = [trip.region, ...trip.regionNames.filter((name) => name !== trip.region)].filter(Boolean).join(', ');
  const description = [
    trip.fromTriple ? '트리플에서 NOL(야놀자)로 옮겨진 여행을 가져왔습니다.' : 'NOL(야놀자) 여행을 가져왔습니다.',
    region ? `지역: ${region}` : null,
  ].filter((line): line is string => Boolean(line));
  return {
    title: clip(trip.title?.trim() || UNTITLED_TRIP, TITLE_MAX),
    description: description.join('\n'),
    start_date: trip.startDate ?? trip.days[0]?.date ?? null,
    end_date: trip.endDate ?? trip.days[trip.days.length - 1]?.date ?? null,
  };
};

/** 숙소가 한 날에만 나오면 체크인만 적어 둔 것으로 보고 1박으로 친다 (사용자 결정 2026-11-23). */
const ONE_NIGHT = 1;

/**
 * 숙소(Hotel 분류)가 배치된 첫날~마지막 날. 한 날에만 나오면 그날~다음 날,
 * 그날이 여행 마지막 날이면 그날 하루. 날짜는 TREK 화면에서 고칠 수 있다.
 */
const staysOf = (days: readonly TrekDayDraft[], places: readonly TrekPlaceDraft[]): TrekStayCandidate[] => {
  const lastTripDay = Math.max(...days.map((day) => day.day));
  return places
    .filter((place) => place.category === 'Hotel')
    .map((place) => {
      const dayNumbers = days
        .filter((day) => day.items.some((item) => item.kind === 'assign' && item.placeKey === place.key))
        .map((day) => day.day);
      const firstDay = Math.min(...dayNumbers);
      const lastDay = Math.max(...dayNumbers);
      return {
        placeKey: place.key,
        firstDay,
        lastDay: firstDay === lastDay ? Math.min(firstDay + ONE_NIGHT, lastTripDay) : lastDay,
      };
    });
};

/** 가져오기 설정 (플러그인 설정 → 사용자별) */
export interface PlanOptions {
  /** 영어·현지 이름을 장소 설명에 넣는다 (기본 true) */
  readonly namesInDescription?: boolean;
}

/** 설명에 이름을 넣지 않기로 했으면 한 줄 소개만 남긴 설명으로 바꾼다. */
const withDescriptionOption = (place: TrekPlaceDraft, options: PlanOptions): TrekPlaceDraft =>
  options.namesInDescription === false ? { ...place, input: { ...place.input, description: place.introDescription } } : place;

/** 사진마다 "시작일_여행_n일차_장소_메모k" 파일 이름을 붙인다 (photo-name.ts). */
const namedPhotos = (
  trip: TrekTripInput,
  photos: readonly PhotoCandidate[],
  places: readonly TrekPlaceDraft[],
): TrekPhotoDraft[] => {
  const placeNames = new Map(places.map((place) => [place.key, place.input.name]));
  const names = photoFileNames(
    trip.title,
    trip.start_date,
    photos.map((photo) => ({
      day: photo.day,
      placeName: photo.placeKey === null ? null : (placeNames.get(photo.placeKey) ?? null),
      memo: photo.memo,
    })),
  );
  return photos.map((photo, index) => ({
    url: photo.url,
    placeKey: photo.placeKey,
    description: photo.description,
    fileName: names[index] ?? '',
  }));
};

/** 정리된 야놀자 여행 하나를 TREK 가져오기 계획으로 바꾼다. */
export function buildImportPlan(source: NolTrip, options: PlanOptions = {}): TrekImportPlan {
  const perDay = source.days.map((day: NolDay) => ({ day, result: day.plans.reduce(addPlan(day.day), EMPTY_DAY) }));
  const days = perDay.map(({ day, result }) => ({ day: day.day, date: day.date, items: result.items }));
  const places = uniqueBy(
    perDay.flatMap(({ result }) => result.places),
    (place) => place.key,
  ).map((place) => withDescriptionOption(place, options));
  const firstDayOf = (placeKey: string): number | null =>
    days.find((day) => day.items.some((item) => item.kind === 'assign' && item.placeKey === placeKey))?.day ?? null;
  const placePhotos = places
    .filter((place): place is TrekPlaceDraft & { photoUrl: string } => Boolean(place.photoUrl))
    .map((place): PhotoCandidate => ({ url: place.photoUrl, placeKey: place.key, description: null, day: firstDayOf(place.key), memo: false }));
  const trip = tripInputOf(source);
  return {
    nolTripId: source.id,
    trip,
    places,
    days,
    flights: perDay.flatMap(({ result }) => result.flights),
    photos: namedPhotos(
      trip,
      uniqueBy([...placePhotos, ...perDay.flatMap(({ result }) => result.photos)], (photo) => `${photo.placeKey ?? ''}|${photo.url}`),
      places,
    ),
    stays: staysOf(days, places),
    skipped: perDay.flatMap(({ result }) => result.skipped),
  };
}
