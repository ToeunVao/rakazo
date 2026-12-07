import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearBiometricLockOnSignOut,
  DEFAULT_BIOMETRIC_LOCK_TIMEOUT,
  disableBiometricLock,
  enableBiometricLock,
  getBiometricLockSnapshot,
  loadBiometricLockState,
  lockSessionIfBiometricEnabled,
  lockSessionOnForegroundIfNeeded,
  noteAppBackgrounded,
  resetBiometricLockForTests,
  setBiometricLockTimeout,
  unlockWithBiometrics,
} from "./biometric-lock";

const secureStore = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    canUseBiometrics: true,
    nextGetError: null as Error | null,
    nextSetError: null as Error | null,
  };
});

vi.mock("expo-secure-store", () => ({
  canUseBiometricAuthentication: () => secureStore.canUseBiometrics,
  getItemAsync: vi.fn(async (key: string) => {
    if (secureStore.nextGetError) {
      const err = secureStore.nextGetError;
      secureStore.nextGetError = null;
      throw err;
    }
    return secureStore.store.get(key) ?? null;
  }),
  setItemAsync: vi.fn(async (key: string, value: string) => {
    if (secureStore.nextSetError) {
      const err = secureStore.nextSetError;
      secureStore.nextSetError = null;
      throw err;
    }
    secureStore.store.set(key, value);
  }),
  deleteItemAsync: vi.fn(async (key: string) => {
    secureStore.store.delete(key);
  }),
}));

describe("biometric lock", () => {
  beforeEach(() => {
    secureStore.store.clear();
    secureStore.canUseBiometrics = true;
    secureStore.nextGetError = null;
    secureStore.nextSetError = null;
    resetBiometricLockForTests();
  });

  it("enables hardware-backed biometric unlock and locks on startup or background when signed in", async () => {
    await expect(enableBiometricLock("Enable biometric unlock")).resolves.toBe(true);
    expect(getBiometricLockSnapshot()).toEqual({
      available: true,
      enabled: true,
      locked: false,
      loaded: true,
      timeout: DEFAULT_BIOMETRIC_LOCK_TIMEOUT,
    });

    lockSessionIfBiometricEnabled();
    expect(getBiometricLockSnapshot().locked).toBe(true);

    await expect(unlockWithBiometrics("Unlock SEDA AI")).resolves.toEqual({ ok: true });
    expect(getBiometricLockSnapshot().locked).toBe(false);

    resetBiometricLockForTests();
    const restored = await loadBiometricLockState(true);
    expect(restored).toEqual({
      available: true,
      enabled: true,
      locked: true,
      loaded: true,
      timeout: DEFAULT_BIOMETRIC_LOCK_TIMEOUT,
    });
  });

  it("stays unlocked on startup when there is no active session", async () => {
    await enableBiometricLock("Enable");
    resetBiometricLockForTests();
    const restored = await loadBiometricLockState(false);
    expect(restored.enabled).toBe(true);
    expect(restored.locked).toBe(false);
  });

  it("keeps the workspace locked when the user cancels biometrics", async () => {
    await enableBiometricLock("Enable");
    lockSessionIfBiometricEnabled();
    secureStore.nextGetError = new Error("User canceled authentication");
    await expect(unlockWithBiometrics("Unlock")).resolves.toEqual({ ok: false, cancelled: true });
    expect(getBiometricLockSnapshot().locked).toBe(true);
  });

  it("disables biometric lock if the OS invalidated the biometric key", async () => {
    await enableBiometricLock("Enable");
    lockSessionIfBiometricEnabled();
    secureStore.store.delete("sedaai.biometric_guard");
    await expect(unlockWithBiometrics("Unlock")).resolves.toEqual({
      ok: false,
      cancelled: false,
      invalidated: true,
    });
    expect(getBiometricLockSnapshot().enabled).toBe(false);
    expect(getBiometricLockSnapshot().locked).toBe(false);
  });

  it("clears biometric lock state on disable or sign out", async () => {
    await enableBiometricLock("Enable");
    lockSessionIfBiometricEnabled();
    await clearBiometricLockOnSignOut();
    expect(getBiometricLockSnapshot().enabled).toBe(false);
    expect(getBiometricLockSnapshot().locked).toBe(false);

    await enableBiometricLock("Enable");
    await disableBiometricLock();
    expect(getBiometricLockSnapshot().enabled).toBe(false);
  });

  it("does not lock on brief app switches under the configured timeout, and locks once elapsed", async () => {
    await enableBiometricLock("Enable");
    expect(getBiometricLockSnapshot().timeout).toBe("5m");

    noteAppBackgrounded(1_000);
    // 2 minutes later — still within default 5m grace period.
    lockSessionOnForegroundIfNeeded(1_000 + 2 * 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(false);

    noteAppBackgrounded(10_000);
    // 5 minutes later — meets threshold and locks.
    lockSessionOnForegroundIfNeeded(10_000 + 5 * 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(true);
  });

  it("respects immediately, 1m, 15m, 30m, and never timeouts and persists them", async () => {
    await enableBiometricLock("Enable");

    await setBiometricLockTimeout("immediately");
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_001);
    expect(getBiometricLockSnapshot().locked).toBe(true);
    await unlockWithBiometrics("Unlock");

    await setBiometricLockTimeout("1m");
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_000 + 59_000);
    expect(getBiometricLockSnapshot().locked).toBe(false);
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_000 + 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(true);
    await unlockWithBiometrics("Unlock");

    await setBiometricLockTimeout("15m");
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_000 + 14 * 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(false);
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_000 + 15 * 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(true);
    await unlockWithBiometrics("Unlock");

    await setBiometricLockTimeout("30m");
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_000 + 29 * 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(false);
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_000 + 30 * 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(true);
    await unlockWithBiometrics("Unlock");

    await setBiometricLockTimeout("never");
    noteAppBackgrounded(1_000);
    lockSessionOnForegroundIfNeeded(1_000 + 24 * 60 * 60_000);
    expect(getBiometricLockSnapshot().locked).toBe(false);

    // Persisted "never" also stays unlocked on cold startup.
    resetBiometricLockForTests();
    const restored = await loadBiometricLockState(true);
    expect(restored.timeout).toBe("never");
    expect(restored.enabled).toBe(true);
    expect(restored.locked).toBe(false);
  });
});
