import type { JsonWebKey } from "node:crypto";
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { openAesGcm, sealAesGcm } from "@rakazo/core/node/aes-gcm";
import type { PrismaClient } from "@rakazo/db";
import { runAsSystem } from "@rakazo/db";
import type { Hono } from "hono";

const ALLOWED_REDIRECT_URIS = new Set(["sedaai://access-callback"]);
const AUTH_CODE_TTL_MS = 60_000;
const MAX_PENDING_CODES = 10_000;
const JWKS_CACHE_TTL_MS = 5 * 60_000;
const CLOCK_SKEW_MS = 60_000;
const STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const VERIFICATION_IDENTIFIER = "mobile-access";

interface PendingMobileAccessCode {
  codeChallenge: string;
  redirectUri: string;
  cfJwt: string;
  cfJwtExpiresAtMs: number;
  expiresAtMs: number;
}

interface CfJwksEntry {
  kid?: string;
  kty: string;
  alg?: string;
  [key: string]: unknown;
}

interface VerifiedCfJwt {
  expiresAtMs: number;
}

export interface MobileAccessOptions {
  prisma?: PrismaClient;
  cfAccessTeamDomain?: string;
  cfAccessAud?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

function sha256Base64Url(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("base64url");
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

// The client holds the random code. The database stores its lookup hash, which cannot
// derive the separate encryption key.
function codeEncryptionKey(code: string): Buffer {
  return createHash("sha256").update("rakazo:mobile-access:encryption:").update(code).digest();
}

function normalizeTeamIssuer(teamDomain: string | undefined): string | null {
  if (!teamDomain) return null;
  const trimmed = teamDomain.trim().replace(/\/+$/, "");
  if (!trimmed) return null;
  if (trimmed.startsWith("https://")) return trimmed.toLowerCase();
  if (trimmed.includes(".")) return `https://${trimmed.toLowerCase()}`;
  return `https://${trimmed.toLowerCase()}.cloudflareaccess.com`;
}

function parseAllowedAuds(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function extractCfAccessJwt(headers: Headers): string | null {
  const assertion = headers.get("cf-access-jwt-assertion")?.trim();
  if (assertion && JWT_PATTERN.test(assertion)) return assertion;

  const cookieHeader = headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    if (name !== "CF_Authorization") continue;
    const value = part.slice(eqIndex + 1).trim();
    if (JWT_PATTERN.test(value)) return value;
  }
  return null;
}

function decodeJwtSegment(segment: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function verifyJwtSignature(
  signingInput: string,
  signatureB64Url: string,
  alg: string,
  jwk: CfJwksEntry,
): boolean {
  const key = createPublicKey({ key: jwk as JsonWebKey, format: "jwk" });
  const data = Buffer.from(signingInput, "ascii");
  const signature = Buffer.from(signatureB64Url, "base64url");
  if (alg === "RS256") return verify("RSA-SHA256", data, key, signature);
  if (alg === "ES256") return verify("SHA256", data, { key, dsaEncoding: "ieee-p1363" }, signature);
  return false;
}

/**
 * Mounts Cloudflare Access mobile handoff and PKCE code-exchange endpoints:
 * - `GET /api/auth/mobile-access/handoff` (and `/auth/mobile-access-handoff` alias)
 * - `POST /api/auth/mobile-access/exchange`
 *
 * Fails closed unless both `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` are configured.
 * Uses atomic single-use code consumption (Postgres `DELETE ... RETURNING` when `prisma`
 * is provided, or atomic in-memory delete for unit tests).
 */
export function mountMobileAccessRoutes(app: Hono, options: MobileAccessOptions = {}) {
  const now = options.now ?? (() => Date.now());
  const fetchImpl = options.fetchImpl ?? fetch;
  const expectedIssuer = normalizeTeamIssuer(options.cfAccessTeamDomain);
  const allowedAuds = parseAllowedAuds(options.cfAccessAud);
  const privateModeConfigured = Boolean(expectedIssuer && allowedAuds.length > 0);

  const pendingCodes = new Map<string, PendingMobileAccessCode>();
  const jwksCache = new Map<string, { keys: CfJwksEntry[]; fetchedAtMs: number }>();

  function pruneExpiredCodes(currentMs: number) {
    for (const [key, entry] of pendingCodes) {
      if (entry.expiresAtMs <= currentMs) pendingCodes.delete(key);
    }
    while (pendingCodes.size >= MAX_PENDING_CODES) {
      const oldestKey = pendingCodes.keys().next().value;
      if (!oldestKey) break;
      pendingCodes.delete(oldestKey);
    }
  }

  async function saveCode(code: string, entry: PendingMobileAccessCode, currentMs: number) {
    const codeHash = sha256Hex(code);
    if (options.prisma) {
      const id = `${VERIFICATION_IDENTIFIER}:${codeHash}`;
      await runAsSystem("mobile access pkce save", async () => {
        await options.prisma!.verification.deleteMany({
          where: { identifier: VERIFICATION_IDENTIFIER, expiresAt: { lte: new Date(currentMs) } },
        });
        await options.prisma!.verification.create({
          data: {
            id,
            identifier: VERIFICATION_IDENTIFIER,
            value: sealAesGcm(
              Buffer.from(JSON.stringify(entry)),
              codeEncryptionKey(code),
              Buffer.from(id),
            ).toString("base64url"),
            expiresAt: new Date(entry.expiresAtMs),
          },
        });
      });
      return;
    }
    pruneExpiredCodes(currentMs);
    pendingCodes.set(codeHash, entry);
  }

  async function consumeCode(code: string): Promise<PendingMobileAccessCode | null> {
    const codeHash = sha256Hex(code);
    if (options.prisma) {
      const id = `${VERIFICATION_IDENTIFIER}:${codeHash}`;
      const rows = await runAsSystem(
        "mobile access pkce consume",
        () =>
          options.prisma!.$queryRaw<Array<{ value: string }>>`
          DELETE FROM "verification"
          WHERE "id" = ${id} AND "identifier" = ${VERIFICATION_IDENTIFIER}
          RETURNING "value"
        `,
      );
      const row = rows[0];
      if (!row) return null;
      try {
        const plaintext = openAesGcm(
          Buffer.from(row.value, "base64url"),
          codeEncryptionKey(code),
          Buffer.from(id),
        );
        return plaintext
          ? (JSON.parse(plaintext.toString("utf8")) as PendingMobileAccessCode)
          : null;
      } catch {
        return null;
      }
    }
    const stored = pendingCodes.get(codeHash) ?? null;
    pendingCodes.delete(codeHash);
    return stored;
  }

  async function fetchIssuerJwks(issuer: string, currentMs: number): Promise<CfJwksEntry[] | null> {
    const cached = jwksCache.get(issuer);
    if (cached && currentMs - cached.fetchedAtMs < JWKS_CACHE_TTL_MS) {
      return cached.keys;
    }
    try {
      const response = await fetchImpl(`${issuer}/cdn-cgi/access/certs`, {
        headers: { accept: "application/json" },
      });
      if (!response.ok) return null;
      const body = (await response.json()) as { keys?: unknown };
      if (!Array.isArray(body.keys)) return null;
      const keys = body.keys.filter(
        (entry): entry is CfJwksEntry =>
          Boolean(entry) &&
          typeof entry === "object" &&
          typeof (entry as CfJwksEntry).kty === "string",
      );
      jwksCache.set(issuer, { keys, fetchedAtMs: currentMs });
      return keys;
    } catch {
      return null;
    }
  }

  async function verifyCfAccessJwt(
    token: string,
    currentMs: number,
  ): Promise<VerifiedCfJwt | null> {
    if (!expectedIssuer || allowedAuds.length === 0) return null;

    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerSeg, payloadSeg, sigSeg] = parts as [string, string, string];
    const header = decodeJwtSegment(headerSeg);
    const payload = decodeJwtSegment(payloadSeg);
    if (!header || !payload) return null;

    const alg = typeof header.alg === "string" ? header.alg : "";
    if (alg !== "RS256" && alg !== "ES256") return null;

    const exp = payload.exp;
    if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
    const expiresAtMs = exp * 1_000;
    if (expiresAtMs <= currentMs) return null;

    if (payload.nbf !== undefined) {
      if (typeof payload.nbf !== "number" || !Number.isFinite(payload.nbf)) return null;
      if (payload.nbf * 1_000 > currentMs + CLOCK_SKEW_MS) return null;
    }

    const rawIss = typeof payload.iss === "string" ? payload.iss.trim().replace(/\/+$/, "") : "";
    if (!rawIss || rawIss.toLowerCase() !== expectedIssuer) return null;

    const rawAud = payload.aud;
    const tokenAuds =
      typeof rawAud === "string"
        ? [rawAud]
        : Array.isArray(rawAud)
          ? rawAud.filter((entry): entry is string => typeof entry === "string")
          : [];
    if (tokenAuds.length === 0 || !tokenAuds.some((aud) => allowedAuds.includes(aud))) {
      return null;
    }

    const keys = await fetchIssuerJwks(expectedIssuer, currentMs);
    if (!keys || keys.length === 0) return null;

    const kid = typeof header.kid === "string" ? header.kid : undefined;
    const candidates = kid ? keys.filter((key) => !key.kid || key.kid === kid) : keys;
    const signingInput = `${headerSeg}.${payloadSeg}`;
    const valid = candidates.some((jwk) => {
      try {
        return verifyJwtSignature(signingInput, sigSeg, alg, jwk);
      } catch {
        return false;
      }
    });
    return valid ? { expiresAtMs } : null;
  }

  async function handleHandoff(request: Request): Promise<Response> {
    if (!privateModeConfigured) {
      return Response.json(
        { error: "Cloudflare Access is not configured for mobile handoff" },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }

    const url = new URL(request.url);
    const state = url.searchParams.get("state") ?? "";
    const codeChallenge = url.searchParams.get("code_challenge") ?? "";
    const codeChallengeMethod = url.searchParams.get("code_challenge_method") ?? "";
    const redirectUri =
      url.searchParams.get("redirect_uri") ?? url.searchParams.get("redirect") ?? "";

    if (!STATE_PATTERN.test(state)) {
      return Response.json(
        { error: "Invalid state parameter" },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }
    if (!PKCE_CHALLENGE_PATTERN.test(codeChallenge) || codeChallengeMethod !== "S256") {
      return Response.json(
        { error: "Invalid PKCE code_challenge" },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }
    if (!ALLOWED_REDIRECT_URIS.has(redirectUri)) {
      return Response.json(
        { error: "Invalid redirect_uri" },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }

    const cfJwt = extractCfAccessJwt(request.headers);
    if (!cfJwt) {
      return Response.json(
        { error: "Cloudflare Access authentication required" },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    const currentMs = now();
    const verified = await verifyCfAccessJwt(cfJwt, currentMs);
    if (!verified) {
      return Response.json(
        { error: "Invalid or expired Cloudflare Access token" },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    const code = randomBytes(32).toString("base64url");
    await saveCode(
      code,
      {
        codeChallenge,
        redirectUri,
        cfJwt,
        cfJwtExpiresAtMs: verified.expiresAtMs,
        expiresAtMs: currentMs + AUTH_CODE_TTL_MS,
      },
      currentMs,
    );

    const target = new URL(redirectUri);
    target.searchParams.set("code", code);
    target.searchParams.set("state", state);

    return new Response(null, {
      status: 302,
      headers: {
        location: target.toString(),
        "cache-control": "no-store",
      },
    });
  }

  app.get("/api/auth/mobile-access/handoff", (c) => handleHandoff(c.req.raw));
  app.get("/auth/mobile-access-handoff", (c) => handleHandoff(c.req.raw));

  app.post("/api/auth/mobile-access/exchange", async (c) => {
    if (!privateModeConfigured) {
      return c.json(
        { error: "Cloudflare Access is not configured for mobile handoff" },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }

    let body: { code?: unknown; code_verifier?: unknown; redirect_uri?: unknown };
    try {
      const parsed: unknown = await c.req.json();
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        return c.json(
          { error: "Invalid JSON body" },
          { status: 400, headers: { "cache-control": "no-store" } },
        );
      }
      body = parsed;
    } catch {
      return c.json(
        { error: "Invalid JSON body" },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }

    const code = typeof body.code === "string" ? body.code.trim() : "";
    const codeVerifier = typeof body.code_verifier === "string" ? body.code_verifier : "";
    const redirectUri = typeof body.redirect_uri === "string" ? body.redirect_uri : "";

    if (
      code.length < 16 ||
      code.length > 256 ||
      !PKCE_VERIFIER_PATTERN.test(codeVerifier) ||
      !ALLOWED_REDIRECT_URIS.has(redirectUri)
    ) {
      return c.json(
        { error: "Invalid exchange request" },
        { status: 400, headers: { "cache-control": "no-store" } },
      );
    }

    const stored = await consumeCode(code);
    const currentMs = now();
    if (
      !stored ||
      stored.expiresAtMs <= currentMs ||
      stored.cfJwtExpiresAtMs <= currentMs ||
      stored.redirectUri !== redirectUri
    ) {
      return c.json(
        { error: "Invalid or expired authorization code" },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    const computedChallenge = sha256Base64Url(codeVerifier);
    const a = Buffer.from(computedChallenge, "ascii");
    const b = Buffer.from(stored.codeChallenge, "ascii");
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return c.json(
        { error: "Invalid PKCE code verifier" },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    return c.json(
      {
        token: stored.cfJwt,
        expiresAtMs: stored.cfJwtExpiresAtMs,
      },
      { status: 200, headers: { "cache-control": "no-store" } },
    );
  });
}
