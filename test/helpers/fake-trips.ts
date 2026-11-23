import { readFileSync } from 'node:fs';
import path from 'node:path';
import { plansOfDay, tripHeader, type NolTrip } from '../../src/nol/parse';

// 가짜 샘플(test/fixtures/fake)의 1일차로 정리된 여행을 만든다.
const FIRST_DAY = 1;

export const fakeTrip = (file: string): NolTrip => {
  const pageProps = (JSON.parse(readFileSync(path.join(__dirname, '..', 'fixtures', 'fake', file), 'utf8')) as {
    pageProps: { tripId: string };
  }).pageProps;
  const { tripId } = pageProps;
  return {
    ...tripHeader(pageProps, tripId),
    days: [{ day: FIRST_DAY, date: null, plans: plansOfDay(pageProps, tripId, FIRST_DAY) ?? [] }],
  };
};

export const FAKE_FILES = [
  'danang-day1.json',
  'taipei-day1.json',
  'jeonju-day1.json',
  'miyakojima-day1.json',
  'fukuoka-day1.json',
] as const;
