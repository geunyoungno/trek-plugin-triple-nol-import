# zip 파일로 가져오기 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 맥의 내보내기 도구가 여행을 zip 으로 만들고(사진은 `--with-photos` 일 때만), 플러그인 화면에서 그 zip 을 올려 쿠키 없이 TREK 으로 가져온다.

**Architecture:** 내보내기 도구는 정리된 여행(`NolTrip`)과 선택한 사진을 정해진 형식(`trek-nol-import` v1)의 zip 으로 묶는다. TREK 은 플러그인 요청 본문을 100KB 로 막으므로, 화면은 파일을 잘라 `/upload/chunk` 로 보내기만 하고, 서버가 `/upload/finish` 에서 조각을 이어 붙여 zip 을 풀고 검증해 자체 DB 에 여행·사진을 둔다. 가져오기는 이미 있는 나눠 실행 구조(`/import/start` → `/import/step`)를 그대로 쓰되, 시작이 야놀자 조회 대신 올린 여행을 읽고, 사진 작업은 사진 주소 대신 올린 사진을 붙인다.

**Tech Stack:** TypeScript(ESM → tsup), Node 내장 `zlib`(`crc32`, `inflateRawSync`), zod, vitest, `node:sqlite`(테스트), 플러그인 화면은 의존성 없는 HTML+JS.

**Spec:** 이 대화의 사용자 결정(2026-11-23): "쿠키 말고 zip 파일을 만드는 별도 스크립트를 제공해 zip 을 만들고 그걸 업로드 할 수 있는 방법", "사진은 옵션으로 … 플래그로 하고 기본은 없는 걸로". 배경과 제약은 `docs/HANDOFF.md` 5장 2번(NAS 에서 막힐 때의 대안)과 4.3절.

## Global Constraints

- 쿠키는 맥의 내보내기 도구에서만 쓴다. zip·업로드·DB 어디에도 쿠키를 넣지 않는다.
- 야놀자에는 조회만 한다. 사진은 내보내기 도구가 `fetchPhoto`(허용 호스트, 쿠키 없음)로 받는다.
- 내보내기: `node dist/cli/export.mjs --zip` → `<저장 폴더>/nol-trips.zip`, `--with-photos` 를 더하면 사진 포함. 기본은 사진 없음. 기존 환경 변수(`NOL_COOKIE`, `NOL_LIMIT`, `NOL_OUT`, …)는 그대로.
- zip 형식: 맨 위 `manifest.json` = `{ format: 'trek-nol-import', version: 1, exportedAt, withPhotos, trips: [{ id, title, startDate, endDate, file }] }`,
  `trips/<id>.json` = `{ trip: NolTrip, photos: { [url]: 'photos/<이름>' } }`, `photos/<sha1(url)>.<jpg|png|webp|gif>`.
- 내보내기 쓰기는 무압축(STORE), 읽기는 STORE 와 DEFLATE 를 받는다(다른 도구로 다시 묶어도 되게). 암호화·zip64 는 거절한다.
- TREK 플러그인 요청 본문 상한 100KB (server `bootstrap.ts` `express.json({ limit: '100kb' })`). 조각 하나는 base64 **60,000자** 이하.
- 올리는 zip 상한 **30MB** (리뷰 뒤 150MB 에서 낮춤: TREK 플러그인 프로세스 RSS 300MB·힙 192MB 상한, server plugin-supervisor.ts). 플러그인 DB 상한 256MB, 문장 하나 2초. 업로드 기록은 **24시간** 뒤 지운다.
- 사진 없는 zip 으로 가져오면 사진 작업을 만들지 않는다(사진 주소에서 받지도 않는다).
- 같은 야놀자 여행은 쿠키로 가져왔든 파일로 가져왔든 한 번만 (기존 `UNIQUE(user_id, nol_trip_id)`).
- 코드 규칙(훅): `any` 금지, 반복문 대신 map/filter/reduce/재귀, 숫자는 이름 붙인 상수, 바깥 값은 zod, `switch` 대신 Record, 정규식 예시 주석. 테스트는 `test.each` 우선. 주석·문서 한국어.
- 커밋: `종류(범위): 한국어 제목` + `session: trek-plugin-triple-nol-import` / `agent: claude/<세션 ID>/<모델>` 두 줄만. 커밋 전 `npm run check`.

## Review Focus

1. **다른 도구로 다시 압축한 zip** — DEFLATE 항목도 풀리고, 암호화·zip64·형식이 다른 파일은 "이 도구가 만든 zip 이 아닙니다" 같은 분명한 오류. (Task 1·2 테스트)
2. **업로드가 중간에 끊긴 경우** — 조각이 빠진 채 finish 하면 `incomplete` 로 거절하고, 같은 업로드에 조각을 다시 보내 이어 갈 수 있다. (Task 4 테스트)
3. **이미 쿠키로 가져온 여행을 파일로 다시** — `already_imported`. (Task 4 테스트)
4. **zip 에 없는 사진** — 매핑은 있는데 파일이 없거나 사진이 깨졌으면 그 사진만 건너뛴 목록으로. (Task 4 테스트)
5. **큰 여행** — 여행 JSON 이 90,000자를 넘으면 내보내기 도구가 그 여행을 쪼개지 않고 분명히 실패를 알린다(현재 최대 47KB). (Task 2 테스트)

---

## 파일 구조

| 파일 | 책임 |
| --- | --- |
| `src/archive/zip.ts` (새로) | zip 쓰기(STORE)·읽기(STORE/DEFLATE) |
| `src/archive/bundle.ts` (새로) | `trek-nol-import` v1 형식 만들기·검증하며 풀기, `NolTripSchema` |
| `src/cli/export.ts` (수정) | `--zip`, `--with-photos` |
| `src/import/upload.ts` (새로) | 업로드 조각·올린 여행·올린 사진 표 (db:own) |
| `src/import/ops.ts`, `step.ts` (수정) | 사진 작업이 올린 사진을 가리킬 수 있게 |
| `src/server/index.ts` (수정) | `/upload/chunk`, `/upload/finish`, `/import/start` 의 파일 모드 |
| `client/index.html` (수정) | "파일로 가져오기" |

---

### Task 1: zip 쓰기·읽기 (`src/archive/zip.ts`)

**Files:** Create `src/archive/zip.ts` · Test `test/zip.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ZipEntry { readonly name: string; readonly data: Buffer }
  export class ZipFormatError extends Error {}
  export function writeZip(entries: readonly ZipEntry[]): Buffer;   // STORE, CRC32 = zlib.crc32, UTF-8 이름 플래그(0x0800)
  export function readZip(archive: Buffer): readonly ZipEntry[];    // 중앙 디렉터리 기준, STORE(0)·DEFLATE(8)
  ```
  `readZip` 은 끝에서 EOCD(서명 `0x06054b50`)를 찾고 중앙 디렉터리로 항목을 읽는다. 압축 방식이 0·8 밖, 암호화 플래그(bit 0), zip64(`0xffffffff` 크기), CRC 불일치, 잘린 파일은 `ZipFormatError`.

- [ ] **Step 1: 실패하는 테스트**
  ```ts
  test('쓴 것을 그대로 읽는다 (한글 이름, 빈 파일 포함)', ...)            // writeZip → readZip 왕복
  test('DEFLATE 로 압축된 항목도 읽는다', ...)                           // 테스트 안에서 deflateRawSync 로 만든 항목을 손으로 묶은 zip
  test.each([
    { name: 'zip 이 아님', archive: Buffer.from('hello') },
    { name: '잘린 zip', archive: <writeZip 결과의 앞 절반> },
    { name: 'CRC 불일치', archive: <데이터 한 바이트를 바꾼 zip> },
    { name: '암호화 표시', archive: <플래그 bit0 을 켠 zip> },
  ])('$name 은 ZipFormatError', ...)
  ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/zip.test.ts` → FAIL (모듈 없음)
- [ ] **Step 3: 구현** — 위 Interfaces 대로. 로컬 헤더·중앙 디렉터리 쓰기, 읽기는 중앙 디렉터리의 로컬 헤더 오프셋을 따라간다.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat(archive): 의존성 없는 zip 쓰기와 읽기를 추가한다`

---

### Task 2: 내보내기 묶음 형식과 CLI (`bundle.ts`, `export.ts`)

**Files:** Create `src/archive/bundle.ts` · Modify `src/cli/export.ts`, `README.md`(내보내기 절) · Test `test/bundle.test.ts`

**Interfaces:**
- Consumes: `writeZip`, `readZip`, `ZipFormatError` (Task 1), `NolTrip` (parse.ts), `PhotoFile`, `fetchPhoto` (photo.ts)
- Produces:
  ```ts
  export const BUNDLE_FORMAT = 'trek-nol-import';
  export const BUNDLE_VERSION = 1;
  export const MAX_TRIP_JSON_CHARS = 90_000;
  export const NolTripSchema: z.ZodType<NolTrip>;          // parse.ts 의 정리된 형식 그대로 (kind 별 discriminatedUnion)
  export interface BundleTrip { readonly trip: NolTrip; readonly photos: Readonly<Record<string, PhotoFile>> }
  export interface BundleSummary { readonly id: string; readonly title: string | null; readonly startDate: string | null; readonly endDate: string | null }
  export class BundleError extends Error {}
  export function buildBundle(trips: readonly BundleTrip[], exportedAt: string): Buffer;   // withPhotos = 사진이 하나라도 있으면 true
  export function readBundle(archive: Buffer): { readonly withPhotos: boolean; readonly trips: readonly BundleTrip[]; readonly summaries: readonly BundleSummary[] };
  /** 여행 하나에 들어간 사진 주소 전부 (장소 사진 + 메모 사진) */
  export function photoUrlsOf(trip: NolTrip): readonly string[];
  ```
  - `buildBundle`: 여행 JSON 을 공백 없이 쓰고, `MAX_TRIP_JSON_CHARS` 를 넘으면 `BundleError('<제목>: 여행 데이터가 커서 파일로 옮길 수 없습니다')`.
  - `readBundle`: `ZipFormatError` 와 manifest·여행 검증 실패를 모두 `BundleError('이 도구가 만든 zip 이 아닙니다: …')` 로. 매핑된 사진 파일이 없으면 그 사진만 빠진다(오류 아님).
  - CLI: `--zip` 이면 받은 여행을 `nol-trips.zip` 으로 저장, `--with-photos` 면 `photoUrlsOf` 의 주소를 `fetchPhoto` 로 받아 넣는다(실패한 사진은 건너뛰고 개수를 알린다). 인자 해석은 `parseExportArgs(argv: readonly string[]): { zip: boolean; withPhotos: boolean }` 를 export 해 테스트한다. `--with-photos` 만 있고 `--zip` 이 없으면 `--zip` 으로 본다.

- [ ] **Step 1: 실패하는 테스트** — 가짜 샘플(fake/ 5개)로 `NolTrip` 을 만든다.
  ```ts
  test('여행을 묶었다가 풀면 같다 (사진 없음, withPhotos=false)', ...)
  test('사진을 넣으면 주소별로 풀린다 (withPhotos=true)', ...)
  test('매핑은 있는데 사진 파일이 없으면 그 사진만 빠진다', ...)
  test.each([
    { name: '다른 형식 이름', patch: { format: 'other' } },
    { name: '모르는 버전', patch: { version: 2 } },
  ])('manifest $name 은 BundleError', ...)
  test('여행 JSON 이 90,000자를 넘으면 BundleError', ...)
  test('photoUrlsOf 는 장소 사진과 메모 사진 주소를 모은다', ...)            // fukuoka: 메모 사진 1개 포함
  test.each([
    { argv: [], expected: { zip: false, withPhotos: false } },
    { argv: ['--zip'], expected: { zip: true, withPhotos: false } },
    { argv: ['--with-photos'], expected: { zip: true, withPhotos: true } },
  ])('parseExportArgs($argv)', ...)
  ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/bundle.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로. `NolTripSchema` 는 parse.ts 의 타입과 같은 모양으로(`z.ZodType<NolTrip>` 주석이 어긋남을 타입 검사로 잡는다).
- [ ] **Step 4: 통과 확인** — `npm run check` → PASS
- [ ] **Step 5: 실제 데이터로 확인** — 사용자가 `NOL_COOKIE="$(pbpaste)" node dist/cli/export.mjs --zip` 실행(쿠키는 사용자가 다룬다). 받은 `nol-trips.zip` 을 `readBundle` 로 읽어 18개가 풀리는지 확인하는 일회용 스크립트(`nol-export-data/_tools/`, 커밋 안 함).
- [ ] **Step 6: 커밋** — `feat(cli): 내보낸 여행을 zip 으로 묶는다 (--zip, --with-photos)`

---

### Task 3: 업로드 저장소 (`src/import/upload.ts`)

**Files:** Create `src/import/upload.ts` · Test `test/import-upload.test.ts`

**Interfaces:**
- Consumes: `readBundle`, `BundleTrip`, `BundleSummary`, `BundleError` (Task 2), `PhotoFile`
- Produces:
  ```ts
  // 표: uploads(id TEXT PK, user_id, total INTEGER, status TEXT, error TEXT, created_at INTEGER),
  //     upload_chunks(upload_id, idx, data TEXT, PRIMARY KEY(upload_id, idx)),
  //     upload_trips(upload_id, trip_id, json TEXT, PRIMARY KEY(upload_id, trip_id)),
  //     upload_photos(upload_id, url, name, mimetype, data TEXT, PRIMARY KEY(upload_id, url))
  export const MAX_CHUNK_CHARS = 60_000;
  export const MAX_UPLOAD_BYTES = 31_457_280;      // 30MB (리뷰 뒤 낮춤)
  export const UPLOAD_TTL_MS = 86_400_000;         // 24시간
  export class UploadError extends Error {}
  export function migrateUploads(ctx: PluginContext): Promise<void>;
  export function saveChunk(ctx, userId: number, upload: { id: string; index: number; total: number; data: string }, now: number): Promise<void>;
  export type FinishResult = { kind: 'ok'; withPhotos: boolean; trips: readonly BundleSummary[] } | { kind: 'incomplete'; missing: readonly number[] } | { kind: 'invalid'; message: string };
  export function finishUpload(ctx, userId: number, uploadId: string): Promise<FinishResult>;   // 조각을 이어 readBundle → upload_trips·upload_photos 저장, 조각 삭제
  export function uploadedTrip(ctx, userId: number, uploadId: string, tripId: string): Promise<NolTrip | null>;
  export function uploadedPhoto(ctx, userId: number, uploadId: string, url: string): Promise<PhotoFile | null>;
  export function dropExpiredUploads(ctx, now: number): Promise<void>;
  ```
  - `saveChunk`: `data` 길이 > `MAX_CHUNK_CHARS`, `index`·`total` 범위 밖, 다른 사용자의 업로드 id, 누적 크기 > `MAX_UPLOAD_BYTES` 면 `UploadError`. 같은 (id, index) 는 덮어쓴다(다시 보내기).
  - 사진은 업로드에 딸린 것이라 job 이 끝나도 24시간 뒤 `dropExpiredUploads` 가 지운다.

- [ ] **Step 1: 실패하는 테스트** (sqlite 도구 사용, 작은 묶음을 `buildBundle` 로 만들어 base64 로 잘라 넣는다)
  ```ts
  test('조각을 모두 보내고 finish 하면 여행 목록이 나온다', ...)
  test('조각이 빠지면 incomplete 와 빠진 번호, 다시 보내면 ok', ...)
  test('zip 이 아니면 invalid', ...)
  test.each([
    { name: '조각이 너무 큼', data: 'A'.repeat(MAX_CHUNK_CHARS + 1) },
    { name: '번호가 범위 밖', index: 3, total: 2 },
  ])('$name 은 UploadError', ...)
  test('다른 사용자의 업로드는 읽을 수 없다', ...)
  test('24시간 지난 업로드는 지워진다', ...)
  ```
- [ ] **Step 2: 실패 확인** — `npx vitest run test/import-upload.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로.
- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS
- [ ] **Step 5: 커밋** — `feat(import): 잘라 올린 zip 을 이어 붙여 풀어 두는 저장소를 추가한다`

---

### Task 4: 파일로 가져오기 경로 (`server/index.ts`, `ops.ts`, `step.ts`)

**Files:** Modify `src/server/index.ts`, `src/import/ops.ts`, `src/import/step.ts` · Test `test/server-upload.test.ts`, `test/import-ops.test.ts`, `test/import-step.test.ts`

**Interfaces:**
- Consumes: Task 3 의 함수들, 기존 `claimJob`·`startImport` 흐름
- Produces:
  - `ImportOp` 의 photo 에 `readonly uploadId?: string` (있으면 올린 사진을 쓴다). `toOperations(plan, tagIds, photoSource: { kind: 'fetch' } | { kind: 'upload'; uploadId: string } | { kind: 'none' } = { kind: 'fetch' })`.
    `none` 이면 사진 작업을 만들지 않는다.
  - step 의 photo 처리: `uploadId` 가 있으면 `uploadedPhoto` 로 읽고, 없으면 skipped `'사진: 파일에 없음'`.
  - `POST /upload/chunk` body `{ uploadId: string(uuid), index, total, data }` → `{ ok: true }` / `{ ok:false, code:'bad_upload', message }`
  - `POST /upload/finish` body `{ uploadId }` → `{ ok:true, withPhotos, trips }` / `{ ok:false, code:'incomplete', missing }` / `{ ok:false, code:'bad_file', message }`
  - `POST /import/start` body 에 `{ source: 'file', uploadId, tripId }` 도 받는다. 이때 쿠키를 보지 않고 `uploadedTrip` 으로 시작하며,
    사진 출처는 묶음이 `withPhotos` 면 `upload`, 아니면 `none`. 기존 `{ trip }` 은 그대로(쿠키 모드).
  - `onLoad` 에서 `migrateUploads`, `/upload/finish` 에서 `dropExpiredUploads`.
  - 매니페스트에 권한 추가 없음(`db:own` 이미 있음).

- [ ] **Step 1: 실패하는 테스트** — `test/server-upload.test.ts` (server-import 테스트의 `build` 방식, 쿠키 설정 **없이**)
  ```ts
  test('사진 없는 zip: 올리고 → finish → start(file) → step 끝까지, 사진은 붙지 않는다', ...)
  test('사진 있는 zip: 올린 사진이 장소에 붙는다', ...)
  test('zip 에 없는 사진은 건너뛴 목록으로', ...)
  test('쿠키로 이미 가져온 여행을 파일로 start 하면 already_imported', ...)
  test('조각이 빠진 채 finish 하면 incomplete', ...)
  test('zip 이 아니면 bad_file', ...)
  ```
  `test/import-ops.test.ts` 에 `test.each` 로 photoSource 세 가지(fetch: url 만, upload: uploadId 있음, none: photo 작업 0개).
- [ ] **Step 2: 실패 확인** — `npx vitest run test/server-upload.test.ts test/import-ops.test.ts` → FAIL
- [ ] **Step 3: 구현** — 위 Interfaces 대로.
- [ ] **Step 4: 통과 확인** — `npm run check` → PASS
- [ ] **Step 5: 커밋** — `feat(server): zip 으로 올린 여행을 쿠키 없이 가져오는 경로를 추가한다`

---

### Task 5: 화면, 문서, 로컬 TREK 확인

**Files:** Modify `client/index.html`, `README.md`, `docs/HANDOFF.md`

- 화면 위쪽에 두 갈래: "야놀자에서 바로(쿠키)" 와 "파일로 가져오기". 파일 쪽:
  - `<input type="file" accept=".zip">` → `FileReader` 로 읽어 base64 를 `MAX_CHUNK_CHARS`(60,000자) 로 잘라 `/upload/chunk` 를 차례로 부른다. 진행 "올리는 중 n / m".
  - `/upload/finish` 가 `incomplete` 면 빠진 조각만 다시 보낸다(한 번), `bad_file` 이면 메시지.
  - 성공하면 여행 목록을 기존 줄 모양(체크박스, 가져옴 표시)으로 그리고, "선택한 여행 가져오기" 는 `{ source: 'file', uploadId, tripId }` 로 start 한다. 사진 포함 여부를 목록 위에 표시.
  - 파일 모드에서는 쿠키 상태 문구를 숨긴다.
- README 에 "쿠키를 TREK 에 넣지 않고 쓰기" 절: 맥에서 `NOL_COOKIE="$(pbpaste)" node dist/cli/export.mjs --zip [--with-photos]` → 화면에서 파일 올리기.

- [ ] **Step 1: 화면 구현** · **Step 2:** `npm run check && npm run pack` → PASS
- [ ] **Step 3: 커밋** — `feat(client): zip 파일을 올려 가져오는 화면을 추가한다`
- [ ] **Step 4: 로컬 TREK 확인** — 사용자가 만든 `nol-trips.zip`(사진 없음, 사진 포함 각각)을 로컬 TREK 에 올려, 아직 가져오지 않은 여행 하나씩 가져온다. 확인: 쿠키 설정 없이 동작, 사진 포함일 때만 사진이 붙음, 이미 가져온 여행은 막힘.
- [ ] **Step 5: HANDOFF·README 갱신·커밋** — `docs(handoff): zip 으로 가져오기와 확인 결과를 적는다`

---

## 이 계획에서 하지 않는 것

- 여행 하나를 여러 요청으로 쪼개 보내기 (지금 최대 47KB 라 필요 없음, 넘으면 내보내기에서 실패로 알림).
- 화면에서 zip 풀기 (서버에서 풀어 TypeScript 로 테스트한다).
- 쿠키 모드 제거 — 두 방식 모두 남긴다.
