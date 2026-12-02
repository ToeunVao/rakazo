import * as SecureStore from "expo-secure-store";

const EDGE_ACCESS_KEY = "seda.edge_access_session";
const ACCESS_CALLBACK_SCHEME = "sedaai:";
const ACCESS_CALLBACK_HOST = "access-callback";
export const EDGE_ACCESS_CALLBACK_URL = `${ACCESS_CALLBACK_SCHEME}//${ACCESS_CALLBACK_HOST}`;
/** Path on the protected origin that hands a browser-verified access JWT back to the native app. */
export const EDGE_ACCESS_HANDOFF_PATH = "/auth/mobile-access-handoff";

/** Refresh margin so near-expired tokens prompt renewal before failing mid-request. */
const EXPIRY_SKEW_MS = 60_000;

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
 * Detects an edge access challenge (302 redirect to an access login page or
 * `www-authenticate` edge challenge header) without exposing any hostname to the UI.
 */
export function isEdgeAccessChallengeResponse(
  response: Pick<Response, "status" | "headers">,
): boolean {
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

function createAuthState(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Parses a deep-link callback URL (`sedaai://access-callback#token=...&state=...`), verifying
 * the CSRF `state` and extracting the JWT from the URL fragment (so it is never logged in query strings).
 */
export function extractEdgeAccessCallbackToken(
  callbackUrl: string,
  expectedState: string,
): string | null {
  try {
    const parsed = new URL(callbackUrl);
    if (parsed.protocol !== ACCESS_CALLBACK_SCHEME || parsed.host !== ACCESS_CALLBACK_HOST) {
      return null;
    }
    const fragment = parsed.hash.startsWith("#") ? parsed.hash.slice(1) : "";
    const params = new URLSearchParams(fragment || parsed.search);
    if (params.get("state") !== expectedState) return null;
    const token = params.get("token") ?? "";
    return isValidAccessTokenFormat(token) ? token : null;
  } catch {
    return null;
  }
}

/**
 * Launches the system browser (`ASWebAuthenticationSession` on iOS, Android Custom Tabs on Android)
 * so the user authenticates with the edge access provider using real browser security chrome
 * (supporting SSO, Passkeys, and Google OAuth) and transfers the verified session token back via
 * the `sedaai://access-callback` deep link into platform-native SecureStore.
 */
export async function startEdgeAccessSignIn(
  apiBase: string,
  options?: {
    openAuthSession?: (url: string, redirectUrl: string) => Promise<{ type: string; url?: string }>;
  },
): Promise<boolean> {
  if (authInFlight) return false;
  authInFlight = true;
  try {
    const state = createAuthState();
    const handoffUrl = new URL(EDGE_ACCESS_HANDOFF_PATH, apiBase);
    handoffUrl.searchParams.set("state", state);
    handoffUrl.searchParams.set("redirect", EDGE_ACCESS_CALLBACK_URL);

    const openAuth =
      options?.openAuthSession ?? (await import("expo-web-browser")).openAuthSessionAsync;
    const result = await openAuth(handoffUrl.toString(), EDGE_ACCESS_CALLBACK_URL);
    if (result.type !== "success" || !result.url) return false;
    const token = extractEdgeAccessCallbackToken(result.url, state);
    if (!token) return false;
    return await saveEdgeAccessSession(apiBase, token);
  } catch {
    return false;
  } finally {
    authInFlight = false;
  }
}
