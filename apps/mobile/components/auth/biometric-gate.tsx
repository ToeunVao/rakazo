import { useLingui } from "@lingui/react/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useBrandTokens } from "../../lib/appearance/brand";
import { unlockWithBiometrics } from "../../lib/auth/biometric-lock";
import { hapticImpact } from "../../lib/native/haptics";
import { useMobileTokens } from "../../lib/native/native";
import { LanguageGlobeButton } from "../i18n/language-globe-button";
import { NativeSymbol } from "../native/native-symbol";
import { AppMark } from "../ui/app-mark";

/** Full-screen Apple-native biometric gate shown when Biometric Unlock protects the active session. */
export function BiometricGate({ onUsePassword }: { onUsePassword: () => void }) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const promptedOnce = useRef(false);

  const attemptUnlock = useCallback(async () => {
    if (verifying) return;
    setVerifying(true);
    setError(null);
    try {
      const result = await unlockWithBiometrics(t`Unlock SEDA Bot`);
      if (result.ok) {
        hapticImpact();
        return;
      }
      if (result.invalidated) {
        setError(t`Biometrics changed on this device. Sign in with your password.`);
      } else if (!result.cancelled) {
        setError(t`Could not verify your identity. Try again.`);
      }
    } finally {
      setVerifying(false);
    }
  }, [verifying, t]);

  useEffect(() => {
    if (promptedOnce.current) return;
    promptedOnce.current = true;
    void attemptUnlock();
  }, [attemptUnlock]);

  const unlockLabel = Platform.OS === "ios" ? t`Unlock with Face ID` : t`Unlock with biometrics`;

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: tokens.background }]}>
      <View style={styles.topBar}>
        <LanguageGlobeButton />
      </View>
      <View style={styles.center}>
        <AppMark size={80} />
        <Text style={[styles.title, { color: tokens.foreground }]}>SEDA Bot</Text>
        <Text style={[styles.subtitle, { color: tokens.mutedForeground }]}>
          {t`Your intelligent AI team.`}
        </Text>
        {error ? (
          <Text accessibilityRole="alert" style={[styles.error, { color: tokens.destructive }]}>
            {error}
          </Text>
        ) : null}
        <Pressable
          testID="biometric-unlock-button"
          accessibilityRole="button"
          accessibilityLabel={unlockLabel}
          disabled={verifying}
          onPress={() => void attemptUnlock()}
          style={({ pressed }) => [
            styles.primaryButton,
            {
              backgroundColor: pressed ? brand.accentPressed : brand.accentFill,
              opacity: verifying ? 0.7 : 1,
            },
          ]}
        >
          {verifying ? (
            <ActivityIndicator color={brand.accentForeground} />
          ) : (
            <>
              <NativeSymbol
                ios="faceid"
                android="finger-print-outline"
                size={20}
                color={brand.accentForeground}
              />
              <Text style={[styles.primaryLabel, { color: brand.accentForeground }]}>
                {unlockLabel}
              </Text>
            </>
          )}
        </Pressable>
        <Pressable
          testID="biometric-use-password"
          accessibilityRole="button"
          hitSlop={10}
          onPress={onUsePassword}
          style={({ pressed }) => [styles.secondaryButton, pressed && styles.pressed]}
        >
          <Text style={[styles.secondaryLabel, { color: tokens.mutedForeground }]}>
            {t`Sign in with password`}
          </Text>
        </Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  topBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 32,
    paddingBottom: 48,
  },
  title: {
    marginTop: 20,
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.4,
  },
  subtitle: {
    marginTop: 6,
    fontSize: 15,
    textAlign: "center",
  },
  error: {
    marginTop: 20,
    fontSize: 14,
    textAlign: "center",
  },
  primaryButton: {
    marginTop: 32,
    width: "100%",
    maxWidth: 320,
    minHeight: 52,
    borderRadius: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 20,
  },
  primaryLabel: {
    fontSize: 16,
    fontWeight: "600",
  },
  secondaryButton: {
    marginTop: 18,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  secondaryLabel: {
    fontSize: 15,
    fontWeight: "500",
  },
  pressed: {
    opacity: 0.6,
  },
});
