import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { plansOfDay, tripHeader, type NolPlan, type NolTrip } from '../src/nol/parse';
import { toFlightInput } from '../src/trek/flight';
import { toTrekOpeningHours } from '../src/trek/hours';
import { buildImportPlan, type TrekDayItem } from '../src/trek/plan';

// 가짜 샘플(test/fixtures/fake)의 1일차로 만든 여행을 변환해 본다.
const FIRST_DAY = 1;

const tripFrom = (file: string): NolTrip => {
  const pageProps = (JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'fake', file), 'utf8')) as {
    pageProps: { tripId: string };
  }).pageProps;
  const { tripId } = pageProps;
  return {
    ...tripHeader(pageProps, tripId),
    days: [{ day: FIRST_DAY, date: null, plans: plansOfDay(pageProps, tripId, FIRST_DAY) ?? [] }],
  };
};

const shapeOf = (items: readonly TrekDayItem[]): string =>
  items.map((item) => (item.kind === 'assign' ? 'A' : `N${item.sortOrder}`)).join(' ');

const DANANG_PLACES = 8;
const TAIPEI_PLACES = 8;
const MIYAKOJIMA_PLACES = 11;
const FUKUOKA_PLACES = 3;
const JEONJU_PLACES = 2;
const HOTEL_ASSIGNED_TWICE = 2;
/** 첫 장소 앞에 놓인 메모의 자리 (장소 0개 - 0.5) */
const BEFORE_FIRST_PLACE = -0.5;
const DAY_TWO = 2;
const DAY_THREE = 3;

describe('buildImportPlan', () => {
  test.each([
    { file: 'danang-day1.json', places: DANANG_PLACES, shape: 'A A A A A A A A A', flights: ['OZ1001 ICN → DAD'] },
    { file: 'taipei-day1.json', places: TAIPEI_PLACES, shape: 'A A A A A A A A A A', flights: ['KE1001 ICN → TPE'] },
    { file: 'jeonju-day1.json', places: JEONJU_PLACES, shape: 'A A A', flights: [] },
    { file: 'miyakojima-day1.json', places: MIYAKOJIMA_PLACES, shape: 'N-0.5 A A A A A A A A A A A', flights: ['LJ1001 ICN → SHI'] },
    { file: 'fukuoka-day1.json', places: FUKUOKA_PLACES, shape: 'N-0.5 N-0.49 A A A', flights: ['7C1001 ICN → OIT'] },
  ])('$file: 장소 $places 곳, 하루 순서 "$shape"', ({ file, places, shape, flights }) => {
    const plan = buildImportPlan(tripFrom(file));
    expect(plan.places).toHaveLength(places);
    expect(shapeOf(plan.days[0]?.items ?? [])).toBe(shape);
    expect(plan.flights.map((flight) => flight.title)).toEqual(flights);
    expect(plan.skipped).toEqual([]);
  });

  test('여행 제목·기간과 함께 어디서 가져왔는지 설명에 남긴다', () => {
    expect(buildImportPlan(tripFrom('danang-day1.json')).trip).toEqual({
      title: '다낭 여행',
      description: '트리플에서 NOL(야놀자)로 옮겨진 여행을 가져왔습니다.\n지역: 다낭, 호이안, 후에',
      start_date: '2030-10-19',
      end_date: '2030-10-22',
    });
  });

  test('같은 숙소가 하루에 두 번 나오면 장소는 하나, 배치는 두 번이다', () => {
    const plan = buildImportPlan(tripFrom('danang-day1.json'));
    const hotels = plan.places.filter((place) => place.category === 'Hotel');
    expect(hotels.map((place) => place.input.name)).toEqual(['샘플 호텔 1']);
    const assigned = plan.days[0]?.items.filter((item) => item.kind === 'assign' && item.placeKey === hotels[0]?.key);
    expect(assigned).toHaveLength(HOTEL_ASSIGNED_TWICE);
    expect(plan.stays).toEqual([{ placeKey: hotels[0]?.key, firstDay: FIRST_DAY, lastDay: FIRST_DAY }]);
  });

  test.each([
    { name: '여러 날에 나오면 첫날~마지막 날', days: [[0], [], [0]], stays: [[FIRST_DAY, DAY_THREE]] },
    { name: '한 날에만 나오면 그날~다음 날 (1박)', days: [[0], [], []], stays: [[FIRST_DAY, DAY_TWO]] },
    { name: '마지막 날에만 나오면 그날 하루', days: [[], [], [1]], stays: [[DAY_THREE, DAY_THREE]] },
  ])('숙박 구간: $name', ({ days, stays }) => {
    const hotels = tripFrom('jeonju-day1.json').days[0]?.plans ?? [];
    const trip = {
      ...tripFrom('jeonju-day1.json'),
      days: days.map((indexes, index) => ({
        day: index + 1,
        date: null,
        plans: indexes.map((at) => hotels[at]).filter((plan): plan is NolPlan => plan !== undefined),
      })),
    };
    expect(buildImportPlan(trip).stays.map((stay) => [stay.firstDay, stay.lastDay])).toEqual(stays);
  });

  test.each([
    { name: '한시장', category: 'Shopping' },
    { name: '투란 스파 앤 네일', category: 'Activity' },
    { name: '마담 란', category: 'Restaurant' },
    { name: '다낭 대성당', category: 'Attraction' },
    { name: '샘플 호텔 1', category: 'Hotel' },
  ])('$name 은 TREK 분류 $category', ({ name, category }) => {
    const plan = buildImportPlan(tripFrom('danang-day1.json'));
    expect(plan.places.find((place) => place.input.name === name)?.category).toBe(category);
  });

  test('지역·분류·출처는 설명에서 빼고 "라벨:값" 태그로, 소개와 다른 언어 이름은 설명에 남긴다', () => {
    const plan = buildImportPlan(tripFrom('danang-day1.json'));
    expect(plan.places.find((place) => place.input.name === '한시장')).toMatchObject({
      // 상세 줄 라벨이 설명에 하나라도 있으면 맞는다. 예: '지역: 다낭' 은 맞고 '영어 이름: Han' 은 아니다.
      // https://regex101.com/?regex=%EC%A7%80%EC%97%AD%3A%7C%EB%B6%84%EB%A5%98%3A%7C%EC%B6%9C%EC%B2%98%3A&testString=%EC%A7%80%EC%97%AD%3A%20%EB%8B%A4%EB%82%AD
      input: { description: expect.not.stringMatching(/지역:|분류:|출처:/) },
      tags: ['출처:트리플/NOL', '지역:다낭 시내', '분류:쇼핑'],
    });
    expect(plan.places.find((place) => place.input.name === '한시장')?.input.description).toContain('영어 이름: Han Market');
  });

  test('출처·지역·분류는 장소 상세에 보일 줄로도 남긴다 (태그와 같은 값)', () => {
    const plan = buildImportPlan(tripFrom('danang-day1.json'));
    expect(plan.places.find((place) => place.input.name === '한시장')?.details).toEqual([
      { label: '출처', value: '트리플/NOL' },
      { label: '지역', value: '다낭 시내' },
      { label: '분류', value: '쇼핑' },
    ]);
  });

  test.each([
    { namesInDescription: true, contains: true },
    { namesInDescription: false, contains: false },
  ])('namesInDescription=$namesInDescription 이면 영어·현지 이름이 설명에 들어가는지: $contains', ({ namesInDescription, contains }) => {
    const plan = buildImportPlan(tripFrom('danang-day1.json'), { namesInDescription });
    const market = plan.places.find((place) => place.input.name === '한시장');
    expect(market?.input.description?.includes('영어 이름: Han Market')).toBe(contains);
    // 패널에 쓸 이름 줄은 설정과 상관없이 늘 만든다 (패널 표시는 볼 때 정한다).
    expect(market?.nameDetails).toEqual([
      { label: '영어 이름', value: 'Han Market' },
      { label: '현지 이름', value: 'Chợ Hàn' },
    ]);
  });

  test.each([
    { file: 'danang-day1.json', prefix: '다낭 여행_1일차_', memo: false },
    { file: 'fukuoka-day1.json', prefix: '후쿠오카 여행_1일차_메모1', memo: true },
  ])('$file 사진 파일 이름은 "시작일_$prefix…"', ({ file, prefix, memo }) => {
    const plan = buildImportPlan(tripFrom(file));
    expect(plan.photos.length).toBeGreaterThan(0);
    plan.photos.forEach((photo) => {
      expect(photo.fileName.startsWith(`${plan.trip.start_date}_${prefix}`)).toBe(true);
      expect(photo.fileName.includes('메모')).toBe(memo);
    });
    // 장소 사진은 장소 이름이 들어간다
    const placeNames = new Map(plan.places.map((place) => [place.key, place.input.name]));
    plan.photos
      .filter((photo) => photo.placeKey !== null)
      .forEach((photo) => expect(photo.fileName).toContain(placeNames.get(photo.placeKey ?? '') ?? '?'));
  });

  test('장소 대표 사진 주소는 넣지 않고, 받아서 붙일 사진으로만 남긴다', () => {
    const plan = buildImportPlan(tripFrom('danang-day1.json'));
    expect(plan.places.every((place) => !('image_url' in place.input))).toBe(true);
    expect(plan.photos.every((photo) => photo.placeKey !== null)).toBe(true);
  });

  test('메모만 있는 항목은 날짜 메모가 되고, 붙은 사진은 장소 없는 여행 파일로 간다', () => {
    const plan = buildImportPlan(tripFrom('fukuoka-day1.json'));
    expect(plan.days[0]?.items[0]).toEqual({
      kind: 'note',
      text: '메모 예시 1',
      body: '사진 1장은 여행 파일에 있습니다.',
      sortOrder: BEFORE_FIRST_PLACE,
    });
    expect(plan.photos.filter((photo) => photo.placeKey === null)).toEqual([
      { url: 'https://example.com/memo-1.jpg', placeKey: null, description: '메모 예시 1', fileName: `${plan.trip.start_date}_후쿠오카 여행_1일차_메모1` },
    ]);
  });

  test('직접 입력한 장소도 장소로 들어간다', () => {
    const plan = buildImportPlan(tripFrom('miyakojima-day1.json'));
    const custom = plan.places.find((place) => place.input.name === '샘플 장소 1');
    expect(custom?.key.startsWith('custom:')).toBe(true);
    expect(custom).toMatchObject({
      category: 'Attraction',
      input: { description: '영어 이름: Sample Place 1' },
      tags: ['출처:트리플/NOL(직접 입력)'],
    });
  });

  test('처음 보는 종류와 좌표 없는 장소는 건너뛰고 목록에 남긴다', () => {
    const base = { order: null, time: null, memo: null, memoImages: [], booked: false } as const;
    const plans: readonly NolPlan[] = [
      { ...base, id: 'a', type: 'BRAND_NEW', kind: 'unknown', raw: {} },
      { ...base, id: 'b', type: 'POI', kind: 'place', place: null },
    ];
    const plan = buildImportPlan({ ...tripFrom('jeonju-day1.json'), days: [{ day: FIRST_DAY, date: null, plans }] });
    expect(plan.skipped).toEqual([
      { day: FIRST_DAY, type: 'BRAND_NEW', label: 'BRAND_NEW', reason: '처음 보는 일정 종류' },
      { day: FIRST_DAY, type: 'POI', label: '(이름 없음)', reason: '장소 정보 없음' },
    ]);
    expect(plan.places).toEqual([]);
  });
});

describe('toFlightInput', () => {
  const leg = { airport: null, city: null, date: '2030-01-01', time: '10:00', terminal: null } as const;

  test.each([
    { from: 'ICN', to: 'DAD', endpoints: ['ICN', 'DAD'] },
    { from: 'ICN', to: 'XXX', endpoints: ['ICN'] },
    { from: null, to: null, endpoints: [] },
  ])('공항표에 있는 공항만 지점이 된다: $from → $to', ({ from, to, endpoints }) => {
    const input = toFlightInput(
      { flightName: 'OZ1', airline: null, from: { ...leg, iata: from }, to: { ...leg, iata: to }, duration: null },
      null,
    );
    expect(input.endpoints.map((endpoint) => endpoint.code)).toEqual(endpoints);
    // 지점이 빠진 공항도 TREK 이 나중에 채울 수 있게 metadata 에는 남긴다.
    expect(input.metadata).toEqual({
      flight_number: 'OZ1',
      ...(from ? { departure_airport: from } : {}),
      ...(to ? { arrival_airport: to } : {}),
    });
  });
});

describe('toTrekOpeningHours', () => {
  const MONDAY = 1;
  const SUNDAY = 7;

  test.each([
    { name: '없으면 null', hours: null, expected: null },
    {
      name: '24:00 과 26:00 은 23:59 로',
      hours: [
        { dayOfWeek: MONDAY, from: '00:00', to: '24:00' },
        { dayOfWeek: SUNDAY, from: '18:00', to: '26:00' },
      ],
      expected: [
        { closed: false, open: '00:00', close: '23:59' },
        ...Array.from({ length: SUNDAY - MONDAY - 1 }, () => ({ closed: true })),
        { closed: false, open: '18:00', close: '23:59' },
      ],
    },
    {
      name: '하루 여러 시간대는 가장 이른 시작~가장 늦은 끝',
      hours: [
        { dayOfWeek: MONDAY, from: '17:00', to: '22:00' },
        { dayOfWeek: MONDAY, from: '11:00', to: '15:00' },
      ],
      expected: [
        { closed: false, open: '11:00', close: '22:00' },
        ...Array.from({ length: SUNDAY - MONDAY }, () => ({ closed: true })),
      ],
    },
  ])('$name', ({ hours, expected }) => {
    const result = toTrekOpeningHours(hours);
    expect(result === null ? null : JSON.parse(result)).toEqual(expected);
  });
});
