import type { PluginContext } from 'trek-plugin-sdk';
import { z } from 'zod';
import { BundleError, NolTripSchema, readBundle, type BundleSummary } from '../archive/bundle';
import type { NolTrip } from '../nol/parse';
import type { PhotoFile } from './photo';

// "파일로 가져오기" 의 업로드 저장소 (플러그인 전용 DB).
// TREK 은 플러그인 요청 본문을 100KB 로 막아서 (server bootstrap.ts), 화면은 zip 을 base64 로 잘라 보내기만 한다.
// 조각을 모아 두었다가 finish 때 이어 붙여 풀고, 여행·사진을 표에 둔다. 가져오기는 여기서 읽는다.
// 업로드는 사용자별로 나누고, 24시간이 지나면 통째로 지운다 (사진 원본이 들어 있어 오래 두지 않는다).

export const MAX_CHUNK_CHARS = 60_000;
/**
 * 30MB (30 × 1024 × 1024). TREK 은 플러그인 프로세스를 메모리(RSS 300MB, 힙 192MB)로 끊고 플러그인 DB 를 256MB 로
 * 막는다 (server plugin-supervisor.ts, plugin-data.service.ts). 풀 때 zip·항목·base64 가 함께 메모리에 올라
 * 크기의 몇 배를 쓰므로 여유를 크게 둔다. 사진 포함 18개 여행이 이보다 크면 여행을 나눠 내보낸다.
 */
export const MAX_UPLOAD_BYTES = 31_457_280;
/** 24시간 */
export const UPLOAD_TTL_MS = 86_400_000;

/** base64 는 3바이트를 4글자로 쓴다 */
const BASE64_BYTES = 3;
const BASE64_CHARS = 4;
const MAX_TOTAL_CHUNKS = Math.ceil(((MAX_UPLOAD_BYTES / BASE64_BYTES) * BASE64_CHARS) / MAX_CHUNK_CHARS);
/** TREK 의 db.tx 는 한 번에 100문장까지 */
const TX_BATCH = 90;
/** 사진 행은 크니 한 tx 에 몇 장씩만 (IPC 로 한꺼번에 큰 값을 보내지 않으려고) */
const PHOTO_BATCH = 4;
/** 조각을 이만큼씩 읽어 이어 붙인다 (한 번에 전부 읽어 들이지 않으려고) */
const CHUNK_PAGE = 16;
const NO_CHANGE = 0;
const FIRST_INDEX = 0;

export class UploadError extends Error {
  override readonly name = 'UploadError';
}

export type FinishResult =
  | { readonly kind: 'ok'; readonly withPhotos: boolean; readonly trips: readonly BundleSummary[] }
  | { readonly kind: 'incomplete'; readonly missing: readonly number[] }
  | { readonly kind: 'invalid'; readonly message: string }
  /** 다른 요청이 이 업로드를 푸는 중이다 (화면이 8초에 끊겨 다시 부른 경우). 조금 뒤 다시 부르면 된다. */
  | { readonly kind: 'busy' };

/**
 * 푸는 동안 걸어 두는 잠금. TREK 은 라우트를 30초에 끊으므로 그보다 길게 잡아,
 * 끊겨 멈춘 풀기도 이 시간이 지나면 다시 풀 수 있게 한다.
 */
export const UNPACK_LEASE_MS = 40_000;

const MIGRATIONS: readonly (readonly [string, string])[] = [
  [
    'uploads-v1',
    `CREATE TABLE IF NOT EXISTS uploads (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, total INTEGER NOT NULL, status TEXT NOT NULL,
      with_photos INTEGER NOT NULL DEFAULT 0, error TEXT, created_at INTEGER NOT NULL)`,
  ],
  [
    'upload-chunks-v1',
    'CREATE TABLE IF NOT EXISTS upload_chunks (upload_id TEXT NOT NULL, idx INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY (upload_id, idx))',
  ],
  [
    'upload-trips-v1',
    `CREATE TABLE IF NOT EXISTS upload_trips (upload_id TEXT NOT NULL, trip_id TEXT NOT NULL, position INTEGER NOT NULL,
      title TEXT, start_date TEXT, end_date TEXT, json TEXT NOT NULL, PRIMARY KEY (upload_id, trip_id))`,
  ],
  [
    'upload-photos-v1',
    `CREATE TABLE IF NOT EXISTS upload_photos (upload_id TEXT NOT NULL, url TEXT NOT NULL, name TEXT NOT NULL,
      mimetype TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (upload_id, url))`,
  ],
  ['uploads-unpack-v1', 'ALTER TABLE uploads ADD COLUMN unpack_until INTEGER'],
];

const UploadRowSchema = z.looseObject({
  id: z.string(),
  user_id: z.number(),
  total: z.number(),
  status: z.enum(['receiving', 'ready', 'invalid']),
  with_photos: z.number(),
  error: z.string().nullable(),
});
const IndexRowSchema = z.looseObject({ idx: z.number() });
const DataRowSchema = z.looseObject({ data: z.string() });
const TripRowSchema = z.looseObject({
  trip_id: z.string(),
  title: z.string().nullable(),
  start_date: z.string().nullable(),
  end_date: z.string().nullable(),
});
const JsonRowSchema = z.looseObject({ json: z.string(), with_photos: z.number() });
const PhotoRowSchema = z.looseObject({ name: z.string(), mimetype: z.string(), data: z.string() });

export async function migrateUploads(ctx: PluginContext): Promise<void> {
  await MIGRATIONS.reduce(async (previous, [id, sql]) => {
    await previous;
    await ctx.db.migrate(id, sql);
  }, Promise.resolve());
}

/** 이 사용자의 업로드 줄 (없거나 남의 것이면 null) */
const ownUpload = async (ctx: PluginContext, userId: number, uploadId: string): Promise<z.infer<typeof UploadRowSchema> | null> => {
  const [row] = z
    .array(UploadRowSchema)
    .parse(await ctx.db.query('SELECT * FROM uploads WHERE id = ? AND user_id = ?', uploadId, userId));
  return row ?? null;
};

export async function saveChunk(
  ctx: PluginContext,
  userId: number,
  upload: { readonly id: string; readonly index: number; readonly total: number; readonly data: string },
  now: number,
): Promise<void> {
  if (upload.data.length > MAX_CHUNK_CHARS) throw new UploadError(`조각이 너무 큽니다 (최대 ${MAX_CHUNK_CHARS}자)`);
  if (upload.total < 1 || upload.total > MAX_TOTAL_CHUNKS) throw new UploadError('파일이 너무 크거나 조각 수가 이상합니다 (최대 30MB)');
  if (upload.index < FIRST_INDEX || upload.index >= upload.total) throw new UploadError('조각 번호가 범위 밖입니다');

  const { changes } = await ctx.db.exec(
    "INSERT INTO uploads (id, user_id, total, status, created_at) VALUES (?, ?, ?, 'receiving', ?) ON CONFLICT (id) DO NOTHING",
    upload.id,
    userId,
    upload.total,
    now,
  );
  if (changes > NO_CHANGE) {
    // 새 업로드를 시작하면 기한 지난 업로드와 이 사용자의 이전 업로드를 지운다. DB 가 차지 않게, 사람마다 하나만.
    await dropExpiredUploads(ctx, now);
    await dropUploads(ctx, 'user_id = ? AND id <> ?', [userId, upload.id]);
  }
  const row = await ownUpload(ctx, userId, upload.id);
  if (!row || row.total !== upload.total || row.status !== 'receiving') {
    throw new UploadError('이 업로드에는 조각을 보탤 수 없습니다. 파일을 처음부터 다시 올려 주세요.');
  }
  await ctx.db.exec(
    'INSERT OR REPLACE INTO upload_chunks (upload_id, idx, data) VALUES (?, ?, ?)',
    upload.id,
    upload.index,
    upload.data,
  );
}

const readySummaries = async (ctx: PluginContext, uploadId: string): Promise<readonly BundleSummary[]> =>
  z
    .array(TripRowSchema)
    .parse(
      await ctx.db.query('SELECT trip_id, title, start_date, end_date FROM upload_trips WHERE upload_id = ? ORDER BY position', uploadId),
    )
    .map((row) => ({ id: row.trip_id, title: row.title, startDate: row.start_date, endDate: row.end_date }));

/** 문장이 많으면 나눠 실행한다 (TREK 의 tx 상한, 큰 값은 더 잘게). */
const runBatches = async (ctx: PluginContext, ops: readonly { sql: string; args: unknown[] }[], size = TX_BATCH): Promise<void> => {
  const batches = Array.from({ length: Math.ceil(ops.length / size) }, (_, index) => ops.slice(index * size, (index + 1) * size));
  await batches.reduce(async (previous, batch) => {
    await previous;
    await ctx.db.tx([...batch]);
  }, Promise.resolve());
};

/** base64 4글자가 3바이트다. 조각 경계가 4의 배수가 아니어도 되게 남는 글자를 다음으로 넘긴다. */
const BASE64_GROUP = 4;

/** 조각을 몇 개씩 읽어 바이트로 바꿔 이어 붙인다. 문자열 전체를 한 번에 만들지 않으려고. */
const assemble = async (ctx: PluginContext, uploadId: string, total: number): Promise<Buffer> => {
  const pages = Array.from({ length: Math.ceil(total / CHUNK_PAGE) }, (_, index) => index * CHUNK_PAGE);
  const { parts, carry } = await pages.reduce<Promise<{ parts: readonly Buffer[]; carry: string }>>(async (previous, offset) => {
    const state = await previous;
    const text =
      state.carry +
      z
        .array(DataRowSchema)
        .parse(
          await ctx.db.query('SELECT data FROM upload_chunks WHERE upload_id = ? ORDER BY idx LIMIT ? OFFSET ?', uploadId, CHUNK_PAGE, offset),
        )
        .map((chunk) => chunk.data)
        .join('');
    const whole = text.length - (text.length % BASE64_GROUP);
    return { parts: [...state.parts, Buffer.from(text.slice(0, whole), 'base64')], carry: text.slice(whole) };
  }, Promise.resolve({ parts: [], carry: '' }));
  return Buffer.concat([...parts, Buffer.from(carry, 'base64')]);
};

const markInvalid = async (ctx: PluginContext, uploadId: string, message: string): Promise<FinishResult> => {
  await ctx.db.tx([
    { sql: "UPDATE uploads SET status = 'invalid', error = ?, unpack_until = NULL WHERE id = ?", args: [message, uploadId] },
    { sql: 'DELETE FROM upload_chunks WHERE upload_id = ?', args: [uploadId] },
  ]);
  return { kind: 'invalid', message };
};

/** 조각을 이어 붙여 풀고 여행·사진을 둔다. 이미 풀었으면 같은 결과를 다시 준다. */
/** 다 풀었거나 풀지 못한 업로드의 결과. 아직 받는 중이면 null. */
const settled = async (ctx: PluginContext, row: z.infer<typeof UploadRowSchema>): Promise<FinishResult | null> => {
  if (row.status === 'invalid') return { kind: 'invalid', message: row.error ?? '올린 파일을 읽지 못했습니다.' };
  if (row.status === 'ready') return { kind: 'ok', withPhotos: row.with_photos > NO_CHANGE, trips: await readySummaries(ctx, row.id) };
  return null;
};

/** 푸는 잠금을 잡는다. 이미 다른 요청이 잡고 있으면 false. */
const claimUnpack = async (ctx: PluginContext, userId: number, uploadId: string, now: number): Promise<boolean> => {
  const { changes } = await ctx.db.exec(
    `UPDATE uploads SET unpack_until = ?
     WHERE id = ? AND user_id = ? AND status = 'receiving' AND (unpack_until IS NULL OR unpack_until < ?)`,
    now + UNPACK_LEASE_MS,
    uploadId,
    userId,
    now,
  );
  return changes > NO_CHANGE;
};

const releaseUnpack = async (ctx: PluginContext, uploadId: string): Promise<void> => {
  await ctx.db.exec('UPDATE uploads SET unpack_until = NULL WHERE id = ?', uploadId);
};

/** 잠금을 잡은 뒤에 조각을 확인하고 푼다 (잡기 전에 보면 다른 요청이 지우는 중인 조각을 빠졌다고 볼 수 있다). */
const unpack = async (ctx: PluginContext, uploadId: string, total: number): Promise<FinishResult> => {
  const present = new Set(
    z
      .array(IndexRowSchema)
      .parse(await ctx.db.query('SELECT idx FROM upload_chunks WHERE upload_id = ?', uploadId))
      .map((chunk) => chunk.idx),
  );
  const missing = Array.from({ length: total }, (_, index) => index).filter((index) => !present.has(index));
  if (missing.length) return { kind: 'incomplete', missing };

  const archive = await assemble(ctx, uploadId, total);
  // 다 읽었으면 조각은 바로 지운다 (풀어 둔 여행·사진과 함께 DB 를 두 배로 쓰지 않게).
  await ctx.db.exec('DELETE FROM upload_chunks WHERE upload_id = ?', uploadId);
  const bundle = ((): ReturnType<typeof readBundle> | string => {
    try {
      return readBundle(archive);
    } catch (error) {
      if (error instanceof BundleError) return error.message;
      throw error;
    }
  })();
  if (typeof bundle === 'string') return markInvalid(ctx, uploadId, bundle);

  await runBatches(
    ctx,
    bundle.trips.map((item, position) => ({
      sql: 'INSERT OR REPLACE INTO upload_trips (upload_id, trip_id, position, title, start_date, end_date, json) VALUES (?, ?, ?, ?, ?, ?, ?)',
      args: [uploadId, item.trip.id, position, item.trip.title, item.trip.startDate, item.trip.endDate, JSON.stringify(item.trip)],
    })),
  );
  await runBatches(
    ctx,
    bundle.trips.flatMap((item) =>
      Object.entries(item.photos).map(([url, photo]) => ({
        sql: 'INSERT OR REPLACE INTO upload_photos (upload_id, url, name, mimetype, data) VALUES (?, ?, ?, ?, ?)',
        args: [uploadId, url, photo.name, photo.mimetype, photo.contentBase64],
      })),
    ),
    PHOTO_BATCH,
  );
  await ctx.db.exec(
    "UPDATE uploads SET status = 'ready', with_photos = ?, unpack_until = NULL WHERE id = ?",
    bundle.withPhotos ? 1 : 0,
    uploadId,
  );
  return { kind: 'ok', withPhotos: bundle.withPhotos, trips: bundle.summaries };
};

export async function finishUpload(ctx: PluginContext, userId: number, uploadId: string, now = Date.now()): Promise<FinishResult> {
  const row = await ownUpload(ctx, userId, uploadId);
  if (!row) return { kind: 'invalid', message: '올린 파일을 찾지 못했습니다. 처음부터 다시 올려 주세요.' };
  const done = await settled(ctx, row);
  if (done) return done;
  if (!(await claimUnpack(ctx, userId, uploadId, now))) {
    // 잡지 못한 사이에 다른 요청이 끝냈을 수 있다.
    const latest = await ownUpload(ctx, userId, uploadId);
    return (latest && (await settled(ctx, latest))) ?? { kind: 'busy' };
  }
  try {
    const result = await unpack(ctx, uploadId, row.total);
    if (result.kind === 'incomplete') await releaseUnpack(ctx, uploadId);
    return result;
  } catch (error) {
    await releaseUnpack(ctx, uploadId);
    throw error;
  }
}


/** 올린 여행 하나와 묶음의 사진 포함 여부. 남의 업로드거나 없으면 null. */
export async function uploadedTrip(
  ctx: PluginContext,
  userId: number,
  uploadId: string,
  tripId: string,
): Promise<{ readonly trip: NolTrip; readonly withPhotos: boolean } | null> {
  const [row] = z
    .array(JsonRowSchema)
    .parse(
      await ctx.db.query(
        `SELECT t.json, u.with_photos FROM upload_trips t JOIN uploads u ON u.id = t.upload_id
         WHERE t.upload_id = ? AND t.trip_id = ? AND u.user_id = ? AND u.status = 'ready'`,
        uploadId,
        tripId,
        userId,
      ),
    );
  return row ? { trip: NolTripSchema.parse(JSON.parse(row.json)), withPhotos: row.with_photos > NO_CHANGE } : null;
}

/** 이 사용자의 업로드가 아직 있는지 (24시간이 지나 지워졌는지 가려내려고) */
export async function uploadExists(ctx: PluginContext, userId: number, uploadId: string): Promise<boolean> {
  return (await ownUpload(ctx, userId, uploadId)) !== null;
}

export async function uploadedPhoto(ctx: PluginContext, userId: number, uploadId: string, url: string): Promise<PhotoFile | null> {
  const [row] = z
    .array(PhotoRowSchema)
    .parse(
      await ctx.db.query(
        `SELECT p.name, p.mimetype, p.data FROM upload_photos p JOIN uploads u ON u.id = p.upload_id
         WHERE p.upload_id = ? AND p.url = ? AND u.user_id = ?`,
        uploadId,
        url,
        userId,
      ),
    );
  return row ? { name: row.name, mimetype: row.mimetype, contentBase64: row.data } : null;
}

/** where 에 맞는 업로드를 딸린 조각·여행·사진과 함께 지운다. where 는 이 파일 안의 고정 문장만 넘긴다. */
const dropUploads = async (ctx: PluginContext, where: string, args: readonly unknown[]): Promise<void> => {
  const ids = `SELECT id FROM uploads WHERE ${where}`;
  await ctx.db.tx([
    { sql: `DELETE FROM upload_chunks WHERE upload_id IN (${ids})`, args: [...args] },
    { sql: `DELETE FROM upload_trips WHERE upload_id IN (${ids})`, args: [...args] },
    { sql: `DELETE FROM upload_photos WHERE upload_id IN (${ids})`, args: [...args] },
    { sql: `DELETE FROM uploads WHERE ${where}`, args: [...args] },
  ]);
};

export async function dropExpiredUploads(ctx: PluginContext, now: number): Promise<void> {
  await dropUploads(ctx, 'created_at < ?', [now - UPLOAD_TTL_MS]);
}

/** 계정을 지울 때 (deleteUserData) */
export async function deleteUploadsOf(ctx: PluginContext, userId: number): Promise<void> {
  await dropUploads(ctx, 'user_id = ?', [userId]);
}
