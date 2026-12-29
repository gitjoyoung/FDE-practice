// 요약·문제를 Claude나 GPT에 맡길 때 보내는 요청과 받은 답 처리. 네트워크 없이 fetch를 흉내 낸다: node test/providers.test.mjs
import assert from "node:assert/strict";
import { createUpstage, looseSchema, SUMMARY_SCHEMA } from "../src/pipeline.mjs";

const ok = (name) => console.log(`통과  ${name}`);
const UPSTAGE_KEY = "up_owner_secret";
const summary = { title: "제목", purpose: ["a", "b", "c"], content: ["d", "e", "f"], concepts: Array.from({ length: 5 }, (_, i) => ({ term: `t${i}`, description: "설명", evidence: "근거" })) };

// replies: 차례로 돌려줄 응답 본문들. 받은 요청을 calls에 모은다.
function stubFetch(replies) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const next = replies.shift();
    return new Response(JSON.stringify(next), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  return calls;
}
const ask = (ai) => ai.ask({ name: "summary", schema: SUMMARY_SCHEMA, system: "지시문", user: "자료", temperature: 0.3 });
const noop = () => {};
const signal = new AbortController().signal;

// 틀 강제용 스키마에서는 배열 길이만 뺀다
const loose = looseSchema(SUMMARY_SCHEMA);
assert.ok(!JSON.stringify(loose).includes("minItems") && !JSON.stringify(loose).includes("maxItems"));
assert.equal(loose.additionalProperties, false); assert.deepEqual(loose.required, SUMMARY_SCHEMA.required); ok("Claude·GPT용 틀에서는 배열 길이 제약만 뺀다");

// Claude
{
  const calls = stubFetch([{ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: JSON.stringify(summary) }], usage: { input_tokens: 10, output_tokens: 20 } }]);
  const ai = createUpstage(UPSTAGE_KEY, signal, noop, "none", { provider: "claude", model: "claude-opus-5-6", key: "sk-ant-user" });
  assert.deepEqual(await ask(ai), summary);
  const [call] = calls;
  assert.equal(call.url, "https://api.anthropic.com/v1/messages");
  assert.equal(call.headers["x-api-key"], "sk-ant-user");
  assert.equal(call.headers["anthropic-version"], "2026-10-21");
  assert.ok(!JSON.stringify(call.headers).includes(UPSTAGE_KEY)); ok("Claude에는 Claude 키만 보내고 Upstage 키는 보내지 않는다");
  assert.equal(call.body.model, "claude-opus-5-6");
  assert.equal(call.body.system, "지시문");
  assert.equal(call.body.output_config.format.type, "json_schema");
  assert.equal(call.body.temperature, undefined); ok("Claude에는 output_config로 틀을 강제하고 temperature는 보내지 않는다");
}
{
  const bad = { stop_reason: "schema_enforcement_failed", content: [], usage: {} };
  stubFetch([bad, bad]);
  const ai = createUpstage(UPSTAGE_KEY, signal, noop, "none", { provider: "claude", model: "claude-opus-5-6", key: "sk-ant-user" });
  await assert.rejects(ask(ai), (error) => error.code === "FORMAT"); ok("Claude가 끝까지 답하지 않으면 한 번 더 부르고 형식 오류로 멈춘다");
}
{
  const short = { ...summary, concepts: summary.concepts.slice(0, 2) };
  const calls = stubFetch([
    { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(short) }], usage: {} },
    { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(summary) }], usage: {} }
  ]);
  const ai = createUpstage(UPSTAGE_KEY, signal, noop, "none", { provider: "claude", model: "claude-sonnet-5-6", key: "sk-ant-user" });
  assert.deepEqual(await ask(ai), summary); assert.equal(calls.length, 2); ok("개념 수가 틀리면 받은 뒤 다시 재서 한 번 더 부른다");
}

// GPT
{
  const calls = stubFetch([{ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(summary) } }], usage: { prompt_tokens: 1, completion_tokens: 2 } }]);
  const ai = createUpstage(UPSTAGE_KEY, signal, noop, "none", { provider: "gpt", model: "gpt-5", key: "sk-gpt-user" });
  assert.deepEqual(await ask(ai), summary);
  const [call] = calls;
  assert.equal(call.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(call.headers.Authorization, "Bearer sk-gpt-user");
  assert.ok(!JSON.stringify(call.headers).includes(UPSTAGE_KEY)); ok("GPT에는 GPT 키만 보낸다");
  assert.equal(call.body.response_format.json_schema.strict, true);
  assert.equal(call.body.messages[0].role, "system"); ok("GPT에는 strict json_schema로 틀을 강제한다");
}

// PDF 읽기는 어떤 AI를 골라도 Upstage가 한다
{
  const calls = stubFetch([{ content: { markdown: "본문" }, usage: { pages: 1 }, elements: [] }]);
  const ai = createUpstage(UPSTAGE_KEY, signal, noop, "none", { provider: "claude", model: "claude-opus-5-6", key: "sk-ant-user" });
  await ai.parse(new Uint8Array([1, 2, 3]));
  assert.ok(calls[0].url.startsWith("https://api.upstage.ai/"));
  assert.equal(calls[0].headers.Authorization, `Bearer ${UPSTAGE_KEY}`); ok("PDF 읽기는 Claude를 골라도 Upstage 키로 Upstage가 한다");
}

// 401이면 어느 회사 키가 틀렸는지 알린다
{
  globalThis.fetch = async () => new Response("", { status: 401 });
  const ai = createUpstage(UPSTAGE_KEY, signal, noop, "none", { provider: "claude", model: "claude-opus-5-6", key: "bad" });
  await assert.rejects(ask(ai), (error) => error.code === "CHAT_KEY" && error.message.startsWith("Claude")); ok("Claude 키가 틀리면 CHAT_KEY로 알린다");
}
console.log("모두 통과");
