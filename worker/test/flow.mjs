// 전체 흐름 테스트. 암호화는 index.html에 실제로 들어간 keyHeaders 코드를 꺼내 쓴다.
// 사용: node test/flow.mjs <worker주소>   (README의 "로컬 테스트" 참고)
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";
import assert from "node:assert/strict";

const BASE = process.argv[2] || "http://127.0.0.1:8787";
const KEY = "up_test_key_1234567890";
const html = await readFile(new URL("../../index.html", import.meta.url), "utf8");
const pick = (from, to) => { const i = html.indexOf(from); return html.slice(i, html.indexOf(to, i)); };
const front = pick("  function base64Encode(", "  function base64Decode(") + pick("  const toB64u =", "  // ── API 키 상태 확인");
const sent = [];
const load = (hostname, fetchImpl) => new Function("fetch", "location", `${front}\nreturn keyHeaders;`)(fetchImpl, { hostname });
const keyHeaders = load("example.com", (url, init) => fetch(BASE + new URL(url, BASE).pathname, init));

async function post(path, { headers = {}, body, key = KEY } = {}) {
  const sealed = await keyHeaders(path, key);
  sent.push(sealed["X-Encrypted-Key"]);
  return fetch(BASE + path, { method: "POST", headers: { ...sealed, ...headers }, body });
}
const pdf = "%PDF-1.4\n% fake pdf";
async function quiz() {
  const res = await post("/api/quiz", { headers: { "content-type": "application/pdf" }, body: pdf });
  return (await res.text()).trim().split("\n").map((l) => JSON.parse(l)).at(-1);
}
const status = async () => (await fetch(`${BASE}/api/status`)).json();
// Cron을 손으로 한 번 돌리고, 개선 기록이 늘 때까지 되풀이한다.
async function improve() {
  const total = (await status()).improvements.total;
  for (let i = 0; i < 6; i += 1) {
    await fetch(`${BASE}/cdn-cgi/local/scheduled`);
    const s = await status();
    if (s.improvements.total > total) return s.recentImprovements[0];
  }
  return null;
}
const ok = (name) => console.log(`통과  ${name}`);

// 1. 화면과 암호화
for (const [, js] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(js); ok("화면 스크립트에 문법 오류가 없다");
assert.equal((await fetch(`${BASE}/`)).headers.get("content-type").startsWith("text/html"), true); ok("화면이 같은 주소에서 나온다");
const one = (await keyHeaders("/api/ask", KEY))["X-Encrypted-Key"];
const two = (await keyHeaders("/api/ask", KEY))["X-Encrypted-Key"];
assert.notEqual(one, two); assert.ok(!one.includes(KEY) && !atob(one.split(".")[4].replace(/-/g, "+").replace(/_/g, "/")).includes(KEY)); ok("같은 키도 매번 다른 암호문이고 평문이 없다");
const code = async (headers, path = "/api/ask") => (await (await fetch(BASE + path, { method: "POST", headers })).json()).code;
assert.equal(await code({ "x-api-key": KEY }), "NO_KEY"); ok("평문 키 헤더는 받지 않는다");
assert.equal(await code({ "x-encrypted-key": one }, "/api/quiz"), "BAD_KEY_BOX"); ok("다른 주소용 암호문은 거절한다");
const parts = one.split("."); parts[4] = (parts[4][0] === "A" ? "B" : "A") + parts[4].slice(1);
assert.equal(await code({ "x-encrypted-key": parts.join(".") }), "BAD_KEY_BOX"); ok("바꿔치기한 암호문은 거절한다");
assert.equal(await code({ "x-encrypted-key": "garbage" }), "BAD_KEY_BOX"); ok("엉터리 값은 거절한다");
assert.equal(await code({ "x-encrypted-key": ["v1", "oldkid", ...one.split(".").slice(2)].join(".") }), "KEY_ROTATED"); ok("예전 공개키면 새로고침을 안내한다");
const oldHeaders = load("example.com", async (p, i) => { const r = await (await fetch(BASE + new URL(p, BASE).pathname, i)).json(); return Response.json({ ...r, now: r.now - 6 * 60_000 }); });
assert.equal(await code({ "x-encrypted-key": (await oldHeaders("/api/ask", KEY))["X-Encrypted-Key"] }), "KEY_EXPIRED"); ok("5분 지난 암호문은 거절한다");
const missing = async () => new Response("", { status: 404 });
await assert.rejects(load("example.com", missing)("/api/quiz", KEY)); ok("공개키가 없는 외부 주소로는 평문을 보내지 않는다");
assert.deepEqual(await load("localhost", missing)("/api/quiz", KEY), { "X-API-Key": KEY }); ok("이 컴퓨터의 server.mjs는 예전처럼 쓸 수 있다");

// 2. 생성과 개선
assert.equal((await quiz()).code, "QUIZ_REJECTED"); assert.equal((await quiz()).code, "QUIZ_REJECTED"); ok("시드 지시문은 가짜 서버에서 떨어진다");
const before = await status(); assert.equal(before.openFailures.quiz, 30); assert.equal(before.samples, 2); ok("실패와 샘플이 마지막 줄 전에 기록된다");
assert.equal((await fetch(`${BASE}/api/improve`, { method: "POST" })).status, 404); ok("밖에서 개선을 시킬 수 없다");
assert.equal((await improve())?.accepted, 1); ok("운영자 키로 개선안이 채택된다");
const auth = await (await fetch(process.env.MOCK_LOG)).json();
const keysFor = (test) => [...new Set(auth.filter((c) => c.kind === "chat" && test(c.name)).map((c) => c.key))];
assert.deepEqual(keysFor((n) => n === "improve" || n.startsWith("eval_")), ["Bearer owner-key"]); ok("개선 호출은 운영자 키만 쓴다");
assert.deepEqual(keysFor((n) => n === "quiz" || n === "summary"), [`Bearer ${KEY}`]); ok("퀴즈 호출은 사용자 키만 쓴다");
assert.equal((await quiz()).type, "published"); ok("고친 지시문으로 통과한다");
const after = await status(); assert.equal(after.openFailures.quiz, 0); assert.equal(after.active.quiz.note, "정답을 하나로 정하도록 문장 추가"); ok("활성 지시문이 바뀌었다");
assert.equal(await improve(), null); ok("실패가 없으면 개선하지 않는다");

// 3. 만든 퀴즈 다시 가져오기
const call = async (path, { method = "GET", key = KEY } = {}) => {
  const res = await fetch(BASE + path, { method, headers: await keyHeaders(path, key) });
  return { status: res.status, ...(await res.json()) };
};
const made = await quiz();
const open = async (path) => { const res = await fetch(BASE + path); return { status: res.status, ...(await res.json()) }; };
const all = (await open("/api/quizzes")).quizzes;
assert.equal(all.length, 2); assert.equal(all[0].id, made.id); assert.ok(!("owner" in all[0])); ok("키 없이 최신순 목록을 본다");
assert.deepEqual((await open(`/api/quizzes/${made.id}`)).quiz, { ...made.quiz, source: "" }); ok("키 없이 퀴즈를 열고, PDF 원문은 빠져 있다");
assert.equal((await fetch(`${BASE}/api/quizzes/${made.id}`, { method: "DELETE" })).status, 400);
assert.equal((await call(`/api/quizzes/${made.id}`, { key: "up_other_person_key_000", method: "DELETE" })).status, 404); ok("만든 사람이 아니면 지울 수 없다");
assert.equal((await call(`/api/quizzes/${made.id}`, { method: "DELETE" })).deleted, true);
assert.equal((await open(`/api/quizzes/${made.id}`)).status, 404); assert.equal((await open("/api/quizzes")).quizzes.length, 1); ok("내 퀴즈를 지울 수 있다");
console.log("모두 통과");
