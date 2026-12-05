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

/**
 * Pure base64url decode for reading the unverified JWT `exp` claim strictly for client-side
 * expiration scheduling. Authorization is always enforced server-side and at the edge.
 */
export function parseJwtExpiryMs(token: string): number | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=");
    const decoded =
      typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("utf8");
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

function randomBytes(length: number): Uint8Array {
  if (typeof globalThis.crypto?.getRandomValues !== "function") {
    throw new Error("Secure random generator is unavailable");
  }
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64 = typeof btoa === "function" ? btoa(binary) : Buffer.from(bytes).toString("base64");
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Pure-TS FIPS 180-4 SHA-256 fallback when `crypto.subtle` is absent (e.g. Hermes). */
function sha256Fallback(data: Uint8Array): Uint8Array {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLen = data.length * 8;
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15]! >>> 7) | (w[i - 15]! << 25)) ^
        ((w[i - 15]! >>> 18) | (w[i - 15]! << 14)) ^
        (w[i - 15]! >>> 3);
      const s1 =
        ((w[i - 2]! >>> 17) | (w[i - 2]! << 15)) ^
        ((w[i - 2]! >>> 19) | (w[i - 2]! << 13)) ^
        (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = [H[0]!, H[1]!, H[2]!, H[3]!, H[4]!, H[5]!, H[6]!, H[7]!];
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0]! + a) >>> 0;
    H[1] = (H[1]! + b) >>> 0;
    H[2] = (H[2]! + c) >>> 0;
    H[3] = (H[3]! + d) >>> 0;
    H[4] = (H[4]! + e) >>> 0;
    H[5] = (H[5]! + f) >>> 0;
    H[6] = (H[6]! + g) >>> 0;
    H[7] = (H[7]! + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i += 1) outView.setUint32(i * 4, H[i]!, false);
  return out;
}

export function createAuthState(): string {
  return bytesToBase64Url(randomBytes(24));
}

export function createPkceVerifier(): string {
  return bytesToBase64Url(randomBytes(32));
}

export async function derivePkceChallenge(verifier: string): Promise<string> {
  const bytes = new TextEncoder().encode(verifier);
  if (typeof globalThis.crypto?.subtle?.digest === "function") {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return bytesToBase64Url(new Uint8Array(digest));
  }
  return bytesToBase64Url(sha256Fallback(bytes));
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
    const state = createAuthState();
    const codeVerifier = createPkceVerifier();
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
