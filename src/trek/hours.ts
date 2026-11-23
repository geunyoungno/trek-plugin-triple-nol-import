import type { BusinessHour } from '../nol/parse';

// 야놀자 영업시간 → TREK 장소의 opening_hours.
// TREK 은 "월요일부터 7일" JSON 문자열만 받고 (shared/src/place/place-hours.ts),
// 하루에 여는 시각·닫는 시각 하나씩, 시각은 00:00~23:59 만 허용한다.

export interface TrekHoursDay {
  readonly closed: boolean;
  readonly open?: string;
  readonly close?: string;
}

/** 야놀자 dayOfWeek 는 1~7. 1 이 빠진 장소가 "월요일 휴무" 와 맞아서 ISO 순서(1=월, 7=일)로 본다. */
const MONDAY = 1;
const DAYS_PER_WEEK = 7;
const WEEK: readonly number[] = Array.from({ length: DAYS_PER_WEEK }, (_, index) => MONDAY + index);
/** TREK 이 받는 가장 늦은 시각. 야놀자의 "24:00", "26:00"(다음 날 새벽)은 여기로 맞춘다. */
const LATEST_CLOCK = '23:59';
const LAST_HOUR = 23;
const HOUR_DIGITS = 2;

/** "26:00" 처럼 24시를 넘는 시각을 TREK 이 받는 범위로 자른다. */
const clampClock = (time: string): string =>
  Number(time.slice(0, HOUR_DIGITS)) > LAST_HOUR ? LATEST_CLOCK : time;

/** 하루에 시간대가 여럿이면(점심·저녁 영업) 가장 이른 여는 시각과 가장 늦은 닫는 시각으로 합친다. */
const dayOf = (hours: readonly BusinessHour[], dayOfWeek: number): TrekHoursDay => {
  const ranges = hours.filter((hour) => hour.dayOfWeek === dayOfWeek);
  if (!ranges.length) return { closed: true };
  const opens = ranges.map((range) => clampClock(range.from)).sort();
  const closes = ranges.map((range) => clampClock(range.to)).sort();
  return { closed: false, open: opens[0], close: closes[closes.length - 1] };
};

/** 영업시간이 없으면 null. 있으면 TREK 에 그대로 넣을 JSON 문자열. */
export function toTrekOpeningHours(hours: readonly BusinessHour[] | null): string | null {
  if (!hours?.length) return null;
  return JSON.stringify(WEEK.map((dayOfWeek) => dayOf(hours, dayOfWeek)));
}
