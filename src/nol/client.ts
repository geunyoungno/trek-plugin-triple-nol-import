import { z } from 'zod';
import { DEVICE_ID_COOKIE, parseCookie } from './cookie';
import { addDays, dayCount, plansOfDay, servedDay, tripHeader, type NolDay, type NolTrip } from './parse';

// 야놀자(NOL)에서 "내 여행"을 읽어 오는 부분. 조회 요청만 보낸다.
// 생성·수정·삭제 요청은 이 저장소 어디에도 두지 않는다.

/** 여행 목록의 한 줄 */
export const TripSummarySchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  localStartDate: z.string(),
  localEndDate: z.string(),
  deleted: z.boolean().nullish(),
  isMigrated: z.boolean().nullish(),
});
export type TripSummary = z.infer<typeof TripSummarySchema>;

const TripListResponseSchema = z.looseObject({
  data: z.looseObject({
    userTripList: z.looseObject({
      items: z.array(TripSummarySchema),
      totalCount: z.number().nullish(),
    }),
  }),
});

const NextDataSchema = z.looseObject({
  buildId: z.string(),
  props: z.looseObject({ pageProps: z.unknown().optional() }),
});
const DataRouteSchema = z.looseObject({ pageProps: z.unknown().optional() });

export interface TripList {
  readonly totalCount: number;
  readonly items: readonly TripSummary[];
}

export interface NolClientOptions {
  /** 로그인된 브라우저의 cookie 헤더 값 전체 (normalizeCookie 를 거친 것) */
  readonly cookie: string;
  /** 쿠키를 복사한 브라우저의 User-Agent. Cloudflare 통과 쿠키가 브라우저 종류에 묶여 있다. */
  readonly userAgent?: string;
  readonly baseUrl?: string;
  /** 요청 사이 대기(ms). 야놀자 서버에 부담을 주지 않기 위한 간격이다. */
  readonly delayMs?: number;
  readonly fetch?: typeof fetch;
  /**
   * 일차별 원본 응답(pageProps)을 풀기 전에 넘겨받는다. 처음 보는 응답 구조를 살펴보려는 용도라,
   * 풀다가 실패하는 일차도 먼저 넘긴다.
   */
  readonly onDayProps?: (tripId: string, day: number, pageProps: unknown) => Promise<void>;
}

export interface NolClient {
  listTrips(): Promise<TripList>;
  getTrip(summary: TripSummary): Promise<NolTrip>;
}

/** 로그인이 풀렸거나 쿠키가 틀렸다. 쿠키를 새로 복사하면 해결된다. */
export class NolAuthError extends Error {
  override readonly name = 'NolAuthError';
}

/** Cloudflare 의 봇 확인에 막혔다. */
export class NolBlockedError extends Error {
  override readonly name = 'NolBlockedError';
}

/** 응답의 모양이 기대와 다르다. 야놀자 쪽 구조가 바뀌었을 가능성이 높다. */
export class NolResponseError extends Error {
  override readonly name = 'NolResponseError';
}

const DEFAULT_BASE_URL = 'https://tour.yanolja.com';
const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
const DEFAULT_DELAY_MS = 1000;
const PAGE_SIZE = 10;
/** 목록의 쪽 번호는 0 부터 시작한다 (브라우저의 첫 요청이 page: 0). */
const FIRST_PAGE = 0;
const FIRST_DAY = 1;
const HTTP_OK = 200;
const HTTP_REDIRECT_MIN = 300;
const HTTP_REDIRECT_MAX = 399;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const AUTH_STATUSES: readonly number[] = [HTTP_UNAUTHORIZED, HTTP_FORBIDDEN];
const CLOUDFLARE_MARKERS = ['cloudflare', 'cf-chl', 'just a moment'] as const;
const ERROR_PREVIEW_LENGTH = 200;
const NEXT_DATA_OPEN = '<script id="__NEXT_DATA__"';
const TAG_END = '>';
const SCRIPT_CLOSE = '</script>';

// 브라우저가 보내는 본문과 글자 그대로 같게 둔다. 줄여 쓴 쿼리로는 빈 목록이 돌아왔다.
const LIST_QUERY =
  'query GetUserGeneralTripList($page: Int, $size: Int) {\n  userTripList: getUserGeneralTripList(page: $page, size: $size) {\n    items {\n      ...UserTrip\n      __typename\n    }\n    totalCount\n    __typename\n  }\n}\n\nfragment UserTrip on GeneralTrip {\n  id\n  title\n  isMigrated\n  dateInterval\n  localEndDate\n  localStartDate\n  deleted\n  geotagStyles {\n    countryCode\n    featuredNames\n    id\n    names {\n      en\n      ko\n      local\n      __typename\n    }\n    media {\n      backgroundImage {\n        sizes {\n          small_square {\n            url\n            __typename\n          }\n          __typename\n        }\n        __typename\n      }\n      __typename\n    }\n    __typename\n  }\n  __typename\n}';

interface HttpResult {
  readonly status: number;
  readonly location: string;
  readonly text: string;
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const explainFailure = (result: HttpResult): Error => {
  const body = result.text.toLowerCase();
  if (AUTH_STATUSES.includes(result.status)) {
    return CLOUDFLARE_MARKERS.some((marker) => body.includes(marker))
      ? new NolBlockedError(
          `HTTP ${result.status}: Cloudflare 확인에 막혔습니다. 쿠키를 새로 복사하고, User-Agent 를 그 브라우저 값으로 맞춰 보세요.`,
        )
      : new NolAuthError(`HTTP ${result.status}: 로그인이 만료된 것 같습니다. 쿠키를 새로 복사해 주세요.`);
  }
  return new NolResponseError(`HTTP ${result.status}: ${result.text.slice(0, ERROR_PREVIEW_LENGTH)}`);
};

const parseJson = (text: string, what: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new NolResponseError(`${what} 응답이 JSON 이 아닙니다: ${text.slice(0, ERROR_PREVIEW_LENGTH)}`, { cause });
  }
};

const parseWith = <TSchema extends z.ZodType>(schema: TSchema, value: unknown, what: string): z.infer<TSchema> => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new NolResponseError(`${what} 응답의 모양이 예상과 다릅니다: ${issue?.path.join('.')} ${issue?.message}`);
  }
  return parsed.data;
};

/** 일정 페이지 HTML 에서 __NEXT_DATA__ 스크립트의 내용만 잘라 낸다. */
const extractNextData = (html: string): string => {
  const open = html.indexOf(NEXT_DATA_OPEN);
  const start = open < 0 ? open : html.indexOf(TAG_END, open) + TAG_END.length;
  const end = start < 0 ? start : html.indexOf(SCRIPT_CLOSE, start);
  if (open < 0 || end < 0) {
    throw new NolResponseError('일정 페이지에서 __NEXT_DATA__ 를 찾지 못했습니다. 야놀자 페이지 구조가 바뀌었을 수 있습니다.');
  }
  return html.slice(start, end);
};

export function createNolClient(options: NolClientOptions): NolClient {
  const baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
  const delayMs = options.delayMs ?? DEFAULT_DELAY_MS;
  const doFetch = options.fetch ?? fetch;
  const deviceId = parseCookie(options.cookie).get(DEVICE_ID_COOKIE);

  // 브라우저가 "같은 사이트 안에서" 보내는 요청임을 알리는 헤더까지 맞춘다.
  const commonHeaders: Readonly<Record<string, string>> = {
    cookie: options.cookie,
    'user-agent': options.userAgent ?? DEFAULT_USER_AGENT,
    'accept-language': 'ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-origin',
  };

  // 배포 때마다 바뀌는 값이라 처음 한 번 일정 페이지에서 얻고, 어긋나면 다시 얻는다.
  let buildId: string | null = null;

  const request = async (url: string, init: RequestInit): Promise<HttpResult> => {
    const response = await doFetch(url, { ...init, redirect: 'manual' });
    return {
      status: response.status,
      location: response.headers.get('location') ?? '',
      text: await response.text(),
    };
  };

  const fetchListPage = async (page: number): Promise<TripList> => {
    const result = await request(`${baseUrl}/nol-api/graphql`, {
      method: 'POST',
      headers: {
        ...commonHeaders,
        accept: 'application/graphql-response+json,application/json;q=0.9',
        'content-type': 'application/json',
        origin: baseUrl,
        referer: `${baseUrl}/plan/trips`,
        'nol-service': 'yanolja',
        'x-service-origin': 'nol',
        'x-user-type': 'nol-user',
        ...(deviceId ? { [DEVICE_ID_COOKIE]: deviceId } : {}),
      },
      body: JSON.stringify({
        operationName: 'GetUserGeneralTripList',
        variables: { page, size: PAGE_SIZE },
        extensions: { clientLibrary: { name: '@apollo/client', version: '4.1.2' } },
        query: LIST_QUERY,
      }),
    });
    if (result.status !== HTTP_OK) throw explainFailure(result);
    const list = parseWith(TripListResponseSchema, parseJson(result.text, '여행 목록'), '여행 목록').data.userTripList;
    return { totalCount: list.totalCount ?? list.items.length, items: list.items };
  };

  /** 새 항목이 더 나오지 않을 때까지 쪽을 넘긴다. 같은 여행이 두 번 와도 한 번만 담는다. */
  const collectTrips = async (page: number, seen: ReadonlyMap<string, TripSummary>): Promise<TripList> => {
    const list = await fetchListPage(page);
    const merged = new Map([...seen, ...list.items.map((item): [string, TripSummary] => [item.id, item])]);
    if (merged.size === seen.size || merged.size >= list.totalCount) {
      return { totalCount: Math.max(list.totalCount, merged.size), items: [...merged.values()] };
    }
    await sleep(delayMs);
    return collectTrips(page + 1, merged);
  };

  const fetchTripPage = async (tripId: string): Promise<z.infer<typeof NextDataSchema>> => {
    const result = await request(`${baseUrl}/plan/trips/${tripId}`, {
      headers: {
        ...commonHeaders,
        accept: 'text/html,application/xhtml+xml',
        'sec-fetch-dest': 'document',
        'sec-fetch-mode': 'navigate',
      },
    });
    if (result.status >= HTTP_REDIRECT_MIN && result.status <= HTTP_REDIRECT_MAX) {
      throw new NolAuthError(`로그인 화면으로 넘어갑니다(${result.location}). 쿠키를 새로 복사해 주세요.`);
    }
    if (result.status !== HTTP_OK) throw explainFailure(result);
    return parseWith(NextDataSchema, parseJson(extractNextData(result.text), '일정 페이지'), '일정 페이지');
  };

  const refreshBuildId = async (tripId: string): Promise<string> => {
    const next = await fetchTripPage(tripId);
    buildId = next.buildId;
    return next.buildId;
  };

  /** 브라우저가 페이지를 옮길 때 부르는 데이터 주소. 일차는 주소의 day 로 고른다. */
  const fetchDayData = async (id: string, tripId: string, day: number): Promise<HttpResult> =>
    request(`${baseUrl}/plan/_next/data/${id}/trips/${tripId}.json?day=${day}&tripId=${tripId}`, {
      headers: { ...commonHeaders, accept: '*/*', referer: `${baseUrl}/plan/trips`, 'x-nextjs-data': '1' },
    });

  const fetchDayProps = async (tripId: string, day: number): Promise<unknown> => {
    const first = await fetchDayData(buildId ?? (await refreshBuildId(tripId)), tripId, day);
    // 배포가 바뀌어 빌드 ID 가 어긋났으면 한 번만 다시 얻어 재시도한다.
    const result = first.status === HTTP_OK ? first : await fetchDayData(await refreshBuildId(tripId), tripId, day);
    if (result.status !== HTTP_OK) throw explainFailure(result);
    const { pageProps } = parseWith(DataRouteSchema, parseJson(result.text, '일정'), '일정');
    await options.onDayProps?.(tripId, day, pageProps);
    return pageProps;
  };

  const dayOf = (summary: TripSummary, day: number, pageProps: unknown): NolDay => {
    const plans = plansOfDay(pageProps, summary.id, day);
    if (!plans) {
      throw new NolResponseError(
        `${day}일차 일정이 응답에 없습니다 (서버가 ${servedDay(pageProps) ?? '?'}일차를 줌). 일차를 주소로 고르는 방식이 통하지 않는 것 같습니다.`,
      );
    }
    return { day, date: addDays(summary.localStartDate, day - FIRST_DAY), plans };
  };

  const loadDays = async (
    summary: TripSummary,
    day: number,
    lastDay: number,
    loaded: readonly NolDay[],
  ): Promise<readonly NolDay[]> => {
    if (day > lastDay) return loaded;
    await sleep(delayMs);
    const next = dayOf(summary, day, await fetchDayProps(summary.id, day));
    return loadDays(summary, day + 1, lastDay, [...loaded, next]);
  };

  return {
    listTrips: async (): Promise<TripList> => collectTrips(FIRST_PAGE, new Map()),

    getTrip: async (summary: TripSummary): Promise<NolTrip> => {
      // 여행 기본 정보는 1일차 응답에서 함께 얻는다.
      const firstProps = await fetchDayProps(summary.id, FIRST_DAY);
      const lastDay = dayCount(summary.localStartDate, summary.localEndDate);
      const days = await loadDays(summary, FIRST_DAY + 1, lastDay, [dayOf(summary, FIRST_DAY, firstProps)]);
      return { ...tripHeader(firstProps, summary.id), days };
    },
  };
}
