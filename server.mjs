import http from "node:http";
import { readFile } from "node:fs/promises";
import { renderPages } from "./pdf-pages.mjs";
import { answerQuestion, createQuiz, createUpstage, QUESTION_SCHEMA, QuizError, schemaProblem } from "./quiz-pipeline.mjs";

if (typeof process.loadEnvFile === "function") {
  try {
    process.loadEnvFile();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

const PORT = process.env.PORT || 8000;
const MAX_PDF_BYTES = 50 * 1024 * 1024;
const MAX_QUESTION_BYTES = 200 * 1024;

const sendError = (res, status, code, message) => {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ type: "error", code, message }));
};

// PDF를 받아 진행 상황을 한 줄에 JSON 하나씩 흘려보내고, 마지막 줄에 퀴즈를 보낸다.
async function handleQuiz(req, res) {
  if (!process.env.UPSTAGE_API_KEY) {
    return sendError(res, 500, "KEY", "API 키가 없어요. .env 파일에 UPSTAGE_API_KEY를 넣고 서버를 다시 켜 주세요.");
  }
  if (req.headers["content-type"] !== "application/pdf") {
    return sendError(res, 415, "NOT_PDF", "PDF 파일만 올릴 수 있어요.");
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= MAX_PDF_BYTES) chunks.push(chunk);
  }
  if (size > MAX_PDF_BYTES) {
    return sendError(res, 413, "TOO_LARGE", "50MB보다 작은 PDF를 올려 주세요.");
  }
  const pdf = Buffer.concat(chunks);
  if (!pdf.subarray(0, 1024).includes("%PDF-")) {
    return sendError(res, 415, "NOT_PDF", "PDF 파일이 아니에요. 이름만 .pdf인지 확인해 주세요.");
  }

  // 사용자가 창을 닫거나 그만두면 AI 호출도 멈춘다.
  const stop = new AbortController();
  res.on("close", () => stop.abort());

  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" });
  const send = (event) => {
    if (!stop.signal.aborted) res.write(`${JSON.stringify(event)}\n`);
  };

  try {
    const ai = createUpstage(process.env.UPSTAGE_API_KEY, stop.signal, (call) => send({ type: "call", call }));
    const quiz = await createQuiz({ pdf, ai, renderPages, report: (event) => send({ type: "step", ...event }) });
    send({ type: "published", quiz });
  } catch (error) {
    if (stop.signal.aborted) return;
    if (!(error instanceof QuizError)) console.error(error);
    send(error instanceof QuizError
      ? { type: "error", code: error.code, message: error.message }
      : { type: "error", code: "UNKNOWN", message: "문제를 만들다가 멈췄어요. 다시 시도해 주세요." });
  }
  res.end();
}

// 채점 화면의 질문에 답한다. 어떤 호출을 했는지도 함께 돌려준다.
async function handleQuestion(req, res) {
  if (!process.env.UPSTAGE_API_KEY) {
    return sendError(res, 500, "KEY", "API 키가 없어요. .env 파일에 UPSTAGE_API_KEY를 넣고 서버를 다시 켜 주세요.");
  }
  let body = "";
  let input = null;
  for await (const chunk of req) if (body.length <= MAX_QUESTION_BYTES) body += chunk;
  try {
    input = JSON.parse(body);
  } catch { /* 아래에서 함께 거른다. */ }
  const isJson = req.headers["content-type"] === "application/json";
  if (!isJson || schemaProblem(QUESTION_SCHEMA, input) || input.question.length > 1000) {
    return sendError(res, 400, "BAD_QUESTION", "질문을 읽지 못했어요. 1,000자 안쪽으로 다시 적어 주세요.");
  }

  const stop = new AbortController();
  res.on("close", () => stop.abort());
  const calls = [];
  const reply = (status, data) => {
    if (stop.signal.aborted) return;
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ...data, calls }));
  };
  try {
    const ai = createUpstage(process.env.UPSTAGE_API_KEY, stop.signal, (call) => calls.push(call));
    reply(200, await answerQuestion(ai, input));
  } catch (error) {
    if (!(error instanceof QuizError)) console.error(error);
    reply(502, { message: error instanceof QuizError ? error.message : "답을 받지 못했어요. 잠시 뒤 다시 질문해 주세요." });
  }
}

const server = http.createServer(async (req, res) => {
  const handlers = { "/api/quiz": handleQuiz, "/api/ask": handleQuestion };
  if (req.method === "POST" && Object.hasOwn(handlers, req.url)) {
    try {
      await handlers[req.url](req, res);
    } catch {
      res.destroy(); // 올리는 도중에 연결이 끊긴 경우
    }
    return;
  }

  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    const html = await readFile("app/index.html", "utf8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
    return;
  }

  res.writeHead(404);
  res.end();
});

// 이 컴퓨터에서만 접속하게 한다. 같은 와이파이의 다른 사람이 내 API 키로 호출하지 못한다.
server.listen(PORT, "127.0.0.1", () => {
  console.log(`http://localhost:${PORT}`);
});
