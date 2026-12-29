// Cloudflare Worker: PDF → 검사를 통과한 퀴즈. 프롬프트·검사 기준·실패 기록은 D1(SQLite)에 둔다.
// 화면(루트의 index.html)도 같은 주소에서 내보낸다. 다른 주소의 화면은 ALLOWED에 있는 곳만 부를 수 있다.
// GET /api/pubkey, POST /api/quiz (NDJSON), POST /api/ask, GET /api/status
// GET /api/quizzes (목록), GET /api/quizzes/<id>: 키 없이 조회. DELETE /api/quizzes/<id>: 만든 사람만
// Cron(10분마다): 자가개선 한 걸음. 사용자 키가 아니라 운영자 키(secret UPSTAGE_API_KEY)만 쓴다.
// 사용자의 키는 브라우저가 저장해 둔 봉인본(x-encrypted-key)으로만 받고, 서버에는 저장하지 않는다 (keybox.mjs).
import { answerQuestion, createUpstage, QUESTION_SCHEMA, QuizError, schemaProblem, setChatBase, setUpstageBase, createQuiz } from "./pipeline.mjs";
import { deleteQuiz, getQuiz, listQuizzes, saveQuiz } from "./quizzes.mjs";
import { KeyBoxError, openChatKey, openKey, publicKeyInfo } from "./keybox.mjs";
import { activePrompts, improveStep, loadRules, recordRun, saveSample, statusReport, withRules } from "./evolve.mjs";

const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_QUESTION_BYTES = 200 * 1024;
// 내 컴퓨터에서 연 화면(localhost, 파일로 열면 "null")과 이 저장소의 GitHub Pages.
const ALLOWED = /^(null|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?|https:\/\/gitjoyoung\.github\.io)$/;

function withCors(request, response) {
  const origin = request.headers.get("origin");
  const headers = new Headers(response.headers);
  headers.append("Vary", "Origin");
  if (origin && ALLOWED.test(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Headers", "content-type, x-encrypted-key, x-chat-provider, x-chat-model, x-chat-key");
    headers.set("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    headers.set("Access-Control-Max-Age", "86400");
  }
  return new Response(response.body, { status: response.status, headers });
}

const json = (status, data) => new Response(JSON.stringify(data), {
  status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
});
const fail = (status, code, message) => json(status, { type: "error", code, message });

async function handleQuiz(request, env, ctx) {
  const apiKey = await openKey(request, env);
  const chat = await openChatKey(request, env);
  if (request.headers.get("content-type") !== "application/pdf") return fail(415, "NOT_PDF", "PDF 파일만 올릴 수 있어요.");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_PDF_BYTES) {
    return fail(413, "TOO_LARGE", "50MB보다 작은 PDF를 올려 주세요.");
  }
  const pdf = new Uint8Array(await request.arrayBuffer());
  if (pdf.byteLength > MAX_PDF_BYTES) return fail(413, "TOO_LARGE", "50MB보다 작은 PDF를 올려 주세요.");
  if (!new TextDecoder().decode(pdf.subarray(0, 1024)).includes("%PDF-")) {
    return fail(415, "NOT_PDF", "PDF 파일이 아니에요. 이름만 .pdf인지 확인해 주세요.");
  }

  // 지시문 = 활성 본문 + D1의 검사 기준. 실행마다 어떤 버전을 썼는지 기록한다.
  const active = await activePrompts(env.DB);
  const prompts = {
    summary: { id: active.summary.id, body: withRules(active.summary.body, await loadRules(env.DB, "summary")) },
    quiz: { id: active.quiz.id, body: withRules(active.quiz.body, await loadRules(env.DB, "quiz")) }
  };

  const run = { id: crypto.randomUUID(), prompts: { summary: prompts.summary.id, quiz: prompts.quiz.id }, status: "running" };
  const failures = [];
  const sample = { source: null, summary: null };
  let attempt = null;
  const stop = new AbortController();
  request.signal.addEventListener("abort", () => stop.abort());

  const { readable, writable } = new TransformStream();
  const writer = writable.getWriter();
  const encoder = new TextEncoder();
  const send = (event) => {
    if (stop.signal.aborted) return;
    writer.write(encoder.encode(`${JSON.stringify(event)}\n`)).catch(() => stop.abort());
  };

  // 진행 상황을 보면서 실패와 샘플 재료를 모은다. 요약은 클라이언트에 보내지 않는다.
  const observe = (event) => {
    if (event.attempt) attempt = event.attempt;
    if (event.step === "parse" && event.state === "done") sample.source = event.text;
    if (event.step === "summaryCheck" && event.state === "done") sample.summary = event.summary;
    if (event.state === "failed" && Array.isArray(event.problems)) {
      const stage = event.step === "summaryCheck" ? "summary" : "quiz";
      for (const problem of event.problems) {
        failures.push({ stage, attempt, problem, promptId: prompts[stage].id });
      }
    }
    const { summary: _omit, ...visible } = event;
    send({ type: "step", ...visible });
  };

  const work = (async () => {
    let last = null;
    try {
      const ai = createUpstage(apiKey, stop.signal, (call) => send({ type: "call", call }), env.REASONING_EFFORT, chat);
      const quiz = await createQuiz({ pdf, ai, report: observe, prompts: { summary: prompts.summary.body, quiz: prompts.quiz.body } });
      Object.assign(run, { status: "published", title: quiz.title, pages: quiz.pages, summaryAttempts: quiz.attempts.summary, quizAttempts: quiz.attempts.quiz });
      last = { type: "published", quiz };
    } catch (error) {
      const known = error instanceof QuizError;
      run.status = stop.signal.aborted ? "aborted" : "failed";
      run.errorCode = stop.signal.aborted ? null : known ? error.code : "UNKNOWN";
      if (!known && !stop.signal.aborted) console.error(error);
      last = known
        ? { type: "error", code: error.code, message: error.message }
        : { type: "error", code: "UNKNOWN", message: "문제를 만들다가 멈췄어요. 다시 시도해 주세요." };
    }
    // 연결이 끊겨도 기록이 남도록 마지막 줄보다 먼저 적는다.
    // 자가개선은 Solar 지시문을 고치는 일이라, 다른 AI로 만든 실행은 기록하지 않는다.
    if (!chat) try {
      await recordRun(env.DB, run, failures);
      if (sample.source && sample.summary) await saveSample(env.DB, sample.source, sample.summary);
    } catch (error) {
      console.error("[record]", error);
    }
    if (last.type === "published") {
      try {
        await saveQuiz(env.DB, apiKey, run.id, last.quiz);
        last.id = run.id;
      } catch (error) {
        console.error("[saveQuiz]", error); // 저장에 실패해도 만든 퀴즈는 보여 준다.
      }
    }
    send(last);
    await writer.close().catch(() => {});
  })();
  ctx.waitUntil(work);

  return new Response(readable, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" }
  });
}

// 채점 화면의 질문에 답한다. 어떤 호출을 했는지도 함께 돌려준다.
async function handleQuestion(request, env) {
  const apiKey = await openKey(request, env);
  const chat = await openChatKey(request, env);
  const text = await request.text();
  if (text.length > MAX_QUESTION_BYTES) return fail(400, "BAD_QUESTION", "질문을 읽지 못했어요. 1,000자 안쪽으로 다시 적어 주세요.");
  let input = null;
  try {
    input = JSON.parse(text);
  } catch { /* 아래에서 함께 거른다. */ }
  const isJson = request.headers.get("content-type") === "application/json";
  if (!isJson || schemaProblem(QUESTION_SCHEMA, input) || input.question.length > 1000) {
    return fail(400, "BAD_QUESTION", "질문을 읽지 못했어요. 1,000자 안쪽으로 다시 적어 주세요.");
  }
  const calls = [];
  try {
    const ai = createUpstage(apiKey, request.signal, (call) => calls.push(call), env.REASONING_EFFORT, chat);
    return json(200, { ...(await answerQuestion(ai, input)), calls });
  } catch (error) {
    if (!(error instanceof QuizError)) console.error(error);
    return json(502, {
      message: error instanceof QuizError ? error.message : "답을 받지 못했어요. 잠시 뒤 다시 질문해 주세요.",
      calls
    });
  }
}

async function route(request, env, ctx) {
    setUpstageBase(env.UPSTAGE_BASE || "https://api.upstage.ai");
    if (env.CHAT_BASE) setChatBase(env.CHAT_BASE); // 로컬 테스트에서만 가짜 Claude·GPT로 돌린다.
    const { pathname } = new URL(request.url);
    try {
      if (request.method === "POST" && pathname === "/api/quiz") return await handleQuiz(request, env, ctx);
      if (request.method === "POST" && pathname === "/api/ask") return await handleQuestion(request, env);
      if (request.method === "GET" && pathname === "/api/status") return json(200, await statusReport(env.DB));
      if (request.method === "GET" && pathname === "/api/pubkey") return json(200, await publicKeyInfo(env));
      if (request.method === "GET" && pathname === "/api/quizzes") {
        return json(200, { quizzes: await listQuizzes(env.DB) });
      }
      const quizId = pathname.match(/^\/api\/quizzes\/([0-9a-f-]{36})$/)?.[1];
      if (quizId && (request.method === "GET" || request.method === "DELETE")) {
        const found = request.method === "GET"
          ? await getQuiz(env.DB, quizId)
          : await deleteQuiz(env.DB, await openKey(request, env), quizId);
        if (!found) return fail(404, "NO_QUIZ", request.method === "GET" ? "퀴즈를 찾지 못했어요." : "퀴즈가 없거나, 만들 때 쓴 키가 아니에요.");
        return json(200, request.method === "GET" ? { id: quizId, quiz: found } : { deleted: true });
      }
      return fail(404, "NOT_FOUND", "없는 주소예요.");
    } catch (error) {
      if (error instanceof KeyBoxError) return fail(400, error.code, error.message);
      console.error(error);
      return fail(500, "UNKNOWN", "서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.");
    }
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return withCors(request, new Response(null, { status: 204 }));
    return withCors(request, await route(request, env, ctx));
  },

  async scheduled(_event, env) {
    setUpstageBase(env.UPSTAGE_BASE || "https://api.upstage.ai");
    console.log("[improve]", JSON.stringify(await improveStep(env)));
  }
};
