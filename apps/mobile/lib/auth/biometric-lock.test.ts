import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearBiometricLockOnSignOut,
  disableBiometricLock,
  enableBiometricLock,
  getBiometricLockSnapshot,
  loadBiometricLockState,
  lockSessionIfBiometricEnabled,
  resetBiometricLockForTests,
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
});
