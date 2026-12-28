# solar-agents-plan.md

이 문서는 퀴즈 파이프라인 계획(solar-agents-plan-planner.md)과 리뷰(solar-agents-plan-reviewer.md)를 하나로 합친 것이다. 위에서부터 퀴즈 JSON 형식(PUBLISHED_SCHEMA 기준 필드·개수), 7개 에이전트 입출력·실패 전달표, 솔라 모델 예방 지점 3곳과 한 줄 규칙 순서로 이어진다.

## 1. 퀴즈 JSON 형식 (PUBLISHED_SCHEMA 기준)

발행 직전 `createQuiz`가 조립해 `schemaProblem(PUBLISHED_SCHEMA, quiz)`로 검증하는 최종 퀴즈 객체의 필드 구조와 개수다.

| 필드 | 타입 | 개수 / 제약 | 설명 |
|---|---|---|---|
| version | 정수 (1만 허용) | 1개 | 스키마 버전 |
| title | 문자열 | 1개 | 요약에서 뽑은 자료 제목 (20자 안팎) |
| pages | 정수 | 1개 | PDF 쪽 수 |
| source | 문자열 | 1개 | PDF에서 읽은 글(txt), 쪽별 머리말 포함 |
| summary | 객체 | 1개 | 아래 3개 하위 필드 포함 |
| └ purpose | 문자열 배열 | 정확히 3개 | 이 자료로 배우고 할 수 있게 되는 것 3문장 |
| └ content | 문자열 배열 | 정확히 3개 | 자료의 핵심 내용 3문장 (앞·중간·뒤) |
| └ concepts | 객체 배열 | 정확히 5개 | 핵심 개념 5개. 각 개념 필드: |
| 　 ├ id | 문자열 (K1~K5 중 하나) | 5개 | 개념 식별자 |
| 　 ├ term | 문자열 | 5개 | 개념 이름 |
| 　 ├ description | 문자열 | 5개 | 개념 설명 1~2문장 |
| 　 ├ evidence | 문자열 | 5개 | 근거 구절 (원문에서 그대로 옮긴 10~120자) |
| 　 ├ page | 정수 | 5개 | 근거가 있는 쪽 번호 (없으면 0) |
| 　 └ views | 객체 배열 | 0~1개 (개념당) | 해당 쪽 JPEG(base64) + 형광펜 상자. 각 view 필드: |
| 　 　 ├ image | 문자열 | 0~1개 | 쪽 그림 base64 |
| 　 　 └ boxes | 객체 배열 | 1~MAX_BOXES(40)개 | 형광펜 자리. 각 상자 필드: x, y, w, h (모두 수) |
| questions | 객체 배열 | 정확히 5개 | 문제 5개. 각 문제 필드: |
| ├ conceptId | 문자열 (K1~K5 중 하나) | 5개 | 이 문제가 묻는 개념 |
| ├ prompt | 문자열 | 5개 | 문제 글 (45자 안쪽 권장) |
| ├ options | 문자열 배열 | 정확히 4개 | 선택지 4개 (정답 1 + 오답 3, 길이·말투 통일) |
| ├ answer | 정수 (0~3 중 하나) | 5개 | 정답 선택지 번호 |
| ├ explanation | 문자열 | 5개 | 해설 (12살이 이해할 쉬운 설명, 2~3문장) |
| ├ evidenceIds | 문자열 배열 (LINE_IDS 중 하나) | 1~3개 | 풀이자가 근거로 든 요약 줄 id |
| └ solverReason | 문자열 | 5개 | 풀이자의 풀이 이유 (줄 번호 숨김 처리됨) |
| attempts | 객체 | 1개 | 재시도 횟수 기록 |
| ├ summary | 정수 | 1개 | 요약 재시도 횟수 |
| └ quiz | 정수 | 1개 | 퀴즈 재시도 횟수 |

**요약 줄(line) id 체계** — 요약 검사·풀이·검토에서 쓰는 줄 id는 아래 12개이며, LINE_IDS = ["P1","P2","P3","C1","C2","C3","K1","K2","K3","K4","K5"]다.

- P1~P3: purpose 3문장
- C1~C3: content 3문장
- K1~K5: concepts 5개 (각 개념의 term + description)

---

## 2. 7개 에이전트 입출력·실패 전달표

각 셀은 `[받는 것(JSON 키 이름)]`, `[내는 것(JSON 키 이름)]`, `[실패 시 되돌리는 대상]`을 한 칸으로 묶었다. 코드상 실제 함수·역할에 맞춰 구분했으며, 코드에 명시되지 않은 것은 '아직'으로 두었다.

### 에이전트 1 — 웹 에이전트 (server.mjs 핸들러)

| 항목 | 내용 |
|---|---|
| 받는 것 | handleQuiz: HTTP POST `/api/quiz` — 본문 `application/pdf` (PDF 바이트). handleQuestion: HTTP POST `/api/ask` — 본문 JSON `{ question, lines, quiz }` (QUESTION_SCHEMA 검증 후) |
| 내는 것 | handleQuiz: ndjson 스트림 이벤트 — `{ type: "call", call }` (AI 호출 진행), `{ type: "step", ...event }` (단계별 보고서), `{ type: "published", quiz }` (최종 PUBLISHED_SCHEMA 퀴즈), `{ type: "error", code, message }` (오류). handleQuestion: HTTP 200 JSON `{ ...answerQuestion 결과, calls }` 또는 400/502 오류 JSON |
| 실패 시 되돌리는 대상 | PDF 업로드 중 연결이 끊기면 `AbortController`로 AI 호출 중단 후 연결 종료 (res.destroy). QuizError가 아니면 콘솔에 스택 트레이스 출력 후 오류 이벤트 전송. handleQuiz.handleQuestion 둘 다 `stop.signal.aborted`이면 추가 응답 없이 종료 |

### 에이전트 2 — 퀴즈 메인 에이전트 (createQuiz orchestrator)

| 항목 | 내용 |
|---|---|
| 받는 것 | `createQuiz({ pdf, ai, renderPages, report })` 인수 — pdf (Buffer), ai (createUpstage 반환 객체), renderPages (쪽 이미지 렌더러 함수), report (단계 보고 콜백) |
| 내는 것 | 최종 `quiz` 객체 (PUBLISHED_SCHEMA 만족). 중간 보고는 report 콜백으로 `{ step, state, ... }` 전달: parse(start/done), summary(start/done), summaryCheck(start/done/failed+problems), quiz(start/done/failed+problems), quizCheck(start/done/failed+problems+count) |
| 실패 시 되돌리는 대상 | parse 실패: NO_TEXT(글자 50자 미만) 또는 TOO_LONG(300,000자 초과) → QuizError 던짐, PDF 텍스트 자체를 버림. summary 3회 실패: SUMMARY_REJECTED → 지금까지 만든 요약 버림. quiz 3회 실패: QUIZ_REJECTED → 지금까지 만든 문제 버림. PUBLISHED_SCHEMA 검증 실패: FORMAT → 조립된 quiz를 내보내지 않고 버림. 모든 실패는 최종적으로 QuizError를 호출자(웹 에이전트)에 전달 |

### 에이전트 3 — 문서 읽기 에이전트 (ai.parse)

| 항목 | 내용 |
|---|---|
| 받는 것 | `ai.parse(pdf)` — pdf (Blob/Buffer). createUpstage 내부에서 PARSE_URL(`https://api.upstage.ai/v1/document-digitization`)으로 FormData 전송: document(pdf), model("document-parse"), output_formats("['markdown']"), coordinates("true") |
| 내는 것 | `{ text, pages, elements }`. text는 markdown 글 전체(문자열), pages는 쪽 수(정수), elements는 [{ text, page, corners }] 중 앞 2개만 남기고 나머지는 줄임 표시. 업스트림이 돌려준 content.markdown, usage.pages, elements를 재구성 |
| 실패 시 되돌리는 대상 | TimeoutError → TIMEOUT QuizError. 네트워크 실패 2회 → NETWORK QuizError. 401/403 → KEY QuizError. 413 → TOO_LARGE QuizError. 429/5xx는 20초 대기 후 재시도(임시 오류), 그 외 PARSE_URL 실패 → UNREADABLE QuizError. 모두 parse 결과를 얻지 못하고 상위(createQuiz)에 전달 |

### 에이전트 4 — 요약·사실 추출 에이전트 (makeSummary + ai.ask summary)

| 항목 | 내용 |
|---|---|
| 받는 것 | `makeSummary(ai, source, report)`. source는 PDF 원문 텍스트(문자열). ai.ask 호출 시 SUMMARY_SYSTEM + `<source/>` + 재시도 시 `<previous/>`, `<problems/>` 태그, SUMMARY_SCHEMA, temperature 0.3 |
| 내는 것 | `{ summary, attempts }`. summary는 SUMMARY_SCHEMA 준수 객체: `{ title, purpose: [3], content: [3], concepts: [5({ term, description, evidence })] }`. 개념별 evidence는 snapToSource로 원문과 대조 후 보정됨. attempts는 성공한 시도 횟수 |
| 실패 시 되돌리는 대상 | 1회차 요약이 checkSummary에서 떨어지면 previous에 저장 후 2회차 retryNote로 전달. MAX_ATTEMPTS(3)회 모두 실패하면 SUMMARY_REJECTED QuizError. 각 시도에서 만든 summary 객체는 다음 시도가 실패하면 버려지고, 통과한 요약만 makeQuiz로 전달됨. checkSummary 내부: 근거 구절이 원문에 없으면 문제 목록에 추가(코드 수준 검사), 검사관(ai.ask summary_check)이 LINE_IDS 12개 중 누락된 줄이 있거나 coverage.ok가 false면 문제 목록에 추가 |

### 에이전트 5 — 퀴즈 생성 에이전트 (makeQuiz + ai.ask quiz)

| 항목 | 내용 |
|---|---|
| 받는 것 | `makeQuiz(ai, summary, report)`. summary는 통과한 요약 객체. ai.ask 호출 시 QUIZ_SYSTEM + `<summary/>`(줄 배열) + `이 개념으로 문제를 만든다: K1, K2, ...` + (재시도 시) `<already_used_questions/>` + `<previous/>`, `<problems/>` 태그, questionsSchema(실패 개념 수), temperature 0.3 |
| 내는 것 | `{ results, attempts }`. results는 개념별 `{ question: { conceptId, prompt, options, answer, explanation }, solution: { evidenceIds, reason, choice, onlyOneAnswer }, problems: [] }` 배열 (5개 개념분). question은 toQuestion으로 선택지 순서 섞인 최종 형태 |
| 실패 시 되돌리는 대상 | 떨어진 문제(problems가 null이거나 길이 > 0)만 다음 시도에서 다시 만들고 통과한 문제는 kept에 담아 다음 ai.ask의 already_used_questions로 전달. MAX_ATTEMPTS(3)회 모두 실패 시 QUIZ_REJECTED QuizError. 떨어진 문제의 question/solution은 버려지고 새로 생성된 draft로 대체됨. makeQuiz 내부에서 생성된 questions가 some(q => !q.prompt)이면 개념별 문제 누락으로 실패 처리 |

### 에이전트 6 — 근거 검증 에이전트 (checkSummary + checkQuiz의 solve/review)

| 항목 | 내용 |
|---|---|
| 받는 것 | **요약 검사(checkSummary)**: ai, source(원문), summary. 코드 수준 검사(근거 구절 글자 대조, concept term 중복)를 먼저 한 뒤, ai.ask 호출 시 SUMMARY_CHECK_SYSTEM + `<source/>` + `<summary/>`(줄+evidence) + SUMMARY_CHECK_SCHEMA. **퀴즈 검사(checkQuiz)**: ai, summary, questions, checkLength(마지막 시도면 false). ai.ask 2개를 Promise.all로 동시 호출 — solve: SOLVE_SYSTEM + `<summary/>` + `<quiz/>`(문제지, 정답·해설 없음), SOLVE_SCHEMA. review: REVIEW_SYSTEM + `<summary/>` + `<quiz/>`(문제+정답+해설), REVIEW_SCHEMA |
| 내는 것 | **checkSummary**: 문제 문자열 배열(빈 배열이면 통과). **checkQuiz**: 질문별 `{ question, solution, problems }` 배열. solution은 `{ conceptId, evidenceIds, reason, choice, onlyOneAnswer }`, problems는 질문별 결함 문자열 배열 |
| 실패 시 되돌리는 대상 | **요약 검사 실패**: 문제 목록을 makeSummary의 이전 요약(previous)과 함께 다음 시도로 전달. 검사 자체가 AI 호출 실패를 일으키면 checkSummary 내부에서 던지는 오류는 없고, ai.ask 실패는 makeSummary의 try/catch 구조가 아니라 ai.ask 자체의 재호출(2회) 로직으로 처리됨(코드상 checkSummary는 ai.ask 실패를 직접 되돌리지 않음 — 아직). **퀴즈 검사 실패**: solve에서 choice === -1 또는 evidenceIds 길이 0 → "요약만으로 풀 수 없다" 문제. solve choice ≠ question.answer → 정답 불일치 문제. onlyOneAnswer false → 복수 정답 의심 문제. review.ok false → 편집자 지적 문제. solve 또는 review 자체가 AI 호출에서 누락되면 "풀이자/편집자가 이 문제를 확인하지 않았다" 문제. 이 문제 목록을 makeQuiz의 다음 시도로 전달. 마지막(MAX_ATTEMPTS) 시도에서는 checkLength를 false로 하여 프롬프트 길이 검사로만 떨어뜨리지 않음 |

### 에이전트 7 — 데이터셋 관리 에이전트 (createQuiz 최종 조립 + PUBLISHED_SCHEMA 검증 + attempts 추적 + showEvidence)

| 항목 | 내용 |
|---|---|
| 받는 것 | createQuiz 내부 조립 단계: summary({ title, purpose, content, concepts }), makeQuiz 결과 results([{ question, solution }]), ai.parse 결과 pages, plain(toPlainText로 정제한 source 텍스트), evidence(showEvidence 결과, 개념별 page/views). renderPages(pdf, [{ page, quote }])로 근거 쪽 이미지 렌더링 결과를 받음 |
| 내는 것 | 최종 `quiz` 객체 — version, title, pages, source, summary({ purpose, content, concepts: [{ id, term, description, evidence, page, views }] }), questions([{ conceptId, prompt, options, answer, explanation, evidenceIds, solverReason }]), attempts({ summary, quiz }). 이 quiz를 schemaProblem(PUBLISHED_SCHEMA, quiz)로 검증한 뒤 문제 없으면 반환 |
| 실패 시 되돌리는 대상 | showEvidence에서 renderPages가 실패해도 콘솔 오류만 남기고 멈추지 않음(그림 없이도 퀴즈는 풀 수 있으므로). 근거 구절 locate 결과 page가 0이면 views는 빈 배열 — 퀴즈에 그대로 포함. PUBLISHED_SCHEMA 검증 실패(quiz가 schema에 맞지 않음): FORMAT QuizError → 조립된 quiz를 공개하지 않고 버림(재시도 불가, 상위로 바로 전달). attempts.summary/quiz는 makeSummary/makeQuiz에서 반환된 attempts를 그대로 기록하며, 실패 시 되돌리는 별도 대상은 없음(이미 상위에서 처리됨). evidence[i]의 page/views는 concepts[i]에 spread되어 PUBLISHED_SCHEMA의 concept 필드에 병합됨 |

---

## 3. 솔라 모델 예방 지점 3곳과 한 줄 규칙

퀴즈 파이프라인(`quiz-pipeline.mjs`) 코드에서 솔라 모델이 자주 틀릴 만한 지점을 3곳 골라 한 줄 예방 규칙을 적는다. 규칙은 코드 수정 제안이 아니라 프롬프트/검증 단계에서 막을 수 있는 내용이다.

### 1. `snapToSource`의 증거 구절 부분 교정 (quiz-pipeline.mjs, 411~430행)

- **위치**: `snapToSource` 함수. 요약의 증거 구절(evidence)을 원문과 대조해 몇 글자를 틀리면 원문에서 가장 길게 일치하는 부분을 잘라 와 바꾼다.
- **틀리기 쉬운 이유**: 모델이 증거 구절을 조금 틀리게 생성하면 `snapToSource`가 원래 개념과 다른 내용의 원문을 증거로 바꿔 넣을 수 있고, 일치 길이가 기준(10자 또는 원본의 60%)을 넘으면 그대로 통과해 검사와 발행에 이른다.
- **예방 규칙**: 증거 구절은 원문의 연속된 한 부분을 있는 그대로 옮기고, 옮긴 뒤 그 구절이 있는 페이지 번호를 함께 적어 검증 단계에서 실제 위치를 대조하게 한다.

---

### 2. SUMMARY_CHECK_SYSTEM의 증거 구절-개념 일치 판단 (quiz-pipeline.mjs, 294~301행)

- **위치**: `SUMMARY_CHECK_SYSTEM` 지시문과 이를 받아 판단하는 요약 검사관. 검사관은 각 요약 줄이 원문과 맞는지, 그리고 증거 구절이 그 개념을 가리키는지 판단한다.
- **틀리기 쉬운 이유**: 같은 큰 주제 안에서 서로 다른 개념에 더 어울리는 구절인지, 개념의 일부만 담은 구절인지는 뜻의 미묘한 차이를 읽어야 해서 검사관이 일관되게 잡아내기 어렵고, "근거 구절은 그 개념을 가리키는 구절인지만 본다"는 지시를 좁게 해석할 수 있다.
- **예방 규칙**: 검사관 프롬프트에 "근거 구절이 이 개념을 직접 말하지 않고 같은 주제의 다른 개념에 더 어울리면 supported를 false로 하고, reason에 '근거 구절(evidence)이 개념과 맞지 않다'고 쓴다"는 불합격 예를 한 줄로 명시한다.

---

### 3. 마지막 시도에서 문제 프롬프트 길이 검사 생략 (quiz-pipeline.mjs, 303~311행 + 616행)

- **위치**: `QUIZ_SYSTEM` 지시문과 `checkQuiz` 호출부. QUIZ_SYSTEM은 프롬프트를 45자 안쪽 한 문장으로 쓰라고 하고, `checkQuiz`는 `checkLength` 플래그로 길이 초과를 문제로 보고한다.
- **틀리기 쉬운 이유**: 모델은 정답을 더 길게 쓰거나 배경 설명을 붙여 프롬프트가 길어지기 쉽고, `checkQuiz`는 마지막 기회(`attempt < MAX_ATTEMPTS`가 거짓일 때)에 `checkLength`를 false로 넘겨 길이만으로 떨어뜨리지 않아서 45자를 넘긴 프롬프트가 그대로 발행된다.
- **예방 규칙**: 문제 프롬프트가 45자를 넘으면 정답 여부를 떠나 마지막 시도에서도 "묻는 내용은 그대로 두고 길이만 줄이라"고 되돌려 보낸다.

---

## 비고 — 코드에 명시되지 않아 '아직'인 항목

- **에이전트 간 직접 메시지 큐/버퍼**: 코드에는 별도 큐가 없고, 모든 데이터 흐름은 createQuiz의 상위→하위 순차 호출과 ai.ask의 요청/응답 형태로만 존재함. 에이전트 간 비동기 메시지 전달 구조는 '아직'.
- **요약 검사(checkSummary)의 ai.ask 실패 처리**: checkSummary는 ai.ask의 re-call(2회) 외부에 별도 try/catch가 없으며, ai.ask가 최종 실패하면 QuizError(FORMAT)가 makeSummary까지 전파됨. checkSummary가 자체 실패 처리를 하는지 여부는 '아직'.
- **퀴즈 검사(checkQuiz) 내 solve/review 중 하나만 실패한 경우**: Promise.all로 병행 호출하므로 하나가 실패하면 전체가 실패하고 checkQuiz 자체에서 잡지 않음. makeQuiz → createQuiz로 QuizError가 전파됨. 개별 solve/review 실패 시 부분 결과 처리 로직은 '아직'.
- **데이터셋 관리 에이전트의 별도 저장소/캐시**: attempts는 객체 필드에 기록될 뿐, 별도 파일·DB 저장은 없음. '아직'.
- **웹 에이전트의 인증·권한**: handleQuiz/handleQuestion은 API 키 존재 여부만 확인하고, 사용자별 인증이나 퀴즈 소유 구분은 없음. '아직'.
