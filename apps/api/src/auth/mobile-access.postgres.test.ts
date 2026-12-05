import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, runAsSystem } from "@rakazo/db";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { mountMobileAccessRoutes } from "./mobile-access.js";

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
const REDIRECT_URI = "sedaai://access-callback";
const TEAM_ISSUER = "https://example.cloudflareaccess.com";
const AUD = "fixture-audience";

function makeRsaFixture() {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  jwk.kid = "pg-key-1";
  jwk.use = "sig";
  jwk.alg = "RS256";
  return { jwk, privateKey };
}

function signCfJwt(
  privateKey: ReturnType<typeof generateKeyPairSync>["privateKey"],
  claims: Record<string, unknown>,
  kid = "pg-key-1",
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
  const verifier = "pg-verifier-abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const challenge = createHash("sha256").update(verifier, "utf8").digest("base64url");
  return { verifier, challenge };
}

describe.skipIf(!databaseUrl)("mobile-access and dual-mode auth (Postgres)", () => {
  it("enforces public mode sign-in, SIGNUPS_ENABLED=false, logout, and unauthenticated security boundaries", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "rakazo-public-auth-pg-"));
    const db = createDb(databaseUrl!);
    const origin = "http://127.0.0.1:5173";
    const stamp = Date.now();
    const existingEmail = `existing-user-${stamp}@example.test`;
    const blockedEmail = `blocked-user-${stamp}@example.test`;
    const password = "test-password-12345";

    // Seed an existing Rakazo account with signups temporarily enabled (simulating pre-existing user).
    const seedHandles = await createApp({
      databaseUrl: databaseUrl!,
      prisma: db.prisma,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      webOrigin: origin,
      authUrl: origin,
    });
    const seedRes = await seedHandles.app.request("/api/auth/sign-up/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: existingEmail, password, name: "Existing User" }),
    });
    expect(seedRes.status).toBe(200);
    await seedHandles.stop();

    // Start app in Public mode with SIGNUPS_ENABLED=false.
    const handles = await createApp({
      databaseUrl: databaseUrl!,
      prisma: db.prisma,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "false",
      webOrigin: origin,
      authUrl: origin,
    });

    try {
      // 1. Capabilities report registrationOpen: false
      const capRes = await handles.app.request("/api/auth/capabilities", {
        headers: { origin: "sedaai://" },
      });
      expect(capRes.status).toBe(200);
      const capBody = (await capRes.json()) as {
        registrationOpen?: boolean;
        passwordAuth: boolean;
      };
      expect(capBody.passwordAuth).toBe(true);
      expect(capBody.registrationOpen).toBe(false);

      // 2. Unauthorized public registration is blocked server-side
      const blockedSignUp = await handles.app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "sedaai://" },
        body: JSON.stringify({ email: blockedEmail, password, name: "Blocked User" }),
      });
      expect(blockedSignUp.status).toBe(400);
      expect(await blockedSignUp.text()).toContain("REGISTRATION_CLOSED");

      // 3. Unauthenticated access to private APIs, bots, threads, computers, files, admin is refused
      for (const proc of [
        "me",
        "bots/list",
        "threads/get",
        "threads/send",
        "computer/status",
        "computer/boot",
        "deployment/update",
      ]) {
        const res = await handles.app.request(`/rpc/${proc}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ json: {} }),
        });
        expect(res.status, `expected 401 for /rpc/${proc}`).toBe(401);
      }
      expect((await handles.app.request("/api/account/export")).status).toBe(410);
      expect((await handles.app.request("/api/audit-events/export")).status).toBe(401);

      // 4. Existing Rakazo account signs in with sedaai:// origin, gets bearer token, persists, and logs out
      const signInRes = await handles.app.request("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "sedaai://" },
        body: JSON.stringify({ email: existingEmail, password }),
      });
      expect(signInRes.status).toBe(200);
      const bearer = signInRes.headers.get("set-auth-token");
      expect(bearer).toBeTruthy();

      // Authenticated call succeeds
      const botsRes = await handles.app.request("/rpc/bots/list", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "sedaai://",
          authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({ json: {} }),
      });
      expect(botsRes.status).toBe(200);

      const authHeaders = {
        "content-type": "application/json",
        origin: "sedaai://",
        authorization: `Bearer ${bearer}`,
      };
      const created = await handles.app.request("/rpc/bots/create", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          json: {
            name: "Synthetic bot",
            title: "",
            description: "",
            instructions: "",
            notifyOnFinish: false,
          },
        }),
      });
      expect(created.status).toBe(200);
      const { json: bot } = (await created.json()) as { json: { id: string } };
      const thread = await handles.app.request("/rpc/threads/get", {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ json: { botId: bot.id } }),
      });
      expect(thread.status).toBe(200);

      // Sign-out invalidates the bearer session
      const signOutRes = await handles.app.request("/api/auth/sign-out", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "sedaai://",
          authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({}),
      });
      expect(signOutRes.status).toBe(200);

      const afterSignOut = await handles.app.request("/rpc/bots/list", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "sedaai://",
          authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({ json: {} }),
      });
      expect(afterSignOut.status).toBe(401);
    } finally {
      await handles.stop();
      await db.prisma.$disconnect();
      await db.pool.end();
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it("supports Postgres-backed multi-instance PKCE exchange, atomic concurrency, replay prevention, and expiry", async () => {
    const db = createDb(databaseUrl!);
    const { jwk, privateKey } = makeRsaFixture();
    let currentMs = Date.now();
    const fetchImpl: typeof fetch = async () => Response.json({ keys: [jwk] });

    // Two distinct Hono instances sharing the same Postgres database
    const instanceA = new Hono();
    const instanceB = new Hono();
    mountMobileAccessRoutes(instanceA, {
      prisma: db.prisma,
      cfAccessTeamDomain: "example",
      cfAccessAud: AUD,
      fetchImpl,
      now: () => currentMs,
    });
    mountMobileAccessRoutes(instanceB, {
      prisma: db.prisma,
      cfAccessTeamDomain: "example",
      cfAccessAud: AUD,
      fetchImpl,
      now: () => currentMs,
    });

    try {
      const cfJwt = signCfJwt(privateKey, {
        iss: TEAM_ISSUER,
        aud: [AUD],
        exp: Math.floor(currentMs / 1_000) + 3_600,
        sub: "pg-user",
      });
      const { verifier, challenge } = pkcePair();
      const query = `state=pg-state-1234567890&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;

      // Handoff on Instance A, concurrent exchange on Instance A & Instance B
      const handoff = await instanceA.request(
        `https://app.example.test/api/auth/mobile-access/handoff?${query}`,
        { headers: { "cf-access-jwt-assertion": cfJwt } },
      );
      expect(handoff.status).toBe(302);
      const location = handoff.headers.get("location")!;
      expect(location).not.toContain(cfJwt);
      const code = new URL(location).searchParams.get("code")!;

      const hash = createHash("sha256").update(code).digest("hex");
      const row = await runAsSystem("inspect synthetic mobile exchange storage", () =>
        db.prisma.verification.findUniqueOrThrow({ where: { id: `mobile-access:${hash}` } }),
      );
      expect(row.value).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(row.value).not.toContain(cfJwt);
      expect(row.value).not.toContain(code);

      const [r1, r2] = await Promise.all([
        instanceA.request("https://app.example.test/api/auth/mobile-access/exchange", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: REDIRECT_URI }),
        }),
        instanceB.request("https://app.example.test/api/auth/mobile-access/exchange", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: REDIRECT_URI }),
        }),
      ]);
      expect([r1.status, r2.status].sort()).toEqual([200, 401]);
      const winner = r1.status === 200 ? r1 : r2;
      expect(((await winner.json()) as { token: string }).token).toBe(cfJwt);

      // Replay fails on both instances
      const replay = await instanceB.request(
        "https://app.example.test/api/auth/mobile-access/exchange",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, code_verifier: verifier, redirect_uri: REDIRECT_URI }),
        },
      );
      expect(replay.status).toBe(401);

      // The authorization code expires even when the JWT is still valid.
      const handoff2 = await instanceA.request(
        `https://app.example.test/api/auth/mobile-access/handoff?${query}`,
        { headers: { "cf-access-jwt-assertion": cfJwt } },
      );
      const code2 = new URL(handoff2.headers.get("location")!).searchParams.get("code")!;
      currentMs += 61_000;
      const expired = await instanceB.request(
        "https://app.example.test/api/auth/mobile-access/exchange",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code: code2,
            code_verifier: verifier,
            redirect_uri: REDIRECT_URI,
          }),
        },
      );
      expect(expired.status).toBe(401);
      // A fresh code must also fail when only the JWT has expired.
      const jwtExpiresAt = (Math.floor(currentMs / 1_000) + 2) * 1_000;
      const shortLivedJwt = signCfJwt(privateKey, {
        iss: TEAM_ISSUER,
        aud: [AUD],
        exp: jwtExpiresAt / 1_000,
        sub: "pg-user",
      });
      const jwtHandoff = await instanceA.request(
        `https://app.example.test/api/auth/mobile-access/handoff?${query}`,
        { headers: { "cf-access-jwt-assertion": shortLivedJwt } },
      );
      expect(jwtHandoff.status).toBe(302);
      const freshCode = new URL(jwtHandoff.headers.get("location")!).searchParams.get("code")!;
      const freshHash = createHash("sha256").update(freshCode).digest("hex");
      const freshRow = await runAsSystem("inspect synthetic authorization code lifetime", () =>
        db.prisma.verification.findUniqueOrThrow({ where: { id: `mobile-access:${freshHash}` } }),
      );
      expect(freshRow.expiresAt.getTime()).toBeGreaterThan(jwtExpiresAt);

      currentMs = jwtExpiresAt;
      const expiredJwt = await instanceB.request(
        "https://app.example.test/api/auth/mobile-access/exchange",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            code: freshCode,
            code_verifier: verifier,
            redirect_uri: REDIRECT_URI,
          }),
        },
      );
      expect(expiredJwt.status).toBe(401);
      expect(expiredJwt.headers.get("cache-control")).toBe("no-store");
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
});
