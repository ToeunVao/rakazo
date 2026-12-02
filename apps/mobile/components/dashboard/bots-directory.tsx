import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBrandTokens } from "../../lib/appearance/brand";
import type { DashboardBot } from "../../lib/dashboard/dashboard-metrics";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens } from "../../lib/native/native";
import { BotAvatar } from "../bots/bot-avatar";
import { LanguageGlobeButton } from "../i18n/language-globe-button";
import { GlassIconButton } from "../native/glass-icon-button";
import { NativeSymbol } from "../native/native-symbol";
import { FLOATING_TAB_BAR_HEIGHT } from "../navigation/floating-tab-bar";

type BotFilter = "all" | "working" | "computer";

/** Dedicated Bots tab showing the user's AI bot team with status, computer access, and creation. */
export function BotsDirectory({
  bots,
  archivedCount,
  refreshing,
  onRefresh,
  onOpenBot,
  onNewBot,
}: {
  bots: readonly DashboardBot[];
  archivedCount: number;
  refreshing: boolean;
  onRefresh: () => void;
  onOpenBot: (bot: DashboardBot) => void;
  onNewBot: () => void;
}) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [filter, setFilter] = useState<BotFilter>("all");

  const filtered = useMemo(() => {
    if (filter === "working") {
      return bots.filter((bot) => bot.threadStatus === "working" || bot.status === "working");
    }
    if (filter === "computer") {
      return bots.filter(
        (bot) =>
          "computerMode" in bot &&
          (bot.computerMode === "team" || bot.computerMode === "dedicated"),
      );
    }
    return bots;
  }, [bots, filter]);

  const filters: Array<{ id: BotFilter; label: string }> = [
    { id: "all", label: t`All` },
    { id: "working", label: t`Working` },
    { id: "computer", label: t`Computer` },
  ];

  return (
    <ScrollView
      testID="bots-directory"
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
      <View style={styles.header}>
        <Text accessibilityRole="header" style={[styles.title, { color: tokens.foreground }]}>
          {t`Bots`}
        </Text>
        <View style={styles.headerActions}>
          <LanguageGlobeButton />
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
          <Pressable
            testID="bots-new-bot-button"
            accessibilityRole="button"
            accessibilityLabel={t`New bot`}
            onPress={() => {
              hapticSelection();
              onNewBot();
            }}
            style={({ pressed }) => [
              styles.newButton,
              { backgroundColor: pressed ? brand.accentPressed : brand.accentFill },
            ]}
          >
            <NativeSymbol ios="plus" android="add" size={16} color={brand.accentForeground} />
            <Text style={[styles.newButtonLabel, { color: brand.accentForeground }]}>{t`New`}</Text>
          </Pressable>
        </View>
      </View>

      {bots.length > 1 ? (
        <View style={styles.filterRow}>
          {filters.map((option) => {
            const selected = option.id === filter;
            return (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  hapticSelection();
                  setFilter(option.id);
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: selected ? brand.accentSoft : brand.surface,
                    borderColor: selected ? brand.accentBorder : brand.hairline,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.chipText,
                    { color: selected ? brand.accent : tokens.mutedForeground },
                  ]}
                >
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {filtered.length === 0 ? (
        <View
          style={[
            styles.emptyCard,
            { backgroundColor: brand.surface, borderColor: brand.hairline },
          ]}
        >
          <NativeSymbol ios="cpu" android="hardware-chip-outline" size={32} color={brand.accent} />
          <Text style={[styles.emptyTitle, { color: tokens.foreground }]}>
            {filter === "all" ? t`No AI bots yet` : t`No matching bots`}
          </Text>
          {filter === "all" ? (
            <Pressable
              accessibilityRole="button"
              onPress={onNewBot}
              style={[styles.emptyAction, { backgroundColor: brand.accentFill }]}
            >
              <Text style={[styles.emptyActionText, { color: brand.accentForeground }]}>
                {t`Create your first AI bot`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View
          style={[styles.card, { backgroundColor: brand.surface, borderColor: brand.hairline }]}
        >
          {filtered.map((bot, index) => {
            const working = bot.threadStatus === "working" || bot.status === "working";
            return (
              <Pressable
                key={bot.id}
                accessibilityRole="button"
                onPress={() => {
                  hapticSelection();
                  onOpenBot(bot);
                }}
                style={({ pressed }) => [
                  styles.botRow,
                  index > 0 && {
                    borderTopWidth: StyleSheet.hairlineWidth,
                    borderTopColor: brand.hairline,
                  },
                  pressed && styles.pressed,
                ]}
              >
                <BotAvatar
                  identity={bot.id}
                  color={bot.color}
                  avatarSet={bot.avatarSet}
                  status={bot.threadStatus}
                  size={44}
                  motion="lazy"
                />
                <View style={styles.botInfo}>
                  <View style={styles.botTitleRow}>
                    <Text numberOfLines={1} style={[styles.botName, { color: tokens.foreground }]}>
                      {bot.name}
                    </Text>
                    {working ? (
                      <View style={[styles.workingBadge, { backgroundColor: brand.accentSoft }]}>
                        <Text style={[styles.workingBadgeText, { color: brand.accent }]}>
                          {t`Working`}
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <Text
                    numberOfLines={1}
                    style={[styles.botPreview, { color: tokens.mutedForeground }]}
                  >
                    {bot.preview || t`Ready to help`}
                  </Text>
                </View>
                <View style={styles.botActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t`Open ${bot.name} computer`}
                    hitSlop={6}
                    onPress={() => {
                      hapticSelection();
                      router.push({
                        pathname: "/computer",
                        params: { botId: bot.id, name: bot.name },
                      });
                    }}
                    style={[styles.iconPill, { backgroundColor: brand.surfaceMuted }]}
                  >
                    <NativeSymbol
                      ios="desktopcomputer"
                      android="desktop-outline"
                      size={16}
                      color={tokens.mutedForeground}
                    />
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t`Open ${bot.name} settings`}
                    hitSlop={6}
                    onPress={() => {
                      hapticSelection();
                      router.push({
                        pathname: "/bot-profile",
                        params: { botId: bot.id, name: bot.name },
                      });
                    }}
                    style={[styles.iconPill, { backgroundColor: brand.surfaceMuted }]}
                  >
                    <NativeSymbol
                      ios="slider.horizontal.3"
                      android="options-outline"
                      size={16}
                      color={tokens.mutedForeground}
                    />
                  </Pressable>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}

      {archivedCount > 0 ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            hapticSelection();
            router.push("/archived-bots");
          }}
          style={[
            styles.archivedRow,
            { backgroundColor: brand.surface, borderColor: brand.hairline },
          ]}
        >
          <NativeSymbol
            ios="archivebox"
            android="archive-outline"
            size={18}
            color={tokens.mutedForeground}
          />
          <Text style={[styles.archivedLabel, { color: tokens.foreground }]}>
            {t`Archived bots (${ph({ count: archivedCount })})`}
          </Text>
          <NativeSymbol
            ios="chevron.right"
            android="chevron-forward"
            size={15}
            color={tokens.faintForeground}
          />
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 18,
    gap: 16,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  title: {
    fontSize: 28,
    fontWeight: "700",
    letterSpacing: -0.5,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  newButton: {
    height: 36,
    borderRadius: 18,
    paddingHorizontal: 13,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  newButtonLabel: {
    fontSize: 14,
    fontWeight: "600",
  },
  filterRow: {
    flexDirection: "row",
    gap: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipText: {
    fontSize: 13,
    fontWeight: "600",
  },
  card: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  botRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
    paddingVertical: 13,
  },
  pressed: {
    opacity: 0.7,
  },
  botInfo: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  botTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  botName: {
    flexShrink: 1,
    fontSize: 16,
    fontWeight: "600",
  },
  botPreview: {
    fontSize: 13,
  },
  workingBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  workingBadgeText: {
    fontSize: 11,
    fontWeight: "600",
  },
  botActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  iconPill: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyCard: {
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 32,
    alignItems: "center",
    gap: 12,
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: "600",
  },
  emptyAction: {
    marginTop: 4,
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  emptyActionText: {
    fontSize: 15,
    fontWeight: "600",
  },
  archivedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  archivedLabel: {
    flex: 1,
    fontSize: 15,
    fontWeight: "500",
  },
});
