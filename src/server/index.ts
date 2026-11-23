import { definePlugin, type PluginContext, type PluginResponse } from 'trek-plugin-sdk';
import { z } from 'zod';
import { createNolClient, NolAuthError, NolBlockedError, NolResponseError } from '../nol/client';
import { hasSession, normalizeCookie, parseCookie } from '../nol/cookie';

// TREK 이 불러오는 플러그인 진입점. 사용자가 Settings → Plugins 에 넣어 둔 본인의 쿠키로
// 야놀자에서 본인의 여행을 조회한다. 쿠키는 TREK 이 암호화해 보관하고, 화면(iframe)으로는
// 절대 내려보내지 않는다 — 여기서 응답에 실어 보내는 것은 쿠키 "이름"까지다.

/** trek-plugin.json 의 settings[].key 와 같아야 한다. */
const COOKIE_SETTING = 'nol_cookie';
const USER_AGENT_SETTING = 'nol_user_agent';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_BAD_GATEWAY = 502;
const JSON_HEADERS = { 'content-type': 'application/json' } as const;

const ErrorCode = {
  NoCookie: 'no_cookie',
  NoSession: 'no_session',
  Auth: 'auth',
  Blocked: 'blocked',
  Changed: 'changed',
  Unknown: 'unknown',
} as const;
type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** 야놀자 쪽 오류를 화면이 구분할 수 있는 코드와 상태로 바꾼다. 위에서부터 처음 맞는 것을 쓴다. */
const ERROR_RESPONSES = [
  [NolAuthError, HTTP_UNAUTHORIZED, ErrorCode.Auth],
  [NolBlockedError, HTTP_BAD_GATEWAY, ErrorCode.Blocked],
  [NolResponseError, HTTP_BAD_GATEWAY, ErrorCode.Changed],
] as const;

const respond = (status: number, body: unknown): PluginResponse => ({
  status,
  headers: JSON_HEADERS,
  body: JSON.stringify(body),
});

const fail = (status: number, code: ErrorCode, message: string): PluginResponse =>
  respond(status, { ok: false, code, message });

const failFrom = (error: unknown): PluginResponse => {
  const known = ERROR_RESPONSES.find(([errorClass]) => error instanceof errorClass);
  const message = error instanceof Error ? error.message : String(error);
  return known ? fail(known[1], known[2], message) : fail(HTTP_BAD_GATEWAY, ErrorCode.Unknown, message);
};

const readSetting = async (ctx: PluginContext, key: string): Promise<string> => {
  const value = z.string().safeParse(await ctx.settings.get(key));
  return value.success ? value.data.trim() : '';
};

const readCookie = async (ctx: PluginContext): Promise<string> => normalizeCookie(await readSetting(ctx, COOKIE_SETTING));

export default definePlugin({
  routes: [
    {
      // 쿠키가 들어 있는지와 그 이름들. 값은 보내지 않는다.
      method: 'GET',
      path: '/status',
      auth: true,
      async handler(_req, ctx): Promise<PluginResponse> {
        const cookie = await readCookie(ctx);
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
      async handler(_req, ctx): Promise<PluginResponse> {
        const cookie = await readCookie(ctx);
        if (!cookie) {
          return fail(HTTP_BAD_REQUEST, ErrorCode.NoCookie, 'Settings → Plugins 에서 NOL 쿠키를 먼저 넣어 주세요.');
        }
        if (!hasSession(cookie)) {
          return fail(HTTP_BAD_REQUEST, ErrorCode.NoSession, '쿠키에 로그인 세션(yanolja_sid)이 없습니다. cookie 헤더 값 전체를 복사해 주세요.');
        }
        try {
          const userAgent = await readSetting(ctx, USER_AGENT_SETTING);
          const client = createNolClient({ cookie, userAgent: userAgent || undefined });
          const list = await client.listTrips();
          return respond(HTTP_OK, { ok: true, ...list });
        } catch (error) {
          ctx.log.warn(`여행 목록 조회 실패: ${error instanceof Error ? error.message : String(error)}`);
          return failFrom(error);
        }
      },
    },
  ],
});
