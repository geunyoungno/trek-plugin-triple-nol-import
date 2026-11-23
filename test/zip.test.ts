import { describe, expect, test } from 'vitest';
import { readZip, writeZip, ZipFormatError, type ZipEntry } from '../src/archive/zip';

// 의존성 없는 zip 쓰기·읽기. 내보내기는 무압축으로 쓰고, 읽기는 다른 도구로 다시 압축한 것(DEFLATE)도 받는다.

const ENTRIES: readonly ZipEntry[] = [
  { name: 'manifest.json', data: Buffer.from('{"format":"trek-nol-import"}') },
  { name: 'trips/다낭 여행.json', data: Buffer.from('{"trip":{}}') },
  { name: 'photos/empty.jpg', data: Buffer.alloc(0) },
];

/** 로컬 헤더(30바이트)와 이름 뒤에서 데이터가 시작한다. */
const LOCAL_HEADER_BYTES = 30;
/** 범용 플래그 위치: 로컬 헤더 6, 중앙 디렉터리 헤더 8 */
const LOCAL_FLAG_OFFSET = 6;
const CENTRAL_FLAG_OFFSET = 8;
const ENCRYPTED_FLAG = 0x01;
const HALF = 2;
const FLIP = 0xff;
/** 중앙 디렉터리 헤더 서명 'PK\x01\x02' */
const CENTRAL_SIGNATURE = Buffer.from('PK\u0001\u0002', 'latin1');

const single = (): Buffer => writeZip([{ name: 'a.txt', data: Buffer.from('hello') }]);

/** at 위치의 바이트를 바꾼 사본 */
const withByte = (archive: Buffer, at: number, change: (byte: number) => number): Buffer =>
  Buffer.concat([archive.subarray(0, at), Buffer.from([change(archive[at] ?? 0)]), archive.subarray(at + 1)]);

const plain = (entries: readonly ZipEntry[]): readonly { name: string; text: string }[] =>
  entries.map((entry) => ({ name: entry.name, text: entry.data.toString('utf8') }));

describe('zip', () => {
  test('쓴 것을 그대로 읽는다 (한글 이름, 빈 파일 포함)', () => {
    expect(plain(readZip(writeZip(ENTRIES)))).toEqual(plain(ENTRIES));
  });

  test('DEFLATE 로 압축된 항목도 읽는다', () => {
    const compressed = writeZip(ENTRIES, { compress: true });
    expect(plain(readZip(compressed))).toEqual(plain(ENTRIES));
  });

  test.each([
    { name: 'zip 이 아님', archive: () => Buffer.from('hello') },
    { name: '잘린 zip', archive: () => single().subarray(0, Math.floor(single().length / HALF)) },
    {
      name: 'CRC 불일치',
      archive: () => withByte(single(), LOCAL_HEADER_BYTES + 'a.txt'.length, (byte) => byte ^ FLIP),
    },
    {
      name: '암호화 표시',
      archive: () => {
        const local = withByte(single(), LOCAL_FLAG_OFFSET, (byte) => byte | ENCRYPTED_FLAG);
        return withByte(local, local.indexOf(CENTRAL_SIGNATURE) + CENTRAL_FLAG_OFFSET, (byte) => byte | ENCRYPTED_FLAG);
      },
    },
  ])('$name 은 ZipFormatError', ({ archive }) => {
    expect(() => readZip(archive())).toThrow(ZipFormatError);
  });
});
