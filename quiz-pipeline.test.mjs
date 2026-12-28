// 실행: node --test quiz-pipeline.test.mjs  (가짜 AI를 쓰므로 API 비용이 들지 않는다)
import test from "node:test";
import assert from "node:assert/strict";
import { answerQuestion, createQuiz, createUpstage, snapToSource, toPlainText, schemaProblem, MAX_ATTEMPTS, PUBLISHED_SCHEMA } from "./quiz-pipeline.mjs";

const IDS = ["K1", "K2", "K3", "K4", "K5"];
const LINES = ["P1", "P2", "P3", "C1", "C2", "C3", ...IDS];
const SOURCE = IDS.map((id) => `${id} 개념은 **시험용 문장**으로 자세히 설명됩니다.`).join("\n");

const summary = () => ({
  title: "시험 자료",
  purpose: ["가", "나", "다"],
  content: ["라", "마", "바"],
  concepts: IDS.map((id) => ({ term: `개념 ${id}`, description: "설명", evidence: `${id} 개념은 시험용 문장으로` }))
});

// 정답 선택지는 늘 "맞음"으로 시작한다. override로 특정 호출의 답만 바꾼다.
function fakeAi(override = {}, text = SOURCE, elements) {
  const calls = [];
  const answers = {
    summary,
    summary_check: () => ({ lines: LINES.map((id) => ({ id, reason: "맞다", supported: true })), coverage: { reason: "충분", ok: true } }),
    quiz: ({ schema }) => IDS.slice(0, schema.properties.questions.minItems).map((conceptId) => draft(conceptId)),
    quiz_solve: ({ user }) => ({ answers: paperOf(user).map((q) => solve(q)) }),
    quiz_review: () => ({ reviews: IDS.map((conceptId) => ({ conceptId, reason: "좋다", ok: true })) })
  };
  return {
    calls,
    count: (name) => calls.filter((c) => c.name === name).length,
    parse: async () => ({ text, pages: 3, elements }),
    ask: async (request) => {
      calls.push(request);
      const nth = calls.filter((c) => c.name === request.name).length;
      const value = override[request.name]?.(request, nth) ?? answers[request.name](request);
      return request.name === "quiz" && Array.isArray(value) ? { questions: value } : value;
    }
  };
}
const draft = (conceptId, note = "") => ({
  conceptId, prompt: `${conceptId} 문제${note}`, answer: `맞음 ${conceptId}`, wrongOptions: ["틀림 1", "틀림 2", "틀림 3"], explanation: "해설"
});
const paperOf = (user) => JSON.parse(user.match(/<quiz>\n([\s\S]*)\n<\/quiz>/)[1]);
const solve = (q) => ({
  conceptId: q.conceptId, evidenceIds: [q.conceptId], reason: `요약 C1, ${q.conceptId}에서 알 수 있어요`,
  choice: q.options.findIndex((o) => o.text.startsWith("맞음")), onlyOneAnswer: true
});

test("모두 통과하면 약속한 틀의 퀴즈를 발행한다", async () => {
  const quiz = await createQuiz({ pdf: null, ai: fakeAi() });
  assert.equal(schemaProblem(PUBLISHED_SCHEMA, quiz), null);
  assert.deepEqual(quiz.attempts, { summary: 1, quiz: 1 });
  for (const q of quiz.questions) {
    assert.equal(q.options[q.answer], `맞음 ${q.conceptId}`);
    assert.equal(q.solverReason, "요약에서 알 수 있어요");
  }
});

test("푸는 AI에게 정답과 해설을 보여 주지 않는다", async () => {
  const ai = fakeAi();
  await createQuiz({ pdf: null, ai });
  for (const q of paperOf(ai.calls.find((c) => c.name === "quiz_solve").user)) {
    assert.deepEqual(Object.keys(q).sort(), ["conceptId", "options", "prompt"]);
  }
});

test("원문에 없는 근거를 쓰면 이유를 붙여 요약을 다시 만든다", async () => {
  const ai = fakeAi({
    summary: (_, nth) => {
      const s = summary();
      if (nth === 1) s.concepts[1].evidence = "원문에 전혀 없는 지어낸 문장";
      return s;
    }
  });
  const quiz = await createQuiz({ pdf: null, ai });
  assert.equal(quiz.attempts.summary, 2);
  assert.match(ai.calls.filter((c) => c.name === "summary")[1].user, /"개념 K2": 근거 구절\(evidence\)이 원문에/);
});

test("근거 구절은 요약 검사관에게만 보여 준다", async () => {
  const ai = fakeAi();
  await createQuiz({ pdf: null, ai });
  const sent = (name) => JSON.parse(ai.calls.find((c) => c.name === name).user.match(/<summary>\n([\s\S]*?)\n<\/summary>/)[1]);
  assert.deepEqual(sent("summary_check").filter((l) => l.evidence).map((l) => l.id), IDS);
  for (const name of ["quiz", "quiz_solve", "quiz_review"]) assert.ok(sent(name).every((l) => !("evidence" in l)));
});

test("답이 갈린 문제만 다시 만들고, 5문제를 다시 함께 검사한다", async () => {
  const ai = fakeAi({
    quiz: (_, nth) => nth === 2 ? [draft("K3", " 고침")] : undefined,
    quiz_solve: ({ user }, nth) => ({
      answers: paperOf(user).map((q) => {
        const a = solve(q);
        return nth === 1 && q.conceptId === "K3" ? { ...a, choice: (a.choice + 1) % 4 } : a;
      })
    })
  });
  const quiz = await createQuiz({ pdf: null, ai });
  assert.equal(quiz.attempts.quiz, 2);
  assert.deepEqual(quiz.questions.map((q) => q.prompt), ["K1 문제", "K2 문제", "K3 문제 고침", "K4 문제", "K5 문제"]);
  const retry = ai.calls.filter((c) => c.name === "quiz")[1];
  assert.equal(retry.schema.properties.questions.maxItems, 1);
  assert.match(retry.user, /K3: 정답은 "맞음 K3"인데 풀이자는/);
  assert.equal(paperOf(ai.calls.filter((c) => c.name === "quiz_solve")[1].user).length, 5);
});

const brokenSolver = {
  "못 푸는 문제": { choice: -1 },
  "근거를 못 대는 문제": { evidenceIds: [] },
  "정답이 둘인 문제": { onlyOneAnswer: false }
};
for (const [name, patch] of Object.entries(brokenSolver)) {
  test(`${name}는 끝까지 발행하지 않는다`, async () => {
    const ai = fakeAi({ quiz_solve: ({ user }) => ({ answers: paperOf(user).map((q) => ({ ...solve(q), ...patch })) }) });
    await assert.rejects(createQuiz({ pdf: null, ai }), { code: "QUIZ_REJECTED" });
    assert.equal(ai.count("quiz"), MAX_ATTEMPTS);
  });
}

test("검사관이 한 줄이라도 틀렸다고 하면 문제를 만들지 않는다", async () => {
  const ai = fakeAi({
    summary_check: () => ({ lines: LINES.map((id) => ({ id, reason: "숫자가 다르다", supported: id !== "C2" })), coverage: { reason: "", ok: true } })
  });
  await assert.rejects(createQuiz({ pdf: null, ai }), { code: "SUMMARY_REJECTED" });
  assert.equal(ai.count("summary"), MAX_ATTEMPTS);
  assert.equal(ai.count("quiz"), 0);
});

test("글자 없는 PDF는 AI에게 묻지 않고 멈춘다", async () => {
  const ai = fakeAi({}, "![image](/image/placeholder)\n".repeat(20));
  await assert.rejects(createQuiz({ pdf: null, ai }), { code: "NO_TEXT" });
  assert.equal(ai.calls.length, 0);
});

const corners = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
const located = [
  { text: "K1 개념은 **시험용", page: 4, corners: corners(0, 0, 0.5, 0.25) },
  { text: "문장**으로 설명", page: 4, corners: corners(0, 0.25, 0.5, 0.25) },
  { text: "K2 개념은 시험용 문장으로", page: 7, corners: corners(0.5, 0.5, 0.5, 0.5) }
];

test("근거가 있는 쪽을 그려 붙이고, 문장 자리를 못 찾으면 그 덩어리를 칠한다", async () => {
  const exact = [{ x: 0.1, y: 0.1, w: 0.2, h: 0.05 }];
  const renderPages = async (_, jobs) => jobs.map(({ page }) => ({ image: `쪽${page}`, boxes: page === 7 ? exact : [] }));
  const { summary: { concepts } } = await createQuiz({ pdf: null, ai: fakeAi({}, SOURCE, located), renderPages });
  assert.equal(concepts[0].page, 4);
  assert.deepEqual(concepts[0].views, [{ image: "쪽4", boxes: [{ x: 0, y: 0, w: 0.5, h: 0.25 }, { x: 0, y: 0.25, w: 0.5, h: 0.25 }] }]);
  assert.deepEqual(concepts[1].views, [{ image: "쪽7", boxes: exact }]);
  assert.deepEqual([concepts[2].page, concepts[2].views], [0, []]);
});

test("쪽을 그리지 못해도 퀴즈는 발행한다", async () => {
  const renderPages = async () => { throw new Error("맥이 아님"); };
  const { summary: { concepts } } = await createQuiz({ pdf: null, ai: fakeAi({}, SOURCE, located), renderPages });
  assert.deepEqual([concepts[0].page, concepts[0].views], [4, []]);
});

test("두 개념이 같은 근거를 쓰면 요약을 다시 만든다", async () => {
  const ai = fakeAi({
    summary: (_, nth) => {
      const s = summary();
      if (nth === 1) s.concepts[4].evidence = s.concepts[0].evidence;
      return s;
    }
  });
  assert.equal((await createQuiz({ pdf: null, ai })).attempts.summary, 2);
  assert.match(ai.calls.filter((c) => c.name === "summary")[1].user, /"개념 K5": 다른 개념과 같은 근거/);
});

test("읽은 글을 요약보다 먼저, 쪽을 나눈 txt로 알려 준다", async () => {
  const events = [];
  await createQuiz({ pdf: null, ai: fakeAi(), report: (e) => events.push(e) });
  assert.equal(events.find((e) => e.text)?.step, "parse");
  assert.ok(events.findIndex((e) => e.text) < events.findIndex((e) => e.step === "summary"));
  const text = toPlainText("", [
    { page: 1, text: "# 제목" }, { page: 1, text: "![image](/x)" }, { page: 2, text: "| 가 | 나 |\n| --- | --- |\n| 1 | 2<br>3 |" }
  ]);
  assert.equal(text, "[1쪽]\n제목\n\n[2쪽]\n| 가 | 나 |\n| 1 | 2\n3 |");
});

test("긴 문제는 돌려보내되, 마지막 기회에는 길이만으로 떨어뜨리지 않는다", async () => {
  const long = " 아주 긴 문제".repeat(10);
  const fixed = fakeAi({ quiz: (_, nth) => nth === 1 ? IDS.map((id) => draft(id, id === "K2" ? long : "")) : [draft("K2", " 짧게")] });
  const quiz = await createQuiz({ pdf: null, ai: fixed });
  assert.equal(quiz.attempts.quiz, 2);
  assert.equal(quiz.questions[1].prompt, "K2 문제 짧게");
  const stubborn = fakeAi({ quiz: ({ schema }) => IDS.slice(0, schema.properties.questions.minItems).map((id) => draft(id, long)) });
  assert.equal((await createQuiz({ pdf: null, ai: stubborn })).attempts.quiz, MAX_ATTEMPTS);
});

test("질문의 답은 요약에서 근거를 댄 것만 근거 있는 답으로 본다", async () => {
  const input = { question: "왜요?", lines: LINES.map((id) => ({ id, text: "글" })), quiz: [] };
  const reply = (r) => answerQuestion({ ask: async () => ({ answer: "K1에서 알 수 있어요", ...r }) }, input);
  assert.deepEqual(await reply({ inSummary: true, evidenceIds: ["K1"] }), { answer: "요약에서 알 수 있어요", grounded: true, evidenceIds: ["K1"] });
  assert.equal((await reply({ inSummary: true, evidenceIds: [] })).grounded, false);
  assert.deepEqual((await reply({ inSummary: false, evidenceIds: ["K1"] })).evidenceIds, []);
});

test("호출 기록에는 보낸 프롬프트와 받은 답이 있고 API 키는 없다", async (t) => {
  const bodies = ["{깨진 답", '{"ok":true}'];
  t.mock.method(console, "error", () => {});
  t.mock.method(globalThis, "fetch", async () => Response.json({ choices: [{ message: { content: bodies.shift() } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
  const calls = [];
  const ai = createUpstage("비밀열쇠", new AbortController().signal, (c) => calls.push(c));
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
  assert.deepEqual(await ai.ask({ name: "x", schema, system: "역할", user: "자료" }), { ok: true });
  assert.deepEqual(calls.map((c) => [c.id, c.state]), [[1, "running"], [1, "failed"], [2, "running"], [2, "done"]]);
  const { messages, response_format: format } = calls[2].request.body;
  assert.deepEqual(messages, [{ role: "system", content: "역할" }, { role: "user", content: "자료" }]);
  assert.deepEqual(format, { type: "json_schema", json_schema: { name: "x", strict: true, schema } });
  assert.deepEqual(JSON.parse(fetch.mock.calls[1].arguments[1].body), calls[2].request.body); // 기록과 실제로 보낸 것이 같다
  assert.deepEqual(calls[3].tokens, { input: 7, output: 3 });
  assert.ok(!JSON.stringify(calls).includes("비밀열쇠"));
});

test("근거를 살짝 틀리게 옮기면 원문 문장으로 바로잡고, 지어낸 말은 그대로 둔다", () => {
  const source = "앞 문장입니다. 계획표를 **먼저** 고치고 같은 내용을\n에이전트 파일에도 반영합니다. 뒤 문장입니다.";
  assert.equal(
    snapToSource("계획표를 먼저 고치고 같은 내용을 에이전트 파일에도 반영해요", source),
    "계획표를 먼저 고치고 같은 내용을 에이전트 파일에도 반영"
  );
  assert.equal(snapToSource("계획표를 먼저 고치고", source), "계획표를 먼저 고치고");
  for (const fake of ["원문에 전혀 없는 지어낸 문장이에요", "계획표를 먼저 만들지 않으면 모든 일이 틀어져요"]) {
    assert.equal(snapToSource(fake, source), fake);
  }
});

test("틀 검사는 개수, 빠진 항목, 정해진 값을 잡아낸다", async () => {
  const quiz = await createQuiz({ pdf: null, ai: fakeAi() });
  const broken = (change) => { const q = structuredClone(quiz); change(q); return schemaProblem(PUBLISHED_SCHEMA, q); };
  assert.match(broken((q) => q.questions.pop()), /5~5개/);
  assert.match(broken((q) => { delete q.title; }), /title: 빠짐/);
  assert.match(broken((q) => { q.questions[0].answer = 4; }), /정해진 값이 아님/);
  assert.match(broken((q) => { q.extra = 1; }), /없어야 할 항목/);
});
