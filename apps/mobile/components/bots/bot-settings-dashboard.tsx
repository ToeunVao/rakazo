import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Bot, BotAvatarSet, ComputerStatus, UsageDateRange } from "@rakazo/contracts";
import { BOT_NAME_MAX_LENGTH } from "@rakazo/contracts";
import { useRouter } from "expo-router";
import type { ComponentProps } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useBrandTokens } from "../../lib/appearance/brand";
import type { BotDashboardStats } from "../../lib/bots/bot-dashboard-stats";
import { formatCompactNumber, formatUsdCost } from "../../lib/bots/bot-dashboard-stats";
import { formatActivityRelativeTime } from "../../lib/inbox/activity";
import { native, useMobileTokens } from "../../lib/native/native";
import { NativeSymbol } from "../native/native-symbol";
import { SettingsGroup, SettingsRow } from "../settings/settings-group";
import { BotAvatar } from "./bot-avatar";
import { ProfileEditDialog } from "./profile-edit-dialog";

type StatCardItem = {
  key: string;
  label: string;
  value: string;
  ios: string;
  android: ComponentProps<typeof NativeSymbol>["android"];
  valueColor?: string;
};

/** Centered Apple-style bot profile hero with avatar, editable name, role/description, and live status. */
export function BotDashboardHero({
  bot,
  name,
  color,
  avatarSet,
  presence,
  disabled,
  onEditAvatar,
  onCommitName,
}: {
  bot: Bot | null;
  name: string;
  color: string;
  avatarSet: BotAvatarSet;
  presence: BotDashboardStats["presence"];
  disabled?: boolean;
  onEditAvatar: () => void;
  onCommitName: (next: string) => Promise<void>;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();

  const subtitle = bot?.title?.trim() || bot?.description?.trim() || "";
  const statusConfig =
    presence === "working"
      ? { color: brand.accent, label: t`Working` }
      : presence === "online"
        ? { color: tokens.success, label: t`Online` }
        : { color: tokens.mutedForeground, label: t`Offline` };

  return (
    <View style={styles.hero} testID="bot-settings-hero">
      {bot ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Edit avatar`}
          onPress={onEditAvatar}
          style={styles.avatarButton}
        >
          <BotAvatar
            color={color}
            avatarSet={avatarSet}
            identity={bot.id}
            size={88}
            status={bot.status}
          />
          <View
            style={[
              styles.avatarEditBadge,
              { backgroundColor: tokens.card, borderColor: tokens.border },
            ]}
          >
            <NativeSymbol ios="pencil" android="pencil" size={12} color={tokens.foreground} />
          </View>
        </Pressable>
      ) : (
        <View style={styles.avatarPlaceholder} />
      )}

      <View style={styles.nameWrap}>
        <ProfileEditDialog
          label={t`Name`}
          editLabel={t`Edit name`}
          value={name}
          maxLength={BOT_NAME_MAX_LENGTH}
          large
          onCommit={async (value) => {
            if (value && !disabled) await onCommitName(value);
          }}
        />
      </View>

      {subtitle ? (
        <Text numberOfLines={2} style={[styles.subtitle, { color: tokens.mutedForeground }]}>
          {subtitle}
        </Text>
      ) : null}

      <View style={styles.statusRow} testID="bot-settings-status">
        <View style={[styles.statusDot, { backgroundColor: statusConfig.color }]} />
        <Text style={[styles.statusText, { color: statusConfig.color }]}>{statusConfig.label}</Text>
      </View>
    </View>
  );
}

/** Compact two-column live & historical statistics dashboard with Today / 7D / 30D / All Time filters. */
export function BotOverviewStats({
  stats,
  range,
  onRangeChange,
}: {
  stats: BotDashboardStats;
  range: UsageDateRange;
  onRangeChange: (next: UsageDateRange) => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();

  const ranges: { key: UsageDateRange; label: string }[] = [
    { key: "today", label: t`Today` },
    { key: "7d", label: t`7 Days` },
    { key: "30d", label: t`30 Days` },
    { key: "all", label: t`All Time` },
  ];

  const cards: StatCardItem[] = [
    {
      key: "messages",
      label: t`Messages`,
      value: stats.messagesDisplay ?? "—",
      ios: "bubble.left",
      android: "chatbubble-outline",
    },
    {
      key: "completed",
      label: t`Completed tasks`,
      value: stats.completedTasks !== null ? formatCompactNumber(stats.completedTasks) : "—",
      ios: "checkmark.circle",
      android: "checkmark-circle-outline",
    },
    {
      key: "running",
      label: t`Running tasks`,
      value: stats.runningTasks !== null ? formatCompactNumber(stats.runningTasks) : "—",
      ios: "bolt.circle",
      android: "flash-outline",
      valueColor: stats.runningTasks && stats.runningTasks > 0 ? brand.accent : undefined,
    },
    {
      key: "routines",
      label: t`Active routines`,
      value: stats.activeRoutines !== null ? formatCompactNumber(stats.activeRoutines) : "—",
      ios: "calendar.badge.clock",
      android: "calendar-outline",
    },
    {
      key: "approvals",
      label: t`Pending approvals`,
      value: stats.pendingApprovals !== null ? formatCompactNumber(stats.pendingApprovals) : "—",
      ios: "checkmark.shield",
      android: "shield-checkmark-outline",
      valueColor:
        stats.pendingApprovals && stats.pendingApprovals > 0 ? tokens.destructive : undefined,
    },
    {
      key: "tokens",
      label: t`Token usage`,
      value: stats.totalTokens !== null ? formatCompactNumber(stats.totalTokens) : "—",
      ios: "cpu",
      android: "hardware-chip-outline",
    },
    {
      key: "cost",
      label: t`AI usage costs`,
      value: stats.costUsd !== null ? formatUsdCost(stats.costUsd) : "—",
      ios: "creditcard",
      android: "wallet-outline",
    },
    {
      key: "last-active",
      label: t`Last active`,
      value: stats.lastActiveAt ? formatActivityRelativeTime(stats.lastActiveAt) : "—",
      ios: "clock",
      android: "time-outline",
    },
  ];

  return (
    <View style={styles.overviewSection} testID="bot-settings-overview">
      <View style={styles.overviewHeader}>
        <Text
          accessibilityRole="header"
          style={[styles.sectionHeading, { color: tokens.foreground }]}
        >
          {t`Overview`}
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.rangeRow}
      >
        {ranges.map((item) => {
          const selected = range === item.key;
          return (
            <Pressable
              key={item.key}
              testID={`bot-stats-range-${item.key}`}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              onPress={() => onRangeChange(item.key)}
              style={[
                styles.rangePill,
                {
                  backgroundColor: selected ? brand.accent : brand.surfaceMuted,
                  borderColor: selected ? brand.accent : tokens.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.rangePillText,
                  { color: selected ? brand.accentForeground : tokens.foreground },
                ]}
              >
                {item.label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

      <View style={styles.statsGrid}>
        {cards.map((card) => (
          <View
            key={card.key}
            style={[styles.statCard, { backgroundColor: tokens.card, borderColor: tokens.border }]}
          >
            <View testID={`bot-stat-${card.key}`} style={styles.statCardInner}>
              <NativeSymbol ios={card.ios} android={card.android} size={18} color={brand.accent} />
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={[styles.statValue, { color: card.valueColor ?? tokens.foreground }]}
              >
                {card.value}
              </Text>
              <Text numberOfLines={1} style={[styles.statLabel, { color: tokens.mutedForeground }]}>
                {card.label}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </View>
  );
}

/** Organized navigation rows for Bot configuration (Avatar Studio, Skills, Memory, Integrations, Computer, Files). */
export function BotConfigurationLinks({
  botId,
  botName,
  computer,
  onOpenAvatarStudio,
}: {
  botId: string;
  botName: string;
  computer: ComputerStatus | null;
  onOpenAvatarStudio?: () => void;
}) {
  const { t } = useLingui();
  const router = useRouter();
  const tokens = useMobileTokens();

  return (
    <SettingsGroup label={t`Bot configuration`}>
      {onOpenAvatarStudio ? (
        <SettingsRow
          accessibilityRole="button"
          chevron="right"
          title={t`Avatar Studio`}
          leading={
            <NativeSymbol
              ios="face.smiling"
              android="happy-outline"
              color={tokens.mutedForeground}
            />
          }
          onPress={onOpenAvatarStudio}
        />
      ) : null}
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Skills`}
        leading={
          <NativeSymbol ios="sparkles" android="sparkles-outline" color={tokens.mutedForeground} />
        }
        onPress={() => router.push("/(settings)/skills")}
      />
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Memory and knowledge`}
        leading={<NativeSymbol ios="brain" android="bulb-outline" color={tokens.mutedForeground} />}
        onPress={() => router.push("/(settings)/memory")}
      />
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Tools and integrations`}
        leading={
          <NativeSymbol
            ios="puzzlepiece.extension"
            android="extension-puzzle-outline"
            color={tokens.mutedForeground}
          />
        }
        onPress={() => router.push("/(settings)/integrations")}
      />
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Bot computer`}
        value={
          computer?.state === "running"
            ? t`Running`
            : computer?.state === "suspended"
              ? t`Asleep`
              : undefined
        }
        leading={
          <NativeSymbol
            ios="desktopcomputer"
            android="desktop-outline"
            color={tokens.mutedForeground}
          />
        }
        onPress={() => router.push({ pathname: "/computer", params: { botId, name: botName } })}
      />
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Files and artifacts`}
        leading={
          <NativeSymbol ios="folder" android="folder-outline" color={tokens.mutedForeground} />
        }
        onPress={() => router.push({ pathname: "/artifacts", params: { botId } })}
      />
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Pages`}
        leading={
          <NativeSymbol
            ios="doc.richtext"
            android="document-text-outline"
            color={tokens.mutedForeground}
          />
        }
        onPress={() => router.push({ pathname: "/pages", params: { botId } })}
      />
    </SettingsGroup>
  );
}

/** Organized navigation rows for Activity & management (Routines, Activity, Usage, Meetings). */
export function BotActivityLinks({
  botId,
  botName,
  activeRoutines,
  meetingsEnabled,
}: {
  botId: string;
  botName: string;
  activeRoutines: number | null;
  meetingsEnabled?: boolean;
}) {
  const { t } = useLingui();
  const router = useRouter();
  const tokens = useMobileTokens();

  return (
    <SettingsGroup label={t`Activity and management`}>
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Tasks and routines`}
        value={activeRoutines !== null ? t`${ph({ count: activeRoutines })} on` : undefined}
        leading={<NativeSymbol ios="clock" android="time-outline" color={tokens.mutedForeground} />}
        onPress={() => router.push({ pathname: "/routines", params: { botId, name: botName } })}
      />
      <SettingsRow
        accessibilityRole="button"
        chevron="right"
        title={t`Usage and costs`}
        leading={
          <NativeSymbol
            ios="chart.bar"
            android="bar-chart-outline"
            color={tokens.mutedForeground}
          />
        }
        onPress={() => router.push("/(settings)/spending-limit")}
      />
      {meetingsEnabled ? (
        <SettingsRow
          accessibilityRole="button"
          chevron="right"
          title={t`Meetings`}
          leading={
            <NativeSymbol ios="video" android="videocam-outline" color={tokens.mutedForeground} />
          }
          onPress={() => router.push({ pathname: "/meetings", params: { botId } })}
        />
      ) : null}
    </SettingsGroup>
  );
}

const styles = StyleSheet.create({
  hero: {
    alignItems: "center",
    gap: 6,
    marginBottom: 20,
  },
  avatarButton: {
    padding: 4,
  },
  avatarPlaceholder: {
    width: 88,
    height: 88,
  },
  avatarEditBadge: {
    position: "absolute",
    right: 2,
    bottom: 2,
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  nameWrap: {
    alignItems: "center",
    marginTop: 4,
  },
  subtitle: {
    fontSize: 14,
    textAlign: "center",
    paddingHorizontal: 16,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  statusText: {
    fontSize: 14,
    fontWeight: "600",
  },
  overviewSection: {
    gap: 12,
    marginBottom: 24,
  },
  overviewHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sectionHeading: {
    fontSize: 18,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  rangeRow: {
    gap: 8,
    paddingVertical: 2,
  },
  rangePill: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rangePillText: {
    fontSize: 13,
    fontWeight: "600",
  },
  statsGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  statCard: {
    width: "48%",
    flexGrow: 1,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  statCardInner: {
    paddingHorizontal: 14,
    paddingVertical: 14,
    gap: 6,
  },
  statValue: {
    fontSize: 26,
    fontWeight: "700",
    letterSpacing: -0.5,
  },
  statLabel: {
    fontSize: 13,
    fontWeight: "500",
  },
  // Kept for future use if native grouped styles are needed
  groupedBg: {
    backgroundColor: native.groupedPage,
  },
});
