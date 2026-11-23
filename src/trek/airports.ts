import { z } from 'zod';
import airportData from './airports.json';

// 항공편 출발·도착 지점에 넣을 공항 좌표.
// TREK 에 공항 DB 가 있지만 플러그인은 닿을 수 없고, 좌표 없는 지점은 TREK 이 조용히 버린다.
// 그래서 실제 데이터에 나온 공항만 airports.json 에 둔다. 값은 TREK 5.1.4 이미지의
// server/assets/airports.json (OurAirports 기반)에서 옮겼다.
// 여기 없는 공항은 예약 metadata 의 IATA 코드로 TREK 이 재시작 때 채운다.

const AirportSchema = z.object({
  name: z.string(),
  lat: z.number(),
  lng: z.number(),
  /** IANA 시간대 */
  timezone: z.string(),
});
export type Airport = z.infer<typeof AirportSchema>;

const AIRPORTS: Readonly<Record<string, Airport>> = z.record(z.string(), AirportSchema).parse(airportData);

export const airportOf = (iata: string | null): Airport | null => (iata ? (AIRPORTS[iata] ?? null) : null);
