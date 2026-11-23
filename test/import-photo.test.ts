import { describe, expect, test } from 'vitest';
import { fetchPhoto, PhotoSkipError } from '../src/import/photo';

// 사진은 쿠키 없이 받는 공개 주소다. 받지 못하는 사진은 그 사진만 건너뛰도록 PhotoSkipError 로 모은다.

interface Seen {
  readonly url: string;
  readonly init: RequestInit | undefined;
}

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const PHOTO_INDEX = 3;
const OK_URL = 'https://multimedia.yanolja.com/a/b.jpg';
/** 내용은 상관없다. 받은 바이트가 그대로 base64 로 바뀌는지만 본다. */
const BYTES = new TextEncoder().encode('fake-image-bytes');
const BYTES_BASE64 = Buffer.from(BYTES).toString('base64');

const fakeFetch = (
  respond: () => Response,
  seen: Seen[] = [],
): typeof fetch =>
  async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    seen.push({ url: String(input), init });
    return respond();
  };

const image = (type: string, status = HTTP_OK): (() => Response) => () =>
  new Response(BYTES, { status, headers: { 'content-type': type } });

describe('fetchPhoto', () => {
  test.each([
    { type: 'image/jpeg', name: 'photo-3.jpg' },
    { type: 'image/webp', name: 'photo-3.webp' },
    { type: 'image/png; charset=binary', name: 'photo-3.png' },
  ])('$type 은 받는다', async ({ type, name }) => {
    const photo = await fetchPhoto(OK_URL, PHOTO_INDEX, fakeFetch(image(type)));
    expect(photo).toEqual({ name, mimetype: type.split(';')[0], contentBase64: BYTES_BASE64 });
  });

  test.each([
    { name: '이미지 아님', url: OK_URL, doFetch: fakeFetch(image('text/html')) },
    { name: 'SVG', url: OK_URL, doFetch: fakeFetch(image('image/svg+xml')) },
    { name: '404', url: OK_URL, doFetch: fakeFetch(image('image/jpeg', HTTP_NOT_FOUND)) },
    {
      name: '연결 오류',
      url: OK_URL,
      doFetch: fakeFetch(() => {
        throw new TypeError('fetch failed');
      }),
    },
    { name: '허용 밖 호스트', url: 'https://evil.example.com/a.jpg', doFetch: fakeFetch(image('image/jpeg')) },
    { name: '주소가 아님', url: 'not a url', doFetch: fakeFetch(image('image/jpeg')) },
  ])('$name 은 PhotoSkipError', async ({ url, doFetch }) => {
    await expect(fetchPhoto(url, PHOTO_INDEX, doFetch)).rejects.toBeInstanceOf(PhotoSkipError);
  });

  test('cookie 헤더를 보내지 않고, 다른 곳으로 넘기는 응답은 따라가지 않는다', async () => {
    const seen: Seen[] = [];
    await fetchPhoto(OK_URL, PHOTO_INDEX, fakeFetch(image('image/jpeg'), seen));
    const [first] = seen;
    expect(first?.init?.redirect).toBe('error');
    expect(JSON.stringify(first?.init?.headers ?? {}).toLowerCase()).not.toContain('cookie');
    expect(first?.init?.signal).toBeInstanceOf(AbortSignal);
  });
});
