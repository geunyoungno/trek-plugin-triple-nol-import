# trek-plugin-triple-nol-import

트리플에서 NOL(야놀자)로 넘어간 "내 여행 계획"을 셀프 호스팅 TREK 으로 가져오는 플러그인.
README.md 의 "원칙"과 "진행 상태"를 먼저 읽을 것.

**이어서 작업할 때는 `docs/HANDOFF.md` 부터 읽는다.** 지금까지 알아낸 것, 확인되지 않은 가정,
남은 일의 순서가 거기에 있다. 일이 진행되면 그 문서를 고치고, 끝난 항목은 지운다.

## 반드시 지킬 것

- **야놀자에는 조회만 한다.** GraphQL mutation, 생성·수정·삭제 요청을 추가하지 않는다.
- **쿠키 값을 찍거나 저장하거나 화면으로 보내지 않는다.** 로그와 응답에는 쿠키 "이름"까지만.
- **실제 여행 데이터와 쿠키를 커밋하지 않는다.** `nol-export-data/` 는 .gitignore 에 있다.
  실제 응답 샘플은 `test/fixtures/real/` (커밋 안 함), 커밋하는 샘플은 가짜 값으로 바꾼 `test/fixtures/fake/` 에 둔다.
  바꾸는 규칙은 `test/fixtures/README.md`.
- 접속 허용 주소는 `tour.yanolja.com` 하나다. 늘리려면 매니페스트의 `permissions` 와 `egress` 를 함께 고친다.

## 명령

```bash
npm run check   # 타입 검사 + 테스트 + 빌드. 커밋 전에 돌린다
npm run pack    # plugin.zip 만들기 (TREK 에 올릴 파일)
npx trek-plugin validate .   # 매니페스트 검증
```

## 구조

- `src/nol/` — 야놀자 쪽. `client.ts`(조회) → `parse.ts`(응답 풀기). 정리된 형식의 타입은 `parse.ts` 에 있다.
- `src/server/index.ts` — TREK 이 불러오는 진입점. 빌드하면 `server/index.js` (CommonJS 한 파일).
- `src/cli/export.ts` — TREK 없이 쓰는 내보내기 도구. 빌드하면 `dist/cli/export.mjs`.
- `client/index.html` — 플러그인 화면. 격리된 iframe 이라 `trek.invoke` 로 서버 경로만 부른다.
- 다음 작업은 `docs/HANDOFF.md` 의 "할 일" 순서를 따른다.

## 알아 둘 것

- TREK 은 `require('trek-plugin-sdk')` 를 실행 시점에 끼워 준다. 그래서 서버 결과물은 CommonJS 여야 하고
  SDK 를 묶으면 안 된다 (`tsup.config.ts` 의 `external`). 소스는 ESM 문법으로 쓴다.
- 야놀자 응답은 Apollo 캐시(`__APOLLO_CACHE__`) 형태다. 일정이 장소를 `{ __ref }` 로 가리킨다.
- 일정 페이지는 한 번에 하루치만 준다. 일차는 데이터 주소의 `day` 로 고른다 (2일차 이후는 실서버 미확인).
- 목록 조회는 쪽 번호가 0 부터이고, 브라우저와 같은 쿼리문·`sec-fetch-*` 헤더를 보내야 빈 목록이 오지 않는다.
- 목록이 0개로 오면 오류가 아니라 "로그인 안 된 손님"으로 취급된 것이다.
- TREK 플러그인 문서: <https://github.com/liketrek/TREK/wiki/Plugin-Development>.
  매니페스트의 `trek` 범위는 설치·활성화 때 강제된다 (현재 `>=5.0.0 <6.0.0`).

## 코드 규칙

TypeScript 패턴 훅이 걸려 있다: `any` 금지, 반복문 대신 map/filter/reduce/재귀, 숫자 리터럴은 이름 붙인 상수로,
바깥에서 들어온 값은 zod 로 검증, 타입은 쓰는 모듈 옆에 둔다, 정규식에는 예시와 테스트 링크 주석.
테스트는 표 형태(`test.each`)를 우선한다. 주석과 문서는 한국어.

## 커밋

`종류(범위): 한국어 제목` 형식. 본문 아래에 아래 두 줄만 넣는다.

```
session: trek-plugin-triple-nol-import
agent: <AI 제공자>/<세션 ID>/<모델 이름>
```

`Co-Authored-By`, `Claude-Session` 같은 다른 표시 줄은 넣지 않는다. `agent:` 줄이 같은 정보를 담는다.
