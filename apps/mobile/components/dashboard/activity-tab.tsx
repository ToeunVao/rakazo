import { useLingui } from "@lingui/react/macro";
import type { RunActivityRow } from "@rakazo/contracts";
import type { Href } from "expo-router";
import { RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileBot, MobileGroup } from "../../lib/api/mobile-types";
import { useBrandTokens } from "../../lib/appearance/brand";
import type { SpaceActivityStatus } from "../../lib/inbox/use-space-activity";
import { useMobileTokens } from "../../lib/native/native";
import { LanguageGlobeButton } from "../i18n/language-globe-button";
import type { ActivitySwipe } from "../inbox/inbox-activity";
import { ActivitySection } from "../inbox/inbox-activity";
import { FLOATING_TAB_BAR_HEIGHT } from "../navigation/floating-tab-bar";

/** Dedicated Activity tab displaying needs-attention runs, working bots, unread chats, and recent work. */
export function ActivityTab({
  activity,
  status,
  bots,
  groups,
  toggledSections,
  onToggleSection,
  openChat,
  swipe,
  refreshing,
  onRefresh,
}: {
  activity: { active: RunActivityRow[]; recent: RunActivityRow[] };
  status: SpaceActivityStatus;
  bots: MobileBot[];
  groups: MobileGroup[];
  toggledSections: ReadonlySet<string>;
  onToggleSection: (key: string) => void;
  openChat: (href: Href) => void;
  swipe?: ActivitySwipe;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      testID="activity-tab"
      style={[styles.screen, { backgroundColor: tokens.background }]}
      contentContainerStyle={[
        styles.content,
        {
          paddingTop: Math.max(insets.top, 16) + 10,
          paddingBottom: insets.bottom + FLOATING_TAB_BAR_HEIGHT + 20,
        },
      ]}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={brand.accent}
          colors={[brand.accentFill]}
        />
      }
    >
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, { color: tokens.foreground }]}>
          {t`Activity`}
        </Text>
        <LanguageGlobeButton />
      </View>
      <ActivitySection
        activity={activity}
        status={status}
        bots={bots}
        groups={groups}
        toggledSections={toggledSections}
        onToggleSection={onToggleSection}
        openChat={openChat}
        swipe={swipe}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
    gap: 12,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 2,
    marginBottom: 4,
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.5,
  },
});
