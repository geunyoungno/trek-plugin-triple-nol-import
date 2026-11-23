import { describe, expect, test } from 'vitest';
import { hasSession, normalizeCookie, parseCookie } from '../src/nol/cookie';

const CLEAN = 'nol_platform=Web; yanolja_sid=abc; _ga=GS2.1.s1$o1$g0';

describe('normalizeCookie', () => {
  test.each([
    { name: '그대로', raw: CLEAN },
    { name: '앞뒤 공백과 줄바꿈', raw: `  ${CLEAN}\n` },
    { name: '헤더 이름째로 복사', raw: `cookie: ${CLEAN}` },
    { name: 'Copy as cURL 의 -b 조각', raw: `-b '${CLEAN}'` },
    { name: '큰따옴표로 감쌈', raw: `"${CLEAN}"` },
  ])('$name', ({ raw }) => {
    expect(normalizeCookie(raw)).toBe(CLEAN);
  });
});

describe('parseCookie', () => {
  test('이름과 값을 나눈다. 값 안의 = 는 값에 속한다', () => {
    expect([...parseCookie('a=1; token=x=y=z; broken')]).toEqual([
      ['a', '1'],
      ['token', 'x=y=z'],
    ]);
  });
});

describe('hasSession', () => {
  test.each([
    { cookie: CLEAN, expected: true },
    { cookie: '_ga=1; nol_platform=Web', expected: false },
    { cookie: '', expected: false },
  ])('hasSession("$cookie") = $expected', ({ cookie, expected }) => {
    expect(hasSession(cookie)).toBe(expected);
  });
});
