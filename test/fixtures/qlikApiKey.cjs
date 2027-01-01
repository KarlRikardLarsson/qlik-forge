/** Payload shaped like a real Qlik Cloud API key. Real keys never carry the tenant host. */
const QLIK_API_KEY_PAYLOAD = {
  aud: "qlik.api",
  iss: "qlik.api/api-keys",
  sub: "user-1",
  subType: "user",
  tenantId: "tenant-1",
  jti: "key-1",
  exp: 2_000_000_000,
};

/** Unsigned JWT with the real Qlik API key payload. `overrides` replace individual claims. */
function qlikApiKeyJwt(overrides = {}) {
  const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ ...QLIK_API_KEY_PAYLOAD, ...overrides })).toString("base64url");
  return `${header}.${payload}.sig`;
}

module.exports = { QLIK_API_KEY_PAYLOAD, qlikApiKeyJwt };
