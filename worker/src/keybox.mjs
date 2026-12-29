// 사용자의 Upstage 키를 암호문으로만 받는다.
// 브라우저가 일회용 ECDH(P-256) 키를 만들고, Worker 공개키와 합의한 비밀로 AES-GCM 암호화를 한다.
// 헤더: x-encrypted-key: v1.<kid>.<일회용 공개키>.<iv>.<암호문>   (각 칸은 base64url)
// 암호문은 주소(pathname)에 묶이고 5분이 지나면 쓸 수 없다. 5분 안의 재전송까지 막지는 않는다.
// 푼 키는 요청을 처리하는 동안 메모리에만 있다. 저장하거나 로그에 남기지 않는다.
const MAX_AGE_MS = 5 * 60_000;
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
  return { v: 1, kid, publicKey, now: Date.now() };
}

export async function openKey(request, env) {
  const sealed = request.headers.get("x-encrypted-key");
  if (!sealed) throw new KeyBoxError("NO_KEY", "API 키가 전달되지 않았어요. 업로드 화면에서 키를 저장해 주세요.");
  const keys = await loadKeys(env);
  const [version, kid, epk, iv, ciphertext, ...extra] = sealed.split(".");
  if (version === "v1" && kid !== keys.kid) {
    throw new KeyBoxError("KEY_ROTATED", "보안 키가 바뀌었어요. 화면을 새로고침한 뒤 다시 시도해 주세요.");
  }
  let payload;
  try {
    if (version !== "v1" || extra.length) throw new Error("형식");
    const peer = await crypto.subtle.importKey("raw", fromB64u(epk), { name: "ECDH", namedCurve: "P-256" }, false, []);
    const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: peer }, keys.privateKey, 256);
    const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const aes = await crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: fromB64u(epk), info: utf8.encode("solar-quiz-key-v1") },
      material, { name: "AES-GCM", length: 256 }, false, ["decrypt"]
    );
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64u(iv), additionalData: utf8.encode(`${kid}|${new URL(request.url).pathname}`) },
      aes, fromB64u(ciphertext)
    );
    payload = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new KeyBoxError("BAD_KEY_BOX", "암호화된 키를 풀지 못했어요. 화면을 새로고침한 뒤 다시 시도해 주세요.");
  }
  if (typeof payload.ts !== "number" || Math.abs(Date.now() - payload.ts) > MAX_AGE_MS) {
    throw new KeyBoxError("KEY_EXPIRED", "요청이 너무 오래됐어요. 다시 시도해 주세요.");
  }
  // 헤더에 넣을 수 없는 글자(줄바꿈, 한글 등)는 여기서 거른다.
  const key = typeof payload.key === "string" ? payload.key.trim() : "";
  if (!/^[\x21-\x7e]{1,512}$/.test(key)) throw new KeyBoxError("NO_KEY", "API 키 형식이 맞지 않아요. 키를 다시 저장해 주세요.");
  return key;
}
