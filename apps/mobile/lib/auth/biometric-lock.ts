import * as SecureStore from "expo-secure-store";
import { useSyncExternalStore } from "react";

const BIOMETRIC_ENABLED_KEY = "sedaai.biometric_lock_enabled";
const BIOMETRIC_GUARD_KEY = "sedaai.biometric_guard";
const BIOMETRIC_GUARD_VALUE = "unlocked";

export type BiometricLockSnapshot = {
  available: boolean;
  enabled: boolean;
  locked: boolean;
  loaded: boolean;
};

let snapshot: BiometricLockSnapshot = {
  available: false,
  enabled: false,
  locked: false,
  loaded: false,
};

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
    next.loaded === snapshot.loaded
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
 * Loads saved biometric preference on startup. When enabled and a valid session exists,
 * the workspace starts locked until the user completes Face ID or Android biometric unlock.
 */
export async function loadBiometricLockState(hasSession: boolean): Promise<BiometricLockSnapshot> {
  const available = isBiometricHardwareAvailable();
  let enabled = false;
  if (available) {
    try {
      enabled = (await SecureStore.getItemAsync(BIOMETRIC_ENABLED_KEY)) === "1";
    } catch {
      enabled = false;
    }
  }
  return updateSnapshot({
    available,
    enabled,
    locked: Boolean(available && enabled && hasSession),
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
    updateSnapshot({ available: true, enabled: true, locked: false, loaded: true });
    return true;
  } catch {
    return false;
  }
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
    updateSnapshot({ locked: false });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message.toLowerCase() : "";
    const cancelled = message.includes("cancel") || message.includes("user");
    return { ok: false, cancelled };
  }
}

/** Locks the app when returning from background if biometric unlock is enabled. */
export function lockSessionIfBiometricEnabled(): void {
  if (snapshot.available && snapshot.enabled) {
    updateSnapshot({ locked: true });
  }
}

/** Clears biometric lock state when signing out or when the server revokes the session. */
export async function clearBiometricLockOnSignOut(): Promise<void> {
  await disableBiometricLock();
}

/** Test-only reset of in-memory state. */
export function resetBiometricLockForTests(): void {
  snapshot = { available: false, enabled: false, locked: false, loaded: false };
  emit();
}
