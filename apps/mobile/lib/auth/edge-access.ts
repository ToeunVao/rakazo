import * as SecureStore from "expo-secure-store";

const EDGE_ACCESS_KEY = "seda.edge_access_session";
const ACCESS_CALLBACK_SCHEME = "sedaai:";
const ACCESS_CALLBACK_HOST = "access-callback";
export const EDGE_ACCESS_CALLBACK_URL = `${ACCESS_CALLBACK_SCHEME}//${ACCESS_CALLBACK_HOST}`;
/** Path on the protected origin that issues a short-lived PKCE authorization code. */
export const EDGE_ACCESS_HANDOFF_PATH = "/api/auth/mobile-access/handoff";
/** Path on the protected origin that exchanges a PKCE code + verifier for the edge session. */
export const EDGE_ACCESS_EXCHANGE_PATH = "/api/auth/mobile-access/exchange";

/** Refresh margin so near-expired tokens prompt renewal before failing mid-request. */
const EXPIRY_SKEW_MS = 60_000;
const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

export class EdgeAccessRequiredError extends Error {
  constructor(message = "Edge access verification required") {
    super(message);
    this.name = "EdgeAccessRequiredError";
  }
}

export interface EdgeAccessSession {
  apiBase: string;
  token: string;
  expiresAtMs: number | null;
}

let cached: EdgeAccessSession | null = null;
let authInFlight = false;

function base64ToBase64Url(base64: string): string {
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Pure-TS RFC 4648 base64url encoder with no reliance on `btoa` or Node `Buffer` (Hermes-safe). */
function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]! +
      BASE64URL_ALPHABET[n & 63]!;
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i]! << 16;
    out += BASE64URL_ALPHABET[(n >>> 18) & 63]! + BASE64URL_ALPHABET[(n >>> 12) & 63]!;
  } else if (rem === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out +=
      BASE64URL_ALPHABET[(n >>> 18) & 63]! +
      BASE64URL_ALPHABET[(n >>> 12) & 63]! +
      BASE64URL_ALPHABET[(n >>> 6) & 63]!;
  }
  return out;
}

/** Pure-TS base64url UTF-8 decoder with no reliance on `atob` or Node `Buffer` (Hermes-safe). */
function decodeBase64UrlUtf8(input: string): string | null {
  const clean = input.replace(/=+$/g, "");
  if (!clean || clean.length % 4 === 1) return null;
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < clean.length; i += 1) {
    const value = BASE64URL_ALPHABET.indexOf(clean[i]!);
    if (value < 0) return null;
    buffer = (buffer << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 0xff);
    }
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  try {
    return decodeURIComponent(escape(binary));
  } catch {
    return binary;
  }
}

/**
 * Pure base64url decode for reading the unverified JWT `exp` claim strictly for client-side
 * expiration scheduling. Authorization is always enforced server-side and at the edge.
 */
export function parseJwtExpiryMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const decoded = decodeBase64UrlUtf8(parts[1]);
    if (!decoded) return null;
    const payload = JSON.parse(decoded) as { exp?: unknown };
    return typeof payload.exp === "number" && Number.isFinite(payload.exp)
      ? payload.exp * 1_000
      : null;
  } catch {
    return null;
  }
}

export function isValidAccessTokenFormat(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 8_192) return false;
  // Reject header/cookie injection characters and require three base64url JWT segments.
  return /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed);
}

export function isEdgeAccessExpired(
  session: Pick<EdgeAccessSession, "expiresAtMs"> | null,
  nowMs = Date.now(),
): boolean {
  if (!session) return true;
  if (session.expiresAtMs === null) return false;
  return nowMs >= session.expiresAtMs - EXPIRY_SKEW_MS;
}

/**
 * Detects an edge access challenge (302 redirect to an access login page, opaque redirect, or
 * `www-authenticate` edge challenge header) without exposing any hostname to the UI.
 */
export function isEdgeAccessChallengeResponse(
  response: Pick<Response, "status" | "headers"> & { type?: string },
): boolean {
  if (response.type === "opaqueredirect") return true;
  const wwwAuth = response.headers.get("www-authenticate") ?? "";
  if (/cloudflare-access/i.test(wwwAuth)) return true;
  if (response.status === 302 || response.status === 301 || response.status === 307) {
    const location = response.headers.get("location") ?? "";
    if (/\/cdn-cgi\/access\/login\//i.test(location)) return true;
  }
  return false;
}

/**
 * Returns the edge access headers for `url` ONLY when the request targets the exact origin of
 * `apiBase` and the stored session is still valid. Never attaches credentials to other origins.
 */
export function edgeAccessHeadersForUrl(
  url: string,
  apiBase: string,
  nowMs = Date.now(),
): Record<string, string> {
  if (!cached || cached.apiBase !== apiBase || isEdgeAccessExpired(cached, nowMs)) return {};
  try {
    if (new URL(url).origin !== new URL(apiBase).origin) return {};
  } catch {
    return {};
  }
  return {
    cookie: `CF_Authorization=${cached.token}`,
    "cf-access-jwt-assertion": cached.token,
  };
}

export function currentEdgeAccessSession(nowMs = Date.now()): EdgeAccessSession | null {
  if (!cached || isEdgeAccessExpired(cached, nowMs)) return null;
  return cached;
}

export async function loadEdgeAccessSession(apiBase: string): Promise<EdgeAccessSession | null> {
  cached = null;
  let stored: string | null = null;
  try {
    stored = await SecureStore.getItemAsync(EDGE_ACCESS_KEY);
  } catch {
    return null;
  }
  if (!stored) return null;
  try {
    const parsed = JSON.parse(stored) as {
      apiBase?: unknown;
      token?: unknown;
      expiresAtMs?: unknown;
    };
    if (
      parsed.apiBase === apiBase &&
      typeof parsed.token === "string" &&
      isValidAccessTokenFormat(parsed.token)
    ) {
      const expiresAtMs =
        typeof parsed.expiresAtMs === "number"
          ? parsed.expiresAtMs
          : parseJwtExpiryMs(parsed.token);
      const session: EdgeAccessSession = { apiBase, token: parsed.token, expiresAtMs };
      if (!isEdgeAccessExpired(session)) {
        cached = session;
        return session;
      }
      await clearEdgeAccessSession();
    }
  } catch {
    // Ignore malformed SecureStore values rather than sending invalid headers.
  }
  return null;
}

export async function saveEdgeAccessSession(apiBase: string, token: string): Promise<boolean> {
  const trimmed = token.trim();
  if (!isValidAccessTokenFormat(trimmed)) return false;
  const session: EdgeAccessSession = {
    apiBase,
    token: trimmed,
    expiresAtMs: parseJwtExpiryMs(trimmed),
  };
  if (isEdgeAccessExpired(session)) return false;
  try {
    await SecureStore.setItemAsync(EDGE_ACCESS_KEY, JSON.stringify(session));
    cached = session;
    return true;
  } catch {
    return false;
  }
}

export async function clearEdgeAccessSession(): Promise<void> {
  cached = null;
  try {
    await SecureStore.deleteItemAsync(EDGE_ACCESS_KEY);
  } catch {
    // Best-effort clear when SecureStore is unavailable.
  }
}

async function secureRandomBytes(length: number): Promise<Uint8Array> {
  const Crypto = await import("expo-crypto");
  const bytes = await Crypto.getRandomBytesAsync(length);
  if (bytes.length !== length) {
    throw new Error("Secure random generator returned unexpected length");
  }
  return bytes;
}

export async function createAuthState(): Promise<string> {
  return bytesToBase64Url(await secureRandomBytes(24));
}

export async function createPkceVerifier(): Promise<string> {
  return bytesToBase64Url(await secureRandomBytes(32));
}

export async function derivePkceChallenge(verifier: string): Promise<string> {
  const Crypto = await import("expo-crypto");
  const digestBase64 = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    verifier,
    { encoding: Crypto.CryptoEncoding.BASE64 },
  );
  return base64ToBase64Url(digestBase64);
}

/**
 * Parses a deep-link callback URL (`sedaai://access-callback?code=...&state=...`), verifying
 * the CSRF `state`, rejecting any URL that carries a raw token, and extracting the single-use code.
 */
export function extractEdgeAccessCallbackCode(
  callbackUrl: string,
  expectedState: string,
): string | null {
  try {
    const parsed = new URL(callbackUrl);
    if (parsed.protocol !== ACCESS_CALLBACK_SCHEME || parsed.host !== ACCESS_CALLBACK_HOST) {
      return null;
    }
    const queryParams = new URLSearchParams(parsed.search);
    const fragmentParams = new URLSearchParams(
      parsed.hash.startsWith("#") ? parsed.hash.slice(1) : "",
    );
    // Never accept reusable edge tokens passed through custom URL schemes.
    if (queryParams.has("token") || fragmentParams.has("token")) return null;
    if (queryParams.get("state") !== expectedState) return null;
    const code = (queryParams.get("code") ?? "").trim();
    if (code.length < 16 || code.length > 256) return null;
    return code;
  } catch {
    return null;
  }
}

/**
 * Launches the system browser (`ASWebAuthenticationSession` on iOS, Android Custom Tabs on Android)
 * so the user authenticates with the edge access provider using real browser security chrome
 * (supporting SSO, Passkeys, and Google OAuth), receives a short-lived single-use authorization code
 * via `sedaai://access-callback`, exchanges it with the PKCE verifier over HTTPS, and stores the
 * verified session token in platform-native SecureStore.
 */
export async function startEdgeAccessSignIn(
  apiBase: string,
  options?: {
    openAuthSession?: (url: string, redirectUrl: string) => Promise<{ type: string; url?: string }>;
    fetchImpl?: typeof fetch;
  },
): Promise<boolean> {
  if (authInFlight) return false;
  authInFlight = true;
  try {
    const state = await createAuthState();
    const codeVerifier = await createPkceVerifier();
    const codeChallenge = await derivePkceChallenge(codeVerifier);

    const handoffUrl = new URL(EDGE_ACCESS_HANDOFF_PATH, apiBase);
    handoffUrl.searchParams.set("state", state);
    handoffUrl.searchParams.set("code_challenge", codeChallenge);
    handoffUrl.searchParams.set("code_challenge_method", "S256");
    handoffUrl.searchParams.set("redirect_uri", EDGE_ACCESS_CALLBACK_URL);

    const openAuth =
      options?.openAuthSession ?? (await import("expo-web-browser")).openAuthSessionAsync;
    const result = await openAuth(handoffUrl.toString(), EDGE_ACCESS_CALLBACK_URL);
    if (result.type !== "success" || !result.url) return false;

    const code = extractEdgeAccessCallbackCode(result.url, state);
    if (!code) return false;

    const fetchImpl = options?.fetchImpl ?? fetch;
    const exchangeUrl = new URL(EDGE_ACCESS_EXCHANGE_PATH, apiBase);
    const response = await fetchImpl(exchangeUrl.toString(), {
      method: "POST",
      credentials: "omit",
      redirect: "manual",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        code,
        code_verifier: codeVerifier,
        redirect_uri: EDGE_ACCESS_CALLBACK_URL,
      }),
    });
    if (isEdgeAccessChallengeResponse(response) || !response.ok) return false;
    const payload = (await response.json()) as { token?: unknown };
    if (typeof payload.token !== "string") return false;
    return await saveEdgeAccessSession(apiBase, payload.token);
  } catch {
    return false;
  } finally {
    authInFlight = false;
  }
}
