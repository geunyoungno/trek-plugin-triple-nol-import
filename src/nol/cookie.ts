// 사용자가 브라우저에서 복사해 온 cookie 헤더 값을 다듬는다.
// 값 자체는 어디에도 찍지 않는다. 화면에 보여 줄 수 있는 것은 쿠키 "이름"뿐이다.

/** 로그인 세션을 담은 쿠키. 이게 없으면 야놀자는 로그인하지 않은 손님으로 본다. */
export const SESSION_COOKIE = 'yanolja_sid';

/** 브라우저는 기기 ID 를 쿠키와 같은 이름의 헤더로도 보낸다. */
export const DEVICE_ID_COOKIE = 'nol_device_id';

const PAIR_SEPARATOR = ';';
const NAME_VALUE_SEPARATOR = '=';
const LINE_BREAKS = ['\r', '\n'] as const;
const QUOTES = ["'", '"'] as const;
/** "Copy as cURL" 이나 헤더 줄째로 붙여 넣었을 때 앞에 딸려 오는 말 */
const PASTED_PREFIXES = ['cookie:', '--cookie', '-b'] as const;

const stripPrefix = (value: string): string => {
  const prefix = PASTED_PREFIXES.find((candidate) => value.toLowerCase().startsWith(candidate));
  return prefix ? value.slice(prefix.length).trim() : value;
};

const stripQuotes = (value: string): string => {
  const first = QUOTES.find((quote) => value.startsWith(quote));
  const last = QUOTES.find((quote) => value.endsWith(quote));
  return value.slice(first ? first.length : 0, last ? -last.length : undefined).trim();
};

/** 줄바꿈, 앞에 붙은 "cookie:" 나 "-b", 감싼 따옴표를 걷어 낸다. */
export function normalizeCookie(raw: string): string {
  const oneLine = LINE_BREAKS.reduce((acc, lineBreak) => acc.replaceAll(lineBreak, ''), raw).trim();
  return stripQuotes(stripPrefix(oneLine));
}

/** 쿠키 이름 → 값. 값은 요청 헤더를 만드는 데만 쓴다. */
export function parseCookie(cookie: string): ReadonlyMap<string, string> {
  return new Map(
    cookie
      .split(PAIR_SEPARATOR)
      .map((pair) => pair.trim())
      .filter((pair) => pair.includes(NAME_VALUE_SEPARATOR))
      .map((pair): [string, string] => {
        const at = pair.indexOf(NAME_VALUE_SEPARATOR);
        return [pair.slice(0, at), pair.slice(at + NAME_VALUE_SEPARATOR.length)];
      }),
  );
}

export function hasSession(cookie: string): boolean {
  return parseCookie(cookie).has(SESSION_COOKIE);
}
