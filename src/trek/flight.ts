import type { NolFlight, NolFlightLeg } from '../nol/parse';
import { airportOf } from './airports';

// 야놀자 항공편 → TREK 항공편 예약 (ctx.reservations.create, type 'flight').
// 편명·항공사·공항 코드는 metadata 에 둔다. TREK 의 AirTrail 연동과 MCP 가 같은 열쇠를 쓰고,
// TREK 은 지점이 없는 항공편을 재시작 때 metadata 의 공항 코드로 채운다 (server airports.service.ts).

export interface TrekEndpoint {
  readonly role: 'from' | 'to';
  readonly name: string;
  readonly code: string;
  readonly lat: number;
  readonly lng: number;
  readonly timezone: string;
  readonly local_date: string | null;
  readonly local_time: string | null;
  readonly sequence: number;
}

export interface TrekFlightMetadata {
  readonly airline?: string;
  readonly flight_number?: string;
  readonly departure_airport?: string;
  readonly arrival_airport?: string;
}

export interface TrekFlightInput {
  readonly type: 'flight';
  readonly title: string;
  /** 출발 현지 시각 YYYY-MM-DDTHH:mm. TREK 이 이 날짜로 일차를 찾아 붙인다. */
  readonly reservation_time: string | null;
  readonly reservation_end_time: string | null;
  readonly notes: string | null;
  readonly metadata: TrekFlightMetadata;
  /** 공항표에 있는 공항만 넣는다. 좌표 없는 지점은 TREK 이 버리기 때문이다. */
  readonly endpoints: readonly TrekEndpoint[];
}

const UNKNOWN_AIRPORT = '?';
const FROM_SEQUENCE = 0;
const TO_SEQUENCE = 1;

const localDateTime = (leg: NolFlightLeg): string | null =>
  leg.date && leg.time ? `${leg.date}T${leg.time}` : null;

const endpointOf = (leg: NolFlightLeg, role: TrekEndpoint['role'], sequence: number): TrekEndpoint | null => {
  const airport = airportOf(leg.iata);
  if (!airport || !leg.iata) return null;
  return {
    role,
    name: leg.airport ?? airport.name,
    code: leg.iata,
    lat: airport.lat,
    lng: airport.lng,
    timezone: airport.timezone,
    local_date: leg.date,
    local_time: leg.time,
    sequence,
  };
};

/** 값이 있는 열쇠만 남긴다. TREK 은 metadata 값을 문자열로 기대한다. */
const metadataOf = (flight: NolFlight): TrekFlightMetadata =>
  Object.fromEntries(
    Object.entries({
      airline: flight.airline,
      flight_number: flight.flightName,
      departure_airport: flight.from.iata,
      arrival_airport: flight.to.iata,
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''),
  );

const terminalNote = (label: string, leg: NolFlightLeg): string | null =>
  leg.terminal ? `${label} 터미널 ${leg.terminal}` : null;

export function toFlightInput(flight: NolFlight, memo: string | null): TrekFlightInput {
  const name = flight.flightName ?? flight.airline ?? '항공편';
  const notes = [memo, terminalNote('출발', flight.from), terminalNote('도착', flight.to)].filter(
    (line): line is string => Boolean(line),
  );
  return {
    type: 'flight',
    title: `${name} ${flight.from.iata ?? UNKNOWN_AIRPORT} → ${flight.to.iata ?? UNKNOWN_AIRPORT}`,
    reservation_time: localDateTime(flight.from),
    reservation_end_time: localDateTime(flight.to),
    notes: notes.length ? notes.join('\n') : null,
    metadata: metadataOf(flight),
    endpoints: [endpointOf(flight.from, 'from', FROM_SEQUENCE), endpointOf(flight.to, 'to', TO_SEQUENCE)].filter(
      (endpoint): endpoint is TrekEndpoint => endpoint !== null,
    ),
  };
}
