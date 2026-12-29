# solar-quiz-worker

Cloudflare Worker로 올린 퀴즈 생성 서버. PDF를 받아 검사를 통과한 퀴즈 JSON을 돌려준다.
프롬프트, 검사 기준, 실패 기록은 D1(SQLite)에 둔다.

- 배포 주소: https://solar-quiz-worker.githuborigin.workers.dev
- D1: `solar-quiz-db` (binding `DB`)

## 키 보호
브라우저는 키를 입력받는 순간 `GET /api/pubkey`의 공개키로 한 번만 봉인하고(ECDH P-256 + HKDF + AES-GCM), 봉인본만 localStorage `upstage_key_box`에 둔다. 브라우저에는 푸는 열쇠가 없다. 요청마다 봉인본을 그대로 `x-encrypted-key: v2.<kid>.<일회용 공개키>.<iv>.<암호문>` 헤더로 보낸다. 평문 `x-api-key`는 받지 않는다.
봉인본 안에는 서버가 알려 준 발급 시각이 들어 있고, `keybox.mjs`의 `SEALED_KEY_MAX_AGE_MS`(30일)가 지나면 `KEY_EXPIRED`로 거절한다. 봉인본은 주소나 요청 시각에 묶이지 않아서, 훔친 사람은 만료 전까지 그대로 요청에 쓸 수 있다(키 자체는 못 본다).
개인키를 바꾸면 저장된 봉인본은 `KEY_ROTATED`가 되고, 화면은 봉인본을 지우고 키를 다시 입력받는다. 예전 방식(브라우저 AES 키, `upstage_crypto_key`)으로 저장된 키도 지우고 다시 입력받는다.
Worker는 처리하는 동안만 키를 메모리에 두고 D1과 로그에 남기지 않는다.
개인키는 Worker secret `KEYBOX_PRIVATE_JWK`에만 있다. 교체: `node test/new-keypair.mjs | npx wrangler secret put KEYBOX_PRIVATE_JWK`

## 라우트
| 방법 | 주소 | 설명 |
|---|---|---|
| GET | / | 화면 (루트의 index.html). 배포할 때 deck.html, status.html, board/, talk/, eval/score.html과 함께 public/으로 복사된다 |
| GET | /api/pubkey | 봉인용 공개키와 서버 시각 |
| POST | /api/quiz | PDF. NDJSON으로 진행 상황을 보내고 마지막 줄에 퀴즈 |
| POST | /api/ask | 채점 뒤 질문 답하기 |
| GET | /api/quizzes | 최근 퀴즈 50개. 키 없이 누구나 조회 `{ quizzes: [{ id, title, pages, questionCount, createdAt }] }` |
| GET | /api/quizzes/<id> | 퀴즈 하나 `{ id, quiz }`. 키 없이 조회. PDF 원문(`source`)은 빈 글 |
| DELETE | /api/quizzes/<id> | 만들 때 쓴 키로만 지우기 `{ deleted: true }` |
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

## 로컬 테스트
```
npm install
node -e 'const k=require("child_process").execSync("node test/new-keypair.mjs");require("fs").writeFileSync(".dev.vars","UPSTAGE_BASE=http://127.0.0.1:9999\nUPSTAGE_API_KEY=owner-key\nKEYBOX_PRIVATE_JWK=\x27"+k+"\x27\n")'
npx wrangler d1 migrations apply solar-quiz-db --local
node test/mock-upstage.mjs                # 다른 터미널
npx wrangler dev --port 8787              # 다른 터미널
MOCK_LOG=http://127.0.0.1:9999/__log node test/flow.mjs http://127.0.0.1:8787  # 빈 DB에서 돌린다
```
키 봉인만 확인할 때는 wrangler 없이 `node test/keybox.test.mjs` 를 돌린다.

## 자동 배포
`.github/workflows/deploy.yml`이 main push마다 단위 테스트와 `flow.mjs`를 먼저 돌린다. 통과하면 gh-pages 브랜치를 main과 같게 맞춰 GitHub Pages를 갱신하고, 저장소 비밀값 `CLOUDFLARE_API_TOKEN`과 `CLOUDFLARE_ACCOUNT_ID`가 있으면 `wrangler deploy`로 Worker도 올린다. 비밀값이 없으면 Worker 배포는 건너뛴다.
D1 마이그레이션(`wrangler d1 migrations apply --remote`)과 Worker 비밀값 교체는 자동으로 하지 않는다.

## 알아 둘 것
- `quizzes` 테이블에는 완성된 퀴즈(PDF에서 읽은 글 포함)가 키마다 최근 50개 남는다. 제목, 요약, 문제, 근거 문장은 누구나 볼 수 있다. 주인은 Upstage 키의 해시로 구분하므로 키를 바꾸면 예전 퀴즈를 지울 수 없다.
- `samples` 테이블에는 통과한 요약의 원문 텍스트가 들어간다(최근 12개). 민감한 PDF라면 지우거나 저장을 끈다.
- 자가개선 비용은 실패가 쌓였을 때만 들고 운영자 키로 나간다. 사용자가 올린 PDF 글이 이때 운영자 키로 Upstage에 전송된다.
- 이 Worker의 `pipeline.mjs`는 `quiz-pipeline.mjs`를 복사해 고친 것이다. 원본을 고치면 두 파일이 어긋나니 주의한다.
- PDF 그림 근거(`renderPages`)는 macOS 전용이라 빠진다. 퀴즈 JSON의 `views`는 빈 배열이 된다.
