import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Alert, Platform, ScrollView, StyleSheet } from "react-native";
import {
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
  useStackedSettings,
} from "../../../components/settings/settings-group";
import { Checkmark } from "../../../components/ui/row-accessories";
import type { BiometricLockTimeout } from "../../../lib/auth/biometric-lock";
import {
  BIOMETRIC_LOCK_TIMEOUTS,
  disableBiometricLock,
  enableBiometricLock,
  setBiometricLockTimeout,
  useBiometricLock,
} from "../../../lib/auth/biometric-lock";
import { useSideInsets } from "../../../lib/layout/side-insets";
import { native, useThemedStyles } from "../../../lib/native/native";

export default function SecuritySettings() {
  const { t } = useLingui();
  const sideInsets = useSideInsets();
  const stacked = useStackedSettings();
  const styles = useThemedStyles(createStyles);
  const biometric = useBiometricLock();
  const [updatingBiometric, setUpdatingBiometric] = useState(false);

  const lockTitle = Platform.OS === "ios" ? t`Face ID` : t`Biometric unlock`;

  function timeoutLabel(timeout: BiometricLockTimeout): string {
    switch (timeout) {
      case "immediately":
        return t`Immediately`;
      case "1m":
        return t`After 1 minute`;
      case "5m":
        return t`After 5 minutes`;
      case "15m":
        return t`After 15 minutes`;
      case "30m":
        return t`After 30 minutes`;
      case "never":
        return t`Never`;
    }
  }

  async function handleToggleBiometric(next: boolean) {
    if (updatingBiometric) return;
    setUpdatingBiometric(true);
    try {
      if (next) {
        const prompt =
          Platform.OS === "ios"
            ? t`Enable Face ID for SEDA Bot`
            : t`Enable biometric unlock for SEDA Bot`;
        const ok = await enableBiometricLock(prompt);
        if (!ok) {
          Alert.alert(t`Could not enable biometric unlock`, t`Try again.`);
        }
      } else {
        await disableBiometricLock();
      }
    } finally {
      setUpdatingBiometric(false);
    }
  }

  return (
    <ScrollView
      style={[styles.screen, sideInsets]}
      contentContainerStyle={[styles.content, stacked && styles.compactContent]}
      contentInsetAdjustmentBehavior="automatic"
    >
      <SettingsGroup
        label={t`App lock`}
        footer={
          biometric.available
            ? t`Protect SEDA Bot on this device without interrupting short app switches.`
            : t`Biometric authentication is not set up on this device.`
        }
      >
        <SettingsSwitch
          label={lockTitle}
          value={biometric.available && biometric.enabled}
          disabled={!biometric.available || updatingBiometric}
          onChange={(next) => void handleToggleBiometric(next)}
        />
      </SettingsGroup>

      {biometric.available && biometric.enabled ? (
        <SettingsGroup
          label={t`Require authentication`}
          footer={t`Choose how long SEDA Bot can stay in the background before locking.`}
        >
          {BIOMETRIC_LOCK_TIMEOUTS.map((option) => {
            const selected = biometric.timeout === option;
            const label = timeoutLabel(option);
            return (
              <SettingsRow
                key={option}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ selected }}
                title={label}
                trailing={selected ? <Checkmark /> : null}
                onPress={() => void setBiometricLockTimeout(option)}
              />
            );
          })}
        </SettingsGroup>
      ) : null}
    </ScrollView>
  );
}

function createStyles() {
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: native.groupedPage },
    content: { paddingHorizontal: 16, paddingTop: 16, paddingBottom: 32, gap: 24 },
    compactContent: { paddingHorizontal: 8 },
  });
}
