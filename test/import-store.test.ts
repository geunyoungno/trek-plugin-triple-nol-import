import { createMockHost } from 'trek-plugin-sdk/testing';
import type { PluginContext } from 'trek-plugin-sdk';
import { beforeEach, describe, expect, test } from 'vitest';
import {
  acquireLease,
  claimJob,
  deleteJobsOf,
  listJobs,
  loadJob,
  migrateJobs,
  recordOp,
  startJob,
} from '../src/import/store';
import type { ImportOp } from '../src/import/ops';
import { IMPORT_GRANTS } from './helpers/grants';
import { withSqlite } from './helpers/sqlite-db';

const ME = 1;
const OTHER = 2;
const NOW = 1_000_000;
const LEASE_MS = 40_000;
const TRIP_ID = 7;
const PLACE_ID = 100;
const STALE_GAP = 60_000;
const DAY_ID = 10;
const AFTER_PLACE = 1;
const AFTER_FINISH = 2;
/** 내 잠금이 풀린 뒤에도, 남의 job 에는 잠금을 걸 수 없다 */
const MUCH_LATER = NOW + LEASE_MS + LEASE_MS + AFTER_FINISH;

const OPS: readonly ImportOp[] = [
  { kind: 'place', placeKey: 'poi:a', category: 'Other', input: { name: 'A', description: null, lat: 1, lng: 1, website: null, opening_hours: null } },
  { kind: 'finish' },
];

const newCtx = (): PluginContext =>
  withSqlite(createMockHost({ grants: [...IMPORT_GRANTS], actingUserId: ME }).ctx);

describe('가져오기 작업 저장소', () => {
  const state: { ctx: PluginContext } = { ctx: newCtx() };

  beforeEach(async () => {
    state.ctx = newCtx();
    await migrateJobs(state.ctx);
  });

  const started = async (userId = ME): Promise<string> => {
    const { job } = await claimJob(state.ctx, userId, 'nol-1', '다낭 여행', NOW);
    await startJob(state.ctx, job.id, { tripId: TRIP_ID, ops: OPS, skipped: [], dayIds: { '1': DAY_ID }, categoryIds: {}, now: NOW });
    return job.id;
  };

  test('같은 사용자·여행으로 두 번 잡으면 두 번째는 created=false 이고 같은 job', async () => {
    const first = await claimJob(state.ctx, ME, 'nol-1', '다낭 여행', NOW);
    const second = await claimJob(state.ctx, ME, 'nol-1', '다낭 여행', NOW);
    expect(first.created).toBe(true);
    expect(second).toEqual({ created: false, job: first.job });
  });

  test('오래 멈춘 creating 줄은 다시 잡을 수 있다', async () => {
    await claimJob(state.ctx, ME, 'nol-1', '다낭 여행', NOW);
    const later = await claimJob(state.ctx, ME, 'nol-1', '다낭 여행', NOW + STALE_GAP);
    expect(later.created).toBe(true);
  });

  test('다른 사용자의 job 은 loadJob·listJobs 에 나오지 않는다', async () => {
    const id = await started(ME);
    expect(await loadJob(state.ctx, id, OTHER)).toBeNull();
    expect(await listJobs(state.ctx, OTHER)).toEqual([]);
    expect(await listJobs(state.ctx, ME)).toEqual([
      { id, nolTripId: 'nol-1', title: '다낭 여행', tripId: TRIP_ID, status: 'running', done: 0, total: OPS.length, error: null },
    ]);
  });

  test('acquireLease 는 잠금이 살아 있으면 false, 지나면 true', async () => {
    const id = await started();
    expect(await acquireLease(state.ctx, id, ME, NOW, LEASE_MS)).toBe(true);
    expect(await acquireLease(state.ctx, id, ME, NOW + 1, LEASE_MS)).toBe(false);
    expect(await acquireLease(state.ctx, id, ME, NOW + LEASE_MS + 1, LEASE_MS)).toBe(true);
    expect(await acquireLease(state.ctx, id, OTHER, MUCH_LATER, LEASE_MS)).toBe(false);
  });

  test('recordOp 한 만큼 진행 위치와 장소 id 가 저장되고, 끝나면 작업 목록을 비운다', async () => {
    const id = await started();
    await recordOp(state.ctx, id, { cursor: AFTER_PLACE, placeId: { key: 'poi:a', id: PLACE_ID }, now: NOW });
    expect(await loadJob(state.ctx, id, ME)).toMatchObject({ done: AFTER_PLACE, placeIds: { 'poi:a': PLACE_ID }, ops: OPS });
    await recordOp(state.ctx, id, { cursor: AFTER_FINISH, status: 'done', clearOps: true, now: NOW });
    expect(await loadJob(state.ctx, id, ME)).toMatchObject({ status: 'done', done: AFTER_FINISH, total: OPS.length, ops: [] });
  });

  test('deleteJobsOf 는 그 사용자의 job 만 지운다', async () => {
    await started(ME);
    await started(OTHER);
    await deleteJobsOf(state.ctx, ME);
    expect(await listJobs(state.ctx, ME)).toEqual([]);
    expect(await listJobs(state.ctx, OTHER)).toHaveLength(1);
  });
});
