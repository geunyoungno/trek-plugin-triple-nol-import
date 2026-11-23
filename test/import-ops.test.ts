import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { ImportOpSchema, toOperations, type ImportOp } from '../src/import/ops';
import { plansOfDay, tripHeader, type NolTrip } from '../src/nol/parse';
import { buildImportPlan } from '../src/trek/plan';

// 가짜 샘플(test/fixtures/fake)의 1일차로 만든 계획을 작업 목록으로 펴 본다.
const FIRST_DAY = 1;
const ONE = 1;
const SOURCE_TAG_ID = 7;
const SHOPPING_TAG_ID = 8;
const DANANG_PLACES = 8;
/** 숙소가 하루에 두 번 나와 배치가 장소보다 하나 많다 */
const DANANG_ASSIGNS = 9;
const DANANG_PHOTOS = 5;
/** 후쿠오카는 장소마다 한 번씩 배치된다 */
const FUKUOKA_PLACES = 3;
const FUKUOKA_NOTES = 2;

const tripFrom = (file: string): NolTrip => {
  const pageProps = (JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'fake', file), 'utf8')) as {
    pageProps: { tripId: string };
  }).pageProps;
  const { tripId } = pageProps;
  return {
    ...tripHeader(pageProps, tripId),
    days: [{ day: FIRST_DAY, date: null, plans: plansOfDay(pageProps, tripId, FIRST_DAY) ?? [] }],
  };
};

const opsOf = (file: string): readonly ImportOp[] => toOperations(buildImportPlan(tripFrom(file)));

const countKinds = (ops: readonly ImportOp[]): Readonly<Record<string, number>> =>
  ops.reduce<Record<string, number>>((counts, op) => ({ ...counts, [op.kind]: (counts[op.kind] ?? 0) + 1 }), {});

describe('toOperations', () => {
  test.each([
    {
      file: 'danang-day1.json',
      counts: { place: DANANG_PLACES, details: DANANG_PLACES, assign: DANANG_ASSIGNS, stay: ONE, flight: ONE, photo: DANANG_PHOTOS, finish: ONE },
    },
    {
      file: 'fukuoka-day1.json',
      counts: { place: FUKUOKA_PLACES, details: FUKUOKA_PLACES, assign: FUKUOKA_PLACES, note: FUKUOKA_NOTES, stay: ONE, flight: ONE, photo: ONE, finish: ONE },
    },
  ])('$file 의 작업 종류별 개수', ({ file, counts }) => {
    expect(countKinds(opsOf(file))).toEqual(counts);
  });

  test('장소 → 하루 순서 → 숙박 구간 → 항공편 → 사진 → finish 순서', () => {
    expect(opsOf('fukuoka-day1.json').map((op) => op.kind)).toEqual([
      'place',
      'place',
      'place',
      'details',
      'details',
      'details',
      'note',
      'note',
      'assign',
      'assign',
      'assign',
      'stay',
      'flight',
      'photo',
      'finish',
    ]);
  });

  test('장소마다 상세 줄 작업이 장소 작업들 바로 뒤에 붙는다', () => {
    const ops = toOperations(buildImportPlan(tripFrom('danang-day1.json')));
    const kinds = ops.map((op) => op.kind);
    expect(kinds.slice(0, DANANG_PLACES * 2)).toEqual([
      ...Array<string>(DANANG_PLACES).fill('place'),
      ...Array<string>(DANANG_PLACES).fill('details'),
    ]);
    expect(ops.find((op) => op.kind === 'details')).toMatchObject({
      details: expect.arrayContaining([{ label: '출처', value: '트리플/NOL' }]),
    });
  });

  test('상세 줄 작업에는 출처·지역·분류 뒤에 영어·현지 이름 줄도 들어간다', () => {
    const ops = toOperations(buildImportPlan(tripFrom('danang-day1.json')));
    const market = ops.find((op) => op.kind === 'details' && op.details.some((detail) => detail.value === 'Han Market'));
    expect(market?.kind === 'details' ? market.details.map((detail) => detail.label) : []).toEqual([
      '출처',
      '지역',
      '분류',
      '영어 이름',
      '현지 이름',
    ]);
  });

  test('장소 작업은 이름으로 찾은 태그 id 를 품고, 모르는 이름은 뺀다', () => {
    const plan = buildImportPlan(tripFrom('danang-day1.json'));
    const ops = toOperations(plan, { '출처:트리플/NOL': SOURCE_TAG_ID, '분류:쇼핑': SHOPPING_TAG_ID });
    expect(ops.find((op) => op.kind === 'place' && op.input.name === '한시장')).toMatchObject({
      tagIds: [SOURCE_TAG_ID, SHOPPING_TAG_ID],
    });
  });

  test.each([
    { source: { kind: 'fetch' } as const, photos: DANANG_PHOTOS, uploadId: undefined },
    { source: { kind: 'upload', uploadId: 'up-1' } as const, photos: DANANG_PHOTOS, uploadId: 'up-1' },
    { source: { kind: 'none' } as const, photos: 0, uploadId: undefined },
  ])('사진 출처 $source.kind: 사진 작업 $photos 개', ({ source, photos, uploadId }) => {
    const ops = toOperations(buildImportPlan(tripFrom('danang-day1.json')), {}, source);
    const photoOps = ops.filter((op) => op.kind === 'photo');
    expect(photoOps).toHaveLength(photos);
    expect(photoOps.every((op) => op.kind === 'photo' && op.uploadId === uploadId)).toBe(true);
  });

  test('장소 작업은 TREK 에 보낼 값과 분류를 품는다', () => {
    expect(opsOf('danang-day1.json').find((op) => op.kind === 'place' && op.input.name === '한시장')).toMatchObject({
      kind: 'place',
      category: 'Shopping',
      input: { name: '한시장' },
    });
  });

  test.each(['danang-day1.json', 'fukuoka-day1.json', 'miyakojima-day1.json'])(
    '%s 의 모든 작업이 JSON 왕복 뒤 ImportOpSchema 를 통과한다',
    (file) => {
      const ops = opsOf(file);
      const restored = (JSON.parse(JSON.stringify(ops)) as unknown[]).map((op) => ImportOpSchema.parse(op));
      expect(restored).toEqual(ops);
    },
  );
});
