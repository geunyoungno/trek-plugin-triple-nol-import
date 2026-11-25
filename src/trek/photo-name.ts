// 가져온 사진의 파일 이름: "시작일_여행_n일차_장소_메모k". 순번만 붙이면 내려받은 뒤 무슨 사진인지 알 수 없다.
// 같은 곳을 여러 번 가면 여행 이름이 같을 수 있어 시작일을 앞에 붙인다 (날짜순으로 정렬되기도 한다).
// 같은 장소·날의 메모 사진은 1부터 번호를 매기고, 그래도 겹치면 " (2)" 를 붙인다. 확장자는 받은 사진에서 정한다.

export interface PhotoNameInput {
  /** 1부터. 모르면 null (일차를 이름에서 뺀다) */
  readonly day: number | null;
  /** 붙일 장소 이름. 날짜 메모 사진이면 null */
  readonly placeName: string | null;
  /** 메모에 붙은 사진인지 (장소 대표 사진이면 false) */
  readonly memo: boolean;
}

const TRIP_NAME_MAX = 30;
const PLACE_NAME_MAX = 40;
/** YYYY-MM-DD */
const DATE_MAX = 10;
const FIRST = 1;
const FIRST_DUPLICATE = 2;

/**
 * 파일 이름에 못 쓰는 글자(경로 구분자, Windows 금지 문자, 제어 문자)를 _ 로 바꾼다.
 * 예: 'A/B:C' 의 '/' 와 ':' 는 맞고, '한시장' 은 맞는 글자가 없다. 테스트: test/photo-name.test.ts
 * https://regex101.com/?regex=%5B%5C%5C%2F%3A*%3F%22%3C%3E%7C%5Cu0000-%5Cu001f%5D&flags=g&testString=A%2FB%3AC%20%ED%95%9C%EC%8B%9C%EC%9E%A5
 */
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;
/**
 * 연속한 공백(줄바꿈·탭 포함). 예: '줄\n바꿈' 의 '\n' 은 맞고, '한시장' 은 맞는 글자가 없다. 테스트: test/photo-name.test.ts
 * https://regex101.com/?regex=%5Cs%2B&flags=g&testString=%EC%A4%84%0A%EB%B0%94%EA%BF%88%20%ED%95%9C%EC%8B%9C%EC%9E%A5
 */
const SPACES = /\s+/g;

export const safeFileName = (text: string, max: number): string =>
  text.replace(SPACES, ' ').trim().replace(UNSAFE_CHARS, '_').slice(0, max).trim();

/** 같은 열쇠가 몇 번째인지 세며 이름을 만든다. */
interface NameState {
  readonly names: readonly string[];
  readonly memoCounts: ReadonlyMap<string, number>;
  readonly used: ReadonlyMap<string, number>;
}

/** 사진 목록 순서대로 파일 이름(확장자 없이)을 만든다. 메모 번호는 같은 날·같은 장소 안에서 센다. */
export function photoFileNames(
  tripTitle: string,
  startDate: string | null,
  photos: readonly PhotoNameInput[],
): readonly string[] {
  const title = safeFileName(tripTitle, TRIP_NAME_MAX);
  const trip = startDate ? `${safeFileName(startDate, DATE_MAX)}_${title}` : title;
  const initial: NameState = { names: [], memoCounts: new Map(), used: new Map() };
  return photos.reduce<NameState>((state, photo) => {
    const place = photo.placeName === null ? null : safeFileName(photo.placeName, PLACE_NAME_MAX);
    const dayPart = photo.day === null ? null : `${photo.day}일차`;
    const memoKey = `${photo.day ?? ''}|${place ?? ''}`;
    const memoNumber = photo.memo ? (state.memoCounts.get(memoKey) ?? 0) + FIRST : null;
    const base = [trip, dayPart, place, memoNumber === null ? null : `메모${memoNumber}`]
      .filter((part): part is string => Boolean(part))
      .join('_');
    const seen = state.used.get(base) ?? 0;
    const name = seen === 0 ? base : `${base} (${seen + FIRST_DUPLICATE - FIRST})`;
    return {
      names: [...state.names, name],
      memoCounts: memoNumber === null ? state.memoCounts : new Map(state.memoCounts).set(memoKey, memoNumber),
      used: new Map(state.used).set(base, seen + FIRST),
    };
  }, initial).names;
}
