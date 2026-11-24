// 장소·메모 사진 받기. 사진은 쿠키 없이 받는 공개 주소라 야놀자 "조회만" 원칙 안에 있다.
// 받지 못한 사진 하나가 가져오기 전체를 멈추지 않도록, 실패는 전부 PhotoSkipError 로 모은다
// (부르는 쪽이 건너뛴 목록에 남기고 계속한다).

export interface PhotoFile {
  readonly name: string;
  readonly mimetype: string;
  readonly contentBase64: string;
}

export class PhotoSkipError extends Error {
  override readonly name = 'PhotoSkipError';
}

/** 매니페스트의 permissions·egress 에 있는 사진 호스트. 여기 없는 주소는 TREK 이 막으므로 미리 거른다. */
export const PHOTO_HOSTS: ReadonlySet<string> = new Set([
  'multimedia.yanolja.com',
  'media.triple.guide',
  'yaimg.yanolja.com',
  'image6.yanolja.com',
]);

/** TREK 이 장소 사진으로 받는 형식 (jpg, png, gif, webp). avif 를 피하려고 jpeg 를 먼저 청한다. */
const ACCEPT = 'image/jpeg,image/png;q=0.9,image/webp;q=0.8';
const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
/** TREK 여행 파일 상한, 원본 10MB (10 × 1024 × 1024) */
const MAX_BYTES = 10_485_760;
/** 사진 하나를 받다가 step 이 화면의 8초 제한을 넘지 않게 (step.ts PHOTO_CUTOFF_MS 와 함께 본다) */
const FETCH_TIMEOUT_MS = 4_000;

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname;
  } catch {
    // 주소 모양이 아니면 받을 수 없는 사진이다.
    return null;
  }
};

const request = async (url: string, doFetch: typeof fetch): Promise<Response> => {
  try {
    return await doFetch(url, {
      headers: { accept: ACCEPT },
      redirect: 'error',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (error) {
    throw new PhotoSkipError(`받지 못함 (${error instanceof Error ? error.message : String(error)})`);
  }
};

export async function fetchPhoto(url: string, index: number, doFetch: typeof fetch = fetch): Promise<PhotoFile> {
  const host = hostOf(url);
  if (!host || !PHOTO_HOSTS.has(host)) throw new PhotoSkipError(`허용하지 않은 주소 (${host ?? url})`);

  const response = await request(url, doFetch);
  if (!response.ok) throw new PhotoSkipError(`HTTP ${response.status}`);

  const [type = ''] = (response.headers.get('content-type') ?? '').split(';');
  const mimetype = type.trim().toLowerCase();
  const extension = EXTENSION_BY_TYPE[mimetype];
  if (!extension) throw new PhotoSkipError(`이미지 형식이 아님 (${mimetype || '알 수 없음'})`);
  if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) throw new PhotoSkipError('10MB 초과');

  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > MAX_BYTES) throw new PhotoSkipError('10MB 초과');
  return { name: `photo-${index}.${extension}`, mimetype, contentBase64: bytes.toString('base64') };
}
