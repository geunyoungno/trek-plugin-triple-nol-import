import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { addDays, dayCount, NolParseError, plansOfDay, servedDay, tripHeader } from '../src/nol/parse';

// 실제 응답 구조에 날짜·숙소·메모를 가짜로 바꿔 넣은 샘플이다 (test/fixtures/README.md).
const fixture = (name: string): unknown =>
  (JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'fake', name), 'utf8')) as { pageProps: unknown }).pageProps;

const DANANG = { file: 'danang-day1.json', id: '11111111-1111-7111-8111-111111111111' } as const;
const TAIPEI = { file: 'taipei-day1.json', id: '22222222-2222-7222-8222-222222222222' } as const;
const JEONJU = { file: 'jeonju-day1.json', id: '33333333-3333-7333-8333-333333333333' } as const;
const MIYAKOJIMA = { file: 'miyakojima-day1.json', id: '44444444-4444-7444-8444-444444444444' } as const;
const FUKUOKA = { file: 'fukuoka-day1.json', id: '55555555-5555-7555-8555-555555555555' } as const;

const FIRST_DAY = 1;
const SECOND_DAY = 2;
const DANANG_PLACE_COUNT = 9;
const TAIPEI_PLACE_COUNT = 10;
const HAN_MARKET_LAT = 16.0682581;
const HAN_MARKET_LNG = 108.224269;
const SAMPLE_HOTEL_LAT = 16.06;
const SAMPLE_HOTEL_LNG = 108.22;
const MIYAKOJIMA_PLACE_COUNT = 11;
const SAMPLE_PLACE_LAT = 24.82;
const SAMPLE_PLACE_LNG = 125.18;
const MEMO_IMAGE_WIDTH = 689;
const MEMO_IMAGE_HEIGHT = 1440;
const FOUR_DAYS = 4;
const TWO_DAYS = 2;
const ONE_DAY = 1;

describe('tripHeader', () => {
  test.each([
    { ...DANANG, title: '다낭 여행', start: '2030-10-19', end: '2030-10-22', country: 'VN', fromTriple: true },
    { ...TAIPEI, title: '타이베이 여행', start: '2031-01-17', end: '2031-01-20', country: 'TW', fromTriple: true },
    {
      ...JEONJU,
      title: '[전주·군산] 여행 일정 짜기',
      start: '2032-05-22',
      end: '2032-05-24',
      country: 'KR',
      fromTriple: false,
    },
  ])('$file 의 여행 기본 정보', ({ file, id, title, start, end, country, fromTriple }) => {
    expect(tripHeader(fixture(file), id)).toMatchObject({
      id,
      title,
      startDate: start,
      endDate: end,
      countryCode: country,
      fromTriple,
    });
  });
});

describe('plansOfDay', () => {
  test.each([
    { ...DANANG, kinds: ['flight', ...Array<string>(DANANG_PLACE_COUNT).fill('place')] },
    { ...TAIPEI, kinds: ['flight', ...Array<string>(TAIPEI_PLACE_COUNT).fill('place')] },
    { ...JEONJU, kinds: ['place', 'place', 'place'] },
    { ...MIYAKOJIMA, kinds: ['flight', 'memo', ...Array<string>(MIYAKOJIMA_PLACE_COUNT).fill('place')] },
    { ...FUKUOKA, kinds: ['memo', 'memo', 'flight', 'place', 'place', 'place'] },
  ])('$file 1일차의 일정 종류와 순서', ({ file, id, kinds }) => {
    expect(plansOfDay(fixture(file), id, FIRST_DAY)?.map((plan) => plan.kind)).toEqual(kinds);
  });

  test('항공편은 편명, 공항, 현지 시각을 담는다', () => {
    const [first] = plansOfDay(fixture(DANANG.file), DANANG.id, FIRST_DAY) ?? [];
    expect(first).toMatchObject({
      kind: 'flight',
      flight: {
        flightName: 'OZ1001',
        airline: '아시아나항공',
        from: { iata: 'ICN', date: '2030-10-19', time: '11:30' },
        to: { iata: 'DAD', date: '2030-10-19', time: '14:15' },
        duration: 'PT4H45M',
      },
    });
  });

  test('장소는 이름, 좌표(위도·경도 순서), 분류, 메모를 담는다', () => {
    const plans = plansOfDay(fixture(DANANG.file), DANANG.id, FIRST_DAY) ?? [];
    expect(plans.find((plan) => plan.kind === 'place' && plan.place?.name === '한시장')).toMatchObject({
      memo: '메모 예시 1',
      place: {
        source: 'poi',
        nameEn: 'Han Market',
        nameLocal: 'Chợ Hàn',
        lat: HAN_MARKET_LAT,
        lng: HAN_MARKET_LNG,
        category: '쇼핑',
        area: '다낭 시내',
      },
    });
  });

  test('숙소 링크는 장소로 풀리고 메모가 따라온다', () => {
    const plans = plansOfDay(fixture(DANANG.file), DANANG.id, FIRST_DAY) ?? [];
    expect(plans.find((plan) => plan.memo === '체크인 14:00')).toMatchObject({
      kind: 'place',
      booked: false,
      place: { source: 'externalLink', name: '샘플 호텔 1', kind: 'hotel', lat: SAMPLE_HOTEL_LAT, lng: SAMPLE_HOTEL_LNG },
    });
  });

  test('직접 입력한 장소(CUSTOM_POI)는 이름표를 따라가 장소로 풀린다', () => {
    const plans = plansOfDay(fixture(MIYAKOJIMA.file), MIYAKOJIMA.id, FIRST_DAY) ?? [];
    expect(plans.find((plan) => plan.type === 'CUSTOM_POI')).toMatchObject({
      kind: 'place',
      place: {
        source: 'custom',
        name: '샘플 장소 1',
        nameEn: 'Sample Place 1',
        lat: SAMPLE_PLACE_LAT,
        lng: SAMPLE_PLACE_LNG,
        kind: 'attraction',
      },
    });
  });

  test('메모만 있는 항목(MEMO)은 memo 로 풀리고 붙인 사진 주소를 담는다', () => {
    const plans = plansOfDay(fixture(FUKUOKA.file), FUKUOKA.id, FIRST_DAY) ?? [];
    expect(plans.find((plan) => plan.kind === 'memo')).toMatchObject({
      type: 'MEMO',
      memo: '메모 예시 1',
      memoImages: [{ url: 'https://example.com/memo-1.jpg', width: MEMO_IMAGE_WIDTH, height: MEMO_IMAGE_HEIGHT }],
    });
  });

  test('예약 번호는 옮기지 않고 예약 여부만 남긴다', () => {
    const plans = plansOfDay(fixture(JEONJU.file), JEONJU.id, FIRST_DAY) ?? [];
    expect(plans.map((plan) => plan.booked)).toEqual([true, true, true]);
    expect(JSON.stringify(plans)).not.toContain('ReservationId');
  });

  test('응답에 없는 일차는 null 이다 (빈 날과 구분)', () => {
    expect(plansOfDay(fixture(DANANG.file), DANANG.id, SECOND_DAY)).toBeNull();
    expect(servedDay(fixture(DANANG.file))).toBe(FIRST_DAY);
  });

  test('처음 보는 일정 종류는 버리지 않고 원본째로 남긴다', () => {
    const pageProps = {
      __APOLLO_CACHE__: {
        ROOT_QUERY: { 'getGeneralTripPlansByTripIdAndDay({"day":1,"tripId":"t"})': { items: [{ plans: [{ id: 'p', type: 'BRAND_NEW' }] }] } },
      },
    };
    expect(plansOfDay(pageProps, 't', FIRST_DAY)).toEqual([expect.objectContaining({ kind: 'unknown', type: 'BRAND_NEW', raw: { id: 'p', type: 'BRAND_NEW' } })]);
  });

  test('일정 데이터가 없는 응답은 구조 변경으로 보고 멈춘다', () => {
    expect(() => plansOfDay({}, 't', FIRST_DAY)).toThrow(NolParseError);
  });
});

describe('날짜 계산', () => {
  test.each([
    { start: '2019-10-19', end: '2019-10-22', days: FOUR_DAYS },
    { start: '2025-01-31', end: '2025-02-01', days: TWO_DAYS },
    { start: '2024-05-25', end: '2024-05-25', days: ONE_DAY },
    { start: '2024-05-25', end: '2024-05-01', days: ONE_DAY },
  ])('dayCount($start, $end) = $days', ({ start, end, days }) => {
    expect(dayCount(start, end)).toBe(days);
  });

  test.each([
    { date: '2019-10-19', add: 0, result: '2019-10-19' },
    { date: '2025-01-31', add: 1, result: '2025-02-01' },
    { date: '2024-02-28', add: TWO_DAYS, result: '2024-03-01' },
  ])('addDays($date, $add) = $result', ({ date, add, result }) => {
    expect(addDays(date, add)).toBe(result);
  });
});
