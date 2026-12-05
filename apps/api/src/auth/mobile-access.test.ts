import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { mountMobileAccessRoutes } from "./mobile-access.js";

const REDIRECT_URI = "sedaai://access-callback";
const TEAM_ISSUER = "https://example.cloudflareaccess.com";
const AUD = "fixture-audience";

function makeRsaFixture() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  jwk.kid = "key-1";
  jwk.use = "sig";
  jwk.alg = "RS256";
  return { jwk, privateKey };
}

function signCfJwt(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  claims: Record<string, unknown>,
  kid = "key-1",
): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString(
    "base64url",
  );
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signingInput = `${header}.${payload}`;
  const signature = sign("RSA-SHA256", Buffer.from(signingInput, "ascii"), privateKey).toString(
    "base64url",
  );
  return `${signingInput}.${signature}`;
}

function pkcePair() {
  const verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url");
  return { verifier, challenge };
}

describe("mobile-access PKCE handoff", () => {
  it("issues a single-use PKCE authorization code without exposing the CF JWT in the redirect URL", async () => {
    const { jwk, privateKey } = makeRsaFixture();
    const currentMs = 1_700_000_000_000;
    const app = new Hono();
    mountMobileAccessRoutes(app, {
      cfAccessTeamDomain: "example",
      cfAccessAud: AUD,
      now: () => currentMs,
      fetchImpl: async (url) => {
        expect(url).toBe(`${TEAM_ISSUER}/cdn-cgi/access/certs`);
        return Response.json({ keys: [jwk] });
      },
    });

    const cfJwt = signCfJwt(privateKey, {
      iss: TEAM_ISSUER,
      aud: [AUD],
      exp: Math.floor(currentMs / 1_000) + 3_600,
      nbf: Math.floor(currentMs / 1_000) - 10,
      sub: "user-1",
    });

    const { verifier, challenge } = pkcePair();
    const state = "state-value-1234567890";
    const handoffUrl = new URL("https://app.example.test/api/auth/mobile-access/handoff");
    handoffUrl.searchParams.set("state", state);
    handoffUrl.searchParams.set("code_challenge", challenge);
    handoffUrl.searchParams.set("code_challenge_method", "S256");
    handoffUrl.searchParams.set("redirect_uri", REDIRECT_URI);

    const handoffRes = await app.request(handoffUrl.toString(), {
      headers: { cookie: `CF_Authorization=${cfJwt}` },
    });
    expect(handoffRes.status).toBe(302);
    expect(handoffRes.headers.get("cache-control")).toBe("no-store");

    const location = handoffRes.headers.get("location")!;
    expect(location).toBeTruthy();
    expect(location).not.toContain(cfJwt);
    const parsedCallback = new URL(location);
    expect(`${parsedCallback.protocol}//${parsedCallback.host}`).toBe(REDIRECT_URI);
    expect(parsedCallback.searchParams.get("state")).toBe(state);
    const code = parsedCallback.searchParams.get("code")!;
    expect(code.length).toBeGreaterThanOrEqual(16);

    const exchangeRes = await app.request(
      "https://app.example.test/api/auth/mobile-access/exchange",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          code_verifier: verifier,
          redirect_uri: REDIRECT_URI,
        }),
      },
    );
    expect(exchangeRes.status).toBe(200);
    expect(exchangeRes.headers.get("cache-control")).toBe("no-store");
    const exchangeBody = (await exchangeRes.json()) as { token: string; expiresAtMs: number };
    expect(exchangeBody.token).toBe(cfJwt);

    // Replaying the same authorization code must fail.
    const replayRes = await app.request(
      "https://app.example.test/api/auth/mobile-access/exchange",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          code_verifier: verifier,
          redirect_uri: REDIRECT_URI,
        }),
      },
    );
    expect(replayRes.status).toBe(401);
  });

  it.each(["null", "[]", '["code"]', '"code"', "42", "true", "{"])(
    "rejects an invalid JSON body (%s) without caching",
    async (body) => {
      const app = new Hono();
      mountMobileAccessRoutes(app, { cfAccessTeamDomain: "example", cfAccessAud: AUD });
      const result = await app.request("/api/auth/mobile-access/exchange", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(result.status).toBe(400);
      expect(result.headers.get("cache-control")).toBe("no-store");
    },
  );

  it("rejects a JWT that expires before the authorization code", async () => {
    const { jwk, privateKey } = makeRsaFixture();
    let currentMs = 1_700_000_000_000;
    const expiresAtMs = currentMs + 1_000;
    const app = new Hono();
    mountMobileAccessRoutes(app, {
      cfAccessTeamDomain: "example",
      cfAccessAud: AUD,
      now: () => currentMs,
      fetchImpl: async () => Response.json({ keys: [jwk] }),
    });
    const cfJwt = signCfJwt(privateKey, {
      iss: TEAM_ISSUER,
      aud: AUD,
      exp: expiresAtMs / 1_000,
    });
    const { verifier, challenge } = pkcePair();
    const query = new URLSearchParams({
      state: "state-value-1234567890",
      code_challenge: challenge,
      code_challenge_method: "S256",
      redirect_uri: REDIRECT_URI,
    });
    const handoff = await app.request(`/api/auth/mobile-access/handoff?${query}`, {
      headers: { "cf-access-jwt-assertion": cfJwt },
    });
    expect(handoff.status).toBe(302);
    const code = new URL(handoff.headers.get("location")!).searchParams.get("code");
    currentMs = expiresAtMs;
    const exchange = await app.request("/api/auth/mobile-access/exchange", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: REDIRECT_URI }),
    });
    expect(exchange.status).toBe(401);
    expect(exchange.headers.get("cache-control")).toBe("no-store");
  });

  it("supports the legacy /auth/mobile-access-handoff path", async () => {
    const { jwk, privateKey } = makeRsaFixture();
    const currentMs = 1_700_000_000_000;
    const app = new Hono();
    mountMobileAccessRoutes(app, {
      cfAccessTeamDomain: "example",
      cfAccessAud: AUD,
      now: () => currentMs,
      fetchImpl: async () => Response.json({ keys: [jwk] }),
    });
    const cfJwt = signCfJwt(privateKey, {
      iss: TEAM_ISSUER,
      aud: AUD,
      exp: Math.floor(currentMs / 1_000) + 3_600,
    });
    const { challenge } = pkcePair();
    const url = `https://app.example.test/auth/mobile-access-handoff?state=state-value-1234567890&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
    const res = await app.request(url, {
      headers: { "cf-access-jwt-assertion": cfJwt },
    });
    expect(res.status).toBe(302);
  });

  it("rejects invalid issuer, audience, expiration, callback destination, and PKCE verifier", async () => {
    const { jwk, privateKey } = makeRsaFixture();
    let currentMs = 1_700_000_000_000;
    const app = new Hono();
    mountMobileAccessRoutes(app, {
      cfAccessTeamDomain: "example",
      cfAccessAud: AUD,
      now: () => currentMs,
      fetchImpl: async () => Response.json({ keys: [jwk] }),
    });
    const { challenge } = pkcePair();
    const baseQuery = `state=state-value-1234567890&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;

    // Open redirect attempt
    const badRedirect = await app.request(
      `https://app.example.test/api/auth/mobile-access/handoff?state=state-value-1234567890&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=https://evil.example/cb`,
    );
    expect(badRedirect.status).toBe(400);

    const badSignature = signCfJwt(makeRsaFixture().privateKey, {
      iss: TEAM_ISSUER,
      aud: AUD,
      exp: Math.floor(currentMs / 1_000) + 3_600,
    });
    const invalid = await app.request(`/api/auth/mobile-access/handoff?${baseQuery}`, {
      headers: { "cf-access-jwt-assertion": badSignature },
    });
    expect(invalid.status).toBe(401);

    // Wrong issuer
    const wrongIss = signCfJwt(privateKey, {
      iss: "https://other.cloudflareaccess.com",
      aud: AUD,
      exp: Math.floor(currentMs / 1_000) + 3_600,
    });
    expect(
      (
        await app.request(`https://app.example.test/api/auth/mobile-access/handoff?${baseQuery}`, {
          headers: { "cf-access-jwt-assertion": wrongIss },
        })
      ).status,
    ).toBe(401);

    // Wrong audience
    const wrongAud = signCfJwt(privateKey, {
      iss: TEAM_ISSUER,
      aud: "wrong-aud",
      exp: Math.floor(currentMs / 1_000) + 3_600,
    });
    expect(
      (
        await app.request(`https://app.example.test/api/auth/mobile-access/handoff?${baseQuery}`, {
          headers: { "cf-access-jwt-assertion": wrongAud },
        })
      ).status,
    ).toBe(401);

    // Expired JWT
    const expiredJwt = signCfJwt(privateKey, {
      iss: TEAM_ISSUER,
      aud: AUD,
      exp: Math.floor(currentMs / 1_000) - 5,
    });
    expect(
      (
        await app.request(`https://app.example.test/api/auth/mobile-access/handoff?${baseQuery}`, {
          headers: { "cf-access-jwt-assertion": expiredJwt },
        })
      ).status,
    ).toBe(401);

    // Wrong PKCE verifier invalidates the code on first attempt
    const validJwt = signCfJwt(privateKey, {
      iss: TEAM_ISSUER,
      aud: AUD,
      exp: Math.floor(currentMs / 1_000) + 3_600,
    });
    const handoffRes = await app.request(
      `https://app.example.test/api/auth/mobile-access/handoff?${baseQuery}`,
      { headers: { "cf-access-jwt-assertion": validJwt } },
    );
    const code = new URL(handoffRes.headers.get("location")!).searchParams.get("code")!;

    const wrongVerifierRes = await app.request(
      "https://app.example.test/api/auth/mobile-access/exchange",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          code_verifier: "wrong-verifier-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          redirect_uri: REDIRECT_URI,
        }),
      },
    );
    expect(wrongVerifierRes.status).toBe(401);

    // Even with the right verifier afterwards, the invalidated code cannot be reused.
    const afterWrongRes = await app.request(
      "https://app.example.test/api/auth/mobile-access/exchange",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code,
          code_verifier: pkcePair().verifier,
          redirect_uri: REDIRECT_URI,
        }),
      },
    );
    expect(afterWrongRes.status).toBe(401);

    // Expired authorization code
    const handoffRes2 = await app.request(
      `https://app.example.test/api/auth/mobile-access/handoff?${baseQuery}`,
      { headers: { "cf-access-jwt-assertion": validJwt } },
    );
    const code2 = new URL(handoffRes2.headers.get("location")!).searchParams.get("code")!;
    currentMs += 61_000;
    const expiredCodeRes = await app.request(
      "https://app.example.test/api/auth/mobile-access/exchange",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: code2,
          code_verifier: pkcePair().verifier,
          redirect_uri: REDIRECT_URI,
        }),
      },
    );
    expect(expiredCodeRes.status).toBe(401);
  });

  it("fails closed when CF_ACCESS_TEAM_DOMAIN or CF_ACCESS_AUD is missing and allows only one concurrent exchange", async () => {
    const unconfigured = new Hono();
    mountMobileAccessRoutes(unconfigured, {});
    const { verifier, challenge } = pkcePair();
    expect(
      (
        await unconfigured.request(
          `https://app.example.test/api/auth/mobile-access/handoff?state=state-value-1234567890&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`,
        )
      ).status,
    ).toBe(503);
    expect(
      (
        await unconfigured.request("https://app.example.test/api/auth/mobile-access/exchange", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code: "single_use_code_123456",
            code_verifier: verifier,
            redirect_uri: REDIRECT_URI,
          }),
        })
      ).status,
    ).toBe(503);

    const { jwk, privateKey } = makeRsaFixture();
    const currentMs = 1_700_000_000_000;
    const app = new Hono();
    mountMobileAccessRoutes(app, {
      cfAccessTeamDomain: "example",
      cfAccessAud: AUD,
      now: () => currentMs,
      fetchImpl: async () => Response.json({ keys: [jwk] }),
    });
    const cfJwt = signCfJwt(privateKey, {
      iss: TEAM_ISSUER,
      aud: AUD,
      exp: Math.floor(currentMs / 1_000) + 3_600,
    });
    const handoffRes = await app.request(
      `https://app.example.test/api/auth/mobile-access/handoff?state=state-value-1234567890&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`,
      { headers: { "cf-access-jwt-assertion": cfJwt } },
    );
    const code = new URL(handoffRes.headers.get("location")!).searchParams.get("code")!;

    const [r1, r2] = await Promise.all([
      app.request("https://app.example.test/api/auth/mobile-access/exchange", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: REDIRECT_URI }),
      }),
      app.request("https://app.example.test/api/auth/mobile-access/exchange", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: REDIRECT_URI }),
      }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 401]);
  });
});
