# 작업 인계 문서

다른 AI 세션(Claude Code, Codex 등)이 이 저장소 작업을 이어받을 때 처음 읽는 문서다.
지금 상태와 남은 일, 지금까지 알아낸 것, 지켜야 할 선을 적는다. 일이 진행되면 고치고 끝난 항목은 지운다.
오래 남겨 둘 원칙과 구조는 `CLAUDE.md` 와 `README.md` 에 있다.

마지막 갱신: 2026-11-27 (KST)

## 0. 이어받는 세션이 먼저 할 것

1. `CLAUDE.md`(반드시 지킬 것·코드 규칙·커밋 형식)와 이 문서의 7장(지켜야 할 선)을 읽는다.
2. 사용자에게는 **한국어로** 답한다. 영어로 답했다가 여러 번 지적받았다.
3. 브랜치는 `main`(`feat/trek-import` 머지 완료). `npm run check` 로 상태를 확인한다 (2026-11-27 기준 테스트 215개 통과, Node v26).
4. **푸시는 사용자 확인 없이 하지 않는다.** 커밋은 변경마다 바로 한다 (`git add <파일>`, `-A` 금지).
5. 남은 일은 5장 순서대로. 그중 "정해 주셔야 할 것" 은 사용자에게 묻고 시작한다.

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
| 저장소 | `origin` 은 `git@github.com:geunyoungno/trek-plugin-triple-nol-import.git`, `main` 푸시 완료 |
| 브랜치 | `main` (`feat/trek-import` 머지 완료) |
| 라이선스 | MIT (`LICENSE`, `package.json`, `README.md`) |
| `backup/before-fixture-rewrite` | 실제 여행 데이터가 든 옛 로컬 브랜치. **절대 푸시하지 않는다** |
| 타입 검사·테스트·빌드 | `npm run check` 통과 (2026-11-27, 테스트 215개). `plugin.zip` 최신 커밋으로 만들어 둠 |
| 야놀자 조회 | 목록 18개, 전체 63일치, 일정 종류 다섯 가지 모두 실제 서버에서 확인 (3장) |
| TREK 가져오기 | 맥의 로컬 TREK 5.1.4 에서 쿠키 방식·zip 방식·8초 초과 재시도·29.5MB 대용량 zip 모두 확인 (4.3~4.5) |
| 사진 | 여행 파일로 붙는다. 파일 이름은 `시작일_여행_n일차_장소_메모k.확장자` (4.6, 로컬 TREK 확인 완료) |
| NAS 설치 | NAS TREK v5.3.1(`https://trek.xalda-rigel.ts.net`, TSDProxy 경유)에 `plugin.zip` 설치·활성화 완료 (2027-01-01). 쿠키 방식 Cloudflare 차단 여부와 실제 가져오기는 아직 미확인 (5장 1번) |

### 2.1 로컬 시험 환경

- 로컬 TREK: `~/Data/docker/trek` (Docker), http://localhost:3100. 시험용이라 지워도 된다.
- 관리자 로그인: `~/Data/docker/trek/.admin-password` (1줄 이메일, 2줄 비밀번호). **스크립트 안에서만 읽고 출력하지 않는다.**
  사용자는 Claude 가 이 파일로 직접 로그인해 확인하길 원한다 ("너가 해봐 로그인 너가 알지 않아?").
- 브라우저 확인은 `ego-browser` 스킬을 쓴다.
- 사진 원본 위치: TREK 이 `~/Data/docker/trek/uploads/files/` 와 `~/Data/docker/trek/data/travel.db` 의 `trip_files` 에 둔다.
  zip 방식은 거쳐 가는 사본을 플러그인 DB(`data/plugins-data/triple-nol-import/plugin.db` 의 `upload_photos`)에 24시간 둔다.
- 지금 들어 있는 여행: 18개 여행 전체(TREK 여행 id 16~18, 20~34)가 사진 133장(새 파일 이름 규칙
  `시작일_여행_n일차_장소_메모k.확장자`)·숙박 18곳·예약 30건(호텔 18 + 항공편 12)까지 모두 들어 있다 (건너뜀 0건).
- 내보낸 zip (커밋 안 함, `nol-export-data/_tools/`): `with-photos/nol-trips.zip`(16.3MB, 18개, 사진 128장),
  `nol-trips.zip`(사진 없음), `nol-trips-photos.zip`(목포만).
- 내보내기는 **사용자가 직접** `NOL_COOKIE="$(pbpaste)" node dist/cli/export.mjs ...` 로 돌린다. Claude 는 쿠키를 받지 않는다.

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
  2026-11-27 로컬 TREK 에서 쿠키 방식 시작(`/import/start`)이 11초 걸릴 때 화면이 8초에 끊긴 뒤 `/imports` 를 2초마다
  조회해 `creating` → `running` 을 거쳐 `/import/step` 으로 자동 이어 가 완료하는 것을 확인했다.
- 사진이 많은 zip(16MB, 사진 128장)이나 18개 여행 연속 가져오기는 조각 올리기·사진 읽기·쓰기·진행 저장이 몰려 호출 한도에 걸릴 수 있다.
  플러그인 하나에 둔 db 문과 쓰기 문(`src/import/pace.ts`, 각 100ms = 초당 10회)을 모든 요청이 공유해 둘을 합쳐도 초당 20회를 넘지 않게 하고,
  화면은 `/import/start` 와 `/import/step` 모두 `busy` 이면 1초 쉬고 다시 부른다.

### 4.4 가져오기 — 로컬 TREK 에서 확인한 것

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
- 2026-11-27 로컬 TREK 에서 후쿠오카(16, 숙소 2곳)·목포(17, 숙소 1곳)·다낭(18, 숙소 1곳)을 다시 가져와 숙박 구간과
  호텔 예약이 함께 만들어지는 것을 확인했다.
- 알아 둘 것: 후쿠오카 1일차가 야놀자는 "메모, 메모, 항공편" 인데 TREK 은 "메모, 항공편, 메모" 로 보인다.
  TREK 이 항공편을 첫 메모와 같은 자리(-0.5)에 둔다. 항공편 자리는 플러그인이 정할 수 없다.

### 4.5 zip 파일로 가져오기 (계획 `docs/superpowers/plans/2026-11-23-zip-import.md`)

쿠키를 TREK 에 넣지 않는 방법 (사용자 결정 2026-11-23). 맥의 내보내기 도구가 `--zip` 으로 `nol-trips.zip`
(형식 `trek-nol-import` v1) 을 만들고, `--with-photos` 일 때만 사진을 넣는다. 화면은 zip 을 60,000자씩 잘라
`/upload/chunk` 로 보내고(플러그인 요청 본문 100KB 제한, server `bootstrap.ts`), 서버가 `/upload/finish` 에서 풀어
자체 DB 에 둔다. `/import/start` 에 `{ source: 'file', uploadId, tripId }` 를 주면 쿠키·야놀자 요청 없이 시작한다.
NAS 가 Cloudflare 에 막혀도 이 방법은 쓸 수 있다.
올리는 zip 은 **30MB** 까지다. TREK 이 플러그인 프로세스를 메모리(RSS 300MB, 힙 192MB)로 끊고 플러그인 DB 를
256MB 로 막아서다. 풀 때 압축 폭탄은 선언 크기로 막는다(풀린 합 64MB). 새 업로드를 시작하면 기한 지난 것과 그
사람의 이전 업로드를 지운다.
2026-11-27 로컬 TREK 에서 29.46MB 시험 zip(조각 687개, 사진 182장, 여행 19개)을 올려 측정한 결과:
총 216.7초(조각 업로드 207.6초 + 풀기 9.1초, 풀기가 8초를 넘어 화면이 한 번 끊겼으나 잠금 덕분에 2초 뒤 재시도로 결과 수신),
플러그인 프로세스 피크 RSS 248.8MB·최대 HWM 267.1MB(상한 300MB 안쪽), 플러그인 DB 45.3MB(40.4MB + WAL 4.9MB, 상한 256MB 안쪽).
풀었다가 폴더째 다시 묶은 zip(이름 앞에 폴더, `__MACOSX/`)도 읽는다. 화면은 조각마다 세 번까지 다시 보내고,
끝내 빠진 조각은 finish 가 알려 주면 한 번 더 보낸다. 올린 지 24시간이 지나 지워진 뒤 이어 하면 사진은
"올린 파일이 지워졌습니다" 로 건너뛴다.

2026-11-23 로컬 TREK 확인: 받아 둔 원본으로 만든 실제 18개 zip(사진 없음, 250KB)을 올려 미야코지마를
가져왔고(장소 15, 사진 0, 직접 입력한 장소 태그 확인), 사진 포함 zip(목포, 사진 5장)으로 목포를 가져와 사진 5장이
장소에 붙었다. 2026-11-27 16.3MB 사진 포함 zip(18개 여행, 사진 128장, 121초, 최대 HWM 153.6MB)을 올려
후쿠오카·목포·다낭을 가져왔다. 내보내기 도구의 실제 야놀자 경로(조회 → zip)는 가짜 서버로만 확인했다.

### 4.6 사진 파일 이름

- `src/trek/photo-name.ts`. `시작일_여행(30자)_n일차_장소(40자)_메모k` + 받은 사진의 확장자.
- 시작일은 같은 곳을 여러 번 간 여행끼리 구분하려고 붙인다 (사용자 요청 2026-11-27). 모르면 뺀다.
- 장소 사진은 그 장소가 처음 나온 날, 메모 번호는 같은 날·장소 안에서 센다. 그래도 겹치면 ` (2)`.
- 파일 이름에 못 쓰는 글자는 `_`, 연속 공백은 한 칸. 이 필드(`fileName`)가 없던 시절에 저장된 작업은 받은 이름을 쓴다.
- 2026-11-27 로컬 TREK 에서 후쿠오카(16)·목포(17)·다낭(18)을 다시 가져와 장소 사진(`2019-10-19_다낭 여행_1일차_한시장.webp`),
  장소 메모 사진(`2025-03-08_후쿠오카 여행_3일차_벳푸 키타하마_메모1.jpg`, `_메모2.jpg`),
  날짜 메모 사진(`2025-03-08_후쿠오카 여행_1일차_메모1.jpg`)까지 모두 새 이름으로 붙는 것을 확인했다.

## 5. 할 일

### 바로 할 수 있는 것

1. **NAS TREK 에서 실제 가져오기 확인.** `plugin.zip` 설치·활성화(v5.3.1)는 끝났다.
   쿠키 방식이 NAS IP 에서 Cloudflare 에 막히는지 보고(Settings → Plugins 에 NOL 쿠키 입력 후 목록 조회),
   막히면 `with-photos/nol-trips.zip` 으로 18개 여행을 가져온다.

### 나중에

2. **대표 사진 — MCP 연동** (아래).
3. **마무리:** `docs/screenshot.png`(16:9), README 의 Screenshots·Permissions 갱신, 태그와 릴리스 zip.

#### 2번 자세히: 대표 사진 — MCP 연동 시 켜지는 기능 (사용자 결정 2026-11-23)

플러그인 `ctx` 로는 장소 대표 사진을 정할 수 없다. TREK 의 MCP 도구 `set_place_image_from_file`(첨부 사진을 복사해
대표 사진으로)만 된다. 플러그인 설정에서 MCP 연동을 켜면 가져온 장소의 첨부 사진을 대표 사진으로 지정하게 한다.
확인할 것: 플러그인이 자기 TREK 의 MCP 를 부를 수 있는지 (egress 로 자기 호스트, 루프백 차단 여부, 토큰 보관).
안 되면 Claude 같은 MCP 클라이언트로 한 번에 지정하는 방법을 README 에 안내한다. 별도 계획으로.


## 6. 사용자가 정한 것

정한 것 (2026-11-27):

- 브랜치 정리 → `main` 에 로컬로 머지한 뒤 사용자 확인을 받고 푸시.
- 라이선스 → MIT (`LICENSE`).
- 로컬 TREK 사진 이름 → 목포·후쿠오카·다낭 모두 지우고 새 이름(`시작일_여행_n일차_장소_메모k`)으로 다시 가져옴.

정한 것 (2026-11-23):

- 메모만 있는 항목 → 날짜 메모(`daynotes`), 원래 순서 자리에 (`sort_order` 를 장소 사이 값으로).
- 공항 좌표 → 데이터에 나온 공항 8곳 표(`src/trek/airports.json`) + 표에 없으면 metadata 의 IATA 로 TREK 재시작 때 채움.
- 숙소 → 숙박 구간으로 만든다 (4.4).
- 사진 → 야놀자 주소를 대표 사진에 넣지 않는다. 받아서 여행 파일로 붙이고, 대표 사진은 MCP 연동 기능으로 (5장 2번).

## 7. 지켜야 할 선

- 야놀자에는 조회만 한다.
- 쿠키는 사용자가 직접 다룬다. Claude 는 쿠키 값을 받아 요청을 보내거나, 봇 확인을 우회하려 하지 않는다.
  내보내기 명령은 사용자가 실행하고 결과만 공유한다. 대화에 쿠키가 붙여 넣어지면 쓰지 말고, 작업 뒤
  야놀자에서 로그아웃해 무효화하라고 알린다.
- 실제 여행 데이터와 쿠키는 커밋하지 않는다.
