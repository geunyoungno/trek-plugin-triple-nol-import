# 작업 인계 문서

이 저장소의 첫 작업은 Claude 앱 대화에서 진행했고, 이후 작업은 맥의 Claude Code 로 이어 간다.
이 문서는 그 대화에서 알아낸 것과 남은 일을 옮겨 적은 것이다. 작업이 진행되면 이 문서를 고치고,
다 끝난 항목은 지운다. 오래 남겨 둘 원칙과 구조는 `CLAUDE.md` 와 `README.md` 에 있다.

작성일: 2026-11-23

---

## 1. 배경

- 사용자는 개인 UGREEN NAS 에 TREK 5.1.4 를 Docker 로 올려 쓰고 있다. Tailscale 주소로 접속한다.
- 여행 계획을 트리플 앱에 쌓아 왔는데, 트리플이 야놀자와 합쳐지며 앱이 닫혔고 데이터는 NOL
  (`tour.yanolja.com`) 로 넘어갔다. 그 전에는 구글 트립스가 닫히는 것도 겪었다.
- 그래서 여행 기록을 본인이 운영하는 TREK 으로 옮기려 한다. 같은 처지인 사람도 쓸 수 있게
  저장소로 관리한다. 지금 계정에는 여행이 18개 있다 (2019년 다낭 ~ 2026년).
- 야놀자에는 공식 내보내기가 없다. 로그인한 브라우저가 쓰는 내부 API 를 같은 방식으로 조회한다.

## 2. 지금 상태

| 항목 | 상태 |
| --- | --- |
| 저장소 첫 커밋 | 커밋됨. **푸시가 남았다** (5장 1번) |
| 타입 검사, 테스트, 빌드, zip | 이 맥에서 통과 (2026-11-23, Node 26, 테스트 121개) |
| 여행 목록 조회 | 실제 야놀자 서버에서 확인됨 (18개 전부) |
| 1일차 일정 조회 | 실제 서버에서 확인됨 |
| 2일차 이후 일정 조회 | 실제 서버에서 확인됨 (3.4) |
| 전체 여행 받기 | 18개, 63일치 받음. 일정 종류 다섯 가지 모두 풀림 (3.5) |
| 플러그인을 실제 TREK 에 설치 | 맥의 로컬 TREK 5.1.4 에서 설치·쿠키 저장·목록 18개 조회까지 됨. NAS 는 아직 (5장 2번) |
| TREK 으로 가져오기 | 맥의 로컬 TREK 에서 다낭·후쿠오카 가져오기 확인 (브랜치 `feat/trek-import`). 숙박 구간·대표 사진은 아직 (5장 3·4번) |

이전 맥(M1)에서 받아 둔 `nol-export-data/` 는 1일차만 들어 있는 옛 형식이라 쓸모가 없다. 다시 받아야 한다.

## 3. 야놀자(NOL) 쪽에서 알아낸 것

전부 브라우저 개발자 도구로 관찰한 것이다. 문서가 없으니 바뀌면 다시 관찰해야 한다.

### 3.1 인증

- 로그인은 `yanolja_sid` 쿠키로 유지된다. 발급 후 약 3시간 뒤 만료된다.
- 야놀자 앞단이 Cloudflare 다. 봇 확인을 통과했다는 표시가 `cf_clearance` 쿠키에 들어 있다.
  그래서 쿠키 하나만 고르지 말고 **cookie 헤더 값 전체**를 쓴다.
- Claude 앱의 내장 브라우저로는 로그인 화면의 봇 확인을 통과하지 못했다. 사용자가 평소 쓰는
  Chrome 에서 직접 로그인하고 쿠키를 복사하는 방식만 통한다.
- Node 의 `fetch` 로 보낸 요청은 Cloudflare 에 막히지 않았다 (맥에서 확인).
  **NAS 에서 보내는 요청이 막히는지는 모른다.** IP 가 달라지므로 가능성이 있다.

### 3.2 여행 목록

- `POST https://tour.yanolja.com/nol-api/graphql`, operationName `GetUserGeneralTripList`
- 변수 `{ page, size }`. **page 는 0 부터**다. size 는 브라우저가 10 을 쓴다.
- 응답: `data.userTripList.items[]`, `totalCount`
- 헤더 `nol-service: yanolja`, `x-service-origin: nol`, `x-user-type: nol-user`,
  `nol_device_id: <쿠키의 같은 이름 값>`, `sec-fetch-site: same-origin` 등을 브라우저처럼 보낸다.
- **함정:** 쿼리문을 줄여 쓰고 `sec-fetch-*` 헤더를 빼고 page 를 1 부터 넘겼을 때, 오류 없이
  `totalCount: 0` 인 빈 목록이 왔다. 셋 중 무엇이 결정적이었는지는 가려내지 못했다.
  지금 코드는 셋 다 브라우저와 같게 맞춘 상태이고 이 상태에서 동작한다. 줄이려면 하나씩 빼 보며 확인할 것.
- 빈 목록은 "로그인 안 된 손님" 취급이다. 인증 오류(401/403)가 아니라 200 으로 온다.

### 3.3 여행 상세

- 일정 페이지는 Next.js 다. 데이터가 GraphQL 이 아니라 페이지 데이터로 온다.
  - HTML: `GET /plan/trips/<여행ID>` 안의 `<script id="__NEXT_DATA__">` 에 `buildId` 와 `props.pageProps`
  - 데이터 주소: `GET /plan/_next/data/<buildId>/trips/<여행ID>.json?tripId=<여행ID>` (헤더 `x-nextjs-data: 1`)
- `buildId` 는 야놀자가 배포할 때마다 바뀐다. 그래서 처음 한 번 HTML 에서 얻고, 404 면 다시 얻는다.
- `pageProps.__APOLLO_CACHE__` 가 본체다. Apollo 의 정규화 캐시라서 일정이 장소를
  `{ "__ref": "Poi:<id>" }` 로 가리킨다. `src/nol/parse.ts` 가 이걸 풀어 준다.
- **한 응답에 하루치만 들어 있다.** `pageProps.day` 가 1 이고, 캐시에는
  `getGeneralTripPlansByTripIdAndDay({"day":1,"tripId":...})` 하나만 있다.
  화면에서 Day 2 탭을 누르면 그때 GraphQL 로 따로 불러오는 것으로 보인다.

### 3.4 2일차 이후 — 확인됨

데이터 주소에 `day=<n>` 을 붙이면(`?day=2&tripId=...`) 서버가 그 일차의 일정을 준다.
2026-11-23 실제 서버에서 4일짜리 여행 하나(미야코지마)를 받아, 일차마다 개수(13+4+3+4)와 장소가
서로 다른 것을 확인했다. GraphQL 대안은 필요 없다.

### 3.5 일정 항목의 종류

`GeneralTripPlan.type` 이 다섯 가지 관찰됐다.

| type | 내용 | 정리된 형식 |
| --- | --- | --- |
| `POI` | 야놀자 장소 사전의 장소. `poi` 가 `Poi:<id>` 를 가리킴 | `kind: 'place'`, `place.source: 'poi'` |
| `EXTERNAL_LINK` | 숙소. `externalLink` 에 이름·좌표·링크가 직접 들어 있음 | `kind: 'place'`, `place.source: 'externalLink'` |
| `FLIGHT` | 항공편. `flightSchedule` 이 `FlightSchedule:<id>` 를 가리킴 | `kind: 'flight'` |
| `MEMO` | 메모만 있는 항목. `memo`(와 `memoImages`)만 채워지고 장소·항공편은 모두 null | `kind: 'memo'` |
| `CUSTOM_POI` | 직접 입력한 장소. `customPoi` 가 `TripCustomPoi:<id>` 를 가리킴 | `kind: 'place'`, `place.source: 'custom'` |

- 좌표: POI 는 GeoJSON 이라 `[경도, 위도]` 순서, EXTERNAL_LINK 는 `{ latitude, longitude }`.
- 항공편에는 공항 IATA 코드와 현지 날짜·시각이 있고 **공항 좌표는 없다.**
- 같은 장소가 하루에 여러 번 나온다 (숙소가 아침·저녁에 한 번씩). `place.nolId` 로 같은 장소를 알아본다.
- 일정마다 `memo` 가 있다 ("체크인 14:00", "원피스, 난방 80.0 | 반바지 50.0").
- `time` 은 본 예시가 전부 null 이었다.
- `TripCustomPoi`: `title`, `type`(attraction·hotel·restaurant), `source.names`(ko·en·local),
  `source.geolocation`(GeoJSON `[경도, 위도]`). 분류·소개·이미지는 없다. 본 12개 모두 좌표가 있었다.
- `memoImages` 는 `MemoImage:<id>` 를 가리키고, 항목에 `url`·`width`·`height`·썸네일 주소가 있다.
  주소는 `multimedia.yanolja.com` 이다. 정리된 형식은 `{ url, width, height }`.
- 2026-11-23 전체 18개(63일치)의 개수: POI 260, EXTERNAL_LINK 34, MEMO 25, CUSTOM_POI 13, FLIGHT 12.
  다섯 종류 밖의 type 은 없었고, 좌표 없는 장소도 없었다.
- 그날 받은 `nol-export-data/trips/*.json` 은 이 처리를 넣기 **전** 코드로 만든 것이라 MEMO·CUSTOM_POI 가
  `unknown` 으로 들어 있다. 정리된 파일이 필요하면 내보내기를 다시 돌린다 (`raw/` 원본은 그대로 쓸 수 있다).

## 4. TREK 플러그인 쪽에서 알아낸 것

출처는 TREK 저장소의 `wiki/Plugin-Development.md`, `wiki/Plugin-Cookbook.md`, `wiki/Plugin-Permissions.md`
와 `trek-plugin-sdk@1.7.0` 의 타입 정의다. 쓰기 전에 설치된 SDK 의 `node_modules/trek-plugin-sdk/dist/index.d.ts` 로 다시 확인할 것.

### 4.1 일반

- 플러그인은 TREK 본체와 분리된 자식 프로세스에서 돈다. 매니페스트에 적은 권한만 쓸 수 있다.
- 매니페스트의 `trek` 범위는 설치·활성화 때 강제된다. 공식 생성 도구는 아직 `>=4.0.0 <5.0.0` 을 써 주지만,
  대상 TREK 이 5.1.4 라서 `>=5.0.0 <6.0.0` 으로 적었다. 2026-11-23 맥의 로컬 TREK 5.1.4 에서 업로드·활성화가 받아들여졌다.
- 바깥 접속은 평범한 `fetch` 다. `permissions` 의 `http:outbound:<host>` 와 `egress` 의 같은 host 가 둘 다 있어야 한다.
- 쿠키는 `settings` 에 `scope: "user"`, `secret: true` 로 선언했다. 사용자가 **Settings → Plugins** 에서 넣고,
  서버에서 `ctx.settings.get('nol_cookie')` 로 읽는다. 암호화 저장되고 화면(iframe)으로는 내려가지 않는다.
- 설치는 **Admin → Plugins** 에서 zip 을 올린다. zip 에는 루트 파일과 `server/`, `client/` 만 들어간다
  (`npm run pack`). `src/`, `test/`, `docs/` 는 자동으로 빠진다.

### 4.2 가져오기에 쓸 기능

| 호출 | 하는 일 | 필요한 권한 |
| --- | --- | --- |
| `ctx.trips.create({ title, start_date, end_date, description?, currency? })` | 실행한 사용자 소유의 새 여행. 날짜 범위만큼 날짜(day)가 자동으로 만들어진다 | `db:create:trips` |
| `ctx.trips.getDays(tripId)` | 여행의 날짜 목록. 만들어진 day 의 id 를 얻는 데 쓴다 | `db:read:trips` |
| `ctx.places.create(tripId, { name, lat, lng, ... })` | 장소 추가. `name` 만 필수이고 나머지는 열려 있다 | `db:write:places` |
| `ctx.itinerary.assign(tripId, dayId, placeId, notes?)` | 장소를 날짜에 배치. `notes` 에 일정 메모를 넣을 수 있다 | `db:write:itinerary` |
| `ctx.reservations.create(tripId, { type: 'flight', title, endpoints })` | 항공편 예약 | `db:write:reservations` |
| `ctx.accommodations.create(tripId, { place_id, start_day_id, end_day_id, check_in? })` | 숙박 구간 | `db:write:accommodations` |
| `ctx.meta.set('trip', tripId, key, value)` | 플러그인 전용 꼬리표 저장. 중복 가져오기 방지에 쓸 수 있다 | `db:meta` |

확인된 세부 사항:

- 장소에 넣을 수 있는 것으로 보이는 필드: `name`, `lat`, `lng`, `notes`, `description`, `image_url`, `website`, `phone`,
  `opening_hours`, `category`. 정확한 이름과 `category`·`opening_hours` 의 모양은 TREK 의
  `shared/src/place/place.schema.ts` 를 확인할 것. 틀린 필드는 조용히 무시될 수 있다.
- 항공편의 `endpoints` 항목: `{ role: 'from' | 'to' | 'stop', name, code?, lat?, lng?, timezone?, local_date?, local_time?, sequence? }`.
  **좌표가 없는 endpoint 는 검증은 통과하지만 저장 때 버려진다**고 스키마 주석에 적혀 있다.
  야놀자 데이터에는 공항 좌표가 없으므로, 공항 좌표를 어디서 얻을지 정해야 한다 (6장).
- 날짜를 따로 만드는 `ctx.days.create` 는 맨 뒤에만 붙는다. 여행을 날짜 범위로 만들면 필요 없다.
- 쓰기 호출은 요청을 보낸 사용자의 권한으로 실행된다 (route 안에서만 된다).

### 4.3 TREK 소스(v5.1.4)로 확인한 쓰기 제약

2026-11-23 `liketrek/TREK` v5.1.4 서버 코드를 읽어 확인했다. 파일 경로는 그 저장소 기준.

- `trips.create`: 날짜 범위의 하루마다 day 를 만든다 (1~999일). 날짜 형식은 검사하지 않으니 `YYYY-MM-DD` 로.
  title 200자, description 2000자. (`server/src/nest/trips/trips.service.ts`)
- `places.create`: 정해진 필드만 저장하고 나머지는 조용히 버린다. 외부 id 필드는 없다 → `ctx.meta`.
  `image_url` 은 https·`/uploads/`·base64(2048자 이하)만, `opening_hours` 는 월요일부터 7일 JSON 문자열,
  시각은 `00:00`~`23:59`. (`places.service.ts`, `shared/src/place/place-hours.ts`)
- 분류는 설치 때 넣는 기본 10개(Hotel, Restaurant, Attraction, Shopping, Transport, Activity, Bar/Cafe, Beach,
  Nature, Other). id 는 설치마다 다를 수 있어 이름으로 찾는다. (`server/src/db/seeders/CategorySeeder.ts`)
- `itinerary.assign`: 호출 순서가 곧 표시 순서다 (order_index 는 0 부터). 같은 장소를 여러 번 배치할 수 있다.
- `daynotes.create`: `text` 가 제목(500자), `time` 이 **본문**(시각 아님), `sort_order` 는 장소 배치와 같은
  정렬 공간이다 (로컬 TREK 에서 장소 사이에 섞여 보이는 것 확인).
- `reservations.create`: 좌표 없는 endpoint 는 조용히 버린다. 편명·항공사·공항 코드는 `metadata`,
  출발 시각은 `reservation_time`(`YYYY-MM-DDTHH:mm`). 일차는 시각으로 자동 연결. 여행 멤버에게 예약 알림이 간다.
- 공항 DB(`server/assets/airports.json`)는 플러그인이 쓸 수 없다. endpoint 없는 항공편은 서버 재시작 때
  `metadata.departure_airport`·`arrival_airport` 로 채워진다. (`server/src/nest/airports/airports.service.ts`)
- `accommodations.create`: 숙박 구간과 함께 호텔 예약과 첫날 배치까지 자동으로 만든다. 같은 숙소를 따로
  배치하면 겹친다.
- 사진: `files.create` 로 여행 파일 저장·장소 연결은 되지만, 그 파일을 대표 사진으로 지정하는 것
  (`setImageFromFile`)은 앱 화면과 MCP(`set_place_image_from_file`)에만 있다.
- 플러그인 라우트는 30초 안에 끝나야 하고, 응답한 뒤의 `ctx` 호출은 거부된다. `ctx` 호출은 순간 60회,
  초당 20회, 동시 16개로 제한되고 넘으면 기다리지 않고 바로 거부된다.
- **화면은 8초에 끊긴다.** 플러그인 화면의 `trek.invoke` 는 TREK 공용 axios(`client/src/api/client.ts:120`,
  `timeout: 8000`)를 써서 8초가 지나면 "timeout of 8000ms exceeded" 로 실패한다. 서버 쪽 30초
  (`plugin-supervisor.ts:488`)와 함께 코드에 박혀 있어 환경변수로 바꿀 수 없다 (2026-11-24 확인).
  서버는 끊긴 뒤에도 하던 요청을 끝까지 한다. 그래서 step 은 5초(사진은 2초가 지나면 시작하지 않음, 사진 받기 4초)로
  끊고, 화면은 끊기면 "아직 하는 중" 으로 보고 다시 부른다. 파일 풀기는 잠금(`unpack_until`)으로 두 번 풀지 않는다.
- 사진이 많은 zip(16MB, 사진 128장)은 조각을 보내느라 호출 한도를 쓴 뒤 finish 가 몰아 불러 막혔다.
  올리기 경로의 db 호출은 플러그인 하나에 둔 문(`src/import/pace.ts`)을 100ms 간격으로 지난다.

## 5. 할 일 (순서대로)

### 1. 첫 푸시

첫 커밋은 끝났다. 커밋된 샘플은 가짜 값의 `test/fixtures/fake/` 뿐이고, 실제 응답은 `test/fixtures/real/`
(커밋 안 함)에 있다. **푸시는 사용자에게 확인받은 뒤에만** 한다.

```bash
git push -u origin main
```

### 2. 지금 플러그인을 TREK 에 올려 보기

가져오기를 만들기 전에, 뼈대가 실제 TREK 5.1.4 에서 뜨는지부터 본다.

```bash
npm run pack   # plugin.zip
```

Admin → Plugins 에서 올리고 켠 뒤, Settings → Plugins 에 쿠키를 넣고 목록이 뜨는지 확인한다.

2026-11-23 맥의 로컬 TREK (`~/Data/docker/trek`, http://localhost:3100, 임시 시험용) 에서 확인한 것:

- 업로드와 활성화가 받아들여졌다 (매니페스트, `trek` 범위 `>=5.0.0 <6.0.0` 통과).
- 상단 메뉴에 "트리플·NOL 여행 가져오기" 가 생기고, 화면(iframe)이 뜬다. `/status` 호출이 동작한다.
- Settings → Plugins 에 "NOL 쿠키", "브라우저 USER-AGENT" 칸이 뜬다.
- 쿠키 없이 목록을 부르면 `/trips` 가 400 을 주고 화면은 TREK 알림으로 오류를 띄운다.

- 사용자가 쿠키를 저장하자 "쿠키 10개가 저장되어 있습니다" 가 뜨고, 목록 불러오기로 18개가 모두 떴다.
  맥에서 도는 TREK 컨테이너의 요청은 Cloudflare 에 막히지 않았다. TREK 로그에 쿠키 값은 찍히지 않았다.

남은 것: NAS 에서 같은 확인과 Cloudflare 차단 여부. 막혀도 3번(변환)은 그대로 진행할 수 있다.

막히면(`blocked`) 플러그인이 직접 조회하는 방식은 NAS 에서 쓸 수 없다. 그때는 방향을 바꾼다:
맥에서 내보내기 도구로 받은 JSON 파일을 플러그인 화면에 올려 가져오는 방식 (`NolTrip` 을 입력으로).
변환 코드는 두 방식에서 같으므로 3번은 그대로 진행할 수 있다.

### 3. 가져오기 확인 결과 (계획 Task 5·6)

가져오기는 끝났다 (`docs/superpowers/plans/2026-11-23-trek-import-routes.md` Task 1~5, 브랜치 `feat/trek-import`).
2026-11-23 맥의 로컬 TREK 에서 다낭·후쿠오카를 가져와 확인한 것:

- 다낭 작업 87개, 후쿠오카 48개, 건너뜀 0. 장소·일차별 순서·배치 메모·항공편(시각·경로)·장소별 첨부 사진이 들어갔다.
- **날짜 메모가 장소 사이 원래 자리에 보인다** (후쿠오카 3일차: 장소, 장소, 메모, 장소, 장소, 장소).
- 영업시간 요일은 1=월요일이 맞다 (다낭 대성당: 야놀자 7 이 없음 = 일요일 휴무, TREK 에 토요일 08:00–16:30).
- 장소의 출처·지역·야놀자 분류는 설명 대신 "라벨:값" 태그로 붙인다 (`출처:트리플/NOL`, `지역:다낭 시내`, `분류:관광명소`).
  TREK 장소에는 사용자 정의 필드가 없고 `source` 는 서버만 채운다. 태그는 사용자 전체 목록이라 같은 이름이 있으면
  다시 쓰고 없을 때만 만든다. 장소마다 다른 영어·현지 이름은 태그 목록을 어지럽히지 않게 설명에 남긴다.
- **TREK 5.1.4 여행 화면은 장소 태그를 보여 주지 않는다** (태그 화면은 컬렉션에만 있다, client `CollectionPlaceTags.tsx`).
  그래서 같은 값을 장소의 플러그인 메타(`nol_details`)에 두고 `placeDetailProvider` 훅으로 장소 패널에 "출처·지역·분류" 줄을
  띄운다 (권한 `hook:place-detail-provider`). 플러그인이 켜져 있을 때만 보인다. 이 기능 전에 가져온 여행에는 줄이 없다.
  2026-11-23 로컬 TREK 에서 군산 여행으로 패널에 줄이 보이는 것을 확인했다.
- 영어·현지 이름은 설정(Settings → Plugins, 사용자별)으로 고른다: "설명에 넣기"(기본 켜짐, 가져올 때 적용),
  "패널 줄로도 보이기"(기본 꺼짐, 볼 때 적용). 이름 줄은 설정과 상관없이 메타에 늘 저장한다.
  2026-11-23 로컬 TREK 에서 패널 설정을 켜고 여수 여행을 가져와 이름 줄이 나오는 것을 API 로 확인했다.
- 가져오기 기록은 플러그인 전용 DB(`db:own`)의 `import_jobs`·`import_places` 표에 둔다 (TREK 본 DB 가 아니다).
  끝나면 작업 목록(메모·장소 내용 전부)은 지우고, 요약(제목·상태·개수·TREK 여행 id)과 건너뛴 항목
  목록(일차·종류·이름·이유)만 남긴다. 계정을 지우면 `deleteUserData` 가, TREK 에서 여행을 지우면 `/imports` 가 줄째 지운다.
- 플러그인 화면의 "TREK 에서 열기" 는 `/trips/<id>` 로 간다. 이미 가져온 여행은 체크박스 대신 "가져옴" 으로 보인다.
- 가져온 장소 몇 곳에 사진 썸네일이 보였다. 우리는 대표 사진을 넣지 않으므로 TREK 의 장소 정보 공유 기능이
  채운 것으로 보인다 (확인 안 함).

숙박 구간 (계획 Task 6, 사용자 결정 2026-11-23):

- 로컬 TREK 에서 후쿠오카 숙소 하나로 직접 만들어 봤다. 1~3일차 머리에 숙소 띠가 붙고 호텔 예약이 생기며,
  이미 배치된 첫날에는 배치를 다시 만들지 않는다. 그래서 가져오기는 배치 뒤에 숙박 구간을 만든다.
- 구간은 숙소가 나온 첫날~마지막 날. 한 날에만 나오면 그날~다음 날 1박(마지막 날이면 그날 하루).
  실제 18개 여행에서 여러 날 17개, 한 날 1개(2024-07 전라 여행의 솔비치 펜션, 2일차만). 날짜는 TREK 화면에서 고친다.
- 숙박 구간을 넣은 뒤로 로컬 TREK 에서 다시 가져와 보지는 않았다 (단위·경로 테스트로만 확인).
- 알아 둘 것: 후쿠오카 1일차가 야놀자는 "메모, 메모, 항공편" 인데 TREK 은 "메모, 항공편, 메모" 로 보인다.
  TREK 이 항공편을 첫 메모와 같은 자리(-0.5)에 둔다. 항공편 자리는 플러그인이 정할 수 없다.

### 3-1. zip 파일로 가져오기 (계획 `docs/superpowers/plans/2026-11-23-zip-import.md`)

쿠키를 TREK 에 넣지 않는 방법 (사용자 결정 2026-11-23). 맥의 내보내기 도구가 `--zip` 으로 `nol-trips.zip`
(형식 `trek-nol-import` v1) 을 만들고, `--with-photos` 일 때만 사진을 넣는다. 화면은 zip 을 60,000자씩 잘라
`/upload/chunk` 로 보내고(플러그인 요청 본문 100KB 제한, server `bootstrap.ts`), 서버가 `/upload/finish` 에서 풀어
자체 DB 에 둔다. `/import/start` 에 `{ source: 'file', uploadId, tripId }` 를 주면 쿠키·야놀자 요청 없이 시작한다.
NAS 가 Cloudflare 에 막혀도 이 방법은 쓸 수 있다.
올리는 zip 은 **30MB** 까지다. TREK 이 플러그인 프로세스를 메모리(RSS 300MB, 힙 192MB)로 끊고 플러그인 DB 를
256MB 로 막아서다. 풀 때 압축 폭탄은 선언 크기로 막는다(풀린 합 64MB). 새 업로드를 시작하면 기한 지난 것과 그
사람의 이전 업로드를 지운다. 30MB 근처 파일을 실제 TREK 에서 올려 메모리를 재 보지는 않았다.
풀었다가 폴더째 다시 묶은 zip(이름 앞에 폴더, `__MACOSX/`)도 읽는다. 화면은 조각마다 세 번까지 다시 보내고,
끝내 빠진 조각은 finish 가 알려 주면 한 번 더 보낸다. 올린 지 24시간이 지나 지워진 뒤 이어 하면 사진은
"올린 파일이 지워졌습니다" 로 건너뛴다.

2026-11-23 로컬 TREK 확인: 받아 둔 원본으로 만든 실제 18개 zip(사진 없음, 250KB)을 올려 미야코지마를
가져왔고(장소 15, 사진 0, 직접 입력한 장소 태그 확인), 사진 포함 zip(목포, 사진 5장)으로 목포를 가져와 사진 5장이
장소에 붙었다. 내보내기 도구의 실제 야놀자 경로(조회 → zip)는 가짜 서버로만 확인했다.

### 4. 대표 사진 — MCP 연동 시 켜지는 기능 (사용자 결정 2026-11-23)

플러그인 `ctx` 로는 장소 대표 사진을 정할 수 없다. TREK 의 MCP 도구 `set_place_image_from_file`(첨부 사진을 복사해
대표 사진으로)만 된다. 플러그인 설정에서 MCP 연동을 켜면 가져온 장소의 첨부 사진을 대표 사진으로 지정하게 한다.
확인할 것: 플러그인이 자기 TREK 의 MCP 를 부를 수 있는지 (egress 로 자기 호스트, 루프백 차단 여부, 토큰 보관).
안 되면 Claude 같은 MCP 클라이언트로 한 번에 지정하는 방법을 README 에 안내한다. 별도 계획으로.

### 5. 마무리

- `docs/screenshot.png` (16:9), README 의 Screenshots·Permissions 갱신
- 라이선스 결정
- 태그와 릴리스 zip

## 6. 사용자가 정할 것

- **라이선스.** README 에 "미정".

정한 것 (2026-11-23):

- 메모만 있는 항목 → 날짜 메모(`daynotes`), 원래 순서 자리에 (`sort_order` 를 장소 사이 값으로).
- 공항 좌표 → 데이터에 나온 공항 8곳 표(`src/trek/airports.json`) + 표에 없으면 metadata 의 IATA 로 TREK 재시작 때 채움.
- 숙소 → 숙박 구간을 로컬 TREK 에서 시험해 보고, 안 되면 장소로만 (5장 3번).
- 사진 → 야놀자 주소를 대표 사진에 넣지 않는다. 받아서 여행 파일로 붙이고, 대표 사진은 MCP 연동 기능으로 (5장 4번).

## 7. 지켜야 할 선

- 야놀자에는 조회만 한다.
- 쿠키는 사용자가 직접 다룬다. Claude 는 쿠키 값을 받아 요청을 보내거나, 봇 확인을 우회하려 하지 않는다.
  내보내기 명령은 사용자가 실행하고 결과만 공유한다. 대화에 쿠키가 붙여 넣어지면 쓰지 말고, 작업 뒤
  야놀자에서 로그아웃해 무효화하라고 알린다.
- 실제 여행 데이터와 쿠키는 커밋하지 않는다.
