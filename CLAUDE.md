# 두손 (dooson)

1인 뷰티샵 예약 앱. `server/`(Hono + SQLite), `shared/`(서버·앱 공용), `web/`(React PWA, `/app/`), 손님 예약 페이지는 서버가 HTML로 그린다(`server/views/`, `/b/:slug`).

## 명령

- `npm run dev` — 서버(3000, 자동 재시작) + vite(5173, `/app/`)
- `npm test` — vitest. `npm run typecheck` — 서버·앱 둘 다
- `npm run build` — 앱을 `dist/web`으로. 서버는 빌드하지 않는다
- `npm run eval:parse` — 말 인식 점검(`eval/voice-samples.json`)

## 코드 규칙

- 서버는 Node 22가 `.ts`를 바로 실행한다(타입 지우기). enum, namespace, 생성자 매개변수 속성은 쓰지 않는다. 상대 경로 import는 `.ts`까지 쓰고, 타입만 가져올 때는 `import type`.
- 패키지는 진짜 `node`로 실행했을 때와 vitest에서 모듈 모양이 다를 수 있다(`tests/startup.test.ts`가 잡는다). CommonJS 패키지는 `import * as`를 먼저 생각한다.
- 시각: 예약 시각은 지점 현지 시각 글자 `YYYY-MM-DDTHH:MM`, 기록 시각(`created_at` 등)은 UTC ISO. `shared/time.ts`를 쓴다.
- 모든 기록에 `branch_id`. 조회는 항상 지점으로 거른다.
- 원장·직원이 직접 말한 예약(앱의 말하기, 시리 단축어 `/hooks/voice/:token`)은 `server/domain/quickBook.ts`가 이름·날짜·시간·시술을 모두 확실히 알아듣고, 시간이 비어 있고, 지나지 않았고, 고객이 헷갈리지 않을 때만 바로 확정한다. 하나라도 애매하거나 취소·변경 이야기면(`changeTalk`) 초안(`draft`)으로 남긴다. 바로 넣은 예약은 15분 안에 '고치기'로 초안으로 되돌릴 수 있다.
- 캡처·붙여넣기(남이 쓴 글)로 읽은 예약은 초안으로만 만든다. 사람이 확인 카드에서 확정해야 예약이 된다.
- 새 샵은 가입 코드로만 만든다(`server/domain/signupCodes.ts`). 코드는 운영자(`users.is_operator`)만 만들고, 가맹점 코드는 `brand_id`로 묶는다. 같은 브랜드여도 예약·고객은 지점끼리 보이지 않는다.
- 문자 시험 상태(`sms.testMode`)에서는 앱·손님 화면 어디에서도 문자를 보냈다거나 보내겠다고 말하지 않는다.
- 비밀번호가 바뀌거나 계정이 꺼지면 `endAccess`로 로그인·시리 주소·알림을 함께 끊는다.
- 문장 읽기는 규칙(`server/parse/korean.ts`)이 먼저, 모자란 칸과 이미지만 AI(`server/parse/ai.ts`).
- 화면 글은 한국어 해요체, 짧고 쉬운 말. 색·간격은 `web/src/styles.css`의 변수만 쓴다(강조색 하나).
- API 바꾸면 `tests/api.test.ts`에 테스트를 더한다. 테스트 서버는 `tests/helpers.ts`의 `testServer()`(메모리 DB, 시계 조절).
- main에 합치면 실제 서버에 바로 배포된다(`.github/workflows/deploy.yml`). 합치기 전에 테스트와 타입 검사를 돌린다.
- `.env`, `data/`(DB)는 올리지 않는다.
