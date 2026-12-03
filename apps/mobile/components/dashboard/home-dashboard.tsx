import { useLingui } from "@lingui/react/macro";
import type { RunActivityRow } from "@rakazo/contracts";
import { accountDisplay } from "@rakazo/core";
import { activityPreview, runStatusLabel } from "@rakazo/i18n/activity";
import { useRouter } from "expo-router";
import type { ComponentProps } from "react";
import { useMemo } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { MobileMe } from "../../lib/api/mobile-types";
import { useBrandTokens } from "../../lib/appearance/brand";
import type {
  DashboardBot,
  DashboardGroup,
  ScheduledRoutineItem,
} from "../../lib/dashboard/dashboard-metrics";
import {
  computeTeamMetrics,
  pickTeamComputerBot,
  recentConversations,
} from "../../lib/dashboard/dashboard-metrics";
import { useDateLocale } from "../../lib/i18n/i18n";
import { formatActivityRelativeTime } from "../../lib/inbox/activity";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens } from "../../lib/native/native";
import { BotAvatar } from "../bots/bot-avatar";
import { GroupAvatar } from "../bots/group-avatar";
import { LanguageGlobeButton } from "../i18n/language-globe-button";
import { GlassIconButton } from "../native/glass-icon-button";
import { NativeSymbol } from "../native/native-symbol";
import type { WorkspaceTab } from "../navigation/floating-tab-bar";
import { FLOATING_TAB_BAR_HEIGHT } from "../navigation/floating-tab-bar";

type HomeDashboardProps = {
  me: Pick<MobileMe, "userId" | "spaceId" | "name"> | null;
  bots: readonly DashboardBot[];
  groups: readonly DashboardGroup[];
  activity: { active: RunActivityRow[]; recent: RunActivityRow[] };
  routines: readonly ScheduledRoutineItem[];
  refreshing: boolean;
  onRefresh: () => void;
  onSelectTab: (tab: WorkspaceTab) => void;
  onOpenBot: (bot: DashboardBot) => void;
  onOpenGroup: (group: DashboardGroup) => void;
  onNewBot: () => void;
};

/** Apple-native SEDA Bot Bots Team home dashboard powered strictly by live backend data. */
export function HomeDashboard({
  me,
  bots,
  groups,
  activity,
  routines,
  refreshing,
  onRefresh,
  onSelectTab,
  onOpenBot,
  onOpenGroup,
  onNewBot,
}: HomeDashboardProps) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const dateLocale = useDateLocale();

  const metrics = useMemo(() => computeTeamMetrics(bots, activity.active), [bots, activity.active]);
  const computerBot = useMemo(() => pickTeamComputerBot(bots), [bots]);
  const conversations = useMemo(() => recentConversations(bots, groups, 4), [bots, groups]);
  const botsById = useMemo(() => new Map(bots.map((bot) => [bot.id, bot])), [bots]);
  const firstName = useMemo(() => {
    const label = accountDisplay(me ?? {}, "").label.trim();
    if (!label || label.includes("@")) return "";
    return label.split(/\s+/)[0] ?? "";
  }, [me]);

  function openRun(run: RunActivityRow) {
    hapticSelection();
    if (run.groupId) {
      router.push({
        pathname: "/group-thread",
        params: { groupId: run.groupId, name: run.groupName ?? t`Group` },
      });
      return;
    }
    router.push({ pathname: "/thread", params: { botId: run.botId, name: run.botName } });
  }

  function openTeamComputer() {
    hapticSelection();
    if (computerBot) {
      router.push({
        pathname: "/computer",
        params: { botId: computerBot.id, name: computerBot.name },
      });
      return;
    }
    router.push("/computers");
  }

  function formatNextRun(iso: string | null): string {
    if (!iso) return t`Scheduled`;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return t`Scheduled`;
    return date.toLocaleString(dateLocale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  return (
    <ScrollView
      testID="home-dashboard"
      style={[styles.screen, { backgroundColor: brand.canvas }]}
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
      {/* Welcome header */}
      <View style={styles.header}>
        <View style={styles.headerTitleGroup}>
          <Text style={[styles.brandKicker, { color: brand.accent }]}>{t`SEDA Bot`}</Text>
          <Text
            accessibilityRole="header"
            numberOfLines={2}
            adjustsFontSizeToFit
            minimumFontScale={0.82}
            style={[styles.welcomeTitle, { color: tokens.foreground }]}
          >
            {firstName ? t`Welcome back, ${firstName}` : t`Bots Team`}
          </Text>
        </View>
        <View style={styles.headerActions}>
          <LanguageGlobeButton testID="dashboard-language-globe" />
          <GlassIconButton
            accessibilityLabel={t`Search`}
            ios="magnifyingglass"
            android="search"
            size={36}
            iconSize={16}
            onPress={() => {
              hapticSelection();
              router.push("/search");
            }}
          />
          <GlassIconButton
            accessibilityLabel={t`New bot`}
            ios="plus"
            android="add"
            size={36}
            iconSize={17}
            onPress={() => {
              hapticSelection();
              onNewBot();
            }}
          />
        </View>
      </View>

      {/* AI Team Overview Bento Grid */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: tokens.mutedForeground }]}>
          {t`AI team overview`}
        </Text>
        <View style={styles.statGrid}>
          <StatCard
            testID="stat-total-bots"
            label={t`Total bots`}
            value={metrics.totalBots}
            ios="cpu"
            android="hardware-chip-outline"
            accentColor={tokens.foreground}
            iconBg={brand.surfaceMuted}
            onPress={() => onSelectTab("bots")}
          />
          <StatCard
            testID="stat-active-bots"
            label={t`Active bots`}
            value={metrics.activeBots}
            ios="checkmark.circle"
            android="checkmark-circle-outline"
            accentColor={tokens.success}
            iconBg={brand.surfaceMuted}
            onPress={() => onSelectTab("bots")}
          />
          <StatCard
            testID="stat-working-bots"
            label={t`Working bots`}
            value={metrics.workingBots}
            ios="bolt.fill"
            android="flash"
            accentColor={metrics.workingBots > 0 ? brand.accent : tokens.mutedForeground}
            iconBg={metrics.workingBots > 0 ? brand.accentSoft : brand.surfaceMuted}
            highlighted={metrics.workingBots > 0}
            onPress={() => onSelectTab("activity")}
          />
          <StatCard
            testID="stat-pending-approvals"
            label={t`Pending approvals`}
            value={metrics.pendingApprovals}
            ios="hand.raised.fill"
            android="shield-checkmark-outline"
            accentColor={metrics.pendingApprovals > 0 ? tokens.warning : tokens.mutedForeground}
            iconBg={brand.surfaceMuted}
            onPress={() => onSelectTab("activity")}
          />
        </View>
      </View>

      {/* Team Computer Shortcut */}
      <Pressable
        testID="team-computer-shortcut"
        accessibilityRole="button"
        accessibilityLabel={t`Team Computer`}
        onPress={openTeamComputer}
        style={({ pressed }) => [
          styles.computerCard,
          {
            backgroundColor: brand.surface,
            borderColor: brand.accentBorder,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={[styles.computerIconBox, { backgroundColor: brand.accentSoft }]}>
          <NativeSymbol
            ios="desktopcomputer"
            android="desktop-outline"
            size={22}
            color={brand.accent}
          />
        </View>
        <View style={styles.computerText}>
          <Text style={[styles.cardTitle, { color: tokens.foreground }]}>{t`Team Computer`}</Text>
          <Text numberOfLines={1} style={[styles.cardSubtitle, { color: tokens.mutedForeground }]}>
            {computerBot ? t`Open ${computerBot.name} desktop` : t`Manage team computers`}
          </Text>
        </View>
        <NativeSymbol
          ios="chevron.right"
          android="chevron-forward"
          size={16}
          color={tokens.faintForeground}
        />
      </Pressable>

      {/* Running Tasks */}
      <View style={styles.section}>
        <SectionHeader
          title={t`Running tasks`}
          actionLabel={activity.active.length > 0 ? t`See all` : undefined}
          onAction={() => onSelectTab("activity")}
        />
        <View
          style={[styles.card, { backgroundColor: brand.surface, borderColor: brand.hairline }]}
        >
          {activity.active.length === 0 ? (
            <View style={styles.emptyRow}>
              <NativeSymbol
                ios="checkmark.circle"
                android="checkmark-circle-outline"
                size={18}
                color={tokens.faintForeground}
              />
              <Text style={[styles.emptyText, { color: tokens.mutedForeground }]}>
                {t`No tasks running right now`}
              </Text>
            </View>
          ) : (
            activity.active.slice(0, 4).map((run, index) => {
              const bot = botsById.get(run.botId);
              const snippet = activityPreview(run);
              const statusText = runStatusLabel(run.status);
              return (
                <Pressable
                  key={run.runId}
                  accessibilityRole="button"
                  onPress={() => openRun(run)}
                  style={({ pressed }) => [
                    styles.listRow,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: brand.hairline,
                    },
                    pressed && styles.rowPressed,
                  ]}
                >
                  <BotAvatar
                    identity={run.botId}
                    color={bot?.color ?? brand.accentFill}
                    avatarSet={bot?.avatarSet}
                    status={run.status}
                    size={38}
                    motion="lazy"
                  />
                  <View style={styles.rowBody}>
                    <View style={styles.rowTitleLine}>
                      <Text
                        numberOfLines={1}
                        style={[styles.rowTitle, { color: tokens.foreground }]}
                      >
                        {run.botName}
                      </Text>
                      <View style={[styles.statusPill, { backgroundColor: brand.accentSoft }]}>
                        <Text style={[styles.statusPillText, { color: brand.accent }]}>
                          {statusText}
                        </Text>
                      </View>
                    </View>
                    {snippet ? (
                      <Text
                        numberOfLines={1}
                        style={[styles.rowSubtitle, { color: tokens.mutedForeground }]}
                      >
                        {snippet}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })
          )}
        </View>
      </View>

      {/* Recent Conversations */}
      <View style={styles.section}>
        <SectionHeader
          title={t`Recent conversations`}
          actionLabel={conversations.length > 0 ? t`See all` : undefined}
          onAction={() => onSelectTab("chats")}
        />
        <View
          style={[styles.card, { backgroundColor: brand.surface, borderColor: brand.hairline }]}
        >
          {conversations.length === 0 ? (
            <Pressable accessibilityRole="button" onPress={onNewBot} style={styles.emptyRow}>
              <NativeSymbol
                ios="plus.circle"
                android="add-circle-outline"
                size={18}
                color={brand.accent}
              />
              <Text style={[styles.emptyText, { color: brand.accent, fontWeight: "600" }]}>
                {t`Create your first AI bot`}
              </Text>
            </Pressable>
          ) : (
            conversations.map((item, index) => (
              <Pressable
                key={`${item.kind}:${item.id}`}
                accessibilityRole="button"
                onPress={() => {
                  hapticSelection();
                  if (item.kind === "bot") onOpenBot(item.bot);
                  else onOpenGroup(item.group);
                }}
                style={({ pressed }) => [
                  styles.listRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: brand.hairline,
                  },
                  pressed && styles.rowPressed,
                ]}
              >
                {item.kind === "bot" ? (
                  <BotAvatar
                    identity={item.bot.id}
                    color={item.bot.color}
                    avatarSet={item.bot.avatarSet}
                    status={item.bot.threadStatus}
                    size={40}
                    motion="lazy"
                  />
                ) : (
                  <GroupAvatar members={item.group.members} size={40} />
                )}
                <View style={styles.rowBody}>
                  <View style={styles.rowTitleLine}>
                    <Text numberOfLines={1} style={[styles.rowTitle, { color: tokens.foreground }]}>
                      {item.name}
                    </Text>
                    <View style={styles.timeMeta}>
                      {item.unread ? (
                        <View style={[styles.unreadDot, { backgroundColor: brand.accentFill }]} />
                      ) : null}
                      <Text style={[styles.timeText, { color: tokens.faintForeground }]}>
                        {formatActivityRelativeTime(item.updatedAt)}
                      </Text>
                    </View>
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[styles.rowSubtitle, { color: tokens.mutedForeground }]}
                  >
                    {item.preview || t`Start a conversation`}
                  </Text>
                </View>
              </Pressable>
            ))
          )}
        </View>
      </View>

      {/* Scheduled Routines */}
      <View style={styles.section}>
        <SectionHeader title={t`Scheduled routines`} />
        <View
          style={[styles.card, { backgroundColor: brand.surface, borderColor: brand.hairline }]}
        >
          {routines.length === 0 ? (
            <View style={styles.emptyRow}>
              <NativeSymbol
                ios="clock"
                android="time-outline"
                size={18}
                color={tokens.faintForeground}
              />
              <Text style={[styles.emptyText, { color: tokens.mutedForeground }]}>
                {t`No active scheduled routines`}
              </Text>
            </View>
          ) : (
            routines.map((entry, index) => (
              <Pressable
                key={entry.routine.id}
                accessibilityRole="button"
                onPress={() => {
                  hapticSelection();
                  router.push({
                    pathname: "/routine",
                    params: {
                      botId: entry.botId,
                      botName: entry.botName,
                      routineId: entry.routine.id,
                      origin: "profile",
                    },
                  });
                }}
                style={({ pressed }) => [
                  styles.listRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: brand.hairline,
                  },
                  pressed && styles.rowPressed,
                ]}
              >
                <View style={[styles.routineIconBox, { backgroundColor: brand.surfaceMuted }]}>
                  <NativeSymbol ios="clock.fill" android="time" size={18} color={brand.accent} />
                </View>
                <View style={styles.rowBody}>
                  <Text numberOfLines={1} style={[styles.rowTitle, { color: tokens.foreground }]}>
                    {entry.routine.name || t`Routine`}
                  </Text>
                  <Text
                    numberOfLines={1}
                    style={[styles.rowSubtitle, { color: tokens.mutedForeground }]}
                  >
                    {entry.botName
                      ? `${entry.botName}, ${formatNextRun(entry.routine.nextRunAt)}`
                      : formatNextRun(entry.routine.nextRunAt)}
                  </Text>
                </View>
                <NativeSymbol
                  ios="chevron.right"
                  android="chevron-forward"
                  size={15}
                  color={tokens.faintForeground}
                />
              </Pressable>
            ))
          )}
        </View>
      </View>

      {/* Recent Activity */}
      <View style={styles.section}>
        <SectionHeader
          title={t`Recent activity`}
          actionLabel={activity.recent.length > 0 ? t`See all` : undefined}
          onAction={() => onSelectTab("activity")}
        />
        <View
          style={[styles.card, { backgroundColor: brand.surface, borderColor: brand.hairline }]}
        >
          {activity.recent.length === 0 ? (
            <View style={styles.emptyRow}>
              <NativeSymbol
                ios="bolt"
                android="flash-outline"
                size={18}
                color={tokens.faintForeground}
              />
              <Text style={[styles.emptyText, { color: tokens.mutedForeground }]}>
                {t`No recent activity yet`}
              </Text>
            </View>
          ) : (
            activity.recent.slice(0, 4).map((run, index) => {
              const bot = botsById.get(run.botId);
              const statusText = runStatusLabel(run.status);
              const snippet = activityPreview(run);
              return (
                <Pressable
                  key={run.runId}
                  accessibilityRole="button"
                  onPress={() => openRun(run)}
                  style={({ pressed }) => [
                    styles.listRow,
                    index > 0 && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: brand.hairline,
                    },
                    pressed && styles.rowPressed,
                  ]}
                >
                  <BotAvatar
                    identity={run.botId}
                    color={bot?.color ?? brand.accentFill}
                    avatarSet={bot?.avatarSet}
                    status={run.status}
                    size={36}
                    motion="lazy"
                  />
                  <View style={styles.rowBody}>
                    <View style={styles.rowTitleLine}>
                      <Text
                        numberOfLines={1}
                        style={[styles.rowTitle, { color: tokens.foreground }]}
                      >
                        {run.botName}
                      </Text>
                      <Text style={[styles.timeText, { color: tokens.faintForeground }]}>
                        {formatActivityRelativeTime(run.updatedAt)}
                      </Text>
                    </View>
                    <Text
                      numberOfLines={1}
                      style={[styles.rowSubtitle, { color: tokens.mutedForeground }]}
                    >
                      {snippet ? `${statusText}: ${snippet}` : statusText}
                    </Text>
                  </View>
                </Pressable>
              );
            })
          )}
        </View>
      </View>
    </ScrollView>
  );
}

function SectionHeader({
  title,
  actionLabel,
  onAction,
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  return (
    <View style={styles.sectionHeader}>
      <Text style={[styles.sectionTitle, { color: tokens.mutedForeground }]}>{title}</Text>
      {actionLabel && onAction ? (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onAction}>
          <Text style={[styles.sectionAction, { color: brand.accent }]}>{actionLabel}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function StatCard({
  testID,
  label,
  value,
  ios,
  android,
  accentColor,
  iconBg,
  highlighted = false,
  onPress,
}: {
  testID: string;
  label: string;
  value: number;
  ios: string;
  android: ComponentProps<typeof NativeSymbol>["android"];
  accentColor: string;
  iconBg: string;
  highlighted?: boolean;
  onPress: () => void;
}) {
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${value}`}
      onPress={() => {
        hapticSelection();
        onPress();
      }}
      style={({ pressed }) => [
        styles.statCard,
        {
          backgroundColor: brand.surface,
          borderColor: highlighted ? brand.accentBorder : brand.hairline,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      <View style={[styles.statIcon, { backgroundColor: iconBg }]}>
        <NativeSymbol ios={ios} android={android} size={17} color={accentColor} />
      </View>
      <Text style={[styles.statValue, { color: tokens.foreground }]}>{value}</Text>
      <Text numberOfLines={1} style={[styles.statLabel, { color: tokens.mutedForeground }]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 18,
    gap: 22,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  headerTitleGroup: {
    flex: 1,
    minWidth: 0,
  },
  brandKicker: {
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.8,
    textTransform: "uppercase",
  },
  welcomeTitle: {
    marginTop: 2,
    fontSize: 25,
    lineHeight: 33,
    fontWeight: "700",
    letterSpacing: -0.5,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  section: {
    gap: 10,
  },
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 2,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  sectionAction: {
    fontSize: 14,
    fontWeight: "600",
  },
  statGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  statCard: {
    width: "48.3%",
    flexGrow: 1,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 15,
    gap: 8,
  },
  statIcon: {
    width: 32,
    height: 32,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  statValue: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.6,
  },
  statLabel: {
    fontSize: 13,
    fontWeight: "500",
  },
  computerCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    borderRadius: 20,
    borderWidth: 1,
    padding: 16,
  },
  computerIconBox: {
    width: 44,
    height: 44,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  computerText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: "600",
  },
  cardSubtitle: {
    fontSize: 13,
  },
  card: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  listRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  rowPressed: {
    opacity: 0.65,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  rowTitleLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  rowTitle: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: "600",
  },
  rowSubtitle: {
    fontSize: 13,
  },
  timeMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  timeText: {
    fontSize: 12,
  },
  statusPill: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  statusPillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  routineIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 16,
  },
  emptyText: {
    fontSize: 14,
  },
});
