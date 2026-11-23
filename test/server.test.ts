import { createMockHost } from 'trek-plugin-sdk/testing';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import plugin from '../src/server/index';
import { IMPORT_GRANTS } from './helpers/grants';

// 플러그인 진입점을 TREK 없이 돌려 본다. 야놀자로 실제 요청이 나가는 경로는 여기서 다루지 않는다
// (조회 동작은 client.test.ts 가 가짜 서버로 확인한다).

const SECRET_VALUE = 'super-secret-session-value';
const COOKIE = `nol_platform=Web; yanolja_sid=${SECRET_VALUE}`;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const STATUS_ROUTE = { method: 'GET', path: '/status' } as const;
const TRIPS_ROUTE = { method: 'GET', path: '/trips' } as const;

const BodySchema = z.looseObject({
  ok: z.boolean(),
  code: z.string().optional(),
  hasCookie: z.boolean().optional(),
  hasSession: z.boolean().optional(),
  cookieNames: z.array(z.string()).optional(),
});

const call = async (
  userSettings: Readonly<Record<string, unknown>>,
  route: typeof STATUS_ROUTE | typeof TRIPS_ROUTE,
): Promise<{ readonly status: number; readonly raw: string; readonly body: z.infer<typeof BodySchema> }> => {
  const host = createMockHost({ grants: [...IMPORT_GRANTS], userSettings, actingUserId: 1 });
  const response = await host.run(plugin).route(route);
  const raw = String(response.body);
  return { status: response.status, raw, body: BodySchema.parse(JSON.parse(raw)) };
};

describe('GET /status', () => {
  test('쿠키 이름만 알려 주고 값은 내보내지 않는다', async () => {
    const { status, raw, body } = await call({ nol_cookie: COOKIE }, STATUS_ROUTE);
    expect(status).toBe(HTTP_OK);
    expect(body).toMatchObject({ hasCookie: true, hasSession: true, cookieNames: ['nol_platform', 'yanolja_sid'] });
    expect(raw).not.toContain(SECRET_VALUE);
  });

  test('쿠키를 아직 넣지 않은 상태', async () => {
    const { body } = await call({}, STATUS_ROUTE);
    expect(body).toMatchObject({ hasCookie: false, hasSession: false, cookieNames: [] });
  });
});

describe('GET /trips', () => {
  test.each([
    { name: '쿠키 없음', settings: {}, code: 'no_cookie' },
    { name: '로그인 세션이 빠진 쿠키', settings: { nol_cookie: '_ga=1; nol_platform=Web' }, code: 'no_session' },
  ])('$name → 야놀자에 요청하지 않고 400', async ({ settings, code }) => {
    const { status, body } = await call(settings, TRIPS_ROUTE);
    expect(status).toBe(HTTP_BAD_REQUEST);
    expect(body).toMatchObject({ ok: false, code });
  });
});
