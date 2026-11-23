import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createNolClient, type NolClient, type TripSummary } from '../nol/client';
import { hasSession, normalizeCookie, parseCookie, SESSION_COOKIE } from '../nol/cookie';

// 터미널용 내보내기 도구. TREK 없이도 내 여행을 JSON 파일로 내려받을 수 있다.
//
//   NOL_COOKIE="$(pbpaste)" node dist/cli/export.mjs
//
// 환경 변수
//   NOL_COOKIE  (필수) 로그인된 브라우저의 cookie 헤더 값 전체
//   NOL_UA      (선택) 쿠키를 복사한 브라우저의 User-Agent
//   NOL_LIMIT   (선택) 받을 여행 수. 1 이면 최신 여행 하나만 (구조 확인용)
//   NOL_OUT     (선택) 저장 폴더. 기본값 ./nol-export-data
//   NOL_DELAY   (선택) 요청 사이 대기(ms). 기본값 1000
//   NOL_RAW     (선택) 1 이면 일차별 원본 응답(pageProps)도 <저장 폴더>/raw/ 에 저장한다.
//               처음 보는 일정 종류의 모양을 살펴보는 용도. 계정 ID·예약 번호가 그대로 들어 있으니 공유하지 않는다.

interface Failure {
  readonly id: string;
  readonly title: string;
  readonly error: string;
}

interface Outcome {
  readonly saved: number;
  readonly failures: readonly Failure[];
}

const DEFAULT_OUT_DIR = './nol-export-data';
const TRIPS_DIR = 'trips';
const RAW_DIR = 'raw';
const RAW_ON = '1';
const JSON_EXTENSION = '.json';
const EXIT_USAGE = 1;
const EXIT_NO_TRIPS = 2;
const JSON_INDENT = 2;
const ID_PREFIX_LENGTH = 8;
const MAX_TITLE_LENGTH = 60;
const FILE_NAME_REPLACEMENT = '-';
/** 파일 이름에 쓸 수 없는 글자 */
const FORBIDDEN_FILE_CHARS: ReadonlySet<string> = new Set(['/', '\\', ':', '*', '?', '"', '<', '>', '|']);

const toJson = (value: unknown): string => JSON.stringify(value, null, JSON_INDENT);

const safeFileName = (title: string): string =>
  Array.from(title)
    .map((char) => (FORBIDDEN_FILE_CHARS.has(char) ? FILE_NAME_REPLACEMENT : char))
    .join('')
    .split(' ')
    .filter(Boolean)
    .join(' ')
    .slice(0, MAX_TITLE_LENGTH);

/** 시작일_제목_ID앞8자리.json — UUID 만으로는 어떤 여행인지 알 수 없어서다. */
const tripFileName = (trip: TripSummary): string =>
  `${trip.localStartDate}_${safeFileName(trip.title)}_${trip.id.slice(0, ID_PREFIX_LENGTH)}.json`;

/** raw/<여행 파일 이름>/day-<n>.json — test/fixtures 의 샘플과 같은 { pageProps } 모양으로 둔다. */
const rawSaver =
  (outDir: string, trips: readonly TripSummary[]) =>
  async (tripId: string, day: number, pageProps: unknown): Promise<void> => {
    const trip = trips.find((candidate) => candidate.id === tripId);
    const folder = trip ? path.basename(tripFileName(trip), JSON_EXTENSION) : tripId;
    const dir = path.join(outDir, RAW_DIR, folder);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `day-${day}${JSON_EXTENSION}`), toJson({ pageProps }));
  };

const exportTrips = async (
  client: NolClient,
  outDir: string,
  trips: readonly TripSummary[],
  index: number,
  outcome: Outcome,
): Promise<Outcome> => {
  const trip = trips[index];
  if (!trip) return outcome;
  try {
    const data = await client.getTrip(trip);
    await writeFile(path.join(outDir, TRIPS_DIR, tripFileName(trip)), toJson(data));
    const counts = data.days.map((day) => day.plans.length).join('+');
    console.log(`[${index + 1}/${trips.length}] ${trip.title} (${trip.localStartDate} ~ ${trip.localEndDate}) 일정 ${counts}개`);
    return await exportTrips(client, outDir, trips, index + 1, { ...outcome, saved: outcome.saved + 1 });
  } catch (error) {
    // 여행 하나가 실패해도 나머지는 계속 받는다. 실패 내역은 끝에 모아서 알린다.
    const message = error instanceof Error ? error.message : String(error);
    console.error(`실패: ${trip.title} — ${message}`);
    const failures = [...outcome.failures, { id: trip.id, title: trip.title, error: message }];
    return exportTrips(client, outDir, trips, index + 1, { ...outcome, failures });
  }
};

const main = async (): Promise<void> => {
  const cookie = normalizeCookie(process.env.NOL_COOKIE ?? '');
  if (!cookie) {
    console.error('NOL_COOKIE 가 비어 있습니다. 예: NOL_COOKIE="$(pbpaste)" node dist/cli/export.mjs');
    process.exit(EXIT_USAGE);
  }
  // 값은 찍지 않고 이름만 보여 준다.
  const names = [...parseCookie(cookie).keys()];
  console.log(`쿠키 ${names.length}개 인식: ${names.join(', ')}`);
  if (!hasSession(cookie)) {
    console.error(`로그인 세션 쿠키(${SESSION_COOKIE})가 없습니다. cookie 헤더 값 전체를 복사했는지 확인해 주세요.`);
    process.exit(EXIT_USAGE);
  }

  const outDir = process.env.NOL_OUT ?? DEFAULT_OUT_DIR;
  const limit = process.env.NOL_LIMIT ? Number(process.env.NOL_LIMIT) : Number.POSITIVE_INFINITY;
  const saveRaw = process.env.NOL_RAW === RAW_ON;
  // 목록을 받기 전에는 여행 이름을 모르므로, 원본 저장 함수는 목록을 받은 뒤 채운다.
  const known: TripSummary[] = [];
  const client = createNolClient({
    cookie,
    userAgent: process.env.NOL_UA,
    delayMs: process.env.NOL_DELAY ? Number(process.env.NOL_DELAY) : undefined,
    baseUrl: process.env.NOL_BASE,
    onDayProps: saveRaw ? rawSaver(outDir, known) : undefined,
  });

  await mkdir(path.join(outDir, TRIPS_DIR), { recursive: true });
  const list = await client.listTrips();
  known.push(...list.items);
  await writeFile(path.join(outDir, 'list.json'), toJson(list));
  console.log(`여행 ${list.items.length}개 → ${path.join(outDir, 'list.json')}`);
  if (!list.items.length) {
    console.error(
      '\n여행이 0개로 왔습니다. 요청은 성공했지만 서버가 로그인된 사용자로 보지 않은 경우입니다.\n' +
        '야놀자에 다시 로그인한 뒤 쿠키를 새로 복사해 주세요.',
    );
    process.exit(EXIT_NO_TRIPS);
  }

  const targets = list.items.filter((trip) => !trip.deleted).slice(0, limit);
  const outcome = await exportTrips(client, outDir, targets, 0, { saved: 0, failures: [] });
  if (outcome.failures.length) await writeFile(path.join(outDir, 'failed.json'), toJson(outcome.failures));
  console.log(`\n완료: 여행 ${outcome.saved}개 저장, 실패 ${outcome.failures.length}개. 폴더: ${outDir}`);
  if (saveRaw) console.log(`원본 응답: ${path.join(outDir, RAW_DIR)} (계정 ID·예약 번호가 들어 있으니 공유하지 마세요)`);
};

const run = async (): Promise<void> => {
  try {
    await main();
  } catch (error) {
    console.error(`중단: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(EXIT_USAGE);
  }
};

void run();
