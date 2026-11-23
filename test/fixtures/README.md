# 샘플 응답

야놀자(NOL) 일정 페이지 응답(`pageProps`)을 두 폴더로 나눠 둡니다.

| 폴더 | 내용 | 커밋 |
| --- | --- | --- |
| `fake/` | 실제 응답 구조에 날짜·숙소·메모·편명을 가짜로 바꿔 넣은 것. 일반 테스트가 씁니다 | 함 |
| `real/` | 실제 응답에서 계정 ID 와 예약 번호만 지운 것. `test/real-fixtures.test.ts` 가 씁니다 | **안 함** (`.gitignore`) |

`real/` 이 없거나 비어 있으면 실제 샘플 테스트는 건너뜁니다.

## fake/ 의 파일

| 파일 | 내용 |
| --- | --- |
| `danang-day1.json` | 해외 여행 1일차. 항공편, 장소, 숙소 링크, 메모 |
| `taipei-day1.json` | 해외 여행 1일차. 같은 장소가 하루에 여러 번 나오는 경우 |
| `jeonju-day1.json` | 국내 여행 1일차. 야놀자에서 예약한 숙소 |
| `miyakojima-day1.json` | 해외 여행 1일차. 직접 입력한 장소(`CUSTOM_POI`), 메모만 있는 항목(`MEMO`) |
| `fukuoka-day1.json` | 해외 여행 1일차. 사진이 붙은 메모(`MemoImage`) |

## real/ 에서 지운 것

- 계정 ID (`userId`, `companions`)
- 예약 번호 (`hotelReservationId`, `compositeOrderId`, `tnaBookingId`)
- 여행·일정·항공편·직접 입력한 장소·메모 사진의 고유 ID (가짜 ID 로 바꿈)
- 추적용 값 (`_sentryTraceData`, `_sentryBaggage`), 브라우저 정보

## fake/ 에서 더 바꾼 것

- 여행·항공편 날짜: 연도를 2030~2034 로 바꿈 (파일마다 다르게) (월·일은 그대로). 일정의 `createdAt` 은 그해 1월 1일
- 숙소(`externalLink`): 이름은 "샘플 호텔 N", 링크·`propertyId`·이미지 주소는 가짜, 좌표는 소수 둘째 자리까지
- 직접 입력한 장소(`TripCustomPoi`): 이름은 "샘플 장소 N" / "Sample Place N", 좌표는 소수 둘째 자리까지
- 메모 사진(`MemoImage`): 주소는 `https://example.com/memo-N.jpg`
- 메모: "체크인 14:00" 말고는 "메모 예시 N"
- 항공편 편명: 항공사 코드 뒤 숫자를 바꿈

장소 사전의 장소 정보(이름, 좌표, 소개)는 공개 정보라 그대로 두었습니다.
새 샘플은 먼저 `real/` 에 위 "지운 것"을 지워 넣고, 같은 규칙으로 바꾼 것을 `fake/` 에 둡니다.
쿠키나 세션 값이 섞여 있지 않은지 확인하세요.
