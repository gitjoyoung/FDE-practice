# solar-quiz-worker

Cloudflare Worker로 올린 퀴즈 생성 서버. PDF를 받아 검사를 통과한 퀴즈 JSON을 돌려준다. AI는 Upstage(Document Parse, `solar-pro-4`)만 쓴다.
프롬프트, 검사 기준, 실패 기록은 D1(SQLite)에 둔다. 만든 퀴즈는 저장하지 않는다.

- 배포 주소: https://solar-quiz-worker.githuborigin.workers.dev
- D1: `solar-quiz-db` (binding `DB`)

## 키 보호
브라우저는 키를 입력받는 순간 `GET /api/pubkey`의 공개키로 한 번만 봉인하고(ECDH P-256 + HKDF + AES-GCM), 봉인본만 localStorage `upstage_key_box`에 둔다(화면에 보일 앞뒤 네 글자는 `upstage_key_mask`). 브라우저에는 푸는 열쇠가 없다. 요청마다 봉인본을 그대로 `x-encrypted-key: v2.<kid>.<일회용 공개키>.<iv>.<암호문>` 헤더로 보낸다. 평문 `x-api-key`는 받지 않는다.
봉인본 안에는 서버가 알려 준 발급 시각이 들어 있고, `keybox.mjs`의 `SEALED_KEY_MAX_AGE_MS`(30일)가 지나면 `KEY_EXPIRED`로 거절한다. 봉인본은 주소나 요청 시각에 묶이지 않아서, 훔친 사람은 만료 전까지 그대로 요청에 쓸 수 있다(키 자체는 못 본다).
개인키를 바꾸면 저장된 봉인본은 `KEY_ROTATED`가 되고, 화면은 봉인본을 지우고 키를 다시 입력받는다. 예전 방식(브라우저 AES 키, `upstage_crypto_key`)으로 저장된 키도 지우고 다시 입력받는다.
Worker는 처리하는 동안만 키를 메모리에 두고 D1과 로그에 남기지 않는다.
개인키는 Worker secret `KEYBOX_PRIVATE_JWK`에만 있다. 교체: `node test/new-keypair.mjs | npx wrangler secret put KEYBOX_PRIVATE_JWK`

## 라우트
| 방법 | 주소 | 설명 |
|---|---|---|
| GET | / | 화면 (루트의 index.html). 배포할 때 sample.json, deck.html, status.html, board/, talk/, eval/score.html과 함께 public/으로 복사된다 |
| GET | /sample.json | 데모 보기용 예시 퀴즈. 화면이 데모 보기를 누를 때만 받는다 |
| GET | /api/pubkey | 봉인용 공개키와 서버 시각 |
| POST | /api/quiz | PDF. NDJSON으로 진행 상황을 보내고 마지막 줄에 퀴즈 |
| POST | /api/ask | 채점 뒤 질문 답하기 |
| GET | /api/status | 활성 지시문 버전, 실패 수, 최근 개선 기록 |

## 자가개선
Cron이 10분마다 한 걸음씩 진행한다. **운영자 키(secret `UPSTAGE_API_KEY`)만 쓰고 사용자 키는 쓰지 않는다.** 키가 없으면 아무 호출도 하지 않는다.
키 넣기: `npx wrangler secret put UPSTAGE_API_KEY` / 끄기: `npx wrangler secret delete UPSTAGE_API_KEY`
하루(UTC) 호출은 `DAILY_CALL_BUDGET`(100)회까지다.
1. 생성 지시문 = D1의 활성 본문 + `validation_rules`의 검사 기준. 모델이 검사 기준을 미리 알고 쓴다.
2. 검사에서 떨어진 이유는 `failures`에 쌓인다. 한 단계(summary 또는 quiz)에 미처리 실패가 `MIN_FAILURES`(5)개 쌓이면 개선 차례가 온다.
3. 개선안을 만들고, 최근 샘플 3개로 현재 지시문과 같은 방식으로 점수를 매긴다. 점수가 `MIN_GAIN`(0.05) 이상 오를 때만 채택한다.
4. 메타 단계: 개선 시도가 `META_EVERY`(3)번 쌓이면, 개선을 맡은 지시문(meta)을 고정 시드(`IMPROVER_SEED`)가 다시 쓴다. 새 개선기가 만든 자식 지시문이 현재 것을 이길 때만 바꾼다. 깊이는 2단계에서 멈춘다.
5. 검사관 지시문(요약 검사, 문제 풀이, 편집 검수)과 검사 코드는 고치지 않는다. 채점 기준을 고치면 점수가 가짜로 오르기 때문이다.
6. 한 회차의 Solar 호출은 `CYCLE_CALL_BUDGET`(40)회를 넘지 않는다.
7. 회차끼리 겹치지 않도록 `state` 표에 6분짜리 잠금을 둔다. 걸음은 5분에 끊는다.

실패가 없으면 아무 호출도 하지 않는다.

## 로컬 실행과 테스트
Node 22와 npm이 있으면 된다. Upstage를 흉내 내는 모의 서버(`test/mock-upstage.mjs`, 9999번)를 쓰므로 실제 키나 비용이 들지 않는다.

1. 준비 (처음 한 번)
   ```
   cd worker
   npm install
   printf "UPSTAGE_BASE=http://127.0.0.1:9999\nUPSTAGE_API_KEY=owner-key\nKEYBOX_PRIVATE_JWK='%s'\n" "$(node test/new-keypair.mjs)" > .dev.vars
   ```
   `.dev.vars`는 로컬 전용 비밀값 파일이라 git이 무시한다. 운영 Worker의 비밀값과는 다르다.
2. 빈 로컬 DB 만들기 (테스트 전마다)
   ```
   rm -rf .wrangler/state
   npx wrangler d1 migrations apply solar-quiz-db --local
   ```
3. 터미널 두 개에서 모의 서버와 Worker 띄우기
   ```
   node test/mock-upstage.mjs
   npx wrangler dev --port 8787
   ```
   `wrangler dev`가 먼저 `build`를 돌려 루트의 화면 파일을 `public/`으로 복사한다. http://127.0.0.1:8787 에서 화면이 열린다.
4. 다른 터미널에서 전체 흐름 테스트
   ```
   MOCK_LOG=http://127.0.0.1:9999/__log node test/flow.mjs http://127.0.0.1:8787
   ```

키 봉인과 화면 스크립트만 확인할 때는 wrangler 없이 `node test/keybox.test.mjs`를 돌린다.

화면(`index.html`)은 배포된 Worker 주소(`solar-quiz-worker.githuborigin.workers.dev`)를 직접 부른다. 로컬에서 화면을 열어도 퀴즈 만들기는 운영 Worker로 가니, 서버 변경은 `flow.mjs`로 확인한다.

## 자동 배포
`.github/workflows/deploy.yml`이 main push마다 단위 테스트와 `flow.mjs`를 먼저 돌린다. 통과하면 gh-pages 브랜치를 main과 같게 맞춰 GitHub Pages를 갱신하고, 저장소 비밀값 `CLOUDFLARE_API_TOKEN`과 `CLOUDFLARE_ACCOUNT_ID`가 있으면 `wrangler deploy`로 Worker도 올린다. 지금은 비밀값이 없어 Worker 배포를 건너뛴다. 서버 코드를 바꿨다면 `cd worker && npx wrangler deploy`로 직접 올린다.
D1 마이그레이션(`wrangler d1 migrations apply --remote`)과 Worker 비밀값 교체는 자동으로 하지 않는다.

## 알아 둘 것
- 완성된 퀴즈는 저장하지 않는다. `/api/quizzes` 목록·조회·삭제 주소도 2026-12-30에 없앴다. `quizzes` 테이블(마이그레이션 0002)에는 예전에 저장한 행이 남아 있고(2026-12-30 기준 13개), 이제 읽거나 쓰는 코드가 없다. 지우려면 `npx wrangler d1 execute solar-quiz-db --remote --command "DELETE FROM quizzes"`를 돌린다. 되돌릴 수 없다.
- `samples` 테이블에는 통과한 요약의 원문 텍스트가 들어간다(최근 12개). 민감한 PDF라면 지우거나 저장을 끈다.
- 자가개선 비용은 실패가 쌓였을 때만 들고 운영자 키로 나간다. 사용자가 올린 PDF 글이 이때 운영자 키로 Upstage에 전송된다.
- 이 Worker의 `pipeline.mjs`는 `quiz-pipeline.mjs`를 복사해 고친 것이다. 원본을 고치면 두 파일이 어긋나니 주의한다.
- PDF 그림 근거(`renderPages`)는 macOS 전용이라 빠진다. 퀴즈 JSON의 `views`는 빈 배열이 된다.
