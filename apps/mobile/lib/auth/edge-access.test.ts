import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    store.set(key, value);
  }),
  deleteItemAsync: vi.fn(async (key: string) => {
    store.delete(key);
  }),
}));

import {
  clearEdgeAccessSession,
  createAuthState,
  createPkceVerifier,
  currentEdgeAccessSession,
  derivePkceChallenge,
  EDGE_ACCESS_CALLBACK_URL,
  EDGE_ACCESS_EXCHANGE_PATH,
  EDGE_ACCESS_HANDOFF_PATH,
  edgeAccessHeadersForUrl,
  extractEdgeAccessCallbackCode,
  isEdgeAccessChallengeResponse,
  loadEdgeAccessSession,
  saveEdgeAccessSession,
  startEdgeAccessSignIn,
} from "./edge-access";

const API_BASE = "https://ai.sedabuy.com";

function makeJwt(expSeconds: number): string {
  const encode = (obj: object) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ exp: expSeconds, sub: "user-1" })}.signature_part`;
}

describe("edge-access mobile authentication", () => {
  beforeEach(async () => {
    store.clear();
    await clearEdgeAccessSession();
  });

  it("detects edge access 302 login redirects, opaque redirects, and www-authenticate challenges", () => {
    const redirect302 = new Response(null, {
      status: 302,
      headers: {
        location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/ai.sedabuy.com",
      },
    });
    expect(isEdgeAccessChallengeResponse(redirect302)).toBe(true);

    const opaque = { type: "opaqueredirect", status: 0, headers: new Headers() };
    expect(isEdgeAccessChallengeResponse(opaque)).toBe(true);

    const wwwChallenge = new Response(null, {
      status: 401,
      headers: { "www-authenticate": 'Cloudflare-Access resource_metadata="https://example"' },
    });
    expect(isEdgeAccessChallengeResponse(wwwChallenge)).toBe(true);

    const normal200 = new Response("{}", { status: 200 });
    expect(isEdgeAccessChallengeResponse(normal200)).toBe(false);
  });

  it("completes PKCE ASWebAuthenticationSession / Custom Tabs flow, exchanges code over HTTPS, and stores in SecureStore", async () => {
    const validJwt = makeJwt(Math.floor(Date.now() / 1_000) + 3_600);
    let capturedChallenge = "";
    const ok = await startEdgeAccessSignIn(API_BASE, {
      openAuthSession: async (url, redirectUrl) => {
        expect(redirectUrl).toBe(EDGE_ACCESS_CALLBACK_URL);
        const parsed = new URL(url);
        expect(parsed.origin).toBe(API_BASE);
        expect(parsed.pathname).toBe(EDGE_ACCESS_HANDOFF_PATH);
        expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
        expect(parsed.searchParams.get("redirect_uri")).toBe(EDGE_ACCESS_CALLBACK_URL);
        capturedChallenge = parsed.searchParams.get("code_challenge")!;
        const state = parsed.searchParams.get("state")!;
        return {
          type: "success",
          url: `${EDGE_ACCESS_CALLBACK_URL}?code=single_use_code_123456&state=${state}`,
        };
      },
      fetchImpl: async (input, init) => {
        expect(String(input)).toBe(`${API_BASE}${EDGE_ACCESS_EXCHANGE_PATH}`);
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body)) as {
          code: string;
          code_verifier: string;
          redirect_uri: string;
        };
        expect(body.code).toBe("single_use_code_123456");
        expect(body.redirect_uri).toBe(EDGE_ACCESS_CALLBACK_URL);
        const expectedChallenge = createHash("sha256")
          .update(body.code_verifier, "utf8")
          .digest("base64url");
        expect(expectedChallenge).toBe(capturedChallenge);
        return Response.json({ token: validJwt });
      },
    });

    expect(ok).toBe(true);
    expect(currentEdgeAccessSession()?.token).toBe(validJwt);

    // Headers attach only to the exact configured origin, never to another host.
    expect(edgeAccessHeadersForUrl(`${API_BASE}/rpc/me`, API_BASE)).toEqual({
      cookie: `CF_Authorization=${validJwt}`,
      "cf-access-jwt-assertion": validJwt,
    });
    expect(edgeAccessHeadersForUrl("https://evil.example/rpc/me", API_BASE)).toEqual({});

    // Reloading from SecureStore restores the session.
    const reloaded = await loadEdgeAccessSession(API_BASE);
    expect(reloaded?.token).toBe(validJwt);

    // Logout clears both memory and SecureStore.
    await clearEdgeAccessSession();
    expect(currentEdgeAccessSession()).toBeNull();
    expect(edgeAccessHeadersForUrl(`${API_BASE}/rpc/me`, API_BASE)).toEqual({});
  });

  it("rejects state mismatch, raw tokens in callback URLs, expired tokens, and malformed header injection tokens", async () => {
    const validJwt = makeJwt(Math.floor(Date.now() / 1_000) + 3_600);
    expect(
      extractEdgeAccessCallbackCode(
        `${EDGE_ACCESS_CALLBACK_URL}?code=single_use_code_123456&state=wrong`,
        "expected",
      ),
    ).toBeNull();

    // Never allow reusable tokens in custom URL scheme callbacks.
    expect(
      extractEdgeAccessCallbackCode(
        `${EDGE_ACCESS_CALLBACK_URL}#token=${validJwt}&state=expected`,
        "expected",
      ),
    ).toBeNull();

    const expiredJwt = makeJwt(Math.floor(Date.now() / 1_000) - 10);
    expect(await saveEdgeAccessSession(API_BASE, expiredJwt)).toBe(false);
    expect(await saveEdgeAccessSession(API_BASE, "bad\r\nX-Injected: 1")).toBe(false);
  });

  it("generates CSPRNG state and PKCE verifier/challenge without Math.random", async () => {
    const state = createAuthState();
    const verifier = createPkceVerifier();
    const challenge = await derivePkceChallenge(verifier);
    expect(state.length).toBeGreaterThanOrEqual(24);
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash("sha256").update(verifier, "utf8").digest("base64url"));
  });
});
