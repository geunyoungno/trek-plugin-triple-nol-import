# TREK 가져오기 경로와 화면 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 플러그인 화면에서 야놀자 여행을 골라 "가져오기"를 누르면, TREK 에 여행·장소·배치·날짜 메모·항공편·사진이 만들어진다.

**Architecture:** 이미 있는 `buildImportPlan(NolTrip)`(src/trek/plan.ts) 결과를 순서 있는 작업 목록(`ImportOp[]`)으로 펴고,
그 목록과 진행 위치를 플러그인 자체 DB(`db:own`)에 "가져오기 작업(job)" 으로 저장한다. TREK 라우트가 30초·호출 횟수
제한을 받으므로 `POST /import/start` 가 여행을 만들고 작업을 저장한 뒤, 화면이 `POST /import/step` 을 끝날 때까지 되풀이한다.
TREK 호출은 `TrekWriter` 라는 좁은 인터페이스 뒤에 두어, 실행 로직은 가짜 writer 로 테스트한다.

**Tech Stack:** TypeScript(ESM 소스 → tsup CommonJS), zod, vitest, trek-plugin-sdk 1.7.0 (`definePlugin`, `createMockHost`), 플러그인 화면은 의존성 없는 HTML+JS.

**Spec:** `docs/HANDOFF.md` 5장 3번("가져오기 경로와 화면")과 4.3절("TREK 소스(v5.1.4)로 확인한 쓰기 제약"). 6장의 "정한 것".

## Global Constraints

- 야놀자(`tour.yanolja.com`)에는 조회만 한다. 사진 호스트도 GET 만 하고 쿠키를 보내지 않는다.
- 쿠키 값을 로그·응답·DB 에 남기지 않는다. 작업(job)에도 쿠키를 저장하지 않는다.
- 접속 허용 주소를 늘릴 때는 `trek-plugin.json` 의 `permissions`(`http:outbound:<host>`)와 `egress` 를 함께 고친다.
- 사진 호스트: `multimedia.yanolja.com`, `media.triple.guide`, `yaimg.yanolja.com`, `image6.yanolja.com`.
- 라우트 하나는 30초 안에 끝나야 한다. 한 번의 step 은 **시간 예산 20초**, `ctx` 호출 사이 **최소 60ms**(초당 20회 제한).
- `ctx` 호출이 `rate limit exceeded` 로 거부되면 그 작업을 건너뛰지 않고 진행 위치를 그대로 둔 채 step 을 끝낸다.
- 한 날 안의 배치·날짜 메모는 순서대로(병렬 금지) 호출한다. 호출 순서가 곧 TREK 화면 순서다.
- 사진은 장소 대표 사진(`image_url`)에 넣지 않는다. `ctx.files.create(tripId, { name, content_base64, mimetype, place_id? })` 로 붙인다.
- 사진은 `Accept: image/jpeg,image/png;q=0.9,image/webp;q=0.8` 로 받고, `image/` 가 아니거나 10MB 초과면 건너뛴다.
- 코드 규칙(훅이 강제): `any` 금지, 반복문 대신 map/filter/reduce/재귀, 숫자는 이름 붙인 상수, 바깥 값은 zod 검증,
  `switch` 대신 Record 처리 표, 정규식에는 예시 주석. 테스트는 `test.each` 우선. 주석·문서는 한국어.
- 커밋: `종류(범위): 한국어 제목` + 본문 아래 `session: trek-plugin-triple-nol-import` / `agent: claude/<세션 ID>/<모델>` 두 줄만.
  `Co-Authored-By` 등 다른 표시 줄은 넣지 않는다. 커밋 전 `npm run check`.

## Review Focus

1. **호출 제한에 걸린 step** — 중간에 `rate limit exceeded` 가 나면 그 작업이 다음 step 에서 다시 실행되고, 앞의 작업이 두 번 실행되지 않아야 한다. (Task 3 테스트)
2. **이미 가져온 여행을 다시 가져오기** — 같은 야놀자 여행 ID 로 start 하면 새 여행을 만들지 않고 `already_imported` 로 거절한다. (Task 4 테스트)
3. **화면을 닫았다가 다시 연 경우** — 끝나지 않은 작업이 목록에 "이어 하기" 로 보이고, step 을 이어 부를 수 있다. (Task 4 테스트: `/imports` 가 진행 중 작업을 돌려준다)
4. **사진 하나가 깨진 경우** — 404·이미지 아님·너무 큼은 그 사진만 건너뛴 목록에 남기고 가져오기는 계속된다. (Task 2·3 테스트)
5. **계획의 일차가 TREK 날짜보다 많은 경우** — 여행 날짜가 비어 TREK 이 기본 7일을 만들거나 날짜 수가 다르면, 없는 일차의 항목은 건너뛴 목록으로 간다. (Task 3 테스트)

---

## 파일 구조

| 파일 | 책임 |
| --- | --- |
| `src/import/ops.ts` (새로) | `TrekImportPlan` → `ImportOp[]` 순수 변환 |
| `src/import/job.ts` (새로) | 작업 상태 타입·zod 스키마, `ctx.db` 저장/불러오기 |
| `src/import/writer.ts` (새로) | `TrekWriter` 인터페이스와 `ctx` 어댑터(호출 간격·제한 오류 판별) |
| `src/import/photo.ts` (새로) | 사진 받기 → base64 |
| `src/import/step.ts` (새로) | `runStep` — 시간 예산 안에서 작업 실행 |
| `src/server/index.ts` (수정) | `/imports`, `/import/start`, `/import/step` 라우트 |
| `client/index.html` (수정) | 체크박스 목록, 가져오기 버튼, 진행·건너뜀 표시 |
| `trek-plugin.json` (수정) | 권한과 접속 허용 주소 |

---

### Task 1: 작업 목록 만들기 (`src/import/ops.ts`)

**Files:**
- Create: `src/import/ops.ts`
- Test: `test/import-ops.test.ts`

**Interfaces:**
- Consumes: `TrekImportPlan`, `TrekDayItem`, `TrekPlaceDraft`, `TrekPhotoDraft` (src/trek/plan.ts, src/trek/place.ts)
- Produces:
  ```ts
  export type ImportOp =
    | { readonly kind: 'place'; readonly placeKey: string }
    | { readonly kind: 'assign'; readonly day: number; readonly placeKey: string; readonly notes: string | null }
    | { readonly kind: 'note'; readonly day: number; readonly text: string; readonly body: string | null; readonly sortOrder: number }
    | { readonly kind: 'flight'; readonly index: number }      // plan.flights[index]
    | { readonly kind: 'photo'; readonly index: number }       // plan.photos[index]
    | { readonly kind: 'finish' };                              // meta 에 완료 표시
  export function toOperations(plan: TrekImportPlan): readonly ImportOp[];
  ```
  순서: 장소 전부 → 일차 오름차순으로 그날 items 순서 그대로(assign/note) → 항공편 → 사진 → `finish` 하나.

- [ ] **Step 1: 실패하는 테스트 작성** — `test/import-ops.test.ts`. 가짜 샘플로 계획을 만드는 도우미는 `test/trek-plan.test.ts` 의 `tripFrom` 과 같은 방식으로 이 파일 안에 둔다.
  ```ts
  test.each([
    { file: 'danang-day1.json', counts: { place: 8, assign: 9, note: 0, flight: 1, photo: 5, finish: 1 } },
    { file: 'fukuoka-day1.json', counts: { place: 3, assign: 3, note: 2, flight: 1, photo: 1, finish: 1 } },
  ])('$file 의 작업 종류별 개수', ({ file, counts }) => {
    const ops = toOperations(buildImportPlan(tripFrom(file)));
    expect(countBy(ops, (op) => op.kind)).toEqual(counts);
  });
  test('장소 → 하루 순서 → 항공편 → 사진 → finish 순서', () => {
    const kinds = toOperations(buildImportPlan(tripFrom('fukuoka-day1.json'))).map((op) => op.kind);
    expect(kinds).toEqual(['place','place','place','note','note','assign','assign','assign','flight','photo','finish']);
  });
  ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/import-ops.test.ts` → FAIL (모듈 없음)
- [ ] **Step 3: `toOperations` 구현** — `flatMap` 으로 이어 붙인다. note 는 `TrekDayItem` 의 text/body/sortOrder 를 그대로 옮긴다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat(import): 가져오기 계획을 순서 있는 작업 목록으로 편다`

---

### Task 2: TREK 쓰기 창구와 사진 받기 (`writer.ts`, `photo.ts`)

**Files:**
- Create: `src/import/writer.ts`, `src/import/photo.ts`
- Test: `test/import-writer.test.ts`, `test/import-photo.test.ts`

**Interfaces:**
- Consumes: `TrekTripInput`(plan.ts), `TrekPlaceInput`(place.ts), `TrekFlightInput`(flight.ts), `PluginContext`(trek-plugin-sdk)
- Produces:
  ```ts
  // writer.ts
  export interface TrekWriter {
    createTrip(input: TrekTripInput): Promise<number>;                       // trip id
    dayIds(tripId: number): Promise<ReadonlyMap<number, number>>;             // day_number → day id
    categoryIds(): Promise<ReadonlyMap<string, number>>;                      // 분류 이름 → id
    createPlace(tripId: number, input: TrekPlaceInput, categoryId: number | null): Promise<number>;
    assign(tripId: number, dayId: number, placeId: number, notes: string | null): Promise<void>;
    createNote(tripId: number, dayId: number, note: { text: string; body: string | null; sortOrder: number }): Promise<void>;
    createFlight(tripId: number, input: TrekFlightInput): Promise<void>;
    attachFile(tripId: number, file: PhotoFile, placeId: number | null, description: string | null): Promise<void>;
    setMeta(tripId: number, key: string, value: unknown): Promise<void>;
    importedTrips(): Promise<ReadonlyMap<string, number>>;                   // nol trip id → trek trip id
  }
  export class RateLimitedError extends Error {}
  export function trekWriterFrom(ctx: PluginContext, opts?: { minGapMs?: number }): TrekWriter;
  export const META_NOL_TRIP_ID = 'nol_trip_id';
  export const META_IMPORT_STATUS = 'nol_import_status';                     // 'in_progress' | 'done'
  // photo.ts
  export interface PhotoFile { readonly name: string; readonly mimetype: string; readonly contentBase64: string }
  export class PhotoSkipError extends Error {}
  export function fetchPhoto(url: string, index: number, doFetch?: typeof fetch): Promise<PhotoFile>;
  ```
  - `createNote` 는 `ctx.daynotes.create(tripId, dayId, { text, time: body ?? undefined, sort_order: sortOrder })` (TREK 의 `time` 이 본문).
  - `createPlace` 는 `{ ...input, category_id }` 로, null 값 필드는 빼고 보낸다.
  - `importedTrips` 는 `trips.listMine()` 의 각 여행에 `meta.get('trip', id, META_NOL_TRIP_ID)` 를 묻는다 (문자열만 채택).
  - `ctx` 호출이 `rate limit exceeded` 를 담은 오류로 실패하면 `RateLimitedError` 로 바꿔 던진다. 호출 사이 `minGapMs`(기본 60) 를 둔다.
  - `fetchPhoto`: 쿠키 없이 GET, Global Constraints 의 `Accept`. 응답 `content-type` 이 `image/` 가 아니거나 SVG 거나 10MB 초과, HTTP 오류면 `PhotoSkipError`. 파일 이름은 `photo-<index>.<확장자>` (jpeg→jpg, png, webp, gif).

- [ ] **Step 1: 실패하는 테스트 작성**
  - `test/import-photo.test.ts` (가짜 fetch):
    ```ts
    test.each([
      { type: 'image/jpeg', ok: true, name: 'photo-3.jpg' },
      { type: 'image/webp', ok: true, name: 'photo-3.webp' },
      { type: 'text/html', ok: false },
      { type: 'image/svg+xml', ok: false },
    ])('content-type $type', ...)  // ok 면 name·mimetype·base64 확인, 아니면 PhotoSkipError
    test('404 는 PhotoSkipError', ...)
    test('요청에 cookie 헤더를 보내지 않는다', ...)
    ```
  - `test/import-writer.test.ts` (`createMockHost`, grants 에 Task 5 의 권한 목록):
    ```ts
    test('createNote 는 본문을 TREK 의 time 필드로 보낸다', ...)   // host.calls 에서 daynotes.create 인자 확인
    test('rate limit 오류는 RateLimitedError 로 바뀐다', ...)      // ctx 를 감싸 places.create 가 'HOST_ERROR: rate limit exceeded — slow down ctx.* calls' 를 던지게 함
    test('importedTrips 는 meta 에 nol_trip_id 가 있는 여행만 돌려준다', ...)
    ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/import-photo.test.ts test/import-writer.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로. `createMockHost` 가 어떤 `ctx` 메서드를 흉내 내는지 먼저 확인하고(`node_modules/trek-plugin-sdk/dist/mock-host.js`), 흉내 내지 않는 메서드는 writer 테스트에서 `ctx` 를 감싼 가짜로 대신한다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat(import): TREK 쓰기 창구와 사진 받기를 추가한다`

---

### Task 3: 작업 상태 저장과 나눠 실행 (`job.ts`, `step.ts`)

**Files:**
- Create: `src/import/job.ts`, `src/import/step.ts`
- Test: `test/import-step.test.ts`

**Interfaces:**
- Consumes: `ImportOp`, `toOperations` (Task 1), `TrekWriter`, `RateLimitedError`, `fetchPhoto`, `PhotoSkipError` (Task 2), `TrekImportPlan`, `SkippedItem`
- Produces:
  ```ts
  // job.ts
  export interface ImportJob {
    readonly id: string;                    // crypto.randomUUID()
    readonly nolTripId: string;
    readonly tripId: number;
    readonly plan: TrekImportPlan;
    readonly ops: readonly ImportOp[];
    readonly cursor: number;                // 다음에 실행할 ops 위치
    readonly dayIds: Readonly<Record<string, number>>;      // "1" → day id
    readonly categoryIds: Readonly<Record<string, number>>;
    readonly placeIds: Readonly<Record<string, number>>;    // placeKey → place id
    readonly skipped: readonly SkippedItem[];
    readonly status: 'running' | 'done' | 'failed';
    readonly error: string | null;
  }
  export function migrateJobs(ctx: PluginContext): Promise<void>;     // CREATE TABLE import_jobs(id TEXT PRIMARY KEY, user_key TEXT, nol_trip_id TEXT, state TEXT, updated_at INTEGER)
  export function saveJob(ctx: PluginContext, job: ImportJob): Promise<void>;
  export function loadJob(ctx: PluginContext, id: string): Promise<ImportJob | null>;   // zod 로 state 검증
  export function listJobs(ctx: PluginContext): Promise<readonly ImportJob[]>;
  // step.ts
  export interface StepBudget { readonly timeMs: number; readonly now: () => number }
  export function runStep(job: ImportJob, writer: TrekWriter, budget: StepBudget, getPhoto?: typeof fetchPhoto): Promise<ImportJob>;
  export const STEP_TIME_BUDGET_MS = 20_000;
  ```
  - `runStep` 은 재귀로 `ops[cursor]` 를 하나씩 실행하고 cursor 를 하나씩 올린다. 실행 전에 `budget.now()` 가 예산을 넘었으면 멈춘다.
  - 작업별 처리는 `Record<ImportOp['kind'], …>` 표로. `place` 는 결과 id 를 `placeIds` 에, `assign`/`note` 는 `dayIds[day]` 가 없으면 `skipped` 에 `{ reason: 'TREK 에 그 일차가 없음' }`,
    `photo` 는 `PhotoSkipError` 면 `skipped` 에 `{ reason: '사진 받기 실패: <메시지>' }`, `finish` 는 `setMeta(META_IMPORT_STATUS, 'done')` 후 `status: 'done'`.
  - `RateLimitedError` 는 cursor 를 올리지 않고 지금까지의 job 을 돌려준다. 그 밖의 오류는 `status: 'failed'`, `error` 에 메시지, cursor 는 그대로.
  - 쿠키는 job 에 넣지 않는다 (step 은 야놀자를 부르지 않는다).

- [ ] **Step 1: 실패하는 테스트 작성** — 호출을 기록하는 가짜 `TrekWriter`(place id 는 100부터 차례로)와 조작 가능한 시계로:
  ```ts
  test('예산이 넉넉하면 한 번에 끝나고 status 가 done', ...)            // fukuoka 계획: calls 순서 = ops 순서, meta 'done'
  test('예산을 넘으면 멈추고 다음 step 이 이어서 끝낸다', ...)          // now() 가 호출마다 +15_000 → 두 번 이상 나눠 끝남, 각 op 정확히 한 번
  test('rate limit 이면 그 작업은 다음 step 에서 다시 한다', ...)       // 3번째 op 에서 한 번만 RateLimitedError → 그 op 가 두 번 시도되고 나머지는 한 번
  test('사진 실패는 건너뛴 목록에 남고 계속한다', ...)                  // getPhoto 가 PhotoSkipError → skipped 에 1건, status done
  test('TREK 에 없는 일차의 항목은 건너뛴다', ...)                       // dayIds 에 1일차만 있고 계획은 2일차까지 → 2일차 항목이 skipped
  test('그 밖의 오류는 failed 로 멈추고 cursor 를 그대로 둔다', ...)
  ```
  저장(`saveJob`/`loadJob`)은 `createMockHost` 의 `db` 로: `test('저장한 작업을 그대로 불러온다', ...)`.
- [ ] **Step 2: 실패 확인** — `npx vitest run test/import-step.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat(import): 가져오기 작업을 저장하고 시간 예산 안에서 나눠 실행한다`

---

### Task 4: 가져오기 라우트 (`src/server/index.ts`)

**Files:**
- Modify: `src/server/index.ts`
- Test: `test/server-import.test.ts`

**Interfaces:**
- Consumes: `createNolClient`, `TripSummary` (src/nol/client.ts), `buildImportPlan`, `toOperations`, `trekWriterFrom`, `migrateJobs`/`saveJob`/`loadJob`/`listJobs`, `runStep`, `STEP_TIME_BUDGET_MS`
- Produces (화면이 부르는 것, 응답은 모두 `{ ok: true, ... }` 또는 기존 `fail()` 형식):
  - `GET /imports` → `{ ok, imported: Record<nolTripId, trekTripId>, jobs: { id, nolTripId, tripId, status, done: cursor, total: ops.length, error }[] }`
  - `POST /import/start` body `{ trip: TripSummary }` (zod 로 `TripSummarySchema` 검증) →
    이미 가져왔으면 409 `code: 'already_imported'` + `tripId`. 아니면 야놀자 조회(`getTrip`, `delayMs: 300`) → `buildImportPlan` →
    `createTrip` → `setMeta(nol_trip_id)`·`setMeta(status,'in_progress')` → `dayIds`·`categoryIds` → job 저장 →
    `{ ok, jobId, tripId, total, skipped }`
  - `POST /import/step` body `{ jobId }` → job 이 없으면 404 `code: 'no_job'`. `runStep` 후 저장 →
    `{ ok, status, done, total, skipped, error }`
  - `ErrorCode` 에 `AlreadyImported: 'already_imported'`, `NoJob: 'no_job'` 추가. 쿠키 오류 처리는 `/trips` 와 같은 함수로 묶는다.

- [ ] **Step 1: 실패하는 테스트 작성** — `createMockHost`(grants 전체, `userSettings` 에 가짜 쿠키, `actingUserId: 1`). 야놀자 조회는 `createNolClient` 에 가짜 `fetch` 를 넘길 수 있게 플러그인 정의를 `createPlugin({ fetch })` 로 만들고 `export default createPlugin()` 로 둔다.
  ```ts
  test('start → step 반복으로 끝까지 가면 status done', ...)            // 가짜 야놀자가 danang 가짜 샘플을 줌
  test('같은 여행을 다시 start 하면 409 already_imported', ...)
  test('/imports 가 진행 중 작업과 가져온 여행을 돌려준다', ...)
  test('없는 jobId 로 step 하면 404 no_job', ...)
  test('응답 어디에도 쿠키 값이 없다', ...)                              // 기존 server.test.ts 의 SECRET_VALUE 방식
  ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/server-import.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로. `onLoad` 또는 첫 라우트에서 `migrateJobs` 를 부른다(`db.migrate` 는 같은 id 로 한 번만 돈다).
- [ ] **Step 4: 통과 확인** — `npm run check` → 모두 PASS
- [ ] **Step 5: 커밋** — `feat(server): 가져오기 시작·이어 하기·현황 경로를 추가한다`

---

### Task 5: 권한과 화면 (`trek-plugin.json`, `client/index.html`)

**Files:**
- Modify: `trek-plugin.json`, `client/index.html`, `README.md`(Permissions 절), `test/server.test.ts`(grants)

**Interfaces:**
- Consumes: Task 4 의 세 경로
- Produces: 없음 (사용자 화면)

- 매니페스트 `permissions` 에 추가: `db:own`, `db:create:trips`, `db:read:trips`, `db:write:places`, `db:write:itinerary`,
  `db:write:daynotes`, `db:write:reservations`, `db:write:files`, `db:read:categories`, `db:meta`,
  `http:outbound:multimedia.yanolja.com`, `http:outbound:media.triple.guide`, `http:outbound:yaimg.yanolja.com`, `http:outbound:image6.yanolja.com`.
  `egress` 에 같은 네 호스트. `description` 의 "조회 전용" 문구를 "야놀자에는 조회만 합니다" 로 바꾼다.
- 화면:
  - 목록을 불러오면 `/imports` 도 함께 불러, 가져온 여행에는 "가져옴" 칩과 TREK 여행으로 가는 버튼(`trek.navigate('/trips/<id>')`), 진행 중 작업에는 "이어 하기" 버튼.
  - 나머지 여행에는 체크박스. "선택한 여행 가져오기" 버튼은 고른 여행을 **하나씩** start → step 반복.
  - 진행 표시: 여행별 `done / total`. 끝나면 건너뛴 항목 목록(일차·종류·이름·이유)을 펼쳐 보인다.
  - step 응답이 `failed` 면 오류 메시지와 "다시 시도"(같은 jobId 로 step) 버튼.
  - step 사이에 300ms 쉰다 (호출 제한 여유).

- [ ] **Step 1: 매니페스트 검증** — `npx trek-plugin validate .` → 권한 오류 없음 (`docs/screenshot.png` 경고는 그대로 둔다)
- [ ] **Step 2: 화면 구현**
- [ ] **Step 3: 빌드와 검사** — `npm run check && npm run pack` → PASS, `plugin.zip` 생성
- [ ] **Step 4: 로컬 TREK 에서 확인** (`~/Data/docker/trek`, http://localhost:3100) — 사용자가 쿠키를 넣은 상태에서:
  관리자 → 플러그인에서 새 zip 업로드(권한 재동의) → 다낭 여행 하나 가져오기 →
  확인할 것: 장소 수·일차별 순서가 야놀자와 같은지, **날짜 메모가 장소 사이에 보이는지**, 항공편 경로, 장소 첨부 사진,
  영업시간 요일(1=월요일 가정)이 맞는지, 다시 가져오기가 막히는지.
- [ ] **Step 5: 커밋** — `feat(client): 여행을 골라 TREK 으로 가져오는 화면과 권한을 추가한다`
- [ ] **Step 6: HANDOFF 갱신·커밋** — Step 4 결과(특히 날짜 메모 위치, 요일)를 `docs/HANDOFF.md` 에 적고 끝난 항목을 지운다.

---

### Task 6: 숙박 구간 시험 (로컬 TREK, 결과에 따라 선택)

**Files:**
- Modify (통과할 때만): `src/import/ops.ts`, `src/import/writer.ts`, `src/import/step.ts`, `trek-plugin.json`, 관련 테스트

**Interfaces:**
- Produces (통과할 때만):
  - `ImportOp` 에 `{ kind: 'stay'; readonly placeKey: string; readonly firstDay: number; readonly lastDay: number }`
  - `toOperations(plan, { stays: boolean })` — `stays` 가 true 면 각 후보의 **첫날 assign 을 빼고** 항공편 앞에 stay 작업을 넣는다
    (`accommodations.create` 가 호텔 예약과 첫날 배치를 스스로 만들기 때문).
  - `TrekWriter.createStay(tripId, placeId, startDayId, endDayId): Promise<void>`, 권한 `db:write:accommodations`.

- [ ] **Step 1: 시험** — Task 5 로 가져온 여행 하나에서, TREK 화면의 숙소 기능으로 같은 숙소의 숙박 구간을 직접 만들어 본다.
  확인할 것: 자동으로 생기는 호텔 예약·첫날 배치가 기존 배치와 겹치는지, 여러 날 숙박이 보기 좋은지.
- [ ] **Step 2: 사용자에게 결과를 보이고 결정을 받는다** — 쓸 만하면 Step 3, 아니면 HANDOFF 에 "숙소는 장소로만" 을 적고 끝낸다.
- [ ] **Step 3 (쓸 만할 때): 실패하는 테스트** — `test/import-ops.test.ts` 에
  `test('stays 를 켜면 숙소 첫날 배치 대신 stay 작업이 생긴다', ...)` (danang: assign 9→8, stay 1).
- [ ] **Step 4: 구현·통과 확인** — `npm run check` → PASS
- [ ] **Step 5: 커밋** — `feat(import): 숙소를 숙박 구간으로도 만들 수 있게 한다`

---

## 이 계획에서 하지 않는 것

- 장소 대표 사진 지정 (MCP 연동 시 켜지는 기능, HANDOFF 5장 3번 마지막 항목) — 별도 계획.
- NAS 설치와 Cloudflare 차단 확인 (HANDOFF 5장 2번).
- 실패한 가져오기의 자동 정리 — 반쯤 만들어진 여행은 사용자가 TREK 에서 지운다.
