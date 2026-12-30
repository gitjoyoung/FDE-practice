// 로컬 테스트용 가짜 Upstage 서버. 실제 모델 대신 스키마에 맞는 답을 규칙대로 만든다.
// 규칙: 생성 지시문(system)에 "(개선)" 표시가 있으면 좋은 문제를 만들고, 없으면 답이 둘 이상인 나쁜 문제를 만든다.
// 개선안 생성기는 current_prompt 끝에 "(개선)"을 붙인다. 그래서 자가개선이 실제로 채택되는지 확인할 수 있다.
import http from "node:http";

const PORT = Number(process.env.MOCK_PORT || 9999);
const SOURCE_TEXT = "생물은 살아 있는 모든 것을 말한다. 세포는 생물의 기본 단위이다. 광합성은 식물이 빛으로 양분을 만드는 과정이다. 호흡은 세포가 양분을 분해해 에너지를 얻는 과정이다. 생태계는 생물과 환경이 서로 영향을 주고받는 체계이다. 먹이사슬은 생물이 먹고 먹히는 관계가 이어진 것이다.";
const SENTENCES = SOURCE_TEXT.split(". ").map((s) => s.trim()).filter((s) => s.length >= 15);
const quoteFor = (i) => SENTENCES[i % SENTENCES.length].slice(0, 60);

const log = [];
const readJson = (req) => new Promise((resolve) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => resolve(body));
});
const userTag = (text, name) => {
  const m = text.match(new RegExp(`<${name}>\\n([\\s\\S]*?)\\n</${name}>`));
  return m ? m[1] : "";
};

function answer(name, system, user) {
  switch (name) {
    case "summary": {
      const concepts = [0, 1, 2, 3, 4].map((i) => ({
        term: `개념${i + 1}`, description: `개념${i + 1}의 뜻을 쉽게 설명해요.`, evidence: quoteFor(i)
      }));
      return {
        title: "생물과 생태계",
        purpose: ["생물의 기본을 배워요.", "세포와 에너지 과정을 이해해요.", "생태계의 관계를 알아요."],
        content: ["생물은 살아 있는 것이에요.", "광합성과 호흡이 에너지를 다뤄요.", "먹이사슬이 생태계를 이어요."],
        concepts
      };
    }
    case "summary_check":
      return {
        lines: ["P1", "P2", "P3", "C1", "C2", "C3", "K1", "K2", "K3", "K4", "K5"].map((id) => ({ id, reason: "원문과 맞아요.", verdict: "ok" })),
        coverage: { reason: "주제가 모두 담겨 있어요.", ok: true }
      };
    case "eval_summary":
    case "summary_eval":
      return answer("summary", system, user);
    case "quiz":
    case "eval_quiz": {
      const ids = (user.match(/이 개념으로 문제를 만든다: (.*)/)?.[1] ?? "K1, K2, K3, K4, K5").split(", ");
      const good = system.includes("(개선)");
      return {
        questions: ids.map((conceptId, i) => ({
          conceptId,
          prompt: `${conceptId} 문제 ${i + 1}번이에요${good ? " [ok]" : ""}?`,
          answer: "정답 선택지",
          wrongOptions: ["오답 하나", "오답 둘", "오답 셋"],
          explanation: "정답이 맞는 이유를 쉽게 설명해요."
        }))
      };
    }
    case "quiz_solve": {
      const quiz = JSON.parse(userTag(user, "quiz") || "[]");
      return {
        answers: quiz.map((q) => {
          const choice = q.options.findIndex((o) => o.text === "정답 선택지");
          return {
            conceptId: q.conceptId,
            evidenceIds: ["K1"],
            reason: "요약에서 답이 나와요.",
            choice,
            alsoCorrect: q.prompt.includes("[ok]") ? [] : [0, 1, 2, 3]
          };
        })
      };
    }
    case "quiz_review": {
      const quiz = JSON.parse(userTag(user, "quiz") || "[]");
      return { reviews: quiz.map((q) => ({ conceptId: q.conceptId, reason: "문제가 요약과 맞아요.", ok: true })) };
    }
    case "improve": {
      const current = userTag(user, "current_prompt");
      return { prompt: `${current}\n(개선) 정답이 하나로 정해지게 문제를 쓴다.`, changes: ["정답을 하나로 정하도록 문장 추가"] };
    }
    case "rewrite_improver": {
      const current = userTag(user, "current_prompt");
      return { prompt: `${current}\n(개선) 개선기도 실패 기록을 더 세밀하게 본다.`, changes: ["개선기 지시 보강"] };
    }
    case "teacher":
      return { evidenceIds: ["K1"], inSummary: true, answer: "요약에 있는 내용이에요." };
    default:
      throw new Error(`mock: 모르는 스키마 ${name}`);
  }
}

const server = http.createServer(async (req, res) => {
  const body = await readJson(req);
  if (req.url === "/__log") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(log));
    return;
  }
  if (req.url?.startsWith("/v1/document-digitization")) {
    log.push({ url: req.url, kind: "parse" });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      content: { markdown: SOURCE_TEXT },
      usage: { pages: 1 },
      elements: [{ content: { markdown: SOURCE_TEXT }, page: 1, coordinates: [] }]
    }));
    return;
  }
  if (req.url === "/v1/chat/completions") {
    const payload = JSON.parse(body);
    const name = payload.response_format.json_schema.name;
    const system = payload.messages[0].content;
    const user = payload.messages[1].content;
    log.push({ kind: "chat", name, key: req.headers.authorization, usesMarker: system.includes("(개선)") });
    if (process.env.MOCK_HTTP_FAIL === name) {
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("boom");
      return;
    }
    // MOCK_SLOW="eval_quiz:35000" 처럼 특정 호출만 느리게 만든다.
    const [slowName, slowMs] = (process.env.MOCK_SLOW || "").split(":");
    if (slowName === name) await new Promise((r) => setTimeout(r, Number(slowMs)));
    const content = JSON.stringify(answer(name, system, user));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      choices: [{ message: { content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10 }
    }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.listen(PORT, "127.0.0.1", () => console.log(`mock upstage on ${PORT}`));
