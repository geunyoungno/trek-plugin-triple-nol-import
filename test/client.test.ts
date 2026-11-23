import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { createNolClient, NolAuthError, NolBlockedError, NolResponseError, type TripSummary } from '../src/nol/client';

// 가짜 야놀자 서버. 실제 서버에서 확인한 동작만 흉내 낸다:
// 목록은 0쪽부터, 일정은 주소의 day 로 일차를 고른다.

interface Recorded {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

interface FakeServer {
  readonly fetch: typeof fetch;
  readonly requests: readonly Recorded[];
}

type Responder = (request: Recorded) => Response;

const BASE = 'https://nol.test';
const TRIP_ID = '11111111-1111-7111-8111-111111111111';
const BUILD_ID = 'BUILD1';
const HTTP_OK = 200;
const HTTP_FOUND = 302;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const TOTAL_TRIPS = 13;
const PAGE_SIZE = 10;
const DAY_TWO = 2;
const DAY_THREE = 3;
const FOUR_DAYS = 4;
const DAY_PLAN_COUNT = 10;
const FIRST_DAY_MARKER = '\\"day\\":1,';

const danang = readFileSync(path.join(__dirname, 'fixtures', 'fake', 'danang-day1.json'), 'utf8');
const danangProps = (JSON.parse(danang) as { pageProps: unknown }).pageProps;

/** 1일차 샘플의 일차 번호만 바꿔서 n일차 응답인 것처럼 만든다. */
const danangForDay = (day: number): string => danang.replaceAll(FIRST_DAY_MARKER, `\\"day\\":${day},`);

const summary: TripSummary = {
  id: TRIP_ID,
  title: '다낭 여행',
  localStartDate: '2030-10-19',
  localEndDate: '2030-10-22',
};

const trips: readonly TripSummary[] = Array.from({ length: TOTAL_TRIPS }, (_, index) => ({
  id: `trip-${index}`,
  title: `여행 ${index}`,
  localStartDate: '2024-01-01',
  localEndDate: '2024-01-02',
}));

const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: HTTP_OK });

const fakeServer = (respond: Responder): FakeServer => {
  const requests: Recorded[] = [];
  const fakeFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const recorded: Recorded = {
      url: String(input),
      method: init?.method ?? 'GET',
      // 테스트에서 넘기는 headers 는 항상 평범한 객체다.
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : '',
    };
    requests.push(recorded);
    return respond(recorded);
  };
  return { fetch: fakeFetch, requests };
};

const listResponder: Responder = (request) => {
  const { page } = (JSON.parse(request.body) as { variables: { page: number } }).variables;
  const items = trips.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  return json({ data: { userTripList: { items, totalCount: TOTAL_TRIPS } } });
};

const tripResponder: Responder = (request) => {
  const url = new URL(request.url);
  if (url.pathname === `/plan/trips/${TRIP_ID}`) {
    const nextData = JSON.stringify({ buildId: BUILD_ID, props: { pageProps: danangProps } });
    return new Response(`<html><script id="__NEXT_DATA__" type="application/json">${nextData}</script></html>`);
  }
  if (url.pathname === `/plan/_next/data/${BUILD_ID}/trips/${TRIP_ID}.json`) {
    return new Response(danangForDay(Number(url.searchParams.get('day'))));
  }
  return new Response('not found', { status: HTTP_NOT_FOUND });
};

const clientFor = (server: FakeServer): ReturnType<typeof createNolClient> =>
  createNolClient({ cookie: 'yanolja_sid=x; nol_device_id=dev-1', baseUrl: BASE, delayMs: 0, fetch: server.fetch });

describe('listTrips', () => {
  test('0쪽부터 넘기며 전부 모은다', async () => {
    const server = fakeServer(listResponder);
    const list = await clientFor(server).listTrips();
    expect(list.items.map((trip) => trip.id)).toEqual(trips.map((trip) => trip.id));
    expect(list.totalCount).toBe(TOTAL_TRIPS);
    expect(server.requests.map((request) => (JSON.parse(request.body) as { variables: { page: number } }).variables.page)).toEqual([0, 1]);
  });

  test('브라우저와 같은 헤더를 보내고, 쿼리는 조회(query)뿐이다', async () => {
    const server = fakeServer(listResponder);
    await clientFor(server).listTrips();
    const [first] = server.requests;
    expect(first?.headers).toMatchObject({
      'sec-fetch-site': 'same-origin',
      'nol-service': 'yanolja',
      'x-service-origin': 'nol',
      nol_device_id: 'dev-1',
    });
    expect(server.requests.every((request) => (JSON.parse(request.body) as { query: string }).query.startsWith('query '))).toBe(true);
  });

  test('로그인하지 않은 손님에게는 빈 목록이 온다 (오류가 아니다)', async () => {
    const server = fakeServer(() => json({ data: { userTripList: { items: [], totalCount: 0 } } }));
    await expect(clientFor(server).listTrips()).resolves.toEqual({ totalCount: 0, items: [] });
  });

  test.each([
    { name: 'Cloudflare 차단', body: '<title>Just a moment...</title>', error: NolBlockedError },
    { name: '로그인 만료', body: 'forbidden', error: NolAuthError },
  ])('403 — $name', async ({ body, error }) => {
    const server = fakeServer(() => new Response(body, { status: HTTP_FORBIDDEN }));
    await expect(clientFor(server).listTrips()).rejects.toBeInstanceOf(error);
  });

  test('구조가 달라진 응답은 어느 항목인지 알리며 멈춘다', async () => {
    const server = fakeServer(() => json({ data: { somethingElse: true } }));
    await expect(clientFor(server).listTrips()).rejects.toBeInstanceOf(NolResponseError);
  });
});

describe('getTrip', () => {
  test('여행 기간의 모든 일차를 받는다', async () => {
    const server = fakeServer(tripResponder);
    const trip = await clientFor(server).getTrip(summary);
    expect(trip).toMatchObject({ title: '다낭 여행', startDate: '2030-10-19', endDate: '2030-10-22', countryCode: 'VN' });
    expect(trip.days.map((day) => [day.day, day.date, day.plans.length])).toEqual([
      [1, '2030-10-19', DAY_PLAN_COUNT],
      [DAY_TWO, '2030-10-20', DAY_PLAN_COUNT],
      [DAY_THREE, '2030-10-21', DAY_PLAN_COUNT],
      [FOUR_DAYS, '2030-10-22', DAY_PLAN_COUNT],
    ]);
  });

  test('일정 페이지는 한 번만 열고, 나머지는 일차별 데이터 주소를 쓴다', async () => {
    const server = fakeServer(tripResponder);
    await clientFor(server).getTrip(summary);
    const paths = server.requests.map((request) => new URL(request.url).pathname);
    expect(paths.filter((pathname) => pathname === `/plan/trips/${TRIP_ID}`)).toHaveLength(1);
    expect(paths.filter((pathname) => pathname.includes('/_next/data/'))).toHaveLength(FOUR_DAYS);
  });

  test('일차별 원본 응답을 풀기 전에 넘겨준다 (풀다가 실패하는 일차도)', async () => {
    const server = fakeServer((request) =>
      request.url.includes('/_next/data/') ? new Response(danang) : tripResponder(request),
    );
    const seen: (readonly [string, number])[] = [];
    const client = createNolClient({
      cookie: 'yanolja_sid=x',
      baseUrl: BASE,
      delayMs: 0,
      fetch: server.fetch,
      onDayProps: async (tripId, day, pageProps) => {
        expect(pageProps).toEqual(danangProps);
        seen.push([tripId, day]);
      },
    });
    await expect(client.getTrip(summary)).rejects.toThrow('2일차 일정이 응답에 없습니다');
    expect(seen).toEqual([
      [TRIP_ID, 1],
      [TRIP_ID, DAY_TWO],
    ]);
  });

  test('서버가 일차를 무시하고 1일차만 주면 조용히 넘어가지 않고 멈춘다', async () => {
    const server = fakeServer((request) =>
      request.url.includes('/_next/data/') ? new Response(danang) : tripResponder(request),
    );
    await expect(clientFor(server).getTrip(summary)).rejects.toThrow('2일차 일정이 응답에 없습니다');
  });

  test('로그인 화면으로 넘기면 쿠키 문제로 알린다', async () => {
    const server = fakeServer(
      () => new Response('', { status: HTTP_FOUND, headers: { location: 'https://accounts.yanolja.com/login' } }),
    );
    await expect(clientFor(server).getTrip(summary)).rejects.toBeInstanceOf(NolAuthError);
  });
});
