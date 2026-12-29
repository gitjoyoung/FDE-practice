// 사용자의 Upstage 키를 봉인본으로만 받는다.
// 브라우저는 키를 입력받는 순간 한 번만 봉인하고, 그 봉인본만 localStorage에 둔다. 브라우저에는 푸는 열쇠가 없다.
// 봉인: 일회용 ECDH(P-256) 키와 Worker 공개키로 합의한 비밀 → HKDF → AES-GCM.
// 헤더: x-encrypted-key: v2.<kid>.<일회용 공개키>.<iv>.<암호문>   (각 칸은 base64url)
// 봉인본 안에는 키와 발급 시각(iat, 서버가 /api/pubkey로 알려 준 시각)이 들어 있고, SEALED_KEY_MAX_AGE_MS가 지나면 거절한다.
// 한계: 봉인본은 주소나 요청 시각에 묶이지 않는다. 봉인본을 훔친 사람은 만료 전까지 그대로 요청에 쓸 수 있다(키 자체는 못 본다).
// 푼 키는 요청을 처리하는 동안 메모리에만 있다. 저장하거나 로그에 남기지 않는다.
export const SEALED_KEY_MAX_AGE_MS = 30 * 24 * 60 * 60_000; // 30일
const CLOCK_SKEW_MS = 5 * 60_000;
const INFO = "solar-quiz-key-v2";
const utf8 = new TextEncoder();

const toB64u = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const fromB64u = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export class KeyBoxError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

let cached = null;

async function loadKeys(env) {
  if (!env.KEYBOX_PRIVATE_JWK) throw new Error("KEYBOX_PRIVATE_JWK secret이 없음");
  if (cached?.source === env.KEYBOX_PRIVATE_JWK) return cached;
  const { kty, crv, x, y, d } = JSON.parse(env.KEYBOX_PRIVATE_JWK);
  const privateKey = await crypto.subtle.importKey("jwk", { kty, crv, x, y, d }, { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const publicRaw = new Uint8Array([4, ...fromB64u(x), ...fromB64u(y)]);
  const kid = toB64u(new Uint8Array(await crypto.subtle.digest("SHA-256", publicRaw)).slice(0, 9));
  cached = { source: env.KEYBOX_PRIVATE_JWK, privateKey, publicKey: toB64u(publicRaw), kid };
  return cached;
}

export async function publicKeyInfo(env) {
  const { kid, publicKey } = await loadKeys(env);
  return { v: 2, kid, publicKey, now: Date.now() };
}

export async function openKey(request, env, header = "x-encrypted-key") {
  const sealed = request.headers.get(header);
  if (!sealed) throw new KeyBoxError("NO_KEY", "API 키를 등록해 주세요.");
  const keys = await loadKeys(env);
  const [version, kid, epk, iv, ciphertext, ...extra] = sealed.split(".");
  if (version === "v2" && kid !== keys.kid) {
    throw new KeyBoxError("KEY_ROTATED", "보안 키가 바뀌었어요. API 키를 다시 등록해 주세요.");
  }
  let payload;
  try {
    if (version !== "v2" || extra.length) throw new Error("형식");
    const peer = await crypto.subtle.importKey("raw", fromB64u(epk), { name: "ECDH", namedCurve: "P-256" }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, keys.privateKey, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const aes = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: fromB64u(epk), info: utf8.encode(INFO) },
      material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]
    );
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64u(iv), additionalData: utf8.encode(`${INFO}|${kid}`) },
      aes, fromB64u(ciphertext)
    );
    payload = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new KeyBoxError("BAD_KEY_BOX", "저장된 키를 풀지 못했어요. API 키를 다시 등록해 주세요.");
  }
  const age = Date.now() - payload.iat;
  if (typeof payload.iat !== "number" || age < -CLOCK_SKEW_MS || age > SEALED_KEY_MAX_AGE_MS) {
    throw new KeyBoxError("KEY_EXPIRED", "등록한 지 30일이 지났어요. API 키를 다시 등록해 주세요.");
  }
  // 헤더에 넣을 수 없는 글자(줄바꿈, 한글 등)는 여기서 거른다.
  const key = typeof payload.key === "string" ? payload.key.trim() : "";
  if (!/^[\x21-\x7e]{1,512}$/.test(key)) throw new KeyBoxError("NO_KEY", "API 키 형식이 맞지 않아요. 다시 등록해 주세요.");
  return key;
}

// ── 요약·문제를 맡길 다른 AI(선택) ──
// PDF 읽기는 Upstage만 하므로 Upstage 키(x-encrypted-key)는 늘 필요하다.
// 요약과 문제를 Claude나 GPT에 맡기려면 그 키도 같은 방식으로 봉인해 x-chat-key로 보낸다. 없으면 Solar가 한다.
export const CHAT_PROVIDERS = {
  claude: { name: "Claude", models: ["claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5"] },
  gpt: { name: "GPT", models: ["gpt-5", "gpt-5-mini"] }
};

export async function openChatKey(request, env) {
  const provider = request.headers.get("x-chat-provider");
  if (!provider || provider === "solar") return null;
  const info = CHAT_PROVIDERS[provider];
  if (!info) throw new KeyBoxError("CHAT_PROVIDER", "고른 AI를 알 수 없어요. 상태창에서 다시 골라 주세요.");
  const model = request.headers.get("x-chat-model") || info.models[0];
  if (!info.models.includes(model)) throw new KeyBoxError("CHAT_MODEL", `${info.name} 모델을 다시 골라 주세요.`);
  try {
    return { provider, model, key: await openKey(request, env, "x-chat-key") };
  } catch (error) {
    if (!(error instanceof KeyBoxError)) throw error;
    // 화면은 CHAT_로 시작하는 code를 받으면 Upstage 키는 두고 이 키만 다시 받는다.
    throw new KeyBoxError(`CHAT_${error.code}`, `${info.name} 키를 다시 등록해 주세요.`);
  }
}
