import { useLingui } from "@lingui/react/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Pressable, StyleSheet, Text } from "react-native";
import { useBrandTokens } from "../../lib/appearance/brand";
import { toggleEnglishKhmerLocale, useUiLocale } from "../../lib/i18n/i18n";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens } from "../../lib/native/native";
import { GlassSurface } from "../native/glass-surface";
import { NativeSymbol } from "../native/native-symbol";

/** Compact Apple-native globe control that switches directly between English and Khmer. */
export function LanguageGlobeButton({ testID = "language-globe-button" }: { testID?: string }) {
  const { t } = useLingui();
  const locale = useUiLocale();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const isKhmer = locale === "km";

  function handlePress() {
    hapticSelection();
    void bestEffort("toggle language", toggleEnglishKhmerLocale());
  }

  return (
    <GlassSurface
      shape="capsule"
      style={styles.surface}
      fallbackStyle={[
        styles.fallback,
        { backgroundColor: brand.surface, borderColor: brand.hairline },
      ]}
    >
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={isKhmer ? t`Switch language to English` : t`Switch language to Khmer`}
        hitSlop={8}
        onPress={handlePress}
        style={({ pressed }) => [styles.button, pressed && styles.pressed]}
      >
        <NativeSymbol ios="globe" android="globe-outline" size={16} color={brand.accent} />
        <Text style={[styles.label, { color: tokens.foreground }]}>{isKhmer ? "ខ្មែរ" : "EN"}</Text>
      </Pressable>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  surface: {
    height: 36,
    borderRadius: 18,
  },
  fallback: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  button: {
    height: 36,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  pressed: {
    opacity: 0.65,
  },
  label: {
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.2,
  },
});
