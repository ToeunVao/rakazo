import { useLingui } from "@lingui/react/macro";
import type { ComponentProps } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBrandTokens } from "../../lib/appearance/brand";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens } from "../../lib/native/native";
import { GlassSurface } from "../native/glass-surface";
import { NativeSymbol } from "../native/native-symbol";

export type WorkspaceTab = "home" | "bots" | "chats" | "activity" | "settings";

/** Vertical clearance below scrolling content so items clear the floating tab bar. */
export const FLOATING_TAB_BAR_HEIGHT = 88;

type AndroidSymbol = ComponentProps<typeof NativeSymbol>["android"];

type TabSpec = {
  id: WorkspaceTab;
  label: string;
  ios: string;
  iosActive: string;
  android: AndroidSymbol;
  androidActive: AndroidSymbol;
  badge?: number;
};

/**
 * Floating Apple-style bottom navigation bar. Uses Liquid Glass on iOS 26+ and a frosted
 * elevated capsule on older iOS versions and Android.
 */
export function FloatingTabBar({
  activeTab,
  onSelectTab,
  unreadChats = 0,
  pendingAttention = 0,
}: {
  activeTab: WorkspaceTab;
  onSelectTab: (tab: WorkspaceTab) => void;
  unreadChats?: number;
  pendingAttention?: number;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const insets = useSafeAreaInsets();

  const tabs: TabSpec[] = [
    {
      id: "home",
      label: t`Home`,
      ios: "house",
      iosActive: "house.fill",
      android: "home-outline",
      androidActive: "home",
    },
    {
      id: "bots",
      label: t`Bots`,
      ios: "cpu",
      iosActive: "cpu.fill",
      android: "hardware-chip-outline",
      androidActive: "hardware-chip",
    },
    {
      id: "chats",
      label: t`Chats`,
      ios: "bubble.left.and.bubble.right",
      iosActive: "bubble.left.and.bubble.right.fill",
      android: "chatbubbles-outline",
      androidActive: "chatbubbles",
      badge: unreadChats,
    },
    {
      id: "activity",
      label: t`Activity`,
      ios: "bolt",
      iosActive: "bolt.fill",
      android: "flash-outline",
      androidActive: "flash",
      badge: pendingAttention,
    },
    {
      id: "settings",
      label: t`Settings`,
      ios: "gearshape",
      iosActive: "gearshape.fill",
      android: "settings-outline",
      androidActive: "settings",
    },
  ];

  const bottomPadding = Math.max(insets.bottom, 10);
  const badgeStyle = { color: brand.accentForeground };
  const pillFallbackColor = {
    backgroundColor: brand.tabBarBg,
    borderColor: brand.tabBarBorder,
    ...(Platform.OS === "ios" ? { shadowColor: brand.navy } : {}),
  };

  return (
    <View pointerEvents="box-none" style={[styles.wrapper, { paddingBottom: bottomPadding }]}>
      <GlassSurface
        shape="capsule"
        style={styles.pill}
        fallbackStyle={[styles.pillFallback, pillFallbackColor]}
      >
        <View accessibilityRole="tablist" style={styles.row}>
          {tabs.map((tab) => {
            const selected = tab.id === activeTab;
            const iconColor = selected ? brand.accent : tokens.mutedForeground;
            const labelColor = selected ? brand.accent : tokens.mutedForeground;
            return (
              <Pressable
                key={tab.id}
                testID={`tab-${tab.id}`}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected }}
                onPress={() => {
                  if (!selected) {
                    hapticSelection();
                    onSelectTab(tab.id);
                  }
                }}
                style={({ pressed }) => [
                  styles.tabButton,
                  selected && { backgroundColor: brand.accentSoft },
                  pressed && !selected && styles.pressed,
                ]}
              >
                <View style={styles.iconWrap}>
                  <NativeSymbol
                    ios={selected ? tab.iosActive : tab.ios}
                    android={selected ? tab.androidActive : tab.android}
                    size={21}
                    color={iconColor}
                  />
                  {tab.badge && tab.badge > 0 ? (
                    <View style={[styles.badge, { backgroundColor: brand.accentFill }]}>
                      <Text style={[styles.badgeText, badgeStyle]}>
                        {tab.badge > 99 ? "99+" : String(tab.badge)}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text
                  numberOfLines={1}
                  style={[
                    styles.label,
                    { color: labelColor, fontWeight: selected ? "600" : "500" },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </GlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    paddingHorizontal: 14,
  },
  pill: {
    width: "100%",
    maxWidth: 460,
    borderRadius: 32,
  },
  pillFallback: {
    borderRadius: 32,
    borderWidth: StyleSheet.hairlineWidth,
    ...(Platform.OS === "ios"
      ? {
          shadowOpacity: 0.14,
          shadowRadius: 18,
          shadowOffset: { width: 0, height: 8 },
        }
      : { elevation: 10 }),
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 2,
  },
  tabButton: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 7,
    paddingHorizontal: 4,
    borderRadius: 24,
    gap: 3,
    minHeight: 50,
  },
  pressed: {
    opacity: 0.65,
  },
  iconWrap: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
    height: 22,
  },
  badge: {
    position: "absolute",
    top: -4,
    right: -12,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: {
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 12,
  },
  label: {
    fontSize: 11,
    letterSpacing: -0.1,
  },
});
