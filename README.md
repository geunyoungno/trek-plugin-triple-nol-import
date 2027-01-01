# trek-plugin-triple-nol-import

> 트리플에서 NOL(야놀자)로 넘어간 내 여행 계획을, 직접 운영하는 [TREK](https://github.com/liketrek/TREK) 으로 가져오는 플러그인입니다.

트리플 앱이 종료되면서 여행 계획이 NOL 로 옮겨졌습니다. 서비스가 닫힐 때마다 기록이 사라지는 일을
겪지 않도록, 내 여행 기록을 내가 운영하는 서버로 옮겨 두려는 사람을 위한 도구입니다.

**진행 상태: 개발 초기입니다.** 지금 되는 것과 아직 안 되는 것은 아래 [진행 상태](#진행-상태)를 보세요.

## 원칙

- **조회 전용.** 야놀자에는 조회 요청만 보냅니다. 생성·수정·삭제 요청은 코드에 없습니다.
- **본인 데이터만.** 본인이 로그인한 계정의 여행만 읽습니다. TREK 사용자마다 자기 쿠키를 넣고 자기 여행만 가져옵니다.
- **쿠키는 밖으로 나가지 않습니다.** 쿠키는 TREK 이 암호화해 보관하고, 접속하는 곳은 `tour.yanolja.com` 하나입니다.
- **천천히.** 요청 사이에 간격을 두어 야놀자 서버에 부담을 주지 않습니다.
- **비공식 연동입니다.** 야놀자가 제공하는 공식 내보내기가 아니라서, 야놀자 쪽 구조가 바뀌면 동작하지 않을 수 있습니다. 본인 책임으로 사용하세요.

## 진행 상태

| 기능 | 상태 |
| --- | --- |
| 여행 목록 조회 | 실제 서버에서 확인됨 |
| 여행 1일차 일정 조회 | 실제 서버에서 확인됨 |
| 2일차 이후 일정 조회 | 실제 서버에서 확인됨 |
| 터미널용 내보내기 도구 (JSON 저장, `--zip`·`--with-photos`) | 구현됨 |
| TREK 으로 가져오기: 쿠키로 바로 / zip 파일로 | 로컬 TREK 5.1.4 · NAS TREK 5.3.1 에서 확인됨 (NAS 는 zip 방식 18개 이전 완료, 쿠키 방식은 미확인) |
| 직접 입력한 장소(`CUSTOM_POI`), 메모만 있는 항목(`MEMO`), 메모 사진 | 구현됨. 실제 여행 18개 전부 풀리는 것 확인 |

## What it does

NOL 에 있는 내 여행(트리플에서 넘어온 여행 포함)의 목록과 날짜별 일정을 읽어 옵니다.
일정에는 장소(이름, 좌표, 분류, 메모), 숙소, 항공편이 들어 있습니다.

TREK 없이 쓸 수 있는 터미널용 내보내기 도구도 들어 있습니다. 내 여행을 JSON 파일로 내려받아 보관할 수 있습니다.

## Screenshots

![트리플·NOL 여행 가져오기 화면](docs/screenshot.png)

## Permissions

| Permission | Why |
| --- | --- |
| `http:outbound:tour.yanolja.com` | 내 여행 목록과 일정을 조회하기 위해 NOL 서버에 접속합니다. 조회만 하고 아무것도 바꾸지 않습니다. |
| `http:outbound:multimedia.yanolja.com` | 장소·메모 사진을 받습니다 (쿠키 없이 받는 공개 주소). |
| `http:outbound:media.triple.guide` | 트리플에서 옮겨진 장소 사진을 받습니다. |
| `http:outbound:yaimg.yanolja.com` | 숙소 사진을 받습니다. |
| `http:outbound:image6.yanolja.com` | 숙소 사진을 받습니다. |
| `db:own` | 가져오기 진행 상황(어디까지 했는지)을 플러그인 전용 DB 에 저장해, 중간에 끊겨도 이어 할 수 있게 합니다. 끝나면 일정 내용은 지웁니다. |
| `db:create:trips` | 가져온 여행을 내 TREK 여행으로 새로 만듭니다. |
| `db:read:trips` | 만든 여행의 날짜 목록을 읽고, 이미 가져온 여행이 아직 있는지 확인합니다. |
| `db:write:places` | 일정의 장소를 여행에 추가합니다. |
| `db:write:itinerary` | 장소를 날짜별 일정에 순서대로 배치합니다. |
| `db:write:daynotes` | 장소 없이 메모만 있던 일정을 날짜 메모로 넣습니다. |
| `db:write:reservations` | 항공편을 예약으로 넣습니다. |
| `db:write:accommodations` | 숙소가 일정에 나온 첫날~마지막 날을 숙박 구간으로 만듭니다 (한 날에만 나오면 1박). TREK 이 짝이 되는 호텔 예약을 함께 만들고, 날짜는 TREK 화면에서 고칠 수 있습니다. |
| `db:write:files` | 받은 사진을 여행 파일로 저장하고 장소에 붙입니다 (야놀자 주소가 사라져도 사진이 남도록). |
| `db:read:categories` | 장소 분류(숙소·식당·관광지 등)의 id 를 찾습니다. |
| `db:read:tags` | 내 태그 목록에서 "출처:트리플/NOL", "지역:다낭 시내" 같은 태그가 이미 있는지 찾아 다시 씁니다. |
| `db:write:tags` | 없는 태그만 새로 만들어 장소에 붙입니다 (출처·지역·야놀자 분류). |
| `db:meta` | 만든 여행에 원래 NOL 여행 id 를 남겨 같은 여행을 두 번 가져오지 않게 합니다. |
| `hook:place-detail-provider` | 가져온 장소를 열면 장소 패널에 "출처·지역·분류" 줄을 띄웁니다 (TREK 여행 화면이 장소 태그를 보여 주지 않아서). |
| `hook:user-data` | TREK 계정이 지워지면 이 플러그인이 저장한 그 사람의 가져오기 기록도 지웁니다. |

## Setup

### 1. 쿠키 얻기

1. Chrome 에서 <https://tour.yanolja.com/plan/trips> 에 로그인합니다.
2. 개발자 도구(`Cmd+Option+I`) → **Network** 탭 → **Fetch/XHR** 필터를 켜고 새로고침합니다.
3. `graphql` 요청을 하나 고르고 **Headers** → **Request Headers** 의 `cookie` 값을 우클릭 → **Copy value**.

쿠키 하나를 고르지 말고 `cookie` 헤더 값 전체를 복사합니다. 쿠키는 비밀번호와 같으니 다른 곳에 붙여 넣지 마세요.
몇 시간 뒤 만료되며, 작업이 끝나면 야놀자에서 로그아웃해 무효화하는 것을 권합니다.

### 2-A. 터미널에서 내보내기 (TREK 없이)

Node 20 이상이 필요합니다.

```bash
npm install
npm run build
NOL_COOKIE="$(pbpaste)" node dist/cli/export.mjs
```

`pbpaste` 로 넘기면 쿠키가 터미널 기록에 남지 않습니다. 결과는 `nol-export-data/` 에 저장됩니다.

| 환경 변수 | 설명 |
| --- | --- |
| `NOL_COOKIE` | (필수) cookie 헤더 값 전체 |
| `NOL_LIMIT` | 받을 여행 수. `1` 이면 최신 여행 하나만 |
| `NOL_OUT` | 저장 폴더. 기본값 `./nol-export-data` |
| `NOL_DELAY` | 요청 사이 대기(ms). 기본값 `1000` |
| `NOL_UA` | 쿠키를 복사한 브라우저의 User-Agent. Cloudflare 에 막힐 때만 |
| `NOL_RAW` | `1` 이면 일차별 원본 응답도 `<저장 폴더>/raw/` 에 저장. 계정 ID·예약 번호가 들어 있으니 공유하지 않는다 |

인자로 zip 을 만들 수 있습니다. 쿠키를 TREK 에 넣지 않고 가져오는 방법입니다 (플러그인 화면 "파일로 가져오기" 에 올림).

| 인자 | 설명 |
| --- | --- |
| `--zip` | 받은 여행을 `<저장 폴더>/nol-trips.zip` 으로 묶습니다. 쿠키는 들어가지 않습니다 |
| `--with-photos` | 장소·메모 사진도 zip 에 넣습니다 (기본은 사진 없음). `--zip` 을 함께 쓴 것으로 봅니다 |


### 2-B. TREK 플러그인으로 설치

```bash
npm install
npm run pack        # plugin.zip 이 만들어집니다
```

1. TREK 의 **Admin → Plugins** 에서 `plugin.zip` 을 올리고 켭니다.
2. 상단 메뉴의 "트리플·NOL 여행 가져오기" 에서 두 방법 중 하나로 가져옵니다.
   - **쿠키로 바로**: **Settings → Plugins** 의 "NOL 쿠키" 에 1번에서 복사한 값을 넣고 "야놀자에서 목록 불러오기".
   - **zip 파일로 (쿠키를 TREK 에 넣지 않음)**: 맥에서
     `NOL_COOKIE="$(pbpaste)" node dist/cli/export.mjs --zip` (사진까지는 `--with-photos`) 으로 `nol-trips.zip` 을 만들고
     "파일로 가져오기 (zip)" 로 올립니다. 사진 없이 만든 zip 으로 가져오면 사진은 붙지 않습니다.
3. 여행을 골라 "선택한 여행 가져오기". 중간에 끊기면 "이어 하기" 로 계속합니다.

**Settings → Plugins** 의 표시 설정 (사용자별):

| 설정 | 기본값 | 적용 |
| --- | --- | --- |
| 영어·현지 이름을 장소 설명에 넣기 | 켜짐 | 가져올 때. 이미 가져온 여행의 설명은 그대로 |
| 영어·현지 이름을 장소 패널 줄로도 보이기 | 꺼짐 | 바로. 장소 패널 아래 "출처·지역·분류" 줄 옆에 보임 |

출처·지역·분류는 태그로 붙고, TREK 여행 화면은 장소 태그를 보여 주지 않아서 장소 패널에 줄로도 띄웁니다 (플러그인이 켜져 있을 때).

### 3. 장소 대표 사진 지정 (선택 · MCP)

TREK 플러그인 API 에는 첨부 파일을 장소 대표 사진으로 지정하는 기능이 없고, 플러그인 런타임은 보안상 자기 TREK 서버(루프백·사설·Tailscale IP)로의 직접 요청도 차단합니다.
가져온 장소의 첨부 사진을 대표 사진으로 일괄 지정하려면, Claude 같은 외부 MCP 클라이언트를 TREK MCP 서버에 연결한 뒤 `set_place_image_from_file` 도구로 지정할 수 있습니다.

TREK 5.x 가 필요합니다.

## 개발

```bash
npm run check       # 타입 검사 + 테스트 + 빌드
npm test
```

소스는 TypeScript 이고 `src/` 에 있습니다. TREK 은 `server/index.js` (CommonJS 파일 하나)를 불러오므로
`npm run build` 가 그 파일을 만들어 냅니다. 빌드 결과물은 저장소에 올리지 않습니다.

```
src/nol/cookie.ts     쿠키 다듬기
src/nol/client.ts     야놀자 조회 (목록, 날짜별 일정)
src/nol/parse.ts      야놀자 응답을 "여행 → 날짜 → 일정" 으로 풀기
src/server/index.ts   TREK 플러그인 진입점
src/cli/export.ts     터미널용 내보내기 도구
client/index.html     플러그인 화면
test/fixtures/fake/   가짜 값으로 바꾼 샘플 응답 (실제 응답은 real/, 커밋하지 않음)
```

## License

[MIT](LICENSE)
