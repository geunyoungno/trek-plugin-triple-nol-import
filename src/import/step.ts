import type { PluginContext } from 'trek-plugin-sdk';
import type { SkippedItem } from '../trek/plan';
import type { ImportOp } from './ops';
import { fetchPhoto, PhotoSkipError, type PhotoFile } from './photo';
import { uploadExists, uploadedPhoto } from './upload';
import { acquireLease, loadJob, recordOp, releaseLease, type ImportJob, type JobSummary, type OpRecord } from './store';
import { isRateLimitError, META_IMPORT_STATUS, RateLimitedError, type TrekWriter } from './writer';

// 가져오기 작업을 시간 예산 안에서 이어 실행한다 (POST /import/step 한 번).
// TREK 라우트는 30초 안에 끝나야 하고 ctx 호출 수도 제한된다. 그래서 작업 하나를 마칠 때마다 저장하고,
// 예산(시간·작업 수)이 다하면 멈춘다. 화면이 step 을 다시 부르면 저장된 다음 작업부터 한다.

export interface StepBudget {
  readonly timeMs: number;
  readonly maxOps: number;
  /** 이 시간이 지나면 사진 작업은 시작하지 않는다 (사진 하나를 받는 데 최대 4초) */
  readonly photoCutoffMs: number;
  readonly now: () => number;
}

/**
 * TREK 화면은 플러그인 요청을 8초에 끊는다 (TREK client/src/api/client.ts 의 axios timeout, 환경변수로 못 바꾼다).
 * 서버는 끊긴 뒤에도 그 step 을 끝까지 하지만 화면이 멈춰 보이므로, 한 step 을 8초 안에 넉넉히 끝낸다.
 */
const STEP_TIME_MS = 5_000;
/** HANDOFF: 한 번에 호출 100번 안쪽 (작업 하나가 쓰기 1번 + 저장 1번) */
const STEP_MAX_OPS = 80;
/** 사진 받기(최대 4초)를 시작해도 8초 안에 끝나게 */
const PHOTO_CUTOFF_MS = 2_000;
export const STEP_BUDGET: Omit<StepBudget, 'now'> = { timeMs: STEP_TIME_MS, maxOps: STEP_MAX_OPS, photoCutoffMs: PHOTO_CUTOFF_MS };
/** 서버는 라우트를 30초에 끊으므로 그보다 길게. 화면이 닫혀 남은 잠금도 이만큼 지나면 풀린다. */
export const LEASE_MS = 40_000;

export type StepOutcome =
  | { readonly kind: 'ran'; readonly job: JobSummary }
  | { readonly kind: 'busy' }
  | { readonly kind: 'no_job' };

/** 저장이 호출 제한에 걸리면 잠깐 쉬고 다시 한다. 저장을 놓치면 다음 step 이 같은 작업을 또 하게 된다. */
const RECORD_ATTEMPTS = 3;
const RECORD_RETRY_MS = 1_000;
const NO_DAY = 0;

interface RunState {
  readonly job: ImportJob;
  readonly cursor: number;
  readonly placeIds: Readonly<Record<string, number>>;
  readonly skipped: readonly SkippedItem[];
  readonly status: ImportJob['status'];
  readonly error: string | null;
  /** 이번 step 에서 한 작업 수 */
  readonly ran: number;
}

interface OpResult {
  readonly placeId?: { readonly key: string; readonly id: number };
  readonly skipped?: SkippedItem;
  readonly finished?: boolean;
}

interface Deps {
  readonly writer: TrekWriter;
  readonly getPhoto: typeof fetchPhoto;
  /** 올린 zip 에 든 사진. 없으면 PhotoSkipError (파일에 없음 / 업로드가 지워짐). */
  readonly getUploadedPhoto: (uploadId: string, url: string) => Promise<PhotoFile>;
}

/** zip 에 매핑된 사진 파일이 빠져 있을 때 */
const MISSING_IN_FILE = '파일에 없음';
/** 올린 지 24시간이 지나 업로드가 통째로 지워졌을 때 */
const UPLOAD_GONE = '올린 파일이 지워졌습니다 (올린 지 24시간이 지나면 지웁니다)';

type OpOf<TKind extends ImportOp['kind']> = Extract<ImportOp, { kind: TKind }>;
type Handlers = { readonly [TKind in ImportOp['kind']]: (op: OpOf<TKind>, state: RunState, deps: Deps) => Promise<OpResult> };

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const tripIdOf = (state: RunState): number => {
  if (state.job.tripId === null) throw new Error('가져오기 작업에 TREK 여행이 없습니다.');
  return state.job.tripId;
};

/** 건너뛴 항목에 보일 장소 이름. 작업 목록의 장소 작업에서 찾는다. */
const placeLabel = (state: RunState, placeKey: string): string => {
  const place = state.job.ops.find((op): op is OpOf<'place'> => op.kind === 'place' && op.placeKey === placeKey);
  return place?.input.name ?? placeKey;
};

const skippedOn = (day: number, type: string, label: string, reason: string): OpResult => ({
  skipped: { day, type, label, reason },
});

const dayIdOf = (state: RunState, day: number): number | null => state.job.dayIds[String(day)] ?? null;

const HANDLERS: Handlers = {
  place: async (op, state, { writer }) => ({
    placeId: {
      key: op.placeKey,
      id: await writer.createPlace(tripIdOf(state), op.input, state.job.categoryIds[op.category] ?? null, op.tagIds),
    },
  }),
  details: async (op, state, { writer }) => {
    const placeId = state.placeIds[op.placeKey];
    // 장소를 만들지 못했으면 그 장소 작업에서 이미 건너뛴 목록에 남았으니 여기서는 조용히 넘어간다.
    if (placeId !== undefined) await writer.setPlaceDetails(placeId, op.details);
    return {};
  },
  assign: async (op, state, { writer }) => {
    const dayId = dayIdOf(state, op.day);
    const placeId = state.placeIds[op.placeKey];
    if (dayId === null) return skippedOn(op.day, 'ASSIGN', placeLabel(state, op.placeKey), 'TREK 에 그 일차가 없음');
    if (placeId === undefined) return skippedOn(op.day, 'ASSIGN', placeLabel(state, op.placeKey), '장소를 만들지 못함');
    await writer.assign(tripIdOf(state), dayId, placeId, op.notes);
    return {};
  },
  note: async (op, state, { writer }) => {
    const dayId = dayIdOf(state, op.day);
    if (dayId === null) return skippedOn(op.day, 'NOTE', op.text, 'TREK 에 그 일차가 없음');
    await writer.createNote(tripIdOf(state), dayId, { text: op.text, body: op.body, sortOrder: op.sortOrder });
    return {};
  },
  stay: async (op, state, { writer }) => {
    const label = placeLabel(state, op.placeKey);
    const startDayId = dayIdOf(state, op.firstDay);
    const endDayId = dayIdOf(state, op.lastDay);
    const placeId = state.placeIds[op.placeKey];
    if (startDayId === null || endDayId === null) return skippedOn(op.firstDay, 'STAY', label, 'TREK 에 그 일차가 없음');
    if (placeId === undefined) return skippedOn(op.firstDay, 'STAY', label, '장소를 만들지 못함');
    await writer.createStay(tripIdOf(state), placeId, startDayId, endDayId);
    return {};
  },
  flight: async (op, state, { writer }) => {
    await writer.createFlight(tripIdOf(state), op.input);
    return {};
  },
  photo: async (op, state, { writer, getPhoto, getUploadedPhoto }) => {
    try {
      const received = op.uploadId ? await getUploadedPhoto(op.uploadId, op.url) : await getPhoto(op.url, state.cursor);
      const file = op.fileName ? { ...received, name: `${op.fileName}${extensionOf(received.name)}` } : received;
      const placeId = op.placeKey === null ? null : (state.placeIds[op.placeKey] ?? null);
      await writer.attachFile(tripIdOf(state), file, placeId, op.description);
      return {};
    } catch (error) {
      // 사진 하나 때문에 가져오기 전체를 멈추지 않는다. 호출 제한만은 다음 step 에서 다시 한다.
      if (error instanceof RateLimitedError) throw error;
      const reason = error instanceof PhotoSkipError ? error.message : messageOf(error);
      return skippedOn(NO_DAY, 'PHOTO', op.url, `사진: ${reason}`);
    }
  },
  finish: async (_op, state, { writer }) => {
    await writer.setMeta(tripIdOf(state), META_IMPORT_STATUS, 'done');
    return { finished: true };
  },
};

/** 받은 사진 이름의 확장자: 'photo-3.jpg' → '.jpg'. 점이 없으면 빈 문자열. */
const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot);
};

const handle = async (op: ImportOp, state: RunState, deps: Deps): Promise<OpResult> => {
  // op.kind 로 고른 처리기는 그 종류의 작업만 받는다. TypeScript 가 이 짝을 추론하지 못해 넓혀서 부른다.
  const handler = HANDLERS[op.kind] as (op: ImportOp, state: RunState, deps: Deps) => Promise<OpResult>;
  return handler(op, state, deps);
};

const saveRecord = async (ctx: PluginContext, id: string, record: OpRecord, attempt = 1): Promise<void> => {
  try {
    await recordOp(ctx, id, record);
  } catch (error) {
    if (!isRateLimitError(error) || attempt >= RECORD_ATTEMPTS) throw error;
    await sleep(RECORD_RETRY_MS);
    await saveRecord(ctx, id, record, attempt + 1);
  }
};

const summaryOf = (state: RunState): JobSummary => ({
  id: state.job.id,
  nolTripId: state.job.nolTripId,
  title: state.job.title,
  tripId: state.job.tripId,
  status: state.status,
  done: state.cursor,
  total: state.job.total,
  error: state.error,
});

const failed = async (ctx: PluginContext, state: RunState, error: unknown, now: number): Promise<RunState> => {
  const message = messageOf(error);
  await saveRecord(ctx, state.job.id, { cursor: state.cursor, status: 'failed', error: message, now });
  return { ...state, status: 'failed', error: message };
};

const advance = (state: RunState, result: OpResult): RunState => ({
  ...state,
  cursor: state.cursor + 1,
  ran: state.ran + 1,
  placeIds: result.placeId ? { ...state.placeIds, [result.placeId.key]: result.placeId.id } : state.placeIds,
  skipped: result.skipped ? [...state.skipped, result.skipped] : state.skipped,
  status: result.finished ? 'done' : state.status,
});

const runOps = async (ctx: PluginContext, state: RunState, deps: Deps, budget: StepBudget, startedAt: number): Promise<RunState> => {
  const op = state.job.ops[state.cursor];
  const now = budget.now();
  const elapsed = now - startedAt;
  if (!op || state.ran >= budget.maxOps) return state;
  // 첫 작업은 예산과 상관없이 한다. 불러오기·잠금에 시간이 걸려도 step 마다 적어도 하나는 나아가야
  // 같은 자리에서 영원히 멈추지 않는다.
  const firstOfStep = state.ran === 0;
  if (!firstOfStep && elapsed >= budget.timeMs) return state;
  if (!firstOfStep && op.kind === 'photo' && elapsed >= budget.photoCutoffMs) return state;

  const outcome = await handle(op, state, deps).then(
    (result) => ({ ok: true as const, result }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (!outcome.ok) {
    // 호출 제한이면 진행 위치를 그대로 두고 멈춘다. 다음 step 이 이 작업부터 다시 한다.
    return outcome.error instanceof RateLimitedError ? state : failed(ctx, state, outcome.error, now);
  }

  const next = advance(state, outcome.result);
  await saveRecord(ctx, state.job.id, {
    cursor: next.cursor,
    now,
    ...(outcome.result.placeId ? { placeId: outcome.result.placeId } : {}),
    ...(outcome.result.skipped ? { skipped: next.skipped } : {}),
    ...(outcome.result.finished ? { status: 'done' as const, clearOps: true } : {}),
  });
  return next.status === 'done' ? next : runOps(ctx, next, deps, budget, startedAt);
};

/** 실패했던 job 은 running 으로 되돌려 그 작업부터 다시 한다. */
const resumed = async (ctx: PluginContext, job: ImportJob, now: number): Promise<ImportJob> => {
  if (job.status !== 'failed') return job;
  await saveRecord(ctx, job.id, { cursor: job.done, status: 'running', error: null, now });
  return { ...job, status: 'running', error: null };
};

export async function runStep(
  ctx: PluginContext,
  writer: TrekWriter,
  jobId: string,
  userId: number,
  budget: StepBudget,
  getPhoto: typeof fetchPhoto = fetchPhoto,
): Promise<StepOutcome> {
  // 잠금을 먼저 잡고 나서 읽는다. 먼저 읽으면, 그사이 다른 step 이 나아간 뒤의 낡은 진행 위치로
  // 작업을 다시 하게 된다.
  const startedAt = budget.now();
  const lease = await acquireLease(ctx, jobId, userId, startedAt, LEASE_MS);
  if (lease === null) {
    return (await loadJob(ctx, jobId, userId)) ? { kind: 'busy' } : { kind: 'no_job' };
  }
  try {
    const loaded = await loadJob(ctx, jobId, userId);
    if (!loaded) return { kind: 'no_job' };
    if (loaded.status === 'done') return { kind: 'ran', job: loaded };
    // start 가 아직 여행을 만드는 중이다.
    if (loaded.status === 'creating') return { kind: 'busy' };
    const job = await resumed(ctx, loaded, startedAt);
    const initial: RunState = {
      job,
      cursor: job.done,
      placeIds: job.placeIds,
      skipped: job.skipped,
      status: job.status,
      error: job.error,
      ran: 0,
    };
    const getUploadedPhoto = async (uploadId: string, url: string): Promise<PhotoFile> => {
      const photo = await uploadedPhoto(ctx, userId, uploadId, url);
      if (photo) return photo;
      throw new PhotoSkipError((await uploadExists(ctx, userId, uploadId)) ? MISSING_IN_FILE : UPLOAD_GONE);
    };
    return { kind: 'ran', job: summaryOf(await runOps(ctx, initial, { writer, getPhoto, getUploadedPhoto }, budget, startedAt)) };
  } finally {
    // 잠금 풀기가 실패해도 LEASE_MS 가 지나면 풀린다.
    await releaseLease(ctx, jobId, lease).catch(() => undefined);
  }
}
