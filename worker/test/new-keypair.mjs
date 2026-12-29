// 키 쌍을 만들어 개인키 JWK를 표준 출력으로 낸다. 화면에 찍지 말고 바로 넘긴다:
//   node test/new-keypair.mjs | npx wrangler secret put KEYBOX_PRIVATE_JWK
const { privateKey } = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
process.stdout.write(JSON.stringify({ kty, crv, x, y, d }));
