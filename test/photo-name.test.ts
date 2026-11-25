import { describe, expect, test } from 'vitest';
import { photoFileNames, safeFileName, type PhotoNameInput } from '../src/trek/photo-name';

const ROOMY = 100;
const SHORT = 30;
const LONG_TEXT = 50;
const TRIP_MAX = 30;
const PLACE_MAX = 40;
const TOO_LONG_TRIP = 40;
const TOO_LONG_PLACE = 60;
const DAY_TWO = 2;
const DAY_THREE = 3;

describe('safeFileName', () => {
  test.each([
    { text: '한시장', expected: '한시장' },
    { text: 'A/B:C*D?"E<F>G|H\\I', expected: 'A_B_C_D__E_F_G_H_I' },
    { text: '  줄\n바꿈\t탭  ', expected: '줄 바꿈 탭' },
    { text: '[여수·순천] 여행 일정 짜기', expected: '[여수·순천] 여행 일정 짜기' },
  ])('$text → $expected', ({ text, expected }) => {
    expect(safeFileName(text, ROOMY)).toBe(expected);
  });

  test('길면 상한까지 자른다', () => {
    expect(safeFileName('가'.repeat(LONG_TEXT), SHORT)).toHaveLength(SHORT);
  });
});

describe('photoFileNames', () => {
  const photo = (overrides: Partial<PhotoNameInput>): PhotoNameInput => ({ day: 1, placeName: null, memo: false, ...overrides });

  test.each([
    {
      name: '장소 사진',
      photos: [photo({ placeName: '한시장' })],
      expected: ['다낭 여행_1일차_한시장'],
    },
    {
      name: '장소에 붙은 메모 사진은 장소·날마다 번호',
      photos: [photo({ placeName: '한시장', memo: true }), photo({ placeName: '한시장', memo: true }), photo({ day: DAY_TWO, placeName: '한시장', memo: true })],
      expected: ['다낭 여행_1일차_한시장_메모1', '다낭 여행_1일차_한시장_메모2', '다낭 여행_2일차_한시장_메모1'],
    },
    {
      name: '날짜 메모 사진은 날마다 번호',
      photos: [photo({ memo: true }), photo({ memo: true }), photo({ day: DAY_THREE, memo: true })],
      expected: ['다낭 여행_1일차_메모1', '다낭 여행_1일차_메모2', '다낭 여행_3일차_메모1'],
    },
    {
      name: '날을 모르면 일차를 뺀다',
      photos: [photo({ day: null, placeName: '한시장' })],
      expected: ['다낭 여행_한시장'],
    },
    {
      name: '그래도 겹치면 (2) 를 붙인다',
      photos: [photo({ placeName: '한시장' }), photo({ placeName: '한시장' })],
      expected: ['다낭 여행_1일차_한시장', '다낭 여행_1일차_한시장 (2)'],
    },
  ])('$name', ({ photos, expected }) => {
    expect(photoFileNames('다낭 여행', null, photos)).toEqual(expected);
  });

  test('시작일을 알면 맨 앞에 붙여 같은 이름의 여행끼리 구분한다', () => {
    expect(photoFileNames('목포 여행', '2025-03-14', [photo({ placeName: '장터 식당' })])).toEqual(['2025-03-14_목포 여행_1일차_장터 식당']);
  });

  test('여행 이름은 30자, 장소 이름은 40자까지', () => {
    const [name] = photoFileNames('여'.repeat(TOO_LONG_TRIP), null, [photo({ placeName: '장'.repeat(TOO_LONG_PLACE) })]);
    expect(name).toBe(`${'여'.repeat(TRIP_MAX)}_1일차_${'장'.repeat(PLACE_MAX)}`);
  });
});
