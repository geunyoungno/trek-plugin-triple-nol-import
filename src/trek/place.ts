import type { NolPlace } from '../nol/parse';
import { toTrekOpeningHours } from './hours';

// 야놀자 장소 → TREK 장소 입력 (ctx.places.create).
// TREK 은 정해진 필드만 저장하고 나머지는 조용히 버린다 (server places.service.ts).
// 그래서 TREK 에 없는 정보(영어·현지어 이름, 동네, 야놀자 분류)는 설명에 글로 남긴다.

/** TREK 이 새로 설치될 때 넣는 기본 분류 이름 (server CategorySeeder). id 는 설치마다 달라 이름으로 찾는다. */
export type TrekCategoryName =
  | 'Hotel'
  | 'Restaurant'
  | 'Attraction'
  | 'Shopping'
  | 'Activity'
  | 'Bar/Cafe'
  | 'Other';

export interface TrekPlaceInput {
  readonly name: string;
  readonly description: string | null;
  readonly lat: number;
  readonly lng: number;
  readonly website: string | null;
  /** TREK 형식의 JSON 문자열 (hours.ts) */
  readonly opening_hours: string | null;
}

export interface TrekPlaceDraft {
  /** 같은 장소를 하나로 묶는 열쇠. 배치·사진이 이 열쇠로 장소를 가리킨다. */
  readonly key: string;
  readonly input: TrekPlaceInput;
  readonly category: TrekCategoryName;
  /** 받아서 여행 파일로 붙일 사진 주소. 장소 대표 사진(image_url)에는 넣지 않는다 (야놀자 서버에 기대지 않으려고). */
  readonly photoUrl: string | null;
}

/** TREK 의 장소 필드 길이 상한 (server places.rpc.ts) */
const NAME_MAX = 200;
const DESCRIPTION_MAX = 2000;
const ELLIPSIS = '…';

/** 상한을 넘으면 끝을 잘라 말줄임표를 붙인다. */
export const clip = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, max - ELLIPSIS.length)}${ELLIPSIS}` : text;

/** 야놀자의 한글 분류 → TREK 기본 분류. 표에 없으면 장소 종류(kind)로 고른다. */
const CATEGORY_BY_NOL_CATEGORY: Readonly<Record<string, TrekCategoryName>> = {
  쇼핑: 'Shopping',
  '테마/체험': 'Activity',
  '카페/디저트': 'Bar/Cafe',
  '술집/바': 'Bar/Cafe',
  음식점: 'Restaurant',
  관광명소: 'Attraction',
  숙소: 'Hotel',
};

const CATEGORY_BY_KIND: Readonly<Record<string, TrekCategoryName>> = {
  hotel: 'Hotel',
  restaurant: 'Restaurant',
  attraction: 'Attraction',
};

export const categoryOf = (place: NolPlace): TrekCategoryName =>
  (place.category ? CATEGORY_BY_NOL_CATEGORY[place.category] : undefined) ??
  (place.kind ? CATEGORY_BY_KIND[place.kind] : undefined) ??
  'Other';

/** nolId 가 없으면 이름과 좌표로 같은 장소를 알아본다. */
export const placeKeyOf = (place: NolPlace): string =>
  place.nolId ? `${place.source}:${place.nolId}` : `${place.source}:${place.name}@${place.lat},${place.lng}`;

const SOURCE_LABEL: Readonly<Record<NolPlace['source'], string>> = {
  poi: '트리플/NOL 장소',
  externalLink: 'NOL 숙소 링크',
  custom: '직접 입력한 장소',
};

const descriptionOf = (place: NolPlace): string | null => {
  const lines = [
    place.description,
    place.nameEn && place.nameEn !== place.name ? `영어 이름: ${place.nameEn}` : null,
    place.nameLocal && place.nameLocal !== place.name && place.nameLocal !== place.nameEn
      ? `현지 이름: ${place.nameLocal}`
      : null,
    place.area ? `지역: ${place.area}` : null,
    place.category ? `분류: ${place.category}` : null,
    `출처: ${SOURCE_LABEL[place.source]}`,
  ].filter((line): line is string => Boolean(line));
  return clip(lines.join('\n'), DESCRIPTION_MAX);
};

/** 좌표가 없는 장소는 TREK 지도에 놓을 수 없어 null (건너뛴 목록으로 간다). */
export function toPlaceDraft(place: NolPlace): TrekPlaceDraft | null {
  if (place.lat === null || place.lng === null || !place.name) return null;
  return {
    key: placeKeyOf(place),
    input: {
      name: clip(place.name, NAME_MAX),
      description: descriptionOf(place),
      lat: place.lat,
      lng: place.lng,
      website: place.link,
      opening_hours: toTrekOpeningHours(place.businessHours),
    },
    category: categoryOf(place),
    photoUrl: place.imageUrl,
  };
}
