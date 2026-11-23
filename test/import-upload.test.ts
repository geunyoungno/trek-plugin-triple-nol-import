import { createMockHost } from 'trek-plugin-sdk/testing';
import type { PluginContext } from 'trek-plugin-sdk';
import { beforeEach, describe, expect, test } from 'vitest';
import { buildBundle, photoUrlsOf } from '../src/archive/bundle';
import {
  dropExpiredUploads,
  finishUpload,
  MAX_CHUNK_CHARS,
  migrateUploads,
  saveChunk,
  UPLOAD_TTL_MS,
  UploadError,
  uploadedPhoto,
  uploadedTrip,
} from '../src/import/upload';
import { fakeTrip } from './helpers/fake-trips';
import { IMPORT_GRANTS } from './helpers/grants';
import { withSqlite } from './helpers/sqlite-db';

// 화면이 zip 을 base64 로 잘라 보내면, 서버가 이어 붙여 풀어 둔다 (TREK 요청 본문 100KB 제한).

const ME = 1;
const OTHER = 2;
const NOW = 1_000_000;
const UPLOAD_ID = '6fc766a0-d735-479c-800e-f9139cd87213';
const PIECES = 3;
const SECOND = 1;
const AFTER_TTL = NOW + UPLOAD_TTL_MS + 1;

const danang = fakeTrip('danang-day1.json');
const photoUrl = photoUrlsOf(danang)[0] ?? '';
const photo = { name: 'photo-0.jpg', mimetype: 'image/jpeg', contentBase64: Buffer.from('jpeg').toString('base64') };

/** base64 를 n 조각으로 */
const split = (text: string, pieces: number): readonly string[] => {
  const size = Math.ceil(text.length / pieces);
  return Array.from({ length: pieces }, (_, index) => text.slice(index * size, (index + 1) * size));
};

const bundleText = (withPhoto: boolean): string =>
  buildBundle([{ trip: danang, photos: withPhoto ? { [photoUrl]: photo } : {} }], '2026-11-23T00:00:00.000Z').toString('base64');

describe('업로드 저장소', () => {
  const state: { ctx: PluginContext } = { ctx: createMockHost().ctx };

  beforeEach(async () => {
    state.ctx = withSqlite(createMockHost({ grants: [...IMPORT_GRANTS], actingUserId: ME }).ctx);
    await migrateUploads(state.ctx);
  });

  const send = async (text: string, skip: readonly number[] = [], userId = ME): Promise<void> => {
    const pieces = split(text, PIECES);
    await pieces.reduce(async (previous, data, index) => {
      await previous;
      if (!skip.includes(index)) await saveChunk(state.ctx, userId, { id: UPLOAD_ID, index, total: pieces.length, data }, NOW);
    }, Promise.resolve());
  };

  test('조각을 모두 보내고 finish 하면 여행 목록이 나오고, 여행과 사진을 읽을 수 있다', async () => {
    await send(bundleText(true));
    expect(await finishUpload(state.ctx, ME, UPLOAD_ID)).toEqual({
      kind: 'ok',
      withPhotos: true,
      trips: [{ id: danang.id, title: danang.title, startDate: danang.startDate, endDate: danang.endDate }],
    });
    expect(await uploadedTrip(state.ctx, ME, UPLOAD_ID, danang.id)).toEqual({ trip: danang, withPhotos: true });
    expect(await uploadedPhoto(state.ctx, ME, UPLOAD_ID, photoUrl)).toEqual(photo);
  });

  test('조각이 빠지면 incomplete 와 빠진 번호, 다시 보내면 ok', async () => {
    const text = bundleText(false);
    await send(text, [SECOND]);
    expect(await finishUpload(state.ctx, ME, UPLOAD_ID)).toEqual({ kind: 'incomplete', missing: [SECOND] });
    await send(text);
    expect(await finishUpload(state.ctx, ME, UPLOAD_ID)).toMatchObject({ kind: 'ok', withPhotos: false });
  });

  test('zip 이 아니면 invalid', async () => {
    await send(Buffer.from('not a zip').toString('base64'));
    expect(await finishUpload(state.ctx, ME, UPLOAD_ID)).toMatchObject({ kind: 'invalid' });
  });

  test.each([
    { name: '조각이 너무 큼', chunk: { index: 0, total: 1, data: 'A'.repeat(MAX_CHUNK_CHARS + 1) } },
    { name: '번호가 범위 밖', chunk: { index: PIECES, total: PIECES, data: 'AA==' } },
    { name: '조각 수가 0', chunk: { index: 0, total: 0, data: 'AA==' } },
  ])('$name 은 UploadError', async ({ chunk }) => {
    await expect(saveChunk(state.ctx, ME, { id: UPLOAD_ID, ...chunk }, NOW)).rejects.toBeInstanceOf(UploadError);
  });

  test('다른 사용자의 업로드에는 조각을 보탤 수도, 읽을 수도 없다', async () => {
    await send(bundleText(false));
    await finishUpload(state.ctx, ME, UPLOAD_ID);
    await expect(saveChunk(state.ctx, OTHER, { id: UPLOAD_ID, index: 0, total: PIECES, data: 'AA==' }, NOW)).rejects.toBeInstanceOf(
      UploadError,
    );
    expect(await uploadedTrip(state.ctx, OTHER, UPLOAD_ID, danang.id)).toBeNull();
    expect(await finishUpload(state.ctx, OTHER, UPLOAD_ID)).toMatchObject({ kind: 'invalid' });
  });

  test('24시간 지난 업로드는 지워진다', async () => {
    await send(bundleText(true));
    await finishUpload(state.ctx, ME, UPLOAD_ID);
    await dropExpiredUploads(state.ctx, AFTER_TTL);
    expect(await uploadedTrip(state.ctx, ME, UPLOAD_ID, danang.id)).toBeNull();
    expect(await uploadedPhoto(state.ctx, ME, UPLOAD_ID, photoUrl)).toBeNull();
  });
});
