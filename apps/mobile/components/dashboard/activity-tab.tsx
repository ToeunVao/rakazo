import type { RunActivityRow } from "@rakazo/contracts";
import type { Href } from "expo-router";
import { RefreshControl, ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileBot, MobileGroup } from "../../lib/api/mobile-types";
import { useBrandTokens } from "../../lib/appearance/brand";
import type { SpaceActivityStatus } from "../../lib/inbox/use-space-activity";
import { useMobileTokens } from "../../lib/native/native";
import type { ActivitySwipe } from "../inbox/inbox-activity";
import { ActivitySection } from "../inbox/inbox-activity";
import { FLOATING_FOOTER_HEIGHT } from "../navigation/floating-footer";

/** Dedicated Activity view displaying needs-attention runs, working bots, unread chats, and recent work. */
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
          paddingTop: 6,
          paddingBottom: insets.bottom + FLOATING_FOOTER_HEIGHT + 20,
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
});
