import type { NolPlace } from '../nol/parse';
import { toTrekOpeningHours } from './hours';

// 야놀자 장소 → TREK 장소 입력 (ctx.places.create).
// TREK 은 정해진 필드만 저장하고 나머지는 조용히 버리며, 사용자 정의 필드가 없다 (server places.service.ts).
// 그래서 걸러 보기 좋은 값(출처·지역·야놀자 분류)은 "라벨:값" 태그로, 장소마다 다른 값(영어·현지어 이름)은
// 설명에 남긴다. 태그는 사용자 전체가 공유하는 목록이라 값이 장소마다 다른 것은 태그로 만들지 않는다.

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

/** 장소 상세에 "라벨: 값" 으로 보일 줄 (TREK 장소 패널, placeDetailProvider) */
export interface PlaceDetail {
  readonly label: string;
  readonly value: string;
}

export interface TrekPlaceDraft {
  /** 같은 장소를 하나로 묶는 열쇠. 배치·사진이 이 열쇠로 장소를 가리킨다. */
  readonly key: string;
  readonly input: TrekPlaceInput;
  readonly category: TrekCategoryName;
  /** "라벨:값" 태그 이름. TREK 태그 id 로 바꾸는 것은 가져오기 쪽이 한다. */
  readonly tags: readonly string[];
  /** 출처·지역·분류. TREK 여행 화면은 장소 태그를 보여 주지 않아서(5.1.4) 장소 패널에 줄로도 띄운다. */
  readonly details: readonly PlaceDetail[];
  /** 영어·현지 이름 줄. 패널에 보일지는 볼 때 설정으로 정하므로 늘 만들어 둔다 (태그로는 만들지 않는다). */
  readonly nameDetails: readonly PlaceDetail[];
  /** 이름을 뺀 설명 (한 줄 소개만). 설정으로 이름을 설명에 넣지 않을 때 input.description 대신 쓴다. */
  readonly introDescription: string | null;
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

/** 출처. 직접 입력한 장소는 야놀자 장소 사전에 없는 것이라 따로 표시한다. */
const SOURCE_LABEL: Readonly<Record<NolPlace['source'], string>> = {
  poi: '트리플/NOL',
  externalLink: '트리플/NOL',
  custom: '트리플/NOL(직접 입력)',
};

const detailsOf = (place: NolPlace): readonly PlaceDetail[] =>
  [
    { label: '출처', value: SOURCE_LABEL[place.source] },
    place.area ? { label: '지역', value: place.area } : null,
    place.category ? { label: '분류', value: place.category } : null,
  ].filter((detail): detail is PlaceDetail => detail !== null);

/** 태그는 상세 줄과 같은 값을 "라벨:값" 으로 쓴다 */
const tagOf = (detail: PlaceDetail): string => `${detail.label}:${detail.value}`;

/** 장소 이름과 다른 영어·현지 이름만 줄로 만든다 (같은 이름을 되풀이하지 않는다) */
const nameDetailsOf = (place: NolPlace): readonly PlaceDetail[] =>
  [
    place.nameEn && place.nameEn !== place.name ? { label: '영어 이름', value: place.nameEn } : null,
    place.nameLocal && place.nameLocal !== place.name && place.nameLocal !== place.nameEn
      ? { label: '현지 이름', value: place.nameLocal }
      : null,
  ].filter((detail): detail is PlaceDetail => detail !== null);

const descriptionOf = (place: NolPlace, withNames: boolean): string | null => {
  const lines = [
    place.description,
    ...(withNames ? nameDetailsOf(place).map((detail) => `${detail.label}: ${detail.value}`) : []),
  ].filter((line): line is string => Boolean(line));
  return lines.length ? clip(lines.join('\n'), DESCRIPTION_MAX) : null;
};

/** 좌표가 없는 장소는 TREK 지도에 놓을 수 없어 null (건너뛴 목록으로 간다). */
export function toPlaceDraft(place: NolPlace): TrekPlaceDraft | null {
  if (place.lat === null || place.lng === null || !place.name) return null;
  return {
    key: placeKeyOf(place),
    input: {
      name: clip(place.name, NAME_MAX),
      description: descriptionOf(place, true),
      lat: place.lat,
      lng: place.lng,
      website: place.link,
      opening_hours: toTrekOpeningHours(place.businessHours),
    },
    category: categoryOf(place),
    tags: detailsOf(place).map(tagOf),
    details: detailsOf(place),
    nameDetails: nameDetailsOf(place),
    introDescription: descriptionOf(place, false),
    photoUrl: place.imageUrl,
  };
}
