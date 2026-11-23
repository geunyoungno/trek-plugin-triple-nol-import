import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { PhotoFile } from '../import/photo';
import type { NolFlight, NolFlightLeg, NolMemoImage, NolPlace, NolPlan, NolTrip } from '../nol/parse';
import { readZip, writeZip, ZipFormatError, type ZipEntry } from './zip';

// 내보내기 묶음: 맥의 내보내기 도구가 만들고, 플러그인이 올려 받아 쿠키 없이 가져온다.
//   manifest.json            { format, version, exportedAt, withPhotos, trips: [{ id, title, startDate, endDate, file }] }
//   trips/<여행 id>.json     { trip: NolTrip, photos: { [사진 주소]: { file, name, mimetype } } }
//   photos/<sha1(주소)>.<확장자>  사진 원본 (--with-photos 일 때만)
// 올리는 쪽은 바깥에서 온 파일이라 전부 zod 로 검증한다.

export const BUNDLE_FORMAT = 'trek-nol-import';
export const BUNDLE_VERSION = 1;
/** TREK 플러그인 요청 본문이 100KB 라, 여행 하나가 이보다 크면 옮길 수 없다 (지금 최대 47KB). */
export const MAX_TRIP_JSON_CHARS = 90_000;

const MANIFEST = 'manifest.json';
/** macOS Finder 로 다시 묶으면 덧붙는 폴더 */
const MAC_METADATA_DIR = '__MACOSX/';
const PATH_SEPARATOR = '/';
const TRIPS_DIR = 'trips/';
const PHOTOS_DIR = 'photos/';
const EXTENSION_SEPARATOR = '.';

export interface BundleTrip {
  readonly trip: NolTrip;
  readonly photos: Readonly<Record<string, PhotoFile>>;
}

export interface BundleSummary {
  readonly id: string;
  readonly title: string | null;
  readonly startDate: string | null;
  readonly endDate: string | null;
}

export class BundleError extends Error {
  override readonly name = 'BundleError';
}

// ── 정리된 여행의 모양 (src/nol/parse.ts 의 타입과 같아야 한다) ──────────

const text = z.string().nullable();

const PlaceSchema: z.ZodType<NolPlace> = z.object({
  source: z.enum(['poi', 'externalLink', 'custom']),
  nolId: text,
  name: z.string(),
  nameEn: text,
  nameLocal: text,
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  kind: text,
  category: text,
  area: text,
  description: text,
  imageUrl: text,
  link: text,
  businessHours: z.array(z.object({ dayOfWeek: z.number(), from: z.string(), to: z.string() })).nullable(),
});

const LegSchema: z.ZodType<NolFlightLeg> = z.object({
  iata: text,
  airport: text,
  city: text,
  date: text,
  time: text,
  terminal: text,
});

const FlightSchema: z.ZodType<NolFlight> = z.object({
  flightName: text,
  airline: text,
  from: LegSchema,
  to: LegSchema,
  duration: text,
});

const MemoImageSchema: z.ZodType<NolMemoImage> = z.object({
  url: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
});

const planBase = {
  id: z.string(),
  type: z.string(),
  order: z.number().nullable(),
  time: text,
  memo: text,
  memoImages: z.array(MemoImageSchema),
  booked: z.boolean(),
};

const PlanSchema: z.ZodType<NolPlan> = z.discriminatedUnion('kind', [
  z.object({ ...planBase, kind: z.literal('place'), place: PlaceSchema.nullable() }),
  z.object({ ...planBase, kind: z.literal('flight'), flight: FlightSchema.nullable() }),
  z.object({ ...planBase, kind: z.literal('memo') }),
  z.object({ ...planBase, kind: z.literal('unknown'), raw: z.unknown() }),
]);

export const NolTripSchema: z.ZodType<NolTrip> = z.object({
  id: z.string(),
  title: text,
  startDate: text,
  endDate: text,
  timezone: text,
  countryCode: text,
  region: text,
  regionNames: z.array(z.string()),
  fromTriple: z.boolean(),
  days: z.array(z.object({ day: z.number(), date: text, plans: z.array(PlanSchema) })),
});

const ManifestSchema = z.object({
  format: z.literal(BUNDLE_FORMAT),
  version: z.literal(BUNDLE_VERSION),
  exportedAt: z.string(),
  withPhotos: z.boolean(),
  trips: z.array(z.object({ id: z.string(), title: text, startDate: text, endDate: text, file: z.string() })),
});

const PhotoRefSchema = z.object({ file: z.string(), name: z.string(), mimetype: z.string() });
const TripFileSchema = z.object({ trip: NolTripSchema, photos: z.record(z.string(), PhotoRefSchema) });

// ── 만들기 ───────────────────────────────────────────

/** 여행 하나에 들어간 사진 주소 전부 (장소 사진 + 메모 사진), 처음 나온 순서. */
export function photoUrlsOf(trip: NolTrip): readonly string[] {
  const urls = trip.days.flatMap((day) =>
    day.plans.flatMap((plan) => [
      ...(plan.kind === 'place' && plan.place?.imageUrl ? [plan.place.imageUrl] : []),
      ...plan.memoImages.map((image) => image.url),
    ]),
  );
  return [...new Set(urls)];
}

const extensionOf = (name: string): string => {
  const at = name.lastIndexOf(EXTENSION_SEPARATOR);
  return at < 0 ? '' : name.slice(at);
};

const photoPath = (url: string, photo: PhotoFile): string =>
  `${PHOTOS_DIR}${createHash('sha1').update(url).digest('hex')}${extensionOf(photo.name)}`;

const tripEntries = (item: BundleTrip): { readonly json: ZipEntry; readonly photos: readonly ZipEntry[] } => {
  const refs = Object.entries(item.photos).map(([url, photo]) => ({ url, photo, file: photoPath(url, photo) }));
  const json = JSON.stringify({
    trip: item.trip,
    photos: Object.fromEntries(refs.map((ref) => [ref.url, { file: ref.file, name: ref.photo.name, mimetype: ref.photo.mimetype }])),
  });
  if (json.length > MAX_TRIP_JSON_CHARS) {
    throw new BundleError(`${item.trip.title ?? item.trip.id}: 여행 데이터가 커서 파일로 옮길 수 없습니다`);
  }
  return {
    json: { name: `${TRIPS_DIR}${item.trip.id}.json`, data: Buffer.from(json, 'utf8') },
    photos: refs.map((ref) => ({ name: ref.file, data: Buffer.from(ref.photo.contentBase64, 'base64') })),
  };
};

/** 여행들을 묶음 zip 으로. 사진이 하나라도 있으면 withPhotos=true. */
export function buildBundle(trips: readonly BundleTrip[], exportedAt: string): Buffer {
  const parts = trips.map(tripEntries);
  const manifest = {
    format: BUNDLE_FORMAT,
    version: BUNDLE_VERSION,
    exportedAt,
    withPhotos: trips.some((item) => Object.keys(item.photos).length > 0),
    trips: trips.map((item, index) => ({
      id: item.trip.id,
      title: item.trip.title,
      startDate: item.trip.startDate,
      endDate: item.trip.endDate,
      file: parts[index]?.json.name ?? '',
    })),
  };
  // 같은 사진이 여러 여행에 있으면 한 번만 넣는다.
  const photos = [...new Map(parts.flatMap((part) => part.photos).map((entry) => [entry.name, entry])).values()];
  return writeZip([
    { name: MANIFEST, data: Buffer.from(JSON.stringify(manifest), 'utf8') },
    ...parts.map((part) => part.json),
    ...photos,
  ]);
}

// ── 풀기 ─────────────────────────────────────────────

const notOurs = (detail: string): BundleError => new BundleError(`이 도구가 만든 zip 이 아닙니다: ${detail}`);

const parseJson = <TSchema extends z.ZodType>(schema: TSchema, entry: ZipEntry | undefined, what: string): z.infer<TSchema> => {
  if (!entry) throw notOurs(`${what} 이(가) 없습니다`);
  try {
    const parsed = schema.safeParse(JSON.parse(entry.data.toString('utf8')));
    if (!parsed.success) throw notOurs(`${what} 의 모양이 다릅니다 (${parsed.error.issues[0]?.path.join('.') ?? ''})`);
    return parsed.data;
  } catch (error) {
    if (error instanceof BundleError) throw error;
    throw notOurs(`${what} 을(를) 읽지 못했습니다`);
  }
};

/** 묶음 zip 을 검증하며 푼다. 매핑된 사진 파일이 없으면 그 사진만 빠진다. */
export function readBundle(archive: Buffer): {
  readonly withPhotos: boolean;
  readonly trips: readonly BundleTrip[];
  readonly summaries: readonly BundleSummary[];
} {
  const entries = ((): readonly ZipEntry[] => {
    try {
      return readZip(archive);
    } catch (error) {
      throw notOurs(error instanceof ZipFormatError ? error.message : String(error));
    }
  })();
  // 압축을 풀었다가 폴더째 다시 묶으면 모든 이름 앞에 "폴더/" 가 붙는다. manifest 가 있는 곳을 뿌리로 삼는다.
  const manifestPaths = entries
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(MAC_METADATA_DIR) && (name === MANIFEST || name.endsWith(`${PATH_SEPARATOR}${MANIFEST}`)));
  const root = manifestPaths.length === 1 ? (manifestPaths[0] ?? MANIFEST).slice(0, -MANIFEST.length) : '';
  const byName = new Map(
    entries.filter((entry) => entry.name.startsWith(root)).map((entry) => [entry.name.slice(root.length), entry]),
  );
  const manifest = parseJson(ManifestSchema, byName.get(MANIFEST), MANIFEST);
  const trips = manifest.trips.map((summary): BundleTrip => {
    const file = parseJson(TripFileSchema, byName.get(summary.file), summary.file);
    const photos = Object.entries(file.photos).flatMap(([url, ref]) => {
      const entry = byName.get(ref.file);
      return entry ? [[url, { name: ref.name, mimetype: ref.mimetype, contentBase64: entry.data.toString('base64') }] as const] : [];
    });
    return { trip: file.trip, photos: Object.fromEntries(photos) };
  });
  return {
    withPhotos: manifest.withPhotos,
    trips,
    summaries: manifest.trips.map(({ id, title, startDate, endDate }) => ({ id, title, startDate, endDate })),
  };
}

// ── 내보내기 도구 인자 ────────────────────────────────

/** --with-photos 만 있어도 zip 을 만든다. */
export function parseExportArgs(argv: readonly string[]): { readonly zip: boolean; readonly withPhotos: boolean } {
  const withPhotos = argv.includes('--with-photos');
  return { zip: withPhotos || argv.includes('--zip'), withPhotos };
}
