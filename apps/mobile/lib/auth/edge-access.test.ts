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
  currentEdgeAccessSession,
  EDGE_ACCESS_CALLBACK_URL,
  edgeAccessHeadersForUrl,
  extractEdgeAccessCallbackToken,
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

  it("detects edge access 302 login redirects and www-authenticate challenges", () => {
    const redirect302 = new Response(null, {
      status: 302,
      headers: {
        location: "https://team.cloudflareaccess.com/cdn-cgi/access/login/ai.sedabuy.com",
      },
    });
    expect(isEdgeAccessChallengeResponse(redirect302)).toBe(true);

    const wwwChallenge = new Response(null, {
      status: 401,
      headers: { "www-authenticate": 'Cloudflare-Access resource_metadata="https://example"' },
    });
    expect(isEdgeAccessChallengeResponse(wwwChallenge)).toBe(true);

    const normal200 = new Response("{}", { status: 200 });
    expect(isEdgeAccessChallengeResponse(normal200)).toBe(false);
  });

  it("completes ASWebAuthenticationSession / Custom Tabs flow, verifies state, and stores in SecureStore", async () => {
    const validJwt = makeJwt(Math.floor(Date.now() / 1_000) + 3_600);
    const ok = await startEdgeAccessSignIn(API_BASE, {
      openAuthSession: async (url, redirectUrl) => {
        expect(redirectUrl).toBe(EDGE_ACCESS_CALLBACK_URL);
        const parsed = new URL(url);
        expect(parsed.origin).toBe(API_BASE);
        const state = parsed.searchParams.get("state")!;
        return {
          type: "success",
          url: `${EDGE_ACCESS_CALLBACK_URL}#token=${validJwt}&state=${state}`,
        };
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

  it("rejects state mismatch, expired tokens, and malformed header injection tokens", async () => {
    const validJwt = makeJwt(Math.floor(Date.now() / 1_000) + 3_600);
    expect(
      extractEdgeAccessCallbackToken(
        `${EDGE_ACCESS_CALLBACK_URL}#token=${validJwt}&state=wrong`,
        "expected",
      ),
    ).toBeNull();

    const expiredJwt = makeJwt(Math.floor(Date.now() / 1_000) - 10);
    expect(await saveEdgeAccessSession(API_BASE, expiredJwt)).toBe(false);
    expect(await saveEdgeAccessSession(API_BASE, "bad\r\nX-Injected: 1")).toBe(false);
  });
});
