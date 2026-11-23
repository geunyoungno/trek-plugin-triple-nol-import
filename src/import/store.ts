import { randomUUID } from 'node:crypto';
import type { PluginContext } from 'trek-plugin-sdk';
import { z } from 'zod';
import type { SkippedItem } from '../trek/plan';
import { ImportOpSchema, type ImportOp } from './ops';

// 가져오기 작업(job)을 플러그인 자체 DB(db:own, SQLite)에 둔다.
// - 같은 사용자·야놀자 여행에는 줄이 하나뿐이다 (UNIQUE). start 가 이 줄을 먼저 잡아 두 번 누르기를 막는다.
// - step 은 lease_until 로 실행권을 잡는다. 탭 두 개가 같은 job 을 동시에 돌리지 않게.
// - 작업 하나를 마칠 때마다 진행 위치를 저장한다. 중간에 끊겨도 다음 step 이 그다음 작업부터 한다.
// - 끝나면 작업 목록(ops: 메모·장소 내용 전부)을 지운다. 남는 것은 요약(제목·상태·개수·TREK 여행 id)과
//   건너뛴 항목 목록(일차·종류·이름·이유)뿐이다. 건너뛴 목록은 화면에 다시 보여 주려고 남긴다.
//   계정이 지워지면 deleteUserData 가, TREK 에서 여행을 지우면 /imports 가 줄째 지운다.

export type JobStatus = 'creating' | 'running' | 'failed' | 'done';

export interface JobSummary {
  readonly id: string;
  readonly nolTripId: string;
  readonly title: string;
  readonly tripId: number | null;
  readonly status: JobStatus;
  /** 지금까지 한 작업 수 (= 다음에 할 작업 위치) */
  readonly done: number;
  readonly total: number;
  readonly error: string | null;
}

export interface ImportJob extends JobSummary {
  readonly userId: number;
  readonly ops: readonly ImportOp[];
  readonly skipped: readonly SkippedItem[];
  readonly dayIds: Readonly<Record<string, number>>;
  readonly categoryIds: Readonly<Record<string, number>>;
  readonly placeIds: Readonly<Record<string, number>>;
}

export const JOBS_MIGRATION_ID = 'import-jobs-v1';
const PLACES_MIGRATION_ID = 'import-places-v1';

/** start 가 여행을 만들다 멈춘 'creating' 줄은 이만큼 지나면 버리고 다시 잡을 수 있다 */
const STALE_CREATING_MS = 40_000;
const NO_CHANGE = 0;

const CREATE_JOBS = `CREATE TABLE IF NOT EXISTS import_jobs (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  nol_trip_id TEXT NOT NULL,
  title TEXT NOT NULL,
  trip_id INTEGER,
  status TEXT NOT NULL,
  cursor INTEGER NOT NULL DEFAULT 0,
  total INTEGER NOT NULL DEFAULT 0,
  ops TEXT NOT NULL DEFAULT '[]',
  skipped TEXT NOT NULL DEFAULT '[]',
  day_ids TEXT NOT NULL DEFAULT '{}',
  category_ids TEXT NOT NULL DEFAULT '{}',
  error TEXT,
  lease_until INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, nol_trip_id)
)`;

const CREATE_PLACES = `CREATE TABLE IF NOT EXISTS import_places (
  job_id TEXT NOT NULL,
  place_key TEXT NOT NULL,
  place_id INTEGER NOT NULL,
  PRIMARY KEY (job_id, place_key)
)`;

const SUMMARY_COLUMNS = 'id, nol_trip_id, title, trip_id, status, cursor, total, error';

const StatusSchema = z.enum(['creating', 'running', 'failed', 'done']);

const SummaryRowSchema = z.looseObject({
  id: z.string(),
  nol_trip_id: z.string(),
  title: z.string(),
  trip_id: z.number().nullable(),
  status: StatusSchema,
  cursor: z.number(),
  total: z.number(),
  error: z.string().nullable(),
});

const JobRowSchema = SummaryRowSchema.extend({
  user_id: z.number(),
  ops: z.string(),
  skipped: z.string(),
  day_ids: z.string(),
  category_ids: z.string(),
});

const PlaceRowSchema = z.looseObject({ place_key: z.string(), place_id: z.number() });

const SkippedSchema = z.object({ day: z.number(), type: z.string(), label: z.string(), reason: z.string() });
const IdMapSchema = z.record(z.string(), z.number());

const parseJson = <TSchema extends z.ZodType>(schema: TSchema, text: string): z.infer<TSchema> => schema.parse(JSON.parse(text));

const toSummary = (row: z.infer<typeof SummaryRowSchema>): JobSummary => ({
  id: row.id,
  nolTripId: row.nol_trip_id,
  title: row.title,
  tripId: row.trip_id,
  status: row.status,
  done: row.cursor,
  total: row.total,
  error: row.error,
});

export async function migrateJobs(ctx: PluginContext): Promise<void> {
  await ctx.db.migrate(JOBS_MIGRATION_ID, CREATE_JOBS);
  await ctx.db.migrate(PLACES_MIGRATION_ID, CREATE_PLACES);
}

const findSummary = async (ctx: PluginContext, userId: number, nolTripId: string): Promise<JobSummary | null> => {
  const rows = await ctx.db.query(
    `SELECT ${SUMMARY_COLUMNS} FROM import_jobs WHERE user_id = ? AND nol_trip_id = ?`,
    userId,
    nolTripId,
  );
  const [row] = z.array(SummaryRowSchema).parse(rows);
  return row ? toSummary(row) : null;
};

/** 같은 사용자·야놀자 여행의 줄을 먼저 잡는다. 이미 있으면 그 줄을 돌려준다(created=false). */
export async function claimJob(
  ctx: PluginContext,
  userId: number,
  nolTripId: string,
  title: string,
  now: number,
): Promise<{ readonly created: boolean; readonly job: JobSummary }> {
  const { results } = await ctx.db.tx([
    {
      sql: "DELETE FROM import_jobs WHERE user_id = ? AND nol_trip_id = ? AND status = 'creating' AND updated_at < ?",
      args: [userId, nolTripId, now - STALE_CREATING_MS],
    },
    {
      sql: `INSERT INTO import_jobs (id, user_id, nol_trip_id, title, status, updated_at)
            VALUES (?, ?, ?, ?, 'creating', ?) ON CONFLICT (user_id, nol_trip_id) DO NOTHING`,
      args: [randomUUID(), userId, nolTripId, title, now],
    },
  ]);
  const job = await findSummary(ctx, userId, nolTripId);
  if (!job) throw new Error('가져오기 작업을 만들지 못했습니다.');
  return { created: (results[1]?.changes ?? NO_CHANGE) > NO_CHANGE, job };
}

/** 여행을 만든 뒤 작업 목록을 채우고 running 으로 바꾼다. */
export async function startJob(
  ctx: PluginContext,
  id: string,
  init: {
    readonly tripId: number;
    readonly ops: readonly ImportOp[];
    readonly skipped: readonly SkippedItem[];
    readonly dayIds: Readonly<Record<string, number>>;
    readonly categoryIds: Readonly<Record<string, number>>;
    readonly now: number;
  },
): Promise<void> {
  const { changes } = await ctx.db.exec(
    `UPDATE import_jobs SET trip_id = ?, status = 'running', cursor = 0, total = ?, ops = ?, skipped = ?,
       day_ids = ?, category_ids = ?, error = NULL, updated_at = ? WHERE id = ?`,
    init.tripId,
    init.ops.length,
    JSON.stringify(init.ops),
    JSON.stringify(init.skipped),
    JSON.stringify(init.dayIds),
    JSON.stringify(init.categoryIds),
    init.now,
    id,
  );
  // 오래 멈춘 줄로 보고 다른 시작이 지웠다면 이 시작은 이어 갈 작업이 없다.
  if (changes === NO_CHANGE) throw new Error('가져오기 작업이 사라졌습니다. 다시 시도해 주세요.');
}

/** start 가 여행을 만들다 멈춘 채 오래된 'creating' 줄을 지운다 (화면을 다시 열었을 때 정리용). */
export async function dropStaleCreating(ctx: PluginContext, userId: number, now: number): Promise<void> {
  await ctx.db.exec(
    "DELETE FROM import_jobs WHERE user_id = ? AND status = 'creating' AND updated_at < ?",
    userId,
    now - STALE_CREATING_MS,
  );
}

export async function dropJob(ctx: PluginContext, id: string): Promise<void> {
  await ctx.db.tx([
    { sql: 'DELETE FROM import_places WHERE job_id = ?', args: [id] },
    { sql: 'DELETE FROM import_jobs WHERE id = ?', args: [id] },
  ]);
}

export async function loadJob(ctx: PluginContext, id: string, userId: number): Promise<ImportJob | null> {
  const [row] = z
    .array(JobRowSchema)
    .parse(await ctx.db.query('SELECT * FROM import_jobs WHERE id = ? AND user_id = ?', id, userId));
  if (!row) return null;
  const places = z
    .array(PlaceRowSchema)
    .parse(await ctx.db.query('SELECT place_key, place_id FROM import_places WHERE job_id = ?', id));
  return {
    ...toSummary(row),
    userId: row.user_id,
    ops: parseJson(z.array(ImportOpSchema), row.ops),
    skipped: parseJson(z.array(SkippedSchema), row.skipped),
    dayIds: parseJson(IdMapSchema, row.day_ids),
    categoryIds: parseJson(IdMapSchema, row.category_ids),
    placeIds: Object.fromEntries(places.map((place) => [place.place_key, place.place_id])),
  };
}

/** 작업 목록 열은 읽지 않는다 (목록 화면용). 최근 것부터. */
export async function listJobs(ctx: PluginContext, userId: number): Promise<readonly JobSummary[]> {
  const rows = await ctx.db.query(
    `SELECT ${SUMMARY_COLUMNS} FROM import_jobs WHERE user_id = ? ORDER BY updated_at DESC`,
    userId,
  );
  return z.array(SummaryRowSchema).parse(rows).map(toSummary);
}

/** 잠금이 없거나 지났을 때만 잡는다. 잡았으면 그 잠금 값(풀 때 쓴다), 못 잡았으면 null. */
export async function acquireLease(
  ctx: PluginContext,
  id: string,
  userId: number,
  now: number,
  leaseMs: number,
): Promise<number | null> {
  const leaseUntil = now + leaseMs;
  const { changes } = await ctx.db.exec(
    'UPDATE import_jobs SET lease_until = ? WHERE id = ? AND user_id = ? AND (lease_until IS NULL OR lease_until < ?)',
    leaseUntil,
    id,
    userId,
    now,
  );
  return changes > NO_CHANGE ? leaseUntil : null;
}

/** 자기가 잡은 잠금일 때만 푼다. 내 잠금이 지나 다른 step 이 새로 잡았으면 그대로 둔다. */
export async function releaseLease(ctx: PluginContext, id: string, leaseUntil: number): Promise<void> {
  await ctx.db.exec('UPDATE import_jobs SET lease_until = NULL WHERE id = ? AND lease_until = ?', id, leaseUntil);
}

export interface OpRecord {
  readonly cursor: number;
  readonly now: number;
  readonly placeId?: { readonly key: string; readonly id: number };
  readonly skipped?: readonly SkippedItem[];
  readonly status?: JobStatus;
  readonly error?: string | null;
  /** 다 끝났을 때 작업 목록을 비운다 */
  readonly clearOps?: boolean;
}

/** 작업 하나의 결과를 한 번의 tx 로 저장한다. */
export async function recordOp(ctx: PluginContext, id: string, change: OpRecord): Promise<void> {
  const sets = [
    { column: 'cursor', value: change.cursor },
    { column: 'updated_at', value: change.now },
    ...(change.skipped ? [{ column: 'skipped', value: JSON.stringify(change.skipped) }] : []),
    ...(change.status ? [{ column: 'status', value: change.status }] : []),
    ...(change.error !== undefined ? [{ column: 'error', value: change.error }] : []),
    ...(change.clearOps ? [{ column: 'ops', value: '[]' }] : []),
  ];
  await ctx.db.tx([
    {
      sql: `UPDATE import_jobs SET ${sets.map((set) => `${set.column} = ?`).join(', ')} WHERE id = ?`,
      args: [...sets.map((set) => set.value), id],
    },
    ...(change.placeId
      ? [
          {
            sql: 'INSERT OR REPLACE INTO import_places (job_id, place_key, place_id) VALUES (?, ?, ?)',
            args: [id, change.placeId.key, change.placeId.id],
          },
        ]
      : []),
  ]);
}

/** 계정을 지울 때 (deleteUserData). */
export async function deleteJobsOf(ctx: PluginContext, userId: number): Promise<void> {
  await ctx.db.tx([
    { sql: 'DELETE FROM import_places WHERE job_id IN (SELECT id FROM import_jobs WHERE user_id = ?)', args: [userId] },
    { sql: 'DELETE FROM import_jobs WHERE user_id = ?', args: [userId] },
  ]);
}
