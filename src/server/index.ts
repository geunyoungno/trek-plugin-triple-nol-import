import { definePlugin, type PluginContext, type PluginRequest, type PluginResponse } from 'trek-plugin-sdk';
import { z } from 'zod';
import { toOperations, type PhotoSource } from '../import/ops';
import { callGate, pacedDb } from '../import/pace';
import { fetchPhoto } from '../import/photo';
import { runStep, STEP_BUDGET } from '../import/step';
import {
  claimJob,
  deleteJobsOf,
  dropJob,
  dropStaleCreating,
  listJobs,
  loadJob,
  migrateJobs,
  startJob,
  type JobSummary,
} from '../import/store';
import {
  DEFAULT_MIN_GAP_MS,
  isRateLimitError,
  META_IMPORT_STATUS,
  META_NOL_TRIP_ID,
  META_PLACE_DETAILS,
  trekWriterFrom,
  type TrekWriter,
} from '../import/writer';
import { createNolClient, NolAuthError, NolBlockedError, NolResponseError, TripSummarySchema } from '../nol/client';
import { hasSession, normalizeCookie, parseCookie } from '../nol/cookie';
import { buildImportPlan } from '../trek/plan';
import type { NolTrip } from '../nol/parse';
import {
  deleteUploadsOf,
  dropExpiredUploads,
  finishUpload,
  migrateUploads,
  saveChunk,
  uploadedTrip,
  UploadError,
} from '../import/upload';

// TREK 이 불러오는 플러그인 진입점. 사용자가 Settings → Plugins 에 넣어 둔 본인의 쿠키로
// 야놀자에서 본인의 여행을 조회하고, 고른 여행을 TREK 으로 가져온다. 쿠키는 TREK 이 암호화해 보관하고,
// 화면(iframe)으로는 절대 내려보내지 않는다 — 응답에 실어 보내는 것은 쿠키 "이름"까지다.
//
// 가져오기는 나눠 실행한다 (TREK 라우트 30초 제한): /import/start 가 여행을 만들고 작업을 저장하면,
// 화면이 /import/step 을 끝날 때까지 되풀이한다. 화면이 읽어야 하는 실패(이미 가져옴, 바쁨)는
// 200 + { ok:false, code } 로 준다. trek.invoke 는 2xx 가 아니면 본문을 버리기 때문이다.

/** trek-plugin.json 의 settings[].key 와 같아야 한다. */
const COOKIE_SETTING = 'nol_cookie';
const USER_AGENT_SETTING = 'nol_user_agent';
/** 영어·현지 이름을 장소 설명에 넣을지 (가져올 때 적용, 기본 true) */
const NAMES_IN_DESCRIPTION_SETTING = 'names_in_description';
/** 영어·현지 이름을 장소 패널 줄로도 보일지 (볼 때 적용, 기본 false) */
const NAMES_IN_PANEL_SETTING = 'names_in_panel';
/** 패널에서 설정에 따라 숨기는 이름 줄 (src/trek/place.ts 의 nameDetailsOf 와 같은 라벨) */
const NAME_LABELS: ReadonlySet<string> = new Set(['영어 이름', '현지 이름']);

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_BAD_GATEWAY = 502;
const JSON_HEADERS = { 'content-type': 'application/json' } as const;
/** 가져오기 때 야놀자 일정 요청 사이 대기. 라우트 30초 안에 여러 날을 받도록 내보내기 도구보다 짧게. */
const IMPORT_NOL_DELAY_MS = 300;
/**
 * start 가 여행을 만들기 시작해도 되는 마지막 시각 (시작부터). TREK 은 라우트를 30초에 끊고, 끊긴 뒤의
 * ctx 호출은 거부된다. 여행을 만든 뒤에도 날짜·분류·저장·meta 호출이 남아 있으니 여유를 둔다.
 * 화면은 8초에 끊기지만 서버는 계속하고, 화면은 가져오기 목록(/imports)에 작업이 뜰 때까지 기다린다.
 */
const START_DEADLINE_MS = 20_000;

const ErrorCode = {
  NoCookie: 'no_cookie',
  NoSession: 'no_session',
  NoUser: 'no_user',
  BadRequest: 'bad_request',
  Auth: 'auth',
  Blocked: 'blocked',
  Changed: 'changed',
  AlreadyImported: 'already_imported',
  NoJob: 'no_job',
  Busy: 'busy',
  TooSlow: 'too_slow',
  BadUpload: 'bad_upload',
  BadFile: 'bad_file',
  Incomplete: 'incomplete',
  Unknown: 'unknown',
} as const;
type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** 야놀자 쪽 오류를 화면이 구분할 수 있는 코드와 상태로 바꾼다. 위에서부터 처음 맞는 것을 쓴다. */
const ERROR_RESPONSES = [
  [NolAuthError, HTTP_UNAUTHORIZED, ErrorCode.Auth],
  [NolBlockedError, HTTP_BAD_GATEWAY, ErrorCode.Blocked],
  [NolResponseError, HTTP_BAD_GATEWAY, ErrorCode.Changed],
] as const;

/** 테스트에서 바꿔 끼우는 것들. 실제 TREK 에서는 모두 기본값이다. */
export interface PluginDeps {
  readonly fetch?: typeof fetch;
  readonly nolDelayMs?: number;
  readonly minGapMs?: number;
  readonly now?: () => number;
  /** 모든 처리기가 받은 ctx 를 이걸로 감싼다 (가짜 호스트에 없는 DB·날짜를 채우려고). */
  readonly wrapCtx?: (ctx: PluginContext) => PluginContext;
}

const respond = (status: number, body: unknown): PluginResponse => ({
  status,
  headers: JSON_HEADERS,
  body: JSON.stringify(body),
});

const fail = (status: number, code: ErrorCode, message: string): PluginResponse =>
  respond(status, { ok: false, code, message });

/** 화면이 내용을 읽어야 하는 실패는 200 으로 준다. */
const softFail = (code: ErrorCode, extra: Readonly<Record<string, unknown>> = {}): PluginResponse =>
  respond(HTTP_OK, { ok: false, code, ...extra });

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** suffix 는 메시지 뒤에 덧붙일 안내 (예: 반쯤 만들어진 여행을 지우라는 말). */
const failFrom = (error: unknown, suffix = ''): PluginResponse => {
  const message = `${messageOf(error)}${suffix}`;
  if (isRateLimitError(error)) return softFail(ErrorCode.Busy, { message });
  if (error instanceof UploadError) return softFail(ErrorCode.BadUpload, { message });
  const known = ERROR_RESPONSES.find(([errorClass]) => error instanceof errorClass);
  return known ? fail(known[1], known[2], message) : fail(HTTP_BAD_GATEWAY, ErrorCode.Unknown, message);
};

const readSetting = async (ctx: PluginContext, key: string): Promise<string> => {
  const value = z.string().safeParse(await ctx.settings.get(key));
  return value.success ? value.data.trim() : '';
};

/** 체크박스 설정. 아직 저장한 적이 없거나 모양이 다르면 기본값을 쓴다. */
const readFlag = async (ctx: PluginContext, key: string, fallback: boolean): Promise<boolean> => {
  const value = z.boolean().safeParse(await ctx.settings.get(key));
  return value.success ? value.data : fallback;
};

const readCookie = async (ctx: PluginContext): Promise<string> => normalizeCookie(await readSetting(ctx, COOKIE_SETTING));

/** 쿠키가 쓸 만하면 null, 아니면 화면에 보낼 실패 응답. */
const cookieProblem = (cookie: string): PluginResponse | null => {
  if (!cookie) return fail(HTTP_BAD_REQUEST, ErrorCode.NoCookie, 'Settings → Plugins 에서 NOL 쿠키를 먼저 넣어 주세요.');
  if (!hasSession(cookie)) {
    return fail(
      HTTP_BAD_REQUEST,
      ErrorCode.NoSession,
      '쿠키에 로그인 세션(yanolja_sid)이 없습니다. cookie 헤더 값 전체를 복사해 주세요.',
    );
  }
  return null;
};

/** 업로드·여행 id 길이 상한 (uuid 36자, 야놀자 여행 id 36자) */
const ID_MAX = 64;

/** 쿠키로 야놀자에서 바로 가져오기 { trip } 또는 올린 zip 에서 가져오기 { source: 'file', uploadId, tripId } */
const StartBodySchema = z.union([
  z.object({ trip: TripSummarySchema }),
  z.object({ source: z.literal('file'), uploadId: z.string().min(1).max(ID_MAX), tripId: z.string().min(1).max(ID_MAX) }),
]);
const ChunkBodySchema = z.object({
  uploadId: z.string().min(1).max(ID_MAX),
  index: z.number().int(),
  total: z.number().int(),
  data: z.string(),
});
const PlaceDetailsSchema = z.array(z.object({ label: z.string(), value: z.string() }));
const FinishBodySchema = z.object({ uploadId: z.string().min(1).max(ID_MAX) });

/** 가져올 여행과, 그 사진을 어디서 얻는지 */
interface TripSource {
  readonly trip: NolTrip;
  readonly photoSource: PhotoSource;
}

/** 시작이 오래 걸려 여행을 만들지 않았을 때, 어디서 시간이 걸렸는지 (안내 문구) */
const SLOW_START_REASON = {
  nol: '야놀자에서 일정을 받는 데 시간이 오래 걸려',
  file: '여행을 준비하는 데 시간이 오래 걸려',
} as const;
/** 시작에 실패한 job 줄을 지울 때 호출 제한에 걸리면 잠깐 쉬고 다시 지운다 (creating 줄이 남지 않게). */
const DROP_ATTEMPTS = 3;
const DROP_RETRY_MS = 1_000;
const StepBodySchema = z.object({ jobId: z.string().min(1) });

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const dropCleanly = async (ctx: PluginContext, jobId: string, attempt = 1): Promise<void> => {
  try {
    await dropJob(ctx, jobId);
  } catch (error) {
    if (!isRateLimitError(error) || attempt >= DROP_ATTEMPTS) return;
    await sleep(DROP_RETRY_MS);
    await dropCleanly(ctx, jobId, attempt + 1);
  }
};

export function createPlugin(deps: PluginDeps = {}): ReturnType<typeof definePlugin> {
  const rawUse = (ctx: PluginContext): PluginContext => (deps.wrapCtx ? deps.wrapCtx(ctx) : ctx);
  const now = deps.now ?? Date.now;
  const gapMs = deps.minGapMs ?? DEFAULT_MIN_GAP_MS;
  // db 호출과 TREK 쓰기 호출이 요청을 넘어 각각 100ms(초당 10회) 간격을 지켜, 둘을 합쳐도 초당 20회를 넘지 않게 한다.
  const dbGate = callGate(gapMs);
  const writerGate = callGate(gapMs);
  const use = (ctx: PluginContext): PluginContext => pacedDb(rawUse(ctx), dbGate);
  const writerFor = (ctx: PluginContext): TrekWriter => trekWriterFrom(ctx, { gate: writerGate });
  const getPhoto: typeof fetchPhoto = (url, index) => fetchPhoto(url, index, deps.fetch ?? fetch);

  const nolClient = async (ctx: PluginContext, cookie: string, delayMs?: number): Promise<ReturnType<typeof createNolClient>> => {
    const userAgent = await readSetting(ctx, USER_AGENT_SETTING);
    return createNolClient({
      cookie,
      userAgent: userAgent || undefined,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(delayMs === undefined ? {} : { delayMs }),
    });
  };

  /** 로그인한 사용자 id. 경로는 auth:true 라 늘 있어야 하지만, 없으면 거절한다. */
  const withUser = async (
    req: PluginRequest,
    run: (userId: number) => Promise<PluginResponse>,
  ): Promise<PluginResponse> =>
    req.user ? run(req.user.id) : fail(HTTP_UNAUTHORIZED, ErrorCode.NoUser, '로그인한 사용자만 쓸 수 있습니다.');

  /** 여행을 만들고 작업을 채운다. 중간에 실패하면 job 줄을 지우고, 이미 만든 여행 id 를 알린다. */
  const startImport = async (
    ctx: PluginContext,
    job: JobSummary,
    startedAt: number,
    origin: keyof typeof SLOW_START_REASON,
    load: () => Promise<TripSource>,
  ): Promise<PluginResponse> => {
    const writer = writerFor(ctx);
    const created: { tripId: number | null } = { tripId: null };
    try {
      const source = await load();
      const plan = buildImportPlan(source.trip, {
        namesInDescription: await readFlag(ctx, NAMES_IN_DESCRIPTION_SETTING, true),
      });
      if (now() - startedAt > START_DEADLINE_MS) {
        // 여기서 여행을 만들면 라우트가 끊겨 반쯤 만들어진 여행이 남을 수 있다. 만들지 않고 알린다.
        await dropJob(ctx, job.id);
        return softFail(ErrorCode.TooSlow, {
          message: `${job.title}: ${SLOW_START_REASON[origin]} 여행을 만들지 않았습니다. 다시 시도해 주세요.`,
        });
      }
      created.tripId = await writer.createTrip(plan.trip, plan.days.length);
      const tripId = created.tripId;
      const dayIds = await writer.dayIds(tripId);
      const categoryIds = await writer.categoryIds();
      const tagIds = await writer.tagIds(plan.places.flatMap((place) => place.tags));
      const ops = toOperations(plan, tagIds, source.photoSource);
      await startJob(ctx, job.id, { tripId, ops, skipped: plan.skipped, dayIds, categoryIds, now: now() });
      await writer.setMeta(tripId, META_NOL_TRIP_ID, plan.nolTripId);
      await writer.setMeta(tripId, META_IMPORT_STATUS, 'in_progress');
      return respond(HTTP_OK, {
        ok: true,
        job: { ...job, tripId, status: 'running', done: 0, total: ops.length, error: null },
      });
    } catch (error) {
      await dropCleanly(ctx, job.id);
      const orphan = created.tripId === null ? '' : ` TREK 에 반쯤 만들어진 여행(id ${created.tripId})은 직접 지워 주세요.`;
      ctx.log.warn(`가져오기 시작 실패: ${messageOf(error)}`);
      return failFrom(error, orphan);
    }
  };

  return definePlugin({
    async onLoad(ctx) {
      await migrateJobs(use(ctx));
      await migrateUploads(use(ctx));
    },

    hooks: {
      // TREK 여행 화면은 장소 태그를 보여 주지 않아서(5.1.4), 가져온 장소의 출처·지역·분류를 장소 패널에 줄로 띄운다.
      placeDetailProvider: {
        async getDetails(placeId, rawCtx): Promise<{ label: string; value: string }[]> {
          try {
            const value = await use(rawCtx).meta.get('place', placeId, META_PLACE_DETAILS);
            const details = PlaceDetailsSchema.safeParse(value);
            if (!details.success) return [];
            const showNames = await readFlag(use(rawCtx), NAMES_IN_PANEL_SETTING, false);
            return showNames ? details.data : details.data.filter((detail) => !NAME_LABELS.has(detail.label));
          } catch {
            // 접근할 수 없는 장소 등. 상세 줄은 덤이라 실패해도 조용히 비운다.
            return [];
          }
        },
      },
    },

    // 계정을 지우면 이 플러그인이 둔 그 사람의 가져오기 기록과 올린 파일을 지운다.
    async deleteUserData({ userId }, ctx) {
      await deleteJobsOf(use(ctx), userId);
      await deleteUploadsOf(use(ctx), userId);
    },

    routes: [
      {
        // 쿠키가 들어 있는지와 그 이름들. 값은 보내지 않는다.
        method: 'GET',
        path: '/status',
        auth: true,
        async handler(_req, rawCtx): Promise<PluginResponse> {
          const cookie = await readCookie(use(rawCtx));
          return respond(HTTP_OK, {
            ok: true,
            hasCookie: Boolean(cookie),
            hasSession: hasSession(cookie),
            cookieNames: [...parseCookie(cookie).keys()],
          });
        },
      },
      {
        // 야놀자에 있는 내 여행 목록
        method: 'GET',
        path: '/trips',
        auth: true,
        async handler(_req, rawCtx): Promise<PluginResponse> {
          const ctx = use(rawCtx);
          const cookie = await readCookie(ctx);
          const problem = cookieProblem(cookie);
          if (problem) return problem;
          try {
            const list = await (await nolClient(ctx, cookie)).listTrips();
            return respond(HTTP_OK, { ok: true, ...list });
          } catch (error) {
            ctx.log.warn(`여행 목록 조회 실패: ${messageOf(error)}`);
            return failFrom(error);
          }
        },
      },
      {
        // 내 가져오기 작업들. 여행이 TREK 에서 지워진 작업과 오래 멈춘 시작 줄은 지워서 다시 가져올 수 있게 한다.
        method: 'GET',
        path: '/imports',
        auth: true,
        async handler(req, rawCtx): Promise<PluginResponse> {
          const ctx = use(rawCtx);
          return withUser(req, async (userId) => {
            try {
              const writer = writerFor(ctx);
              await dropStaleCreating(ctx, userId, now());
              const jobs = await listJobs(ctx, userId);
              // TREK 은 동시 호출 수를 제한하므로 하나씩 확인한다.
              const kept = await jobs.reduce<Promise<readonly JobSummary[]>>(async (previous, job) => {
                const list = await previous;
                // 확인이 실패하면(일시 오류·호출 제한) 지우지 않고 남긴다. 다음에 다시 확인한다.
                const exists = job.tripId === null || (await writer.tripExists(job.tripId).catch(() => true));
                if (exists) return [...list, job];
                await dropJob(ctx, job.id);
                return list;
              }, Promise.resolve([]));
              return respond(HTTP_OK, { ok: true, jobs: kept });
            } catch (error) {
              return failFrom(error);
            }
          });
        },
      },
      {
        // 가져오기 시작: 야놀자 조회 → 계획 → TREK 여행 만들기 → 작업 저장
        method: 'POST',
        path: '/import/start',
        auth: true,
        async handler(req, rawCtx): Promise<PluginResponse> {
          const ctx = use(rawCtx);
          return withUser(req, async (userId) => {
            const body = StartBodySchema.safeParse(req.body);
            if (!body.success) return fail(HTTP_BAD_REQUEST, ErrorCode.BadRequest, '가져올 여행 정보가 없습니다.');
            const startedAt = now();
            try {
              if ('source' in body.data) {
                // 올린 zip 에서: 쿠키도, 야놀자 요청도 쓰지 않는다.
                const uploaded = await uploadedTrip(ctx, userId, body.data.uploadId, body.data.tripId);
                if (!uploaded) {
                  return softFail(ErrorCode.BadFile, { message: '올린 파일에서 그 여행을 찾지 못했습니다. 파일을 다시 올려 주세요.' });
                }
                const { uploadId } = body.data;
                const claimed = await claimJob(ctx, userId, uploaded.trip.id, uploaded.trip.title ?? uploaded.trip.id, now());
                if (!claimed.created) return softFail(ErrorCode.AlreadyImported, { job: claimed.job });
                return await startImport(ctx, claimed.job, startedAt, 'file', async () => ({
                  trip: uploaded.trip,
                  photoSource: uploaded.withPhotos ? { kind: 'upload', uploadId } : { kind: 'none' },
                }));
              }
              const { trip } = body.data;
              const cookie = await readCookie(ctx);
              const problem = cookieProblem(cookie);
              if (problem) return problem;
              const claimed = await claimJob(ctx, userId, trip.id, trip.title, now());
              if (!claimed.created) return softFail(ErrorCode.AlreadyImported, { job: claimed.job });
              return await startImport(ctx, claimed.job, startedAt, 'nol', async () => {
                const client = await nolClient(ctx, cookie, deps.nolDelayMs ?? IMPORT_NOL_DELAY_MS);
                return { trip: await client.getTrip(trip), photoSource: { kind: 'fetch' } };
              });
            } catch (error) {
              return failFrom(error);
            }
          });
        },
      },
      {
        // 파일로 가져오기 1: zip 을 base64 조각으로 받는다 (요청 본문 100KB 제한).
        method: 'POST',
        path: '/upload/chunk',
        auth: true,
        async handler(req, rawCtx): Promise<PluginResponse> {
          const ctx = use(rawCtx);
          return withUser(req, async (userId) => {
            const body = ChunkBodySchema.safeParse(req.body);
            if (!body.success) return softFail(ErrorCode.BadUpload, { message: '파일 조각의 모양이 다릅니다.' });
            try {
              await saveChunk(ctx, userId, { id: body.data.uploadId, ...body.data }, now());
              return respond(HTTP_OK, { ok: true });
            } catch (error) {
              return failFrom(error);
            }
          });
        },
      },
      {
        // 파일로 가져오기 2: 조각을 이어 붙여 풀고, 들어 있는 여행 목록을 준다.
        method: 'POST',
        path: '/upload/finish',
        auth: true,
        async handler(req, rawCtx): Promise<PluginResponse> {
          const ctx = use(rawCtx);
          return withUser(req, async (userId) => {
            const body = FinishBodySchema.safeParse(req.body);
            if (!body.success) return softFail(ErrorCode.BadUpload, { message: '올린 파일을 찾지 못했습니다.' });
            try {
              await dropExpiredUploads(ctx, now());
              const result = await finishUpload(ctx, userId, body.data.uploadId, now());
              if (result.kind === 'busy') return softFail(ErrorCode.Busy);
              if (result.kind === 'incomplete') return softFail(ErrorCode.Incomplete, { missing: result.missing });
              if (result.kind === 'invalid') return softFail(ErrorCode.BadFile, { message: result.message });
              return respond(HTTP_OK, { ok: true, withPhotos: result.withPhotos, trips: result.trips });
            } catch (error) {
              return failFrom(error);
            }
          });
        },
      },
      {
        // 가져오기 이어 하기: 시간 예산만큼 작업을 실행한다. 끝나면 건너뛴 항목도 준다.
        method: 'POST',
        path: '/import/step',
        auth: true,
        async handler(req, rawCtx): Promise<PluginResponse> {
          const ctx = use(rawCtx);
          return withUser(req, async (userId) => {
            const body = StepBodySchema.safeParse(req.body);
            if (!body.success) return fail(HTTP_BAD_REQUEST, ErrorCode.BadRequest, '이어 할 가져오기 작업이 없습니다.');
            try {
              const outcome = await runStep(ctx, writerFor(ctx), body.data.jobId, userId, { ...STEP_BUDGET, now }, getPhoto);
              if (outcome.kind === 'no_job') return softFail(ErrorCode.NoJob);
              if (outcome.kind === 'busy') return softFail(ErrorCode.Busy);
              const finished = outcome.job.status === 'done' || outcome.job.status === 'failed';
              const skipped = finished ? ((await loadJob(ctx, outcome.job.id, userId))?.skipped ?? []) : undefined;
              return respond(HTTP_OK, { ok: true, job: outcome.job, ...(skipped ? { skipped } : {}) });
            } catch (error) {
              ctx.log.warn(`가져오기 이어 하기 실패: ${messageOf(error)}`);
              return failFrom(error);
            }
          });
        },
      },
    ],
  });
}

export default createPlugin();
