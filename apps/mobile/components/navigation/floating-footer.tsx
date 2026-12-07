import { MenuView } from "@expo/ui/community/menu";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBrandTokens } from "../../lib/appearance/brand";
import type { CreateAction } from "../../lib/inbox/create-chooser";
import { createMenuActions, isCreateAction } from "../../lib/inbox/create-chooser";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { GlassSurface } from "../native/glass-surface";
import { NativeSymbol } from "../native/native-symbol";

/** Vertical clearance below scrolling lists so items never hide behind the floating footer. */
export const FLOATING_FOOTER_HEIGHT = 82;

export type GlobalFloatingFooterProps = {
  /** Live count of actionable items (approvals / waiting user / needs attention). */
  attentionCount: number;
  /** Live count of active/scheduled routines or running tasks. */
  routineCount: number;
  /** Opens the Activity / Needs Attention view. */
  onPressAttention: () => void;
  /** Opens the existing Routines screen. */
  onPressRoutines: () => void;
  /** Runs one of the existing create flows (bot, group, private space). */
  onCreateAction: (action: CreateAction) => void;
};

/**
 * Two-group floating mobile footer:
 * - Left: wide rounded Needs Attention / All quiet status pill.
 * - Right: two independent circular buttons for Routines (with live count) and Create (+).
 */
export function GlobalFloatingFooter({
  attentionCount,
  routineCount,
  onPressAttention,
  onPressRoutines,
  onCreateAction,
}: GlobalFloatingFooterProps) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const appearance = useResolvedAppearance();
  const insets = useSafeAreaInsets();

  const hasAttention = attentionCount > 0;
  const bottomPadding = Math.max(insets.bottom, 12);

  const glassFallback = {
    backgroundColor: brand.tabBarBg,
    borderColor: hasAttention ? brand.accent : brand.tabBarBorder,
    ...(Platform.OS === "ios"
      ? {
          shadowColor: brand.navy,
          shadowOpacity: 0.14,
          shadowRadius: 16,
          shadowOffset: { width: 0, height: 6 },
        }
      : { elevation: 8 }),
  };

  const neutralCircleFallback = {
    backgroundColor: brand.tabBarBg,
    borderColor: brand.tabBarBorder,
    ...(Platform.OS === "ios"
      ? {
          shadowColor: brand.navy,
          shadowOpacity: 0.14,
          shadowRadius: 14,
          shadowOffset: { width: 0, height: 6 },
        }
      : { elevation: 8 }),
  };

  const attentionTitle = hasAttention ? t`Needs Attention` : t`All quiet`;
  const attentionSubtitle = hasAttention
    ? attentionCount === 1
      ? t`1 item waiting`
      : t`${ph({ count: attentionCount })} items waiting`
    : t`Nothing needs you`;

  return (
    <View
      testID="global-floating-footer"
      pointerEvents="box-none"
      style={[styles.wrapper, { paddingBottom: bottomPadding }]}
    >
      <View pointerEvents="box-none" style={styles.row}>
        {/* Left group: wide floating Needs Attention pill */}
        <GlassSurface
          shape="capsule"
          style={styles.attentionSurface}
          fallbackStyle={[styles.attentionFallback, glassFallback]}
        >
          <Pressable
            testID="footer-needs-attention"
            accessibilityRole="button"
            accessibilityLabel={`${attentionTitle}. ${attentionSubtitle}`}
            onPress={() => {
              hapticSelection();
              onPressAttention();
            }}
            style={({ pressed }) => [styles.attentionButton, pressed && styles.pressed]}
          >
            <View style={styles.attentionIconWrap}>
              <NativeSymbol
                ios={hasAttention ? "exclamationmark.circle.fill" : "checkmark.circle"}
                android={hasAttention ? "alert-circle" : "checkmark-circle-outline"}
                size={22}
                color={hasAttention ? brand.accent : tokens.success}
              />
            </View>
            <View style={styles.attentionCopy}>
              <View style={styles.attentionTitleRow}>
                <Text
                  numberOfLines={1}
                  style={[styles.attentionTitle, { color: tokens.foreground }]}
                >
                  {attentionTitle}
                </Text>
                {hasAttention ? (
                  <View
                    testID="footer-attention-count"
                    style={[styles.inlineBadge, { backgroundColor: brand.accentFill }]}
                  >
                    <Text style={[styles.inlineBadgeText, { color: brand.accentForeground }]}>
                      {attentionCount > 99 ? "99+" : String(attentionCount)}
                    </Text>
                  </View>
                ) : null}
              </View>
              <Text
                numberOfLines={1}
                style={[styles.attentionSubtitle, { color: tokens.mutedForeground }]}
              >
                {attentionSubtitle}
              </Text>
            </View>
          </Pressable>
        </GlassSurface>

        {/* Right group: two independent circular buttons (Routines + Create) */}
        <View style={styles.rightGroup}>
          <GlassSurface
            shape="circle"
            style={styles.circleSurface}
            fallbackStyle={[styles.circleFallback, neutralCircleFallback]}
          >
            <Pressable
              testID="footer-routines-button"
              accessibilityRole="button"
              accessibilityLabel={
                routineCount > 0 ? t`Routines (${ph({ count: routineCount })})` : t`Routines`
              }
              onPress={() => {
                hapticSelection();
                onPressRoutines();
              }}
              style={({ pressed }) => [styles.circleButton, pressed && styles.pressed]}
            >
              <NativeSymbol
                ios="checklist"
                android="list-outline"
                size={21}
                color={tokens.foreground}
              />
              {routineCount > 0 ? (
                <View
                  testID="footer-routines-badge"
                  style={[styles.cornerBadge, { backgroundColor: brand.accentFill }]}
                >
                  <Text style={[styles.cornerBadgeText, { color: brand.accentForeground }]}>
                    {routineCount > 99 ? "99+" : String(routineCount)}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          </GlassSurface>

          <View
            style={[
              styles.createCircle,
              {
                backgroundColor: brand.accentFill,
                ...(Platform.OS === "ios"
                  ? {
                      shadowColor: brand.accent,
                      shadowOpacity: 0.3,
                      shadowRadius: 12,
                      shadowOffset: { width: 0, height: 5 },
                    }
                  : { elevation: 8 }),
              },
            ]}
          >
            <MenuView
              actions={createMenuActions(Platform.OS)}
              colorScheme={appearance}
              onPressAction={({ nativeEvent }) => {
                if (isCreateAction(nativeEvent.event)) {
                  hapticSelection();
                  onCreateAction(nativeEvent.event);
                }
              }}
            >
              <View
                testID="footer-create-button"
                accessibilityRole="button"
                accessibilityLabel={t`Create`}
                style={styles.circleButton}
              >
                <NativeSymbol ios="plus" android="add" size={23} color={brand.accentForeground} />
              </View>
            </MenuView>
          </View>
        </View>
      </View>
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
  row: {
    width: "100%",
    maxWidth: 480,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  attentionSurface: {
    flex: 1,
    minHeight: 54,
    borderRadius: 27,
  },
  attentionFallback: {
    borderRadius: 27,
    borderWidth: StyleSheet.hairlineWidth,
  },
  attentionButton: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 54,
    paddingHorizontal: 14,
    paddingVertical: 8,
    gap: 10,
  },
  attentionIconWrap: {
    alignItems: "center",
    justifyContent: "center",
  },
  attentionCopy: {
    flex: 1,
    minWidth: 0,
    gap: 1,
  },
  attentionTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  attentionTitle: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  attentionSubtitle: {
    fontSize: 12,
    fontWeight: "400",
  },
  inlineBadge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: "center",
    justifyContent: "center",
  },
  inlineBadgeText: {
    fontSize: 11,
    fontWeight: "700",
    lineHeight: 13,
  },
  rightGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    flexShrink: 0,
  },
  circleSurface: {
    width: 54,
    height: 54,
    borderRadius: 27,
  },
  circleFallback: {
    borderRadius: 27,
    borderWidth: StyleSheet.hairlineWidth,
  },
  createCircle: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
  },
  circleButton: {
    width: 54,
    height: 54,
    borderRadius: 27,
    alignItems: "center",
    justifyContent: "center",
  },
  cornerBadge: {
    position: "absolute",
    top: 4,
    right: 4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  cornerBadgeText: {
    fontSize: 10,
    fontWeight: "700",
    lineHeight: 12,
  },
  pressed: {
    opacity: 0.7,
  },
});
