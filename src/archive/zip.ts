import { crc32, deflateRawSync, inflateRawSync } from 'node:zlib';

// 의존성 없는 zip 쓰기·읽기 (내보내기 묶음용).
// - 쓰기: 기본은 무압축(STORE). 여행 JSON·사진은 이미 작거나 압축돼 있어 득이 적고, 읽는 쪽이 단순해진다.
// - 읽기: 중앙 디렉터리를 기준으로 STORE·DEFLATE 를 받는다. 사용자가 다른 도구로 다시 묶어도 되게.
//   암호화·zip64·여러 디스크는 받지 않는다 (이 도구가 만들지 않는 형식).
// 형식 참고: PKWARE APPNOTE.TXT 4.3 (로컬 헤더, 중앙 디렉터리, 끝 레코드).

export interface ZipEntry {
  readonly name: string;
  readonly data: Buffer;
}

export class ZipFormatError extends Error {
  override readonly name = 'ZipFormatError';
}

const LOCAL_SIGNATURE = 0x04034b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const END_SIGNATURE = 0x06054b50;
/** 끝 레코드 뒤에 붙을 수 있는 주석의 최대 길이 */
const MAX_COMMENT_BYTES = 0xffff;
const ZIP_VERSION = 20;
/** 범용 플래그: bit 0 암호화, bit 11 이름이 UTF-8 */
const FLAG_ENCRYPTED = 0x0001;
const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;
/** DOS 날짜 1980-01-01 (시각은 0). 내보내기 결과가 실행할 때마다 같게. */
const DOS_DATE_1980_01_01 = 0x21;
/** zip64 를 뜻하는 자리 채움 값 */
const ZIP64_MARK_32 = 0xffffffff;
const ZIP64_MARK_16 = 0xffff;
/**
 * 풀었을 때 크기 합의 기본 상한 64MB (64 × 1024 × 1024). TREK 은 플러그인 프로세스를 메모리(RSS)로 끊어서,
 * 압축 폭탄이 프로세스를 죽이지 않게 풀기 전에 선언 크기를 보고, 풀 때도 선언 크기에서 끊는다.
 */
export const DEFAULT_MAX_TOTAL_BYTES = 67_108_864;
/** 항목 수 상한. 묶음은 여행 수 + 사진 수라 수백 개면 충분하다. */
export const MAX_ENTRIES = 5_000;
/** inflate 의 출력 상한은 1 이상이어야 한다 */
const MIN_OUTPUT_LIMIT = 1;

/** 필드 너비 (바이트 수) */
const U16 = 2;
const U32 = 4;

/** 필드를 순서대로 늘어놓은 레코드 모양 → 필드별 위치와 레코드 크기. 위치를 손으로 적지 않으려고. */
const layout = <TField extends string>(
  fields: readonly (readonly [TField, number])[],
): { readonly at: Readonly<Record<TField, number>>; readonly bytes: number } =>
  fields.reduce<{ at: Record<TField, number>; bytes: number }>(
    (acc, [field, width]) => ({ at: { ...acc.at, [field]: acc.bytes }, bytes: acc.bytes + width }),
    { at: {} as Record<TField, number>, bytes: 0 },
  );

/** 로컬 파일 헤더 (APPNOTE 4.3.7) */
const LOCAL = layout([
  ['signature', U32], ['version', U16], ['flags', U16], ['method', U16], ['time', U16], ['date', U16],
  ['crc', U32], ['compressed', U32], ['size', U32], ['nameLength', U16], ['extraLength', U16],
] as const);
/** 중앙 디렉터리 헤더 (APPNOTE 4.3.12) */
const CENTRAL = layout([
  ['signature', U32], ['madeBy', U16], ['version', U16], ['flags', U16], ['method', U16], ['time', U16], ['date', U16],
  ['crc', U32], ['compressed', U32], ['size', U32], ['nameLength', U16], ['extraLength', U16], ['commentLength', U16],
  ['diskStart', U16], ['internalAttributes', U16], ['externalAttributes', U32], ['offset', U32],
] as const);
/** 중앙 디렉터리 끝 레코드 (APPNOTE 4.3.16) */
const END = layout([
  ['signature', U32], ['disk', U16], ['centralDisk', U16], ['diskCount', U16], ['totalCount', U16],
  ['centralSize', U32], ['centralOffset', U32], ['commentLength', U16],
] as const);

// ── 쓰기 ─────────────────────────────────────────────

interface Written {
  readonly locals: readonly Buffer[];
  readonly centrals: readonly Buffer[];
  readonly offset: number;
}

const localHeader = (name: Buffer, method: number, crc: number, compressed: number, size: number): Buffer => {
  const header = Buffer.alloc(LOCAL.bytes);
  header.writeUInt32LE(LOCAL_SIGNATURE, LOCAL.at.signature);
  header.writeUInt16LE(ZIP_VERSION, LOCAL.at.version);
  header.writeUInt16LE(FLAG_UTF8, LOCAL.at.flags);
  header.writeUInt16LE(method, LOCAL.at.method);
  header.writeUInt16LE(0, LOCAL.at.time);
  header.writeUInt16LE(DOS_DATE_1980_01_01, LOCAL.at.date);
  header.writeUInt32LE(crc, LOCAL.at.crc);
  header.writeUInt32LE(compressed, LOCAL.at.compressed);
  header.writeUInt32LE(size, LOCAL.at.size);
  header.writeUInt16LE(name.length, LOCAL.at.nameLength);
  header.writeUInt16LE(0, LOCAL.at.extraLength);
  return header;
};

const centralHeader = (name: Buffer, method: number, crc: number, compressed: number, size: number, offset: number): Buffer => {
  const header = Buffer.alloc(CENTRAL.bytes);
  header.writeUInt32LE(CENTRAL_SIGNATURE, CENTRAL.at.signature);
  header.writeUInt16LE(ZIP_VERSION, CENTRAL.at.madeBy);
  header.writeUInt16LE(ZIP_VERSION, CENTRAL.at.version);
  header.writeUInt16LE(FLAG_UTF8, CENTRAL.at.flags);
  header.writeUInt16LE(method, CENTRAL.at.method);
  header.writeUInt16LE(0, CENTRAL.at.time);
  header.writeUInt16LE(DOS_DATE_1980_01_01, CENTRAL.at.date);
  header.writeUInt32LE(crc, CENTRAL.at.crc);
  header.writeUInt32LE(compressed, CENTRAL.at.compressed);
  header.writeUInt32LE(size, CENTRAL.at.size);
  header.writeUInt16LE(name.length, CENTRAL.at.nameLength);
  header.writeUInt32LE(offset, CENTRAL.at.offset);
  return header;
};

const endRecord = (count: number, centralSize: number, centralOffset: number): Buffer => {
  const record = Buffer.alloc(END.bytes);
  record.writeUInt32LE(END_SIGNATURE, END.at.signature);
  record.writeUInt16LE(count, END.at.diskCount);
  record.writeUInt16LE(count, END.at.totalCount);
  record.writeUInt32LE(centralSize, END.at.centralSize);
  record.writeUInt32LE(centralOffset, END.at.centralOffset);
  return record;
};

/** compress 가 true 면 항목을 DEFLATE 로 압축한다 (기본은 무압축). */
export function writeZip(entries: readonly ZipEntry[], options: { readonly compress?: boolean } = {}): Buffer {
  const method = options.compress ? METHOD_DEFLATE : METHOD_STORE;
  const written = entries.reduce<Written>(
    (state, entry) => {
      const name = Buffer.from(entry.name, 'utf8');
      const body = options.compress ? deflateRawSync(entry.data) : entry.data;
      const crc = crc32(entry.data);
      const local = Buffer.concat([localHeader(name, method, crc, body.length, entry.data.length), name, body]);
      const central = Buffer.concat([centralHeader(name, method, crc, body.length, entry.data.length, state.offset), name]);
      return { locals: [...state.locals, local], centrals: [...state.centrals, central], offset: state.offset + local.length };
    },
    { locals: [], centrals: [], offset: 0 },
  );
  const central = Buffer.concat(written.centrals);
  return Buffer.concat([...written.locals, central, endRecord(entries.length, central.length, written.offset)]);
}

// ── 읽기 ─────────────────────────────────────────────

const fail = (message: string): never => {
  throw new ZipFormatError(message);
};

/** 끝 레코드 위치. 주석이 붙을 수 있어 뒤에서부터 서명을 찾는다. */
const findEnd = (archive: Buffer): number => {
  const signature = Buffer.alloc(U32);
  signature.writeUInt32LE(END_SIGNATURE, END.at.signature);
  const from = Math.max(0, archive.length - END.bytes - MAX_COMMENT_BYTES);
  const at = archive.lastIndexOf(signature);
  return at >= from && at + END.bytes <= archive.length ? at : fail('zip 파일이 아닙니다 (끝 레코드 없음)');
};

/** 선언한 크기(size)를 넘게 풀리면 멈춘다 */
const DECODERS: Readonly<Record<number, (body: Buffer, size: number) => Buffer>> = {
  [METHOD_STORE]: (body) => body,
  [METHOD_DEFLATE]: (body, size) => inflateRawSync(body, { maxOutputLength: Math.max(size, MIN_OUTPUT_LIMIT) }),
};

interface Header {
  readonly name: string;
  readonly method: number;
  readonly crc: number;
  readonly compressed: number;
  readonly size: number;
  readonly offset: number;
}

const readHeader = (archive: Buffer, at: number): { readonly header: Header; readonly next: number } => {
  if (archive.readUInt32LE(at + CENTRAL.at.signature) !== CENTRAL_SIGNATURE) fail('중앙 디렉터리가 깨졌습니다');
  const flags = archive.readUInt16LE(at + CENTRAL.at.flags);
  const method = archive.readUInt16LE(at + CENTRAL.at.method);
  const crc = archive.readUInt32LE(at + CENTRAL.at.crc);
  const compressed = archive.readUInt32LE(at + CENTRAL.at.compressed);
  const size = archive.readUInt32LE(at + CENTRAL.at.size);
  const nameLength = archive.readUInt16LE(at + CENTRAL.at.nameLength);
  const extraLength = archive.readUInt16LE(at + CENTRAL.at.extraLength);
  const commentLength = archive.readUInt16LE(at + CENTRAL.at.commentLength);
  const offset = archive.readUInt32LE(at + CENTRAL.at.offset);
  const name = archive.toString('utf8', at + CENTRAL.bytes, at + CENTRAL.bytes + nameLength);

  if (flags & FLAG_ENCRYPTED) fail(`암호화된 항목은 읽을 수 없습니다: ${name}`);
  if ([compressed, size, offset].includes(ZIP64_MARK_32)) fail(`zip64 항목은 읽을 수 없습니다: ${name}`);
  return {
    header: { name, method, crc, compressed, size, offset },
    next: at + CENTRAL.bytes + nameLength + extraLength + commentLength,
  };
};

/** 중앙 디렉터리를 처음부터 차례로 읽는다 (재귀 없이, 항목마다 배열을 복사하지 않고). */
const readHeaders = (archive: Buffer, at: number, count: number): readonly Header[] =>
  Array.from({ length: count }).reduce<{ headers: Header[]; next: number }>(
    (state) => {
      const { header, next } = readHeader(archive, state.next);
      state.headers.push(header);
      return { headers: state.headers, next };
    },
    { headers: [], next: at },
  ).headers;

const decodeEntry = (archive: Buffer, header: Header): ZipEntry => {
  const { name, offset, compressed, size } = header;
  const decode = DECODERS[header.method] ?? fail(`지원하지 않는 압축 방식(${header.method}): ${name}`);
  if (archive.readUInt32LE(offset + LOCAL.at.signature) !== LOCAL_SIGNATURE) fail(`항목 헤더가 깨졌습니다: ${name}`);

  const start = offset + LOCAL.bytes + archive.readUInt16LE(offset + LOCAL.at.nameLength) + archive.readUInt16LE(offset + LOCAL.at.extraLength);
  if (start + compressed > archive.length) fail(`항목이 잘렸습니다: ${name}`);
  const data = ((): Buffer => {
    try {
      return decode(archive.subarray(start, start + compressed), size);
    } catch (error) {
      // maxOutputLength 를 넘으면 RangeError 다. 선언보다 크게 풀리는 항목, 곧 압축 폭탄으로 본다.
      if (error instanceof RangeError) fail(`풀린 크기가 선언한 크기보다 큽니다: ${name}`);
      return fail(`항목을 풀지 못했습니다: ${name}`);
    }
  })();
  if (data.length !== size || crc32(data) !== header.crc) fail(`내용이 깨졌습니다 (CRC 불일치): ${name}`);
  return { name, data };
};

/** maxTotalBytes: 풀린 크기 합의 상한. 선언 크기로 먼저 보고, 풀 때도 항목마다 선언 크기에서 끊는다. */
export function readZip(archive: Buffer, options: { readonly maxTotalBytes?: number } = {}): readonly ZipEntry[] {
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  try {
    const end = findEnd(archive);
    const count = archive.readUInt16LE(end + END.at.totalCount);
    const centralOffset = archive.readUInt32LE(end + END.at.centralOffset);
    if (count === ZIP64_MARK_16 || centralOffset === ZIP64_MARK_32) fail('zip64 파일은 읽을 수 없습니다');
    if (count > MAX_ENTRIES) fail(`항목이 너무 많습니다 (${count}개, 상한 ${MAX_ENTRIES})`);
    const headers = readHeaders(archive, centralOffset, count);
    const total = headers.reduce((sum, header) => sum + header.size, 0);
    if (total > maxTotalBytes) fail(`풀면 너무 큽니다 (${total} 바이트, 상한 ${maxTotalBytes})`);
    return headers.map((header) => decodeEntry(archive, header));
  } catch (error) {
    // 헤더가 가리키는 위치가 파일 밖이면 Buffer 읽기가 RangeError 를 낸다. 잘린 zip 이다.
    if (error instanceof ZipFormatError) throw error;
    throw new ZipFormatError(`zip 을 읽지 못했습니다 (${error instanceof Error ? error.message : String(error)})`);
  }
}
