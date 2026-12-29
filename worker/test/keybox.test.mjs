// 키 봉인 단위 테스트. wrangler 없이 node로 돈다: node test/keybox.test.mjs
// 봉인은 index.html에 실제로 들어간 sealKey 코드를 꺼내 쓰고, 풀기는 worker/src/keybox.mjs를 쓴다.
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import assert from "node:assert/strict";
import { openChatKey, openKey, publicKeyInfo, SEALED_KEY_MAX_AGE_MS } from "../src/keybox.mjs";

const KEY = "up_test_key_1234567890";
const DAY = 24 * 60 * 60_000;
const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
const pick = (from, to) => { const i = html.indexOf(from); assert.ok(i >= 0, from); return html.slice(i, html.indexOf(to, i)); };
const front = pick("  function base64Encode(", "  function keyHeaders(");

async function newEnv() {
  const { privateKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
  return { KEYBOX_PRIVATE_JWK: JSON.stringify({ kty, crv, x, y, d }) };
}
// 화면의 sealKey. fetch는 Worker의 /api/pubkey 응답을 흉내 낸다. shift로 서버 시각을 옮길 수 있다.
const sealer = (env, { shift = 0, status = 200 } = {}) => new Function("fetch", `${front}\nreturn sealKey;`)(async () => {
  if (status !== 200) return new Response("", { status });
  const info = await publicKeyInfo(env);
  return Response.json({ ...info, now: info.now + shift });
});
const request = (box, path = "/api/ask") => new Request(`https://worker.test${path}`, { method: "POST", headers: box ? { "x-encrypted-key": box } : {} });
const code = (promise) => promise.then(() => "OK", (error) => error.code ?? error.message);
const ok = (name) => console.log(`통과  ${name}`);

const env = await newEnv();
const seal = sealer(env);

for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(js); ok("화면 스크립트에 문법 오류가 없다");

const box = await seal(KEY);
assert.equal(await openKey(request(box), env), KEY); ok("봉인본을 서버가 풀어 원래 키를 얻는다");
assert.equal(await openKey(request(box, "/api/quiz"), env), KEY);
assert.equal(await openKey(request(box, "/api/quizzes/00000000-0000-0000-0000-000000000000"), env), KEY); ok("저장한 봉인본 하나로 모든 주소에 쓸 수 있다");
assert.equal(await openKey(request(box), env), KEY); ok("같은 봉인본을 여러 번 보낼 수 있다");

const again = await seal(KEY);
assert.notEqual(box, again); ok("같은 키도 봉인할 때마다 다른 봉인본이 나온다");
const b64 = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("latin1");
assert.ok(!box.includes(KEY) && !box.split(".").some((part) => b64(part).includes(KEY))); ok("봉인본에 평문 키가 없다");

assert.equal(await code(openKey(request(null), env)), "NO_KEY"); ok("봉인본이 없으면 거절한다");
assert.equal(await code(openKey(new Request("https://worker.test/api/ask", { method: "POST", headers: { "x-api-key": KEY } }), env)), "NO_KEY"); ok("평문 키 헤더는 받지 않는다");
const parts = box.split("."); parts[4] = (parts[4][0] === "A" ? "B" : "A") + parts[4].slice(1);
assert.equal(await code(openKey(request(parts.join(".")), env)), "BAD_KEY_BOX"); ok("바꿔치기한 봉인본은 거절한다");
assert.equal(await code(openKey(request("garbage"), env)), "BAD_KEY_BOX"); ok("엉터리 값은 거절한다");
assert.equal(await code(openKey(request(["v1", ...box.split(".").slice(1)].join(".")), env)), "BAD_KEY_BOX"); ok("예전 v1 형식은 받지 않는다");
assert.equal(await code(openKey(request(["v2", "oldkid", ...box.split(".").slice(2)].join(".")), env)), "KEY_ROTATED"); ok("예전 공개키면 다시 입력하라고 안내한다");
assert.equal(await code(openKey(request(box), await newEnv())), "KEY_ROTATED"); ok("서버 키를 바꾸면 저장된 봉인본은 다시 입력해야 한다");

// 요약·문제를 맡길 다른 AI의 키
const chatReq = (headers) => new Request("https://worker.test/api/quiz", { method: "POST", headers });
assert.equal(await openChatKey(chatReq({}), env), null); ok("다른 AI를 고르지 않으면 Solar가 한다");
assert.equal(await openChatKey(chatReq({ "x-chat-provider": "solar" }), env), null);
const claudeBox = await seal("sk-ant-test-1234567890");
assert.deepEqual(await openChatKey(chatReq({ "x-chat-provider": "claude", "x-chat-key": claudeBox }), env),
  { provider: "claude", model: "claude-opus-5-6", key: "sk-ant-test-1234567890" }); ok("Claude 키 봉인본을 풀고 기본 모델을 고른다");
assert.equal((await openChatKey(chatReq({ "x-chat-provider": "gpt", "x-chat-model": "gpt-5-mini", "x-chat-key": await seal("sk-gpt-test-1234") }), env)).model, "gpt-5-mini"); ok("GPT 모델을 고를 수 있다");
assert.equal(await code(openChatKey(chatReq({ "x-chat-provider": "claude" }), env)), "CHAT_NO_KEY"); ok("다른 AI 키가 없으면 CHAT_로 시작하는 code로 거절한다");
assert.equal(await code(openChatKey(chatReq({ "x-chat-provider": "claude", "x-chat-model": "claude-x", "x-chat-key": claudeBox }), env)), "CHAT_MODEL"); ok("목록에 없는 모델은 거절한다");
assert.equal(await code(openChatKey(chatReq({ "x-chat-provider": "other", "x-chat-key": claudeBox }), env)), "CHAT_PROVIDER"); ok("모르는 AI는 거절한다");

assert.equal(SEALED_KEY_MAX_AGE_MS, 30 * DAY);
assert.equal(await openKey(request(await sealer(env, { shift: -29 * DAY })(KEY)), env), KEY); ok("29일 된 봉인본은 쓸 수 있다");
assert.equal(await code(openKey(request(await sealer(env, { shift: -31 * DAY })(KEY)), env)), "KEY_EXPIRED"); ok("30일 지난 봉인본은 거절한다");
assert.equal(await code(openKey(request(await sealer(env, { shift: DAY })(KEY)), env)), "KEY_EXPIRED"); ok("발급 시각이 미래인 봉인본은 거절한다");

await assert.rejects(sealer(env, { status: 404 })(KEY)); ok("공개키를 받지 못하면 봉인하지 않는다");

// 예전 방식으로 저장된 키는 지우고 다시 입력받는다
function loadPage(stored) {
  const items = new Map(Object.entries(stored));
  const localStorage = { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, String(v)), removeItem: (k) => items.delete(k) };
  const status = { textContent: "", style: {} };
  const state = {};
  const boot = pick("  const KEY_BOX =", "  function base64Encode(") + pick("  let storageOk = true;", "  // ── 화면 바꾸기 ──");
  new Function("localStorage", "state", "$", "renderKeyStatus", boot)(localStorage, state, () => status, () => { status.rendered = true; });
  return { items, state, status };
}
const old = loadPage({ upstage_crypto_key: "aes", upstage_api_key: "{}", upstage_key_mask: "up_t···7890" });
assert.equal(old.items.size, 0); assert.equal(old.state.apiKeySaved, false); assert.match(old.status.textContent, /다시 등록/); ok("예전 AES 키와 암호문을 지우고 다시 입력하라고 안내한다");
const fresh = loadPage({ upstage_key_box: box, upstage_key_mask: "up_t···7890" });
assert.equal(fresh.items.size, 2); assert.equal(fresh.state.apiKeySaved, true); assert.equal(fresh.status.rendered, true); ok("새 방식으로 저장한 봉인본은 그대로 쓴다");

// 키 지우기는 이 브라우저에 남은 키 관련 항목을 모두 지우고, 다른 항목은 두는지
{
  const items = new Map(Object.entries({
    upstage_key_box: box, upstage_key_mask: "up_t···7890", upstage_crypto_key: "aes",
    chat_key_box_claude: "v2.x", chat_key_mask_claude: "sk-a···abcd", chat_key_box_gpt: "v2.y", chat_key_mask_gpt: "sk-p···wxyz",
    chat_provider: "claude", chat_model: "claude-haiku-5-5", other_setting: "keep"
  }));
  const localStorage = { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, String(v)), removeItem: (k) => items.delete(k) };
  const remove = new Function("localStorage", `${pick("  const KEY_BOX =", "  function base64Encode(")}\nreturn removeSavedKey;`)(localStorage);
  remove();
  assert.deepEqual([...items.keys()], ["other_setting"]); ok("키 모두 지우기는 Upstage·Claude·GPT 봉인본과 앞뒤 글자, 고른 AI까지 지운다");
}

// 고른 AI에 따라 서버로 보낼 헤더가 바뀌는지. 평문 키는 헤더에 없고 봉인본만 간다.
{
  const headersFor = (stored) => {
    const items = new Map(Object.entries(stored));
    const localStorage = { getItem: (k) => items.get(k) ?? null };
    const code = pick("  const KEY_BOX =", "  function base64Encode(") + pick("  function chatChoice(", "  // 고른 AI의 키를");
    return new Function("localStorage", `${code}\nreturn keyHeaders;`)(localStorage);
  };
  assert.deepEqual(headersFor({ upstage_key_box: "v2.u" })(), { "X-Encrypted-Key": "v2.u" });
  assert.deepEqual(headersFor({ upstage_key_box: "v2.u", chat_provider: "solar", chat_key_box_claude: "v2.c" })(), { "X-Encrypted-Key": "v2.u" });
  ok("Solar를 고르면 Upstage 봉인본만 보낸다");
  assert.deepEqual(headersFor({ upstage_key_box: "v2.u", chat_provider: "claude", chat_key_box_claude: "v2.c" })(),
    { "X-Encrypted-Key": "v2.u", "X-Chat-Provider": "claude", "X-Chat-Model": "claude-opus-5-6", "X-Chat-Key": "v2.c" });
  assert.equal(headersFor({ upstage_key_box: "v2.u", chat_provider: "gpt", chat_model: "gpt-5-mini", chat_key_box_gpt: "v2.g" })()["X-Chat-Model"], "gpt-5-mini");
  assert.equal(headersFor({ upstage_key_box: "v2.u", chat_provider: "gpt", chat_model: "claude-haiku-5-5", chat_key_box_gpt: "v2.g" })()["X-Chat-Model"], "gpt-5");
  ok("Claude·GPT를 고르면 그 AI의 봉인본과 모델을 함께 보낸다(목록에 없는 모델은 기본 모델로)");
  assert.throws(() => headersFor({ upstage_key_box: "v2.u", chat_provider: "claude" })(), (error) => error.code === "CHAT_NO_KEY" && /Claude 키/.test(error.message));
  ok("고른 AI의 키가 없으면 CHAT_NO_KEY로 알려 준다");
}

// 화면 코드에 푸는 열쇠가 남지 않았는지
const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
assert.ok(!/subtle\.decrypt|["']decrypt["']/.test(script)); ok("화면 코드에 복호화가 없다");
assert.ok(!/X-API-Key/i.test(script)); ok("화면 코드에 평문 키 전송이 없다");
assert.ok(!/localStorage\.setItem\(\s*["']upstage_(crypto_key|api_key)/.test(script)); ok("예전 AES 키와 키 암호문을 더는 저장하지 않는다");
console.log("모두 통과");
