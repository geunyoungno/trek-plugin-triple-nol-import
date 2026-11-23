import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { plansOfDay, servedDay, tripHeader } from '../src/nol/parse';
import { buildImportPlan } from '../src/trek/plan';

// 실제 야놀자 응답(test/fixtures/real/)은 커밋하지 않는다. 폴더가 있는 맥에서만 돌고,
// 야놀자 쪽 구조가 바뀌었는지 실제 데이터로 확인하는 용도다.
const REAL_DIR = path.join(__dirname, 'fixtures', 'real');

const realFiles: readonly string[] = existsSync(REAL_DIR)
  ? readdirSync(REAL_DIR).filter((name) => name.endsWith('.json'))
  : [];

const pagePropsOf = (name: string): { readonly tripId: string; readonly pageProps: unknown } => {
  const pageProps = (JSON.parse(readFileSync(path.join(REAL_DIR, name), 'utf8')) as { pageProps: { tripId: string } })
    .pageProps;
  return { tripId: pageProps.tripId, pageProps };
};

describe.skipIf(realFiles.length === 0)('실제 샘플', () => {
  test.each(realFiles)('%s 를 오류 없이 풀고 모르는 일정 종류가 없다', (name) => {
    const { tripId, pageProps } = pagePropsOf(name);
    expect(tripHeader(pageProps, tripId)).toMatchObject({ id: tripId });

    const day = servedDay(pageProps);
    expect(day).not.toBeNull();

    const plans = day === null ? null : plansOfDay(pageProps, tripId, day);
    expect(plans).not.toBeNull();
    expect(plans?.filter((plan) => plan.kind === 'unknown')).toEqual([]);

    // TREK 가져오기 계획으로 바꿀 때 건너뛰는 항목이 없어야 한다.
    const plan = buildImportPlan({ ...tripHeader(pageProps, tripId), days: [{ day: day ?? 0, date: null, plans: plans ?? [] }] });
    expect(plan.skipped).toEqual([]);
  });
});
