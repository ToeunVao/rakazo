import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

const BIOMETRIC_ENABLED_KEY = "sedaai.biometric_lock_enabled";
const BIOMETRIC_TIMEOUT_KEY = "sedaai.biometric_lock_timeout";
const BIOMETRIC_GUARD_KEY = "sedaai.biometric_guard";
const BIOMETRIC_GUARD_VALUE = "unlocked";

export const BIOMETRIC_LOCK_TIMEOUTS = ["immediately", "1m", "5m", "15m", "30m", "never"] as const;

export type BiometricLockTimeout = (typeof BIOMETRIC_LOCK_TIMEOUTS)[number];

/** Default 5-minute grace period so brief app switches, camera/attachments, and Team Computer do not re-lock. */
export const DEFAULT_BIOMETRIC_LOCK_TIMEOUT: BiometricLockTimeout = "5m";

const TIMEOUT_MS: Record<BiometricLockTimeout, number> = {
  immediately: 0,
  "1m": 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "30m": 30 * 60_000,
  never: Number.POSITIVE_INFINITY,
};

export function isBiometricLockTimeout(value: unknown): value is BiometricLockTimeout {
  return (
    typeof value === "string" && (BIOMETRIC_LOCK_TIMEOUTS as readonly string[]).includes(value)
  );
}

export type BiometricLockSnapshot = {
  available: boolean;
  enabled: boolean;
  locked: boolean;
  loaded: boolean;
  timeout: BiometricLockTimeout;
};

let snapshot: BiometricLockSnapshot = {
  available: false,
  enabled: false,
  locked: false,
  loaded: false,
  timeout: DEFAULT_BIOMETRIC_LOCK_TIMEOUT,
};

let backgroundedAtMs: number | null = null;

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function updateSnapshot(patch: Partial<BiometricLockSnapshot>): BiometricLockSnapshot {
  const next = { ...snapshot, ...patch };
  if (
    next.available === snapshot.available &&
    next.enabled === snapshot.enabled &&
    next.locked === snapshot.locked &&
    next.loaded === snapshot.loaded &&
    next.timeout === snapshot.timeout
  ) {
    return snapshot;
  }
  snapshot = next;
  emit();
  return snapshot;
}

export function subscribeBiometricLock(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getBiometricLockSnapshot(): BiometricLockSnapshot {
  return snapshot;
}

export function useBiometricLock(): BiometricLockSnapshot {
  return useSyncExternalStore(
    subscribeBiometricLock,
    getBiometricLockSnapshot,
    getBiometricLockSnapshot,
  );
}

/** True when this device has enrolled hardware biometrics supported by SecureStore. */
export function isBiometricHardwareAvailable(): boolean {
  try {
    return (
      typeof SecureStore.canUseBiometricAuthentication === "function" &&
      SecureStore.canUseBiometricAuthentication()
    );
  } catch {
    return false;
  }
}

/**
 * Loads saved biometric preference and auto-lock timeout on startup.
 * Respects `"never"` so users who opt out of auto-lock are not locked on reopen.
 */
export async function loadBiometricLockState(hasSession: boolean): Promise<BiometricLockSnapshot> {
  const available = isBiometricHardwareAvailable();
  let enabled = false;
  let timeout: BiometricLockTimeout = DEFAULT_BIOMETRIC_LOCK_TIMEOUT;
  if (available) {
    try {
      enabled = (await SecureStore.getItemAsync(BIOMETRIC_ENABLED_KEY)) === "1";
    } catch {
      enabled = false;
    }
    try {
      const stored = await SecureStore.getItemAsync(BIOMETRIC_TIMEOUT_KEY);
      if (isBiometricLockTimeout(stored)) timeout = stored;
    } catch {
      timeout = DEFAULT_BIOMETRIC_LOCK_TIMEOUT;
    }
  }
  backgroundedAtMs = null;
  return updateSnapshot({
    available,
    enabled,
    timeout,
    locked: Boolean(available && enabled && hasSession && timeout !== "never"),
    loaded: true,
  });
}

/**
 * Enables biometric unlock after verifying the user with the system biometric prompt and
 * saving a hardware-gated Keychain/Keystore entry.
 */
export async function enableBiometricLock(authenticationPrompt: string): Promise<boolean> {
  const available = isBiometricHardwareAvailable();
  if (!available) {
    updateSnapshot({ available: false, enabled: false, locked: false, loaded: true });
    return false;
  }
  try {
    await SecureStore.setItemAsync(BIOMETRIC_GUARD_KEY, BIOMETRIC_GUARD_VALUE, {
      requireAuthentication: true,
      authenticationPrompt,
    });
    await SecureStore.setItemAsync(BIOMETRIC_ENABLED_KEY, "1");
    backgroundedAtMs = null;
    updateSnapshot({ available: true, enabled: true, locked: false, loaded: true });
    return true;
  } catch {
    return false;
  }
}

/** Persists the user's chosen Face ID / biometric auto-lock timeout. */
export async function setBiometricLockTimeout(timeout: BiometricLockTimeout): Promise<void> {
  try {
    await SecureStore.setItemAsync(BIOMETRIC_TIMEOUT_KEY, timeout);
  } catch {
    // Still apply in-memory preference for this session if SecureStore write fails.
  }
  if (timeout === "never") {
    backgroundedAtMs = null;
    updateSnapshot({ timeout, locked: false });
    return;
  }
  updateSnapshot({ timeout });
}

/** Disables biometric unlock and removes the biometric-gated Keychain/Keystore entry. */
export async function disableBiometricLock(): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(BIOMETRIC_GUARD_KEY);
  } catch {
    // Entry may already be absent or invalidated.
  }
  try {
    await SecureStore.deleteItemAsync(BIOMETRIC_ENABLED_KEY);
  } catch {
    // Keep in-memory disabled state if SecureStore delete fails.
  }
  backgroundedAtMs = null;
  updateSnapshot({ enabled: false, locked: false, loaded: true });
}

export type BiometricUnlockResult =
  | { ok: true }
  | { ok: false; cancelled: boolean; invalidated?: boolean };

/** Prompts Face ID / Touch ID / Android BiometricPrompt to unlock an active session. */
export async function unlockWithBiometrics(
  authenticationPrompt: string,
): Promise<BiometricUnlockResult> {
  if (!isBiometricHardwareAvailable()) {
    updateSnapshot({ available: false, enabled: false, locked: false });
    return { ok: false, cancelled: false, invalidated: true };
  }
  try {
    const value = await SecureStore.getItemAsync(BIOMETRIC_GUARD_KEY, {
      requireAuthentication: true,
      authenticationPrompt,
    });
    if (value !== BIOMETRIC_GUARD_VALUE) {
      // OS invalidated the biometric key (for example, Face ID / fingerprint enrollment changed).
      await disableBiometricLock();
      return { ok: false, cancelled: false, invalidated: true };
    }
    backgroundedAtMs = null;
    updateSnapshot({ locked: false });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message.toLowerCase() : "";
    const cancelled = message.includes("cancel") || message.includes("user");
    return { ok: false, cancelled };
  }
}

/** Records when the app moved to background; only locks immediately when timeout is "immediately". */
export function noteAppBackgrounded(nowMs = Date.now()): void {
  if (!snapshot.available || !snapshot.enabled) return;
  if (snapshot.timeout === "never") {
    backgroundedAtMs = null;
    return;
  }
  if (snapshot.timeout === "immediately") {
    backgroundedAtMs = null;
    updateSnapshot({ locked: true });
    return;
  }
  if (backgroundedAtMs === null) {
    backgroundedAtMs = nowMs;
  }
}

/** Locks the session when returning to foreground only if the configured auto-lock timeout has elapsed. */
export function lockSessionOnForegroundIfNeeded(nowMs = Date.now()): void {
  const startedAt = backgroundedAtMs;
  backgroundedAtMs = null;
  if (!snapshot.available || !snapshot.enabled || snapshot.locked) return;
  if (snapshot.timeout === "never" || startedAt === null) return;
  const elapsedMs = Math.max(0, nowMs - startedAt);
  if (elapsedMs >= TIMEOUT_MS[snapshot.timeout]) {
    updateSnapshot({ locked: true });
  }
}

/** Immediately locks the session when biometric unlock is enabled (unless timeout is "never"). */
export function lockSessionIfBiometricEnabled(): void {
  if (snapshot.available && snapshot.enabled && snapshot.timeout !== "never") {
    backgroundedAtMs = null;
    updateSnapshot({ locked: true });
  }
}

/** Clears biometric lock state when signing out or when the server revokes the session. */
export async function clearBiometricLockOnSignOut(): Promise<void> {
  await disableBiometricLock();
}

/** Test-only reset of in-memory state. */
export function resetBiometricLockForTests(): void {
  backgroundedAtMs = null;
  snapshot = {
    available: false,
    enabled: false,
    locked: false,
    loaded: false,
    timeout: DEFAULT_BIOMETRIC_LOCK_TIMEOUT,
  };
  emit();
}
