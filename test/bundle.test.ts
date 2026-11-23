import { describe, expect, test } from 'vitest';
import {
  BundleError,
  buildBundle,
  MAX_TRIP_JSON_CHARS,
  parseExportArgs,
  photoUrlsOf,
  readBundle,
  type BundleTrip,
} from '../src/archive/bundle';
import { readZip, writeZip } from '../src/archive/zip';
import type { PhotoFile } from '../src/import/photo';
import { FAKE_FILES, fakeTrip } from './helpers/fake-trips';

// 내보내기 묶음(trek-nol-import v1): 여행 JSON 과, --with-photos 일 때만 사진.

const EXPORTED_AT = '2026-11-23T00:00:00.000Z';
/** 사진을 하나 걸러 하나씩 뺀다 */
const EVERY_OTHER = 2;
const NEXT_VERSION = 2;
const photo = (name: string): PhotoFile => ({ name, mimetype: 'image/jpeg', contentBase64: Buffer.from(name).toString('base64') });

const withoutPhotos = (): readonly BundleTrip[] => FAKE_FILES.map((file) => ({ trip: fakeTrip(file), photos: {} }));

const withPhotos = (): readonly BundleTrip[] =>
  FAKE_FILES.map((file) => {
    const trip = fakeTrip(file);
    return { trip, photos: Object.fromEntries(photoUrlsOf(trip).map((url, index) => [url, photo(`photo-${index}.jpg`)])) };
  });

/** zip 안 manifest.json 만 바꾼 묶음 */
const patchManifest = (archive: Buffer, patch: Record<string, unknown>): Buffer =>
  writeZip(
    readZip(archive).map((entry) =>
      entry.name === 'manifest.json'
        ? { name: entry.name, data: Buffer.from(JSON.stringify({ ...(JSON.parse(entry.data.toString('utf8')) as object), ...patch })) }
        : entry,
    ),
  );

describe('내보내기 묶음', () => {
  test('사진 없이 묶었다가 풀면 같고 withPhotos=false', () => {
    const bundle = readBundle(buildBundle(withoutPhotos(), EXPORTED_AT));
    expect(bundle.withPhotos).toBe(false);
    expect(bundle.trips).toEqual(withoutPhotos());
    expect(bundle.summaries.map((summary) => summary.title)).toEqual(withoutPhotos().map((item) => item.trip.title));
  });

  test('사진을 넣으면 주소별로 풀리고 withPhotos=true', () => {
    const bundle = readBundle(buildBundle(withPhotos(), EXPORTED_AT));
    expect(bundle.withPhotos).toBe(true);
    expect(bundle.trips).toEqual(withPhotos());
  });

  test('매핑은 있는데 사진 파일이 없으면 그 사진만 빠진다', () => {
    const [first] = withPhotos();
    if (!first) throw new Error('샘플 없음');
    const archive = writeZip(readZip(buildBundle([first], EXPORTED_AT)).filter((entry, index) => !(entry.name.startsWith('photos/') && index % EVERY_OTHER === 0)));
    const [trip] = readBundle(archive).trips;
    expect(Object.keys(trip?.photos ?? {}).length).toBeLessThan(Object.keys(first.photos).length);
  });

  test.each([
    { name: '다른 형식 이름', patch: { format: 'other' } },
    { name: '모르는 버전', patch: { version: NEXT_VERSION } },
  ])('manifest 가 $name 이면 BundleError', ({ patch }) => {
    expect(() => readBundle(patchManifest(buildBundle(withoutPhotos(), EXPORTED_AT), patch))).toThrow(BundleError);
  });

  test('폴더째 다시 묶은 zip(이름 앞에 폴더, __MACOSX 포함)도 읽는다', () => {
    const rezipped = writeZip([
      ...readZip(buildBundle(withoutPhotos(), EXPORTED_AT)).map((entry) => ({ name: `nol-trips/${entry.name}`, data: entry.data })),
      { name: '__MACOSX/nol-trips/._manifest.json', data: Buffer.from('mac') },
    ]);
    expect(readBundle(rezipped).trips).toEqual(withoutPhotos());
  });

  test('zip 이 아니면 BundleError', () => {
    expect(() => readBundle(Buffer.from('hello'))).toThrow(BundleError);
  });

  test('여행 JSON 이 너무 크면 묶지 않고 BundleError', () => {
    const trip = { ...fakeTrip('danang-day1.json'), title: 'x'.repeat(MAX_TRIP_JSON_CHARS) };
    expect(() => buildBundle([{ trip, photos: {} }], EXPORTED_AT)).toThrow(BundleError);
  });

  test('photoUrlsOf 는 장소 사진과 메모 사진 주소를 모은다', () => {
    expect(photoUrlsOf(fakeTrip('fukuoka-day1.json'))).toContain('https://example.com/memo-1.jpg');
  });

  test.each([
    { argv: [], expected: { zip: false, withPhotos: false } },
    { argv: ['--zip'], expected: { zip: true, withPhotos: false } },
    { argv: ['--with-photos'], expected: { zip: true, withPhotos: true } },
    { argv: ['--zip', '--with-photos'], expected: { zip: true, withPhotos: true } },
  ])('parseExportArgs($argv)', ({ argv, expected }) => {
    expect(parseExportArgs(argv)).toEqual(expected);
  });
});
