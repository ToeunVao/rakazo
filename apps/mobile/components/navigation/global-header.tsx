import { useLingui } from "@lingui/react/macro";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { setAppearancePreference } from "../../lib/appearance/appearance";
import { useBrandTokens } from "../../lib/appearance/brand";
import { toggleEnglishKhmerLocale, useUiLocale } from "../../lib/i18n/i18n";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { GlassSurface } from "../native/glass-surface";
import { NativeSymbol } from "../native/native-symbol";

export type GlobalHeaderProps = {
  /** Signed-in user display name (falls back safely when unavailable). */
  accountName?: string | null;
  /** Initials shown inside the circular profile badge when available. */
  initials?: string;
  /** Unread/actionable notification badge count (hidden when 0). */
  notificationCount?: number;
  /** Highlights the notification bell when the Activity view is active. */
  notificationsActive?: boolean;
  /** Optional back handler when viewing a secondary workspace pane (e.g. Dashboard, Bots, Activity). */
  onBack?: () => void;
  /** Optional screen title shown beside the back button. */
  title?: string;
  /** Opens the existing Account menu. */
  onPressAccount: () => void;
  /** Opens the existing Activity / notifications view. */
  onPressNotifications: () => void;
  /** Opens the existing Search screen. */
  onPressSearch: () => void;
  /** Optional horizontal column gutters for wide/tablet screens. */
  columnInsets?: { left: number; right: number };
};

/**
 * Shared mobile application header used across Chats and primary signed-in screens.
 * Left: circular profile badge + signed-in account name (opens Account menu) or back button.
 * Right: single rounded glass pill with icon-only Language, Theme, Notifications, and Search.
 */
export function GlobalHeader({
  accountName,
  initials,
  notificationCount = 0,
  notificationsActive = false,
  onBack,
  title,
  onPressAccount,
  onPressNotifications,
  onPressSearch,
  columnInsets = { left: 0, right: 0 },
}: GlobalHeaderProps) {
  const { t } = useLingui();
  const locale = useUiLocale();
  const appearance = useResolvedAppearance();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const insets = useSafeAreaInsets();

  const isKhmer = locale === "km";
  const isDark = appearance === "dark";
  const resolvedName = accountName?.trim() || t`Account`;
  const badgeInitial = initials?.trim() && initials !== "?" ? initials.trim() : null;

  const glassFallback = {
    backgroundColor: brand.surface,
    borderColor: brand.hairline,
    ...(Platform.OS === "ios"
      ? {
          shadowColor: brand.navy,
          shadowOpacity: 0.08,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 3 },
        }
      : { elevation: 3 }),
  };

  function handleLanguagePress() {
    hapticSelection();
    void bestEffort("toggle language", toggleEnglishKhmerLocale());
  }

  function handleThemePress() {
    hapticSelection();
    void bestEffort("toggle theme", setAppearancePreference(isDark ? "light" : "dark"));
  }

  return (
    <View
      testID="global-header"
      style={[
        styles.container,
        {
          paddingTop: Math.max(insets.top, 12) + 6,
          paddingLeft: 14 + columnInsets.left,
          paddingRight: 14 + columnInsets.right,
        },
      ]}
    >
      <View style={styles.leftGroup}>
        {onBack ? (
          <GlassSurface
            shape="circle"
            style={styles.backCircle}
            fallbackStyle={[styles.circleFallback, glassFallback]}
          >
            <Pressable
              testID="global-header-back"
              accessibilityRole="button"
              accessibilityLabel={t`Back`}
              hitSlop={4}
              onPress={() => {
                hapticSelection();
                onBack();
              }}
              style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}
            >
              <NativeSymbol
                ios="chevron.left"
                android="chevron-back"
                size={18}
                color={tokens.foreground}
              />
            </Pressable>
          </GlassSurface>
        ) : null}

        {onBack && title ? (
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            ellipsizeMode="tail"
            style={[styles.screenTitle, { color: tokens.foreground }]}
          >
            {title}
          </Text>
        ) : (
          <Pressable
            testID="global-header-account"
            accessibilityRole="button"
            accessibilityLabel={t`Account`}
            hitSlop={4}
            onPress={() => {
              hapticSelection();
              onPressAccount();
            }}
            style={({ pressed }) => [styles.accountTrigger, pressed && styles.pressed]}
          >
            <View
              style={[
                styles.avatarCircle,
                { backgroundColor: brand.surfaceMuted, borderColor: brand.hairline },
              ]}
            >
              {badgeInitial ? (
                <Text style={[styles.avatarInitials, { color: tokens.foreground }]}>
                  {badgeInitial}
                </Text>
              ) : (
                <NativeSymbol
                  ios="person"
                  android="person-outline"
                  size={17}
                  color={tokens.foreground}
                />
              )}
            </View>
            <Text
              testID="global-header-account-name"
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.accountName, { color: tokens.foreground }]}
            >
              {resolvedName}
            </Text>
            <NativeSymbol
              ios="chevron.down"
              android="chevron-down"
              size={13}
              color={tokens.mutedForeground}
            />
          </Pressable>
        )}
      </View>

      <GlassSurface
        shape="capsule"
        style={styles.controlsPill}
        fallbackStyle={[styles.pillFallback, glassFallback]}
      >
        <View style={styles.controlsRow}>
          <Pressable
            testID="global-header-language"
            accessibilityRole="button"
            accessibilityLabel={
              isKhmer ? t`Switch language to English` : t`Switch language to Khmer`
            }
            hitSlop={4}
            onPress={handleLanguagePress}
            style={({ pressed }) => [styles.controlButton, pressed && styles.pressed]}
          >
            <Text testID="global-header-language-flag" style={styles.flagIcon}>
              {isKhmer ? "🇰🇭" : "🇺🇸"}
            </Text>
          </Pressable>

          <Pressable
            testID="global-header-theme"
            accessibilityRole="button"
            accessibilityLabel={isDark ? t`Switch to light mode` : t`Switch to dark mode`}
            hitSlop={4}
            onPress={handleThemePress}
            style={({ pressed }) => [styles.controlButton, pressed && styles.pressed]}
          >
            <NativeSymbol
              ios={isDark ? "sun.max" : "moon"}
              android={isDark ? "sunny-outline" : "moon-outline"}
              size={18}
              color={tokens.foreground}
            />
          </Pressable>

          <Pressable
            testID="global-header-notifications"
            accessibilityRole="button"
            accessibilityLabel={t`Notifications`}
            accessibilityState={{ selected: notificationsActive }}
            hitSlop={4}
            onPress={() => {
              hapticSelection();
              onPressNotifications();
            }}
            style={({ pressed }) => [
              styles.controlButton,
              notificationsActive && { backgroundColor: brand.accentSoft },
              pressed && styles.pressed,
            ]}
          >
            <View style={styles.iconWrap}>
              <NativeSymbol
                ios={notificationsActive ? "bell.fill" : "bell"}
                android={notificationsActive ? "notifications" : "notifications-outline"}
                size={18}
                color={notificationsActive ? brand.accent : tokens.foreground}
              />
              {notificationCount > 0 ? (
                <View
                  testID="global-header-notifications-badge"
                  style={[styles.badge, { backgroundColor: brand.accentFill }]}
                >
                  <Text style={[styles.badgeText, { color: brand.accentForeground }]}>
                    {notificationCount > 99 ? "99+" : String(notificationCount)}
                  </Text>
                </View>
              ) : null}
            </View>
          </Pressable>

          <Pressable
            testID="home-search-button"
            accessibilityRole="button"
            accessibilityLabel={t`Search`}
            hitSlop={4}
            onPress={() => {
              hapticSelection();
              onPressSearch();
            }}
            style={({ pressed }) => [styles.controlButton, pressed && styles.pressed]}
          >
            <NativeSymbol
              ios="magnifyingglass"
              android="search"
              size={18}
              color={tokens.foreground}
            />
          </Pressable>
        </View>
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingBottom: 8,
    gap: 10,
  },
  leftGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    minWidth: 0,
    gap: 8,
  },
  backCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  circleFallback: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  iconButton: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  screenTitle: {
    flexShrink: 1,
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: -0.3,
  },
  accountTrigger: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 44,
    maxWidth: "100%",
    gap: 8,
    paddingRight: 4,
  },
  avatarCircle: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  avatarInitials: {
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  accountName: {
    flexShrink: 1,
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  controlsPill: {
    height: 40,
    borderRadius: 20,
    flexShrink: 0,
  },
  pillFallback: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
  },
  controlsRow: {
    flexDirection: "row",
    alignItems: "center",
    height: 40,
    paddingHorizontal: 4,
    gap: 2,
  },
  controlButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  flagIcon: {
    fontSize: 18,
    lineHeight: 22,
  },
  pressed: {
    opacity: 0.65,
  },
  iconWrap: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    top: -6,
    right: -8,
    minWidth: 15,
    height: 15,
    borderRadius: 8,
    paddingHorizontal: 3,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 9,
    fontWeight: "700",
    lineHeight: 11,
  },
});
