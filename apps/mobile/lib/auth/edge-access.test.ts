import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";
import { deferred } from "@rakazo/core/test-async";
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const getRandomBytesAsyncMock = vi.fn(
  async (byteCount: number) => new Uint8Array(nodeRandomBytes(byteCount)),
);
const digestStringAsyncMock = vi.fn(
  async (_algorithm: string, data: string, options?: { encoding?: string }) =>
    createHash("sha256")
      .update(data, "utf8")
      .digest(options?.encoding === "hex" ? "hex" : "base64"),
);

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64", HEX: "hex" },
  getRandomBytesAsync: (byteCount: number) => getRandomBytesAsyncMock(byteCount),
  digestStringAsync: (algorithm: string, data: string, options?: { encoding?: string }) =>
    digestStringAsyncMock(algorithm, data, options),
}));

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
    getRandomBytesAsyncMock.mockClear();
    digestStringAsyncMock.mockClear();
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

  it("matches the RFC 7636 Appendix B S256 PKCE test vector using native expo-crypto without Web Crypto globals", async () => {
    const originalCrypto = globalThis.crypto;
    const mathRandomSpy = vi.spyOn(Math, "random");
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    try {
      const rfcVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
      const rfcExpectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
      expect(await derivePkceChallenge(rfcVerifier)).toBe(rfcExpectedChallenge);

      const state = await createAuthState();
      const verifier = await createPkceVerifier();
      const challenge = await derivePkceChallenge(verifier);
      expect(state).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(challenge).toBe(createHash("sha256").update(verifier, "utf8").digest("base64url"));
      expect(getRandomBytesAsyncMock).toHaveBeenCalledWith(24);
      expect(getRandomBytesAsyncMock).toHaveBeenCalledWith(32);
      expect(digestStringAsyncMock).toHaveBeenCalledWith("SHA-256", rfcVerifier, {
        encoding: "base64",
      });
      expect(mathRandomSpy).not.toHaveBeenCalled();
    } finally {
      mathRandomSpy.mockRestore();
      Object.defineProperty(globalThis, "crypto", {
        value: originalCrypto,
        configurable: true,
        writable: true,
      });
    }
  });

  it("completes PKCE ASWebAuthenticationSession / Custom Tabs flow, exchanges code over HTTPS, stores in SecureStore, and never logs credentials", async () => {
    const validJwt = makeJwt(Math.floor(Date.now() / 1_000) + 3_600);
    const consoleSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let capturedChallenge = "";
    const authCode = "single_use_code_123456";
    try {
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
            url: `${EDGE_ACCESS_CALLBACK_URL}?code=${authCode}&state=${state}`,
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
          expect(body.code).toBe(authCode);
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

      const allConsole = [
        ...consoleSpy.mock.calls,
        ...warnSpy.mock.calls,
        ...errorSpy.mock.calls,
      ].join(" ");
      expect(allConsole).not.toContain(validJwt);
      expect(allConsole).not.toContain(authCode);
    } finally {
      consoleSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("prevents duplicate concurrent sign-in requests and handles browser cancel or exchange rejection", async () => {
    const browserSession = deferred<{ type: string; url?: string }>();
    const openAuthSession = vi.fn(() => browserSession.promise);

    const first = startEdgeAccessSignIn(API_BASE, { openAuthSession });
    const second = startEdgeAccessSignIn(API_BASE, { openAuthSession });
    expect(await second).toBe(false);

    browserSession.resolve({ type: "cancel" });
    expect(await first).toBe(false);
    expect(openAuthSession).toHaveBeenCalledTimes(1);

    // Exchange HTTP 401 rejection returns false and does not store a session.
    const rejected = await startEdgeAccessSignIn(API_BASE, {
      openAuthSession: async (url) => {
        const state = new URL(url).searchParams.get("state")!;
        return {
          type: "success",
          url: `${EDGE_ACCESS_CALLBACK_URL}?code=single_use_code_999999&state=${state}`,
        };
      },
      fetchImpl: async () => new Response(JSON.stringify({ error: "expired" }), { status: 401 }),
    });
    expect(rejected).toBe(false);
    expect(currentEdgeAccessSession()).toBeNull();
  });

  it("rejects state mismatch, wrong callback scheme, raw tokens in callback URLs, expired tokens, and malformed header injection tokens", async () => {
    const validJwt = makeJwt(Math.floor(Date.now() / 1_000) + 3_600);
    expect(
      extractEdgeAccessCallbackCode(
        `${EDGE_ACCESS_CALLBACK_URL}?code=single_use_code_123456&state=wrong`,
        "expected",
      ),
    ).toBeNull();

    expect(
      extractEdgeAccessCallbackCode(
        "https://evil.example/access-callback?code=single_use_code_123456&state=expected",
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
});
