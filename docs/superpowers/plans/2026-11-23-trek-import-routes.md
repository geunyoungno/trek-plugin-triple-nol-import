# TREK 가져오기 경로와 화면 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 플러그인 화면에서 야놀자 여행을 골라 "가져오기"를 누르면, TREK 에 여행·장소·배치·날짜 메모·항공편·사진이 만들어진다.

**Architecture:** 이미 있는 `buildImportPlan(NolTrip)`(src/trek/plan.ts) 결과를, TREK 에 보낼 값을 품은 작업 목록(`ImportOp[]`)으로 펴서
플러그인 자체 DB(`db:own`, SQLite)에 "가져오기 작업(job)" 으로 저장한다. `POST /import/start` 가 job 줄을 먼저 잡고(중복 방지) 여행을 만든 뒤,
화면이 `POST /import/step` 을 끝날 때까지 되풀이한다. step 은 실행권(잠금)을 얻은 뒤 작업을 **하나 실행할 때마다** 진행 위치를 저장한다.
TREK 호출은 `TrekWriter` 인터페이스 뒤에 두고, DB 는 테스트에서 `node:sqlite` 로 바꿔 끼운다.

**Tech Stack:** TypeScript(ESM 소스 → tsup CommonJS), zod, vitest, trek-plugin-sdk 1.7.0 (`definePlugin`, `createMockHost`), Node 26 `node:sqlite`(테스트 전용), 플러그인 화면은 의존성 없는 HTML+JS.

**Spec:** `docs/HANDOFF.md` 5장 3번("가져오기 경로와 화면"), 4.3절("TREK 소스(v5.1.4)로 확인한 쓰기 제약"), 6장 "정한 것".

## Global Constraints

- 야놀자(`tour.yanolja.com`)에는 조회만 한다. 사진 호스트도 GET 만 하고 쿠키를 보내지 않는다.
- 쿠키 값을 로그·응답·DB 에 남기지 않는다. job 에도 쿠키를 저장하지 않는다 (step 은 야놀자를 부르지 않는다).
- 접속 허용 주소를 늘릴 때는 `trek-plugin.json` 의 `permissions`(`http:outbound:<host>`)와 `egress` 를 함께 고친다.
- 사진 호스트(허용 목록): `multimedia.yanolja.com`, `media.triple.guide`, `yaimg.yanolja.com`, `image6.yanolja.com`.
- 매니페스트 권한 전체 (Task 2·5 테스트의 grants 도 이 목록):
  `http:outbound:tour.yanolja.com`, 위 사진 호스트 4개의 `http:outbound:*`, `db:own`, `db:create:trips`, `db:read:trips`,
  `db:write:places`, `db:write:itinerary`, `db:write:daynotes`, `db:write:reservations`, `db:write:files`,
  `db:read:categories`, `db:meta`, `hook:user-data`.
- 라우트 하나는 30초 안에 끝나야 한다. step 하나: **시간 예산 20초, 작업 최대 80개**, `ctx` 호출 사이 **최소 60ms**.
  사진 작업은 step 시작 뒤 10초가 지났으면 시작하지 않는다. 사진 fetch 제한 시간 8초.
- `ctx` 호출이 `rate limit exceeded` 로 거부되면 그 작업을 건너뛰지 않고 진행 위치를 그대로 둔다. 경로는 이때 `200 { ok:false, code:'busy' }`.
- 화면이 읽어야 하는 실패(`already_imported`, `busy`)는 **200 + `{ ok:false, code, ... }`** 로 돌려준다. `trek.invoke` 는 2xx 가 아니면 본문을 버리고 거부하기 때문이다.
- 한 날 안의 배치·날짜 메모는 순서대로(병렬 금지) 호출한다. 호출 순서가 곧 TREK 화면 순서다.
- 사진은 장소 대표 사진(`image_url`)에 넣지 않는다. `ctx.files.create(tripId, { name, content_base64, mimetype, place_id? })` 로 붙인다.
- 사진은 `Accept: image/jpeg,image/png;q=0.9,image/webp;q=0.8` 로 받고, `image/` 가 아니거나 SVG·10MB 초과면 건너뛴다.
- job 은 사용자별로 나눈다 (`req.user.id`). 끝난 job 은 작업 목록(ops)을 지우고 요약만 남긴다 (메모 같은 개인 내용을 오래 두지 않으려고).
- 코드 규칙(훅이 강제): `any` 금지, 반복문 대신 map/filter/reduce/재귀, 숫자는 이름 붙인 상수, 바깥 값(DB 에서 읽은 값 포함)은 zod 검증,
  `switch` 대신 Record 처리 표, 정규식에는 예시 주석. 테스트는 `test.each` 우선. 주석·문서는 한국어.
- 커밋: `종류(범위): 한국어 제목` + 본문 아래 `session: trek-plugin-triple-nol-import` / `agent: claude/<세션 ID>/<모델>` 두 줄만.
  `Co-Authored-By` 등 다른 표시 줄은 넣지 않는다. 커밋 전 `npm run check`.

## Review Focus

1. **step 도중 호출 제한·시간 초과** — 작업 하나마다 진행 위치를 저장하므로, 다음 step 은 저장된 다음 작업부터 한다. 같은 작업이 두 번 실행되는 것은 "TREK 쓰기 성공 직후 저장 실패" 한 경우뿐이다. (Task 3 테스트)
2. **"가져오기"를 두 번 누르거나 탭 두 개** — start 는 `UNIQUE(user_id, nol_trip_id)` 로 하나만 통과, step 은 잠금으로 하나만 실행. (Task 3·4 테스트)
3. **화면을 닫았다가 다시 연 경우** — 끝나지 않은 job 이 `/imports` 에 나오고 "이어 하기" 로 step 을 이어 부를 수 있다. (Task 4 테스트)
4. **사진이 깨진 경우** — 404·연결 오류·허용 밖 호스트·이미지 아님·너무 큼·`files.create` 거부는 그 사진만 건너뛴 목록에 남기고 계속한다. (Task 2·3 테스트)
5. **여행 날짜가 없거나 일차 수가 다른 경우** — 날짜가 없으면 `day_count` 로 만들고, TREK 에 없는 일차의 항목은 건너뛴 목록으로. (Task 2·3 테스트)

---

## 파일 구조

| 파일 | 책임 |
| --- | --- |
| `src/import/ops.ts` (새로) | `TrekImportPlan` → `ImportOp[]` 순수 변환, `ImportOp` zod 스키마 |
| `src/import/photo.ts` (새로) | 사진 받기 → base64 (허용 호스트·제한 시간·크기 검사) |
| `src/import/writer.ts` (새로) | `TrekWriter` 인터페이스와 `ctx` 어댑터 (호출 간격, 제한 오류 판별) |
| `src/import/store.ts` (새로) | `import_jobs`·`import_places` 표: 만들기, 잡기, 잠금, 한 작업씩 저장, 목록 |
| `src/import/step.ts` (새로) | `runStep` — 잠금 안에서 예산만큼 작업 실행 |
| `src/server/index.ts` (수정) | `createPlugin(deps)`, `onLoad`(표 만들기), `deleteUserData`, 경로 3개 |
| `src/nol/client.ts` (수정) | `TripSummarySchema` export |
| `client/index.html`, `trek-plugin.json`, `README.md` (수정) | 화면, 권한, Permissions 절 |
| `test/helpers/sqlite-db.ts` (새로) | `ctx.db` 를 `node:sqlite` 메모리 DB 로 흉내 내는 테스트 도구 |

---

### Task 1: 작업 목록 만들기 (`src/import/ops.ts`)

**Files:** Create `src/import/ops.ts` · Test `test/import-ops.test.ts`

**Interfaces:**
- Consumes: `TrekImportPlan`, `TrekPlaceInput`, `TrekCategoryName`, `TrekFlightInput` (src/trek/*)
- Produces:
  ```ts
  export type ImportOp =
    | { readonly kind: 'place'; readonly placeKey: string; readonly input: TrekPlaceInput; readonly category: TrekCategoryName }
    | { readonly kind: 'assign'; readonly day: number; readonly placeKey: string; readonly notes: string | null }
    | { readonly kind: 'note'; readonly day: number; readonly text: string; readonly body: string | null; readonly sortOrder: number }
    | { readonly kind: 'flight'; readonly input: TrekFlightInput }
    | { readonly kind: 'photo'; readonly url: string; readonly placeKey: string | null; readonly description: string | null }
    | { readonly kind: 'finish' };
  export const ImportOpSchema: z.ZodType<ImportOp>;            // DB 에서 읽을 때 검증
  export function toOperations(plan: TrekImportPlan): readonly ImportOp[];
  ```
  순서: 장소 전부 → 일차 오름차순, 그날 items 순서 그대로(assign/note) → 항공편 → 사진 → `finish` 하나.
  작업이 TREK 에 보낼 값을 품으므로 job 에 plan 을 따로 저장하지 않는다.

- [ ] **Step 1: 실패하는 테스트** — `test/import-ops.test.ts` (가짜 샘플 → `buildImportPlan`, 도우미는 `test/trek-plan.test.ts` 의 `tripFrom` 방식):
  ```ts
  test.each([
    { file: 'danang-day1.json', counts: { place: 8, assign: 9, note: 0, flight: 1, photo: 5, finish: 1 } },
    { file: 'fukuoka-day1.json', counts: { place: 3, assign: 3, note: 2, flight: 1, photo: 1, finish: 1 } },
  ])('$file 의 작업 종류별 개수', ...)
  test('장소 → 하루 순서 → 항공편 → 사진 → finish', ...)   // fukuoka: place×3, note, note, assign×3, flight, photo, finish
  test('모든 작업이 ImportOpSchema 를 통과한다', ...)        // JSON 왕복 후 parse
  ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/import-ops.test.ts` → FAIL (모듈 없음)
- [ ] **Step 3: 구현** — `flatMap` 으로 이어 붙인다. 스키마의 `input` 은 `TrekPlaceInput`/`TrekFlightInput` 필드대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat(import): 가져오기 계획을 순서 있는 작업 목록으로 편다`

---

### Task 2: 사진 받기와 TREK 쓰기 창구 (`photo.ts`, `writer.ts`)

**Files:** Create `src/import/photo.ts`, `src/import/writer.ts` · Test `test/import-photo.test.ts`, `test/import-writer.test.ts`

**Interfaces:**
- Consumes: `TrekTripInput`, `TrekPlaceInput`, `TrekFlightInput`, `PluginContext`
- Produces:
  ```ts
  // photo.ts
  export interface PhotoFile { readonly name: string; readonly mimetype: string; readonly contentBase64: string }
  export class PhotoSkipError extends Error {}
  export const PHOTO_HOSTS: ReadonlySet<string>;               // Global Constraints 의 4개
  export function fetchPhoto(url: string, index: number, doFetch?: typeof fetch): Promise<PhotoFile>;
  // writer.ts
  export class RateLimitedError extends Error {}
  export interface TrekWriter {
    createTrip(input: TrekTripInput, dayCount: number): Promise<number>;
    tripExists(tripId: number): Promise<boolean>;
    dayIds(tripId: number): Promise<Readonly<Record<string, number>>>;      // "1" → day id
    categoryIds(): Promise<Readonly<Record<string, number>>>;               // 분류 이름 → id
    createPlace(tripId: number, input: TrekPlaceInput, categoryId: number | null): Promise<number>;
    assign(tripId: number, dayId: number, placeId: number, notes: string | null): Promise<void>;
    createNote(tripId: number, dayId: number, note: { text: string; body: string | null; sortOrder: number }): Promise<void>;
    createFlight(tripId: number, input: TrekFlightInput): Promise<void>;
    attachFile(tripId: number, file: PhotoFile, placeId: number | null, description: string | null): Promise<void>;
    setMeta(tripId: number, key: string, value: string): Promise<void>;
  }
  export function trekWriterFrom(ctx: PluginContext, opts?: { minGapMs?: number }): TrekWriter;
  export const META_NOL_TRIP_ID = 'nol_trip_id';
  export const META_IMPORT_STATUS = 'nol_import_status';     // 'in_progress' | 'done'
  ```
  - `fetchPhoto`: URL 호스트가 `PHOTO_HOSTS` 밖이면 바로 `PhotoSkipError`. `redirect: 'error'`, `AbortSignal.timeout(8_000)`, 쿠키 없음.
    **fetch 가 던지는 모든 예외**와 HTTP 오류, `content-type` 이 `image/` 아님·SVG, 10MB 초과를 `PhotoSkipError` 로. 이름은 `photo-<index>.<jpg|png|webp|gif>`.
  - `createTrip`: null 인 날짜는 빼고 보내고, 시작·종료일이 없으면 `day_count: dayCount` 를 보낸다.
  - `dayIds`: `getDays` 결과를 zod 로 `{ id: number, day_number?: number }` 검증, `day_number` 가 없으면 배열 순서+1.
  - `createNote`: `daynotes.create(tripId, dayId, { text, time: body ?? undefined, sort_order: sortOrder })` (TREK 의 `time` 이 본문).
  - `createPlace`: `{ ...input, category_id }` 에서 null 필드는 뺀다. `tripExists` 는 `trips.getById` 가 null 이 아닌지.
  - 모든 `ctx` 호출 사이 `minGapMs`(기본 60), 오류 메시지에 `rate limit exceeded` 가 있으면 `RateLimitedError` 로 바꿔 던진다.

- [ ] **Step 1: 실패하는 테스트**
  - `test/import-photo.test.ts` (가짜 fetch):
    ```ts
    test.each([
      { type: 'image/jpeg', name: 'photo-3.jpg' }, { type: 'image/webp', name: 'photo-3.webp' },
    ])('$type 은 받는다', ...)
    test.each([
      { name: '이미지 아님', type: 'text/html' }, { name: 'SVG', type: 'image/svg+xml' },
      { name: '404', status: 404 }, { name: '연결 오류', throws: new TypeError('fetch failed') },
      { name: '허용 밖 호스트', url: 'https://evil.example.com/a.jpg' },
    ])('$name 은 PhotoSkipError', ...)
    test('cookie 헤더를 보내지 않고 redirect 는 error 다', ...)
    ```
  - `test/import-writer.test.ts` (`createMockHost`, grants = Global Constraints 목록, `actingUserId: 1`):
    ```ts
    test('createNote 는 본문을 time 으로 보낸다', ...)                    // host.calls 의 daynotes.create 인자
    test('날짜가 없으면 day_count 를 보낸다', ...)                         // trips.create 인자에 start_date 없음, day_count 있음
    test('rate limit 오류는 RateLimitedError', ...)                       // ctx 를 감싸 places.create 가 'HOST_ERROR: rate limit exceeded — slow down ctx.* calls' 를 던짐
    test('dayIds 는 day_number 가 없으면 배열 순서를 쓴다', ...)
    ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/import-photo.test.ts test/import-writer.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat(import): 사진 받기와 TREK 쓰기 창구를 추가한다`

---

### Task 3: job 저장과 나눠 실행 (`store.ts`, `step.ts`)

**Files:** Create `src/import/store.ts`, `src/import/step.ts`, `test/helpers/sqlite-db.ts` · Test `test/import-store.test.ts`, `test/import-step.test.ts`

**Interfaces:**
- Consumes: `ImportOp`, `ImportOpSchema` (Task 1), `TrekWriter`, `RateLimitedError`, `fetchPhoto`, `PhotoSkipError`, `META_IMPORT_STATUS` (Task 2), `SkippedItem`
- Produces:
  ```ts
  // store.ts — 표 두 개. ops 와 skipped 는 JSON 문자열 열, 읽을 때 zod 검증.
  //   import_jobs(id TEXT PK, user_id INTEGER, nol_trip_id TEXT, title TEXT, trip_id INTEGER, status TEXT,
  //               cursor INTEGER, total INTEGER, ops TEXT, skipped TEXT, day_ids TEXT, category_ids TEXT,
  //               error TEXT, lease_until INTEGER, updated_at INTEGER, UNIQUE(user_id, nol_trip_id))
  //   import_places(job_id TEXT, place_key TEXT, place_id INTEGER, PRIMARY KEY(job_id, place_key))
  export type JobStatus = 'creating' | 'running' | 'failed' | 'done';
  export interface JobSummary { readonly id: string; readonly nolTripId: string; readonly title: string; readonly tripId: number | null;
    readonly status: JobStatus; readonly done: number; readonly total: number; readonly error: string | null }
  export interface ImportJob extends JobSummary { readonly userId: number; readonly ops: readonly ImportOp[];
    readonly skipped: readonly SkippedItem[]; readonly dayIds: Readonly<Record<string, number>>;
    readonly categoryIds: Readonly<Record<string, number>>; readonly placeIds: Readonly<Record<string, number>> }
  export const JOBS_MIGRATION_ID = 'import-jobs-v1';
  export function migrateJobs(ctx: PluginContext): Promise<void>;
  /** 같은 사용자·야놀자 여행의 줄을 먼저 잡는다. 이미 있으면 그 줄을 돌려준다(created=false). */
  export function claimJob(ctx: PluginContext, userId: number, nolTripId: string, title: string, now: number):
    Promise<{ readonly created: boolean; readonly job: JobSummary }>;
  export function startJob(ctx: PluginContext, id: string, init: { tripId: number; ops: readonly ImportOp[];
    skipped: readonly SkippedItem[]; dayIds: Record<string, number>; categoryIds: Record<string, number> }): Promise<void>;  // status 'running'
  export function dropJob(ctx: PluginContext, id: string): Promise<void>;
  export function loadJob(ctx: PluginContext, id: string, userId: number): Promise<ImportJob | null>;
  export function listJobs(ctx: PluginContext, userId: number): Promise<readonly JobSummary[]>;   // ops 열은 읽지 않는다
  /** lease_until 이 지났을 때만 잡는다 (UPDATE … WHERE lease_until IS NULL OR lease_until < now). 잡았으면 true. */
  export function acquireLease(ctx: PluginContext, id: string, userId: number, now: number, leaseMs: number): Promise<boolean>;
  /** 작업 하나의 결과를 한 번의 db.tx 로 저장: cursor+1, (place 면) import_places 한 줄, skipped·status·error. */
  export function recordOp(ctx: PluginContext, id: string, change: { cursor: number; placeId?: { key: string; id: number };
    skipped?: readonly SkippedItem[]; status?: JobStatus; error?: string | null }): Promise<void>;
  export function releaseLease(ctx: PluginContext, id: string): Promise<void>;
  export function deleteJobsOf(ctx: PluginContext, userId: number): Promise<void>;   // deleteUserData 용
  // step.ts
  export interface StepBudget { readonly timeMs: number; readonly maxOps: number; readonly photoCutoffMs: number; readonly now: () => number }
  export const STEP_BUDGET: Omit<StepBudget, 'now'>;    // { timeMs: 20_000, maxOps: 80, photoCutoffMs: 10_000 }
  export const LEASE_MS = 40_000;
  export type StepOutcome = { readonly kind: 'ran'; readonly job: JobSummary } | { readonly kind: 'busy' } | { readonly kind: 'no_job' };
  export function runStep(ctx: PluginContext, writer: TrekWriter, jobId: string, userId: number, budget: StepBudget,
    getPhoto?: typeof fetchPhoto): Promise<StepOutcome>;
  ```
  - `runStep` 규칙: job 없음 → `no_job`. 잠금 못 얻음 → `busy`. `done` → 그대로 `ran`. `failed` → `running` 으로 되돌리고 `error` 를 지운 뒤 이어서 한다.
    재귀로 `ops[cursor]` 하나 실행 → `recordOp` → 다음. 예산(시간·작업 수)을 넘으면 멈춘다. 끝나면 `releaseLease`.
  - 작업별 처리는 `Record<ImportOp['kind'], …>` 표:
    `place` → `createPlace`(분류 id 는 `categoryIds[category] ?? null`), `assign`/`note` → `dayIds[day]` 가 없으면 skipped `'TREK 에 그 일차가 없음'`,
    `placeIds[placeKey]` 가 없으면 skipped `'장소를 만들지 못함'`, `photo` → 시작 뒤 `photoCutoffMs` 가 지났으면 멈춤,
    `PhotoSkipError` 나 `attachFile` 의 (제한 아닌) 오류는 skipped `'사진: <메시지>'`, `finish` → `setMeta(META_IMPORT_STATUS, 'done')`,
    status `done`, **ops 열을 `'[]'` 로 비운다**.
  - `RateLimitedError`(TREK 쓰기든 `recordOp` 든): cursor 를 올리지 않고 멈춘다 → `ran`(화면은 계속 step). 그 밖의 오류: status `failed`, `error` 저장.

- [ ] **Step 1: 테스트 도구** — `test/helpers/sqlite-db.ts`: `export function sqliteDb(): PluginContext['db']` — `node:sqlite` 의 `DatabaseSync(':memory:')` 로
  `query`/`exec`/`migrate`(id 별 한 번)/`tx` 를 구현. 테스트는 `createMockHost` 의 `ctx` 를 `{ ...host.ctx, db: sqliteDb() }` 로 감싼다.
- [ ] **Step 2: 실패하는 테스트**
  - `test/import-store.test.ts`:
    ```ts
    test('claimJob 을 같은 사용자·여행으로 두 번 하면 두 번째는 created=false', ...)
    test('다른 사용자의 job 은 loadJob·listJobs 에 나오지 않는다', ...)
    test('acquireLease 는 잠금이 살아 있으면 false, 지나면 true', ...)
    test('recordOp 를 한 만큼 cursor 와 placeIds 가 늘어난다', ...)
    ```
  - `test/import-step.test.ts` (호출을 기록하는 가짜 `TrekWriter`, place id 는 100부터, 조작 가능한 시계, fukuoka 가짜 샘플의 ops, dayIds `{ "1": 10 }`):
    ```ts
    test('예산이 넉넉하면 한 번에 끝나고 done, ops 열이 비워진다', ...)
    test('시간 예산을 넘으면 멈추고 다음 step 이 이어서 끝낸다 — 각 작업은 정확히 한 번', ...)
    test('maxOps 를 넘지 않는다', ...)
    test('rate limit 이면 그 작업은 다음 step 에서 다시 한다', ...)   // 3번째 작업에서 한 번만 RateLimitedError
    test('사진 받기 실패와 attachFile 거부는 skipped 에 남고 done 까지 간다', ...)
    test('TREK 에 없는 일차의 항목은 skipped', ...)                     // dayIds 를 {} 로
    test('그 밖의 오류는 failed, 다시 step 하면 그 작업부터 이어서 done', ...)
    test('잠금을 다른 step 이 잡고 있으면 busy', ...)
    ```
- [ ] **Step 3: 실패 확인** — `npx vitest run test/import-store.test.ts test/import-step.test.ts` → FAIL
- [ ] **Step 4: 구현** — 위 Interfaces 대로.
- [ ] **Step 5: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 6: 커밋** — `feat(import): 가져오기 작업을 저장하고 잠금 안에서 나눠 실행한다`

---

### Task 4: 가져오기 경로 (`src/server/index.ts`)

**Files:** Modify `src/server/index.ts`, `src/nol/client.ts`(`TripSummarySchema` export) · Test `test/server-import.test.ts`, `test/server.test.ts`(grants 를 Global Constraints 목록으로)

**Interfaces:**
- Consumes: `createNolClient`, `TripSummarySchema`, `buildImportPlan`, `toOperations`, `trekWriterFrom`, store 함수들, `runStep`, `STEP_BUDGET`
- Produces:
  ```ts
  export interface PluginDeps { readonly fetch?: typeof fetch; readonly nolDelayMs?: number; readonly now?: () => number;
    readonly writer?: (ctx: PluginContext) => TrekWriter; readonly db?: (ctx: PluginContext) => PluginContext['db'] }
  export function createPlugin(deps?: PluginDeps): ReturnType<typeof definePlugin>;
  export default createPlugin();
  ```
  - `onLoad(ctx)`: `migrateJobs(ctx)`. (가짜 호스트의 `route()` 는 `onLoad` 를 부르지 않으므로 테스트가 먼저 부른다.)
  - `deleteUserData({ userId }, ctx)`: `deleteJobsOf(ctx, userId)`.
  - `GET /imports` → `{ ok:true, jobs: JobSummary[] }`. `done` 인 job 은 `writer.tripExists(tripId)` 가 false 면 `dropJob` 후 목록에서 뺀다
    (TREK 에서 여행을 지웠으면 다시 가져올 수 있게). 호출 제한이면 `{ ok:false, code:'busy' }`.
  - `POST /import/start` body `{ trip: TripSummary }` (zod) →
    1. `claimJob`. `created=false` 이고 status 가 `creating`·`running`·`failed`·`done` 이면 `{ ok:false, code:'already_imported', job }`.
    2. 쿠키 확인(기존 `/trips` 와 같은 함수) → 야놀자 `getTrip`(`delayMs: deps.nolDelayMs ?? 300`) → `buildImportPlan` → `toOperations`.
    3. `createTrip(plan.trip, plan.days.length)` → `dayIds` → `categoryIds` → `startJob` → `setMeta(nol_trip_id)`·`setMeta(status,'in_progress')`.
    4. `{ ok:true, job }`. 1 뒤에서 실패하면 `dropJob` 하고 오류(여행을 이미 만들었으면 `tripId` 를 메시지에 넣어 사용자가 지울 수 있게).
  - `POST /import/step` body `{ jobId }` → `runStep` 결과를 `{ ok:true, job }` / `{ ok:false, code:'busy' }` / `{ ok:false, code:'no_job' }` 로.
  - `ErrorCode` 에 `AlreadyImported: 'already_imported'`, `NoJob: 'no_job'`, `Busy: 'busy'`.

- [ ] **Step 1: 실패하는 테스트** — `createMockHost`(grants 전체, `userSettings: { nol_cookie }`, `actingUserId: 1`) 위에 `db: sqliteDb()`,
  `getDays` 가 날짜 하나 `[{ id: 10, day_number: 1 }]`, `categories.list` 가 기본 10개 이름을 주도록 감싼 `ctx`.
  가짜 야놀자 `fetch` 는 `test/client.test.ts` 의 `tripResponder` 방식으로 danang 가짜 샘플을 주고, 요약은 **하루짜리**(`localStartDate === localEndDate === '2030-10-19'`), `nolDelayMs: 0`.
  ```ts
  test('start → step 반복으로 done, 장소 8·배치 9·항공편 1·사진 5 가 TREK 에 쓰인다', ...)
  test('같은 여행을 다시 start 하면 ok:false already_imported, trips.create 는 한 번', ...)
  test('/imports 가 진행 중 job 을 돌려준다', ...)
  test('TREK 에서 지운 여행의 done job 은 /imports 에서 빠지고 다시 start 할 수 있다', ...)
  test('없는 jobId 는 ok:false no_job', ...)
  test('응답 어디에도 쿠키 값이 없다', ...)
  ```
  사진은 `deps.fetch` 가 사진 주소에 작은 JPEG 바이트를 준다.
- [ ] **Step 2: 실패 확인** — `npx vitest run test/server-import.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로.
- [ ] **Step 4: 통과 확인** — `npm run check` → 모두 PASS
- [ ] **Step 5: 커밋** — `feat(server): 가져오기 시작·이어 하기·현황 경로를 추가한다`

---

### Task 5: 권한과 화면, 로컬 TREK 확인

**Files:** Modify `trek-plugin.json`, `client/index.html`, `README.md`(Permissions 절), `docs/HANDOFF.md`

- 매니페스트: `permissions` 를 Global Constraints 목록으로, `egress` 에 사진 호스트 4개 추가.
  `description` 의 "조회 전용이며" 를 "야놀자에는 조회만 하며" 로.
- 화면:
  - 목록과 함께 `/imports` 를 불러, job 이 있는 여행은 상태 칩(가져옴/진행 중/실패)과 버튼(가져옴 → `trek.navigate('/trips/<tripId>')`, 진행 중·실패 → "이어 하기").
  - 나머지에는 체크박스. "선택한 여행 가져오기" 는 고른 여행을 **하나씩** start → step 반복. 버튼은 진행 중 비활성.
  - step 응답이 `busy` 면 1초 쉬고 다시, `failed` 면 오류와 "이어 하기". step 사이 300ms.
  - 진행 표시는 여행별 `done / total`. 끝나면 건너뛴 항목(일차·종류·이름·이유)을 펼쳐 보인다.

- [ ] **Step 1: 매니페스트 검증** — `npx trek-plugin validate .` → 권한 오류 없음 (`docs/screenshot.png` 오류는 그대로)
- [ ] **Step 2: 화면 구현**
- [ ] **Step 3: 빌드와 검사** — `npm run check && npm run pack` → PASS, `plugin.zip` 생성
- [ ] **Step 4: 커밋** — `feat(client): 여행을 골라 TREK 으로 가져오는 화면과 권한을 추가한다`
- [ ] **Step 5: 로컬 TREK 확인** (`~/Data/docker/trek`, http://localhost:3100, 관리자 비밀번호는 `~/Data/docker/trek/.admin-password`) —
  관리자 → 플러그인에서 새 zip 업로드(권한 재동의). 사용자가 쿠키를 넣은 뒤 다낭 여행 하나를 가져온다.
  확인: 장소 수·일차별 순서, **날짜 메모가 장소 사이에 보이는지**, 항공편 경로, 장소 첨부 사진, 영업시간 요일(1=월요일 가정),
  다시 가져오기가 막히는지, 가져오는 중 화면을 닫았다 열면 "이어 하기" 가 되는지.
- [ ] **Step 6: HANDOFF 갱신·커밋** — 확인 결과를 `docs/HANDOFF.md` 에 적고 끝난 항목을 지운다. `docs(handoff): …`

---

### Task 6: 숙박 구간 시험 (결과에 따라 선택)

**Files (통과할 때만):** `src/import/ops.ts`, `src/import/writer.ts`, `src/import/step.ts`, `trek-plugin.json`, 관련 테스트

- [ ] **Step 1: 시험** — Task 5 로 가져온 여행에서 TREK 화면의 숙소 기능으로 같은 숙소의 숙박 구간을 직접 만든다.
  확인: 자동으로 생기는 호텔 예약·첫날 배치가 기존 배치와 겹치는지, 여러 날 숙박이 어떻게 보이는지.
- [ ] **Step 2: 결과를 사용자에게 보이고 결정을 받는다.** 아니면 HANDOFF 에 "숙소는 장소로만" 을 적고 끝낸다.
- [ ] **Step 3 (쓸 때): 실패하는 테스트** — `toOperations(plan, { stays: true })` 에서
  `test('stays 를 켜면 숙소 첫날 배치 대신 stay 작업이 생긴다', ...)` (danang: assign 9→8, stay 1). `ImportOp` 에
  `{ kind: 'stay'; placeKey; firstDay; lastDay }`, `TrekWriter.createStay(tripId, placeId, startDayId, endDayId)`, 권한 `db:write:accommodations`.
- [ ] **Step 4: 구현·통과 확인** — `npm run check` → PASS
- [ ] **Step 5: 커밋** — `feat(import): 숙소를 숙박 구간으로도 만들 수 있게 한다`

---

## 이 계획에서 하지 않는 것

- 장소 대표 사진 지정 (MCP 연동 시 켜지는 기능, HANDOFF 5장 3번 마지막 항목) — 별도 계획.
- NAS 설치와 Cloudflare 차단 확인 (HANDOFF 5장 2번).
- 실패한 가져오기의 자동 정리 — 반쯤 만들어진 여행은 사용자가 TREK 에서 지운다.
- "TREK 쓰기는 성공했는데 바로 뒤 진행 저장이 실패" 한 경우의 중복 한 건 — 작업마다 저장해 창을 최소로 줄이는 데서 멈춘다.
