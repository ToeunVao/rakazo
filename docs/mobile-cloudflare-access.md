# Native Mobile Authentication Behind Cloudflare Access

## Why Native `fetch()` Receives `HTTP 302`

When `https://ai.sedabuy.com` is protected by Cloudflare Access, browsers pass through after completing interactive login because Cloudflare sets an `HttpOnly` `CF_Authorization` JWT cookie on `ai.sedabuy.com`. Native mobile `fetch()` requests do not share Safari's or Chrome's cookie jar, so unauthenticated requests receive `HTTP 302` to `*.cloudflareaccess.com/cdn-cgi/access/login/ai.sedabuy.com`.

## What Is Implemented in SEDA AI Mobile

1. **System Browser Flow (`ASWebAuthenticationSession` / Android Custom Tabs):**
   - `apps/mobile/lib/auth/edge-access.ts` uses `expo-web-browser`'s `openAuthSessionAsync` to open the sign-in handoff URL in the OS system browser (RFC 8252 compliant, preserving Google OAuth, Passkeys, and system browser address bar trust) with a random CSRF `state` parameter and callback `sedaai://access-callback`.
2. **Platform-Native Secure Storage:**
   - The returned `CF_Authorization` JWT is validated for structure and expiry, then persisted in `expo-secure-store` (iOS Keychain / Android EncryptedSharedPreferences). Zero service tokens, passwords, or static secrets are embedded in the app.
3. **Origin-Scoped Header Attachment:**
   - `apps/mobile/lib/api/server-headers.ts` attaches `Cookie: CF_Authorization=<jwt>` and `Cf-Access-Jwt-Assertion: <jwt>` ONLY for requests whose exact origin matches `https://ai.sedabuy.com`, and `fetchServer` enforces `redirect: "error"` so credentials never leak across redirects.
4. **Expiry, Renewal, Logout & Biometrics:**
   - Client-side JWT `exp` checking stops sending expired tokens and prompts re-verification.
   - Logging out (`clearSessionToken`) clears both the SEDA AI session token and the stored edge-access token.
   - Biometric unlock (`biometric-lock.ts`) remains fully preserved.
   - The login screen (`apps/mobile/app/sign-in.tsx`) never displays the server URL.

## Required Server-Side Proposal (For Owner Approval Only — Not Applied to Production)

Because `ASWebAuthenticationSession` (iOS) and Android Custom Tabs (Android) isolate their browser cookie jar from the native app by OS design, the native app cannot read the `HttpOnly` `CF_Authorization` cookie directly from Safari/Chrome.

Choose **one** of these two production-safe options (neither bypasses Cloudflare Access on `/rpc/*`):

### Option A (Recommended): Add a 20-line Handoff Endpoint Behind Cloudflare Access
Add `GET /auth/mobile-access-handoff` on the API server (still **100% protected by Cloudflare Access**, zero bypass rules):
1. Verify `query.redirect === "sedaai://access-callback"` and a non-empty `query.state`.
2. Read the Cloudflare-verified `Cf-Access-Jwt-Assertion` header (or `CF_Authorization` cookie) already validated by Cloudflare Access.
3. Return `302 Found` to `sedaai://access-callback#token=<jwt>&state=<state>` with `Cache-Control: no-store` (using URL `#fragment` so the token is never logged by proxies or web servers).

### Option B (Zero Server Changes): Cloudflare WARP / Zero Trust Client on Mobile Devices
Enroll authorized mobile devices in Cloudflare One / WARP Zero Trust with device posture policies so Cloudflare Access authenticates the device transparently at the network layer without any server handoff endpoint.
