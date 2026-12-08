import type { MenuAction } from "@expo/ui/community/menu";
import { MenuView } from "@expo/ui/community/menu";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Stack, useFocusEffect, useRouter } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { errorText } from "../../lib/api/user-error";
import { useBrandTokens } from "../../lib/appearance/brand";
import type { DashboardBot } from "../../lib/dashboard/dashboard-metrics";
import { useDateLocale } from "../../lib/i18n/i18n";
import { fetchSpaceActivity } from "../../lib/inbox/activity";
import { useSideInsets } from "../../lib/layout/side-insets";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { iosAtLeast } from "../../lib/native/native-controls";
import { rpcQuery, useSave } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import type { GlobalRoutineItem } from "../../lib/routines/global-routines";
import { invalidateGlobalRoutines, useGlobalRoutines } from "../../lib/routines/global-routines";
import { deviceTimeZone, routineRowDetail } from "../../lib/routines/routine";
import { removeBotRoutine, setRoutineActive } from "../../lib/routines/routine-store";
import { BotAvatar } from "../bots/bot-avatar";
import { GlassIconButton } from "../native/glass-icon-button";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";
import { GlobalRoutineCard } from "./global-routine-card";
import { RoutineBotPickerSheet } from "./routine-bot-picker-sheet";

type StatusFilter = "all" | "active" | "running" | "paused";

/** Centralized Global Routines screen redesigned around Apple Reminders hierarchy. */
export function GlobalRoutinesView() {
  const { t } = useLingui();
  const router = useRouter();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const appearance = useResolvedAppearance();
  const dateLocale = useDateLocale();
  const insets = useSafeAreaInsets();
  const sideInsets = useSideInsets();

  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [botFilter, setBotFilter] = useState<string>("all");
  const [botSheetOpen, setBotSheetOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const botsQuery = useScreenQuery(rpcQuery("bots/list"));
  const activityQuery = useScreenQuery({
    queryKey: ["space-activity"] as const,
    queryFn: fetchSpaceActivity,
  });
  const bots = useMemo<DashboardBot[]>(
    () => (botsQuery.data ?? []).filter((bot) => !bot.archivedAt),
    [botsQuery.data],
  );
  const globalRoutines = useGlobalRoutines(
    bots,
    bots.length > 0,
    activityQuery.data?.active ?? [],
    activityQuery.data?.recent ?? [],
  );

  useFocusEffect(
    useCallback(() => {
      void globalRoutines.refetch();
    }, [globalRoutines.refetch]),
  );

  const runNow = useSave({
    save: (routineId: string, send) => send("routines/testRun", { routineId }),
    stale: [["space-activity"], ["global-routines"]],
    onFailed: (cause) => {
      Alert.alert(t`Could not run routine`, errorText(cause, t`Try again.`));
    },
  });

  const countsByBotId = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of globalRoutines.items) {
      map.set(item.botId, (map.get(item.botId) ?? 0) + 1);
    }
    return map;
  }, [globalRoutines.items]);

  const selectedBot = useMemo(
    () => (botFilter === "all" ? null : (bots.find((bot) => bot.id === botFilter) ?? null)),
    [bots, botFilter],
  );

  const filtered = useMemo(() => {
    return globalRoutines.items.filter((item) => {
      if (botFilter !== "all" && item.botId !== botFilter) return false;
      if (statusFilter === "active") return item.routine.active;
      if (statusFilter === "running") return item.isRunning;
      if (statusFilter === "paused") return !item.routine.active;
      return true;
    });
  }, [globalRoutines.items, botFilter, statusFilter]);

  const timeZone = deviceTimeZone();

  function openCreateForBot(bot: DashboardBot) {
    hapticSelection();
    router.push({
      pathname: "/routine",
      params: { botId: bot.id, botName: bot.name, origin: "profile" },
    });
  }

  function handleQuickCreate() {
    if (bots.length === 1) {
      openCreateForBot(bots[0]!);
      return;
    }
    if (bots.length === 0) {
      router.push("/new-bot");
      return;
    }
    if (selectedBot) {
      openCreateForBot(selectedBot);
      return;
    }
    openCreateForBot(bots[0]!);
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await Promise.all([botsQuery.refetch(), activityQuery.refetch(), globalRoutines.refetch()]);
    } finally {
      setRefreshing(false);
    }
  }

  function handleToggle(item: GlobalRoutineItem, active: boolean) {
    hapticSelection();
    setRoutineActive(item.botId, item.routine, active, (cause) =>
      Alert.alert(t`Could not update routine`, errorText(cause, t`Try again.`)),
    );
    invalidateGlobalRoutines();
  }

  async function handleRemove(item: GlobalRoutineItem) {
    setDeletingId(item.routine.id);
    try {
      await removeBotRoutine(item.botId, item.routine.id);
      invalidateGlobalRoutines();
      await globalRoutines.refetch();
    } catch (cause) {
      Alert.alert(t`Could not delete routine`, errorText(cause, t`Try again.`));
    } finally {
      setDeletingId(null);
    }
  }

  function confirmDelete(item: GlobalRoutineItem) {
    if (deletingId) return;
    Alert.alert(
      item.routine.name.trim()
        ? t`Delete "${ph({ name: item.routine.name })}"?`
        : t`Delete this routine?`,
      t`This permanently deletes the routine and its run history.`,
      [
        { text: t`Cancel`, style: "cancel" },
        { text: t`Delete`, style: "destructive", onPress: () => void handleRemove(item) },
      ],
    );
  }

  function formatNextRun(iso: string | null): string {
    if (!iso) return t`Not scheduled`;
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return t`Not scheduled`;
    return date.toLocaleString(dateLocale, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  }

  const botMenuActions = useMemo<MenuAction[]>(
    () =>
      bots.map((bot) => ({
        id: bot.id,
        title: bot.name,
        image: Platform.OS === "ios" ? "cpu" : undefined,
      })),
    [bots],
  );

  const headerRight =
    bots.length > 1 ? (
      <MenuView
        title={t`Choose a bot`}
        actions={botMenuActions}
        colorScheme={appearance}
        onPressAction={({ nativeEvent }) => {
          const picked = bots.find((bot) => bot.id === nativeEvent.event);
          if (picked) openCreateForBot(picked);
        }}
      >
        <View
          testID="global-routines-add"
          accessibilityRole="button"
          accessibilityLabel={t`New routine`}
          style={[
            styles.headerAddButton,
            { backgroundColor: brand.surface, borderColor: brand.hairline },
          ]}
        >
          <NativeSymbol ios="plus" android="add" size={19} color={brand.accent} />
        </View>
      </MenuView>
    ) : (
      <GlassIconButton
        accessibilityLabel={t`New routine`}
        ios="plus"
        android="add"
        onPress={handleQuickCreate}
      />
    );

  const header = (
    <Stack.Screen
      options={
        iosAtLeast(26) && bots.length > 1
          ? {
              title: t`Routines`,
              headerShadowVisible: false,
              unstable_headerRightItems: () => [
                {
                  type: "menu" as const,
                  label: t`New routine`,
                  icon: { type: "sfSymbol" as const, name: "plus" },
                  menu: {
                    title: t`Choose a bot`,
                    items: bots.map((bot) => ({
                      type: "action" as const,
                      label: bot.name,
                      icon: { type: "sfSymbol" as const, name: "cpu" },
                      onPress: () => openCreateForBot(bot),
                    })),
                  },
                },
              ],
            }
          : {
              title: t`Routines`,
              headerShadowVisible: false,
              headerRight: () => headerRight,
            }
      }
    />
  );

  const loading = botsQuery.isLoading || globalRoutines.isLoading;
  const loadError = botsQuery.error ?? globalRoutines.error;
  const hasFilters = botFilter !== "all" || statusFilter !== "all";

  const statusTabs: Array<{ id: StatusFilter; label: string }> = [
    { id: "all", label: t`All` },
    { id: "active", label: t`Active` },
    { id: "running", label: t`Running` },
    { id: "paused", label: t`Paused` },
  ];

  const statCards = [
    {
      id: "active" as const,
      label: t`Active`,
      value: globalRoutines.stats.active,
      accent: brand.accent,
      iconBg: brand.accentSoft,
      ios: "bolt.fill" as const,
      android: "flash" as const,
    },
    {
      id: "running" as const,
      label: t`Running`,
      value: globalRoutines.stats.running,
      accent: tokens.success,
      iconBg: appearance === "dark" ? "rgba(48, 209, 88, 0.16)" : "rgba(52, 199, 89, 0.12)",
      ios: "play.circle.fill" as const,
      android: "play-circle" as const,
    },
    {
      id: "paused" as const,
      label: t`Paused`,
      value: globalRoutines.stats.paused,
      accent: tokens.mutedForeground,
      iconBg: brand.surfaceMuted,
      ios: "pause.circle.fill" as const,
      android: "pause-circle" as const,
    },
  ];

  const cardShadowColor = appearance === "dark" ? brand.canvas : tokens.foreground;

  return (
    <View
      testID="global-routines-screen"
      style={[styles.screen, { backgroundColor: brand.canvas }]}
    >
      {header}
      <ScrollView
        style={sideInsets}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(insets.bottom, 20) + 16 },
        ]}
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void handleRefresh()}
            tintColor={brand.accent}
            colors={[brand.accentFill]}
          />
        }
      >
        {/* Statistics dashboard: 3 compact Apple Reminders cards in one row */}
        <View style={styles.statsRow}>
          {statCards.map((stat) => {
            const selected = statusFilter === stat.id;
            return (
              <Pressable
                key={stat.id}
                testID={`routines-stat-${stat.id}`}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  hapticSelection();
                  setStatusFilter((current) => (current === stat.id ? "all" : stat.id));
                }}
                style={[
                  styles.statCard,
                  {
                    backgroundColor: brand.surface,
                    borderColor: selected ? stat.accent : brand.hairline,
                    shadowColor: cardShadowColor,
                  },
                ]}
              >
                <View style={styles.statTopRow}>
                  <View style={[styles.statIconWrap, { backgroundColor: stat.iconBg }]}>
                    <NativeSymbol
                      ios={stat.ios}
                      android={stat.android}
                      size={14}
                      color={stat.accent}
                    />
                  </View>
                  <Text
                    style={[
                      styles.statValue,
                      { color: stat.value > 0 ? stat.accent : tokens.foreground },
                    ]}
                  >
                    {stat.value}
                  </Text>
                </View>
                <Text
                  numberOfLines={1}
                  style={[styles.statLabel, { color: tokens.mutedForeground }]}
                >
                  {stat.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Compact bot selector (opens native-style bottom sheet) */}
        {bots.length > 1 ? (
          <Pressable
            testID="routines-bot-selector"
            accessibilityRole="button"
            accessibilityLabel={t`Filter by Bot`}
            onPress={() => {
              hapticSelection();
              setBotSheetOpen(true);
            }}
            style={[
              styles.botSelector,
              {
                backgroundColor: brand.surface,
                borderColor: selectedBot ? brand.accent : brand.hairline,
              },
            ]}
          >
            <View style={styles.botSelectorLeft}>
              {selectedBot ? (
                <BotAvatar
                  color={selectedBot.color}
                  identity={selectedBot.id}
                  avatarSet={selectedBot.avatarSet}
                  size={22}
                />
              ) : (
                <NativeSymbol
                  ios="square.grid.2x2"
                  android="grid-outline"
                  size={16}
                  color={brand.accent}
                />
              )}
              <Text
                numberOfLines={1}
                style={[styles.botSelectorLabel, { color: tokens.foreground }]}
              >
                {selectedBot ? selectedBot.name : t`All Bots`}
              </Text>
            </View>
            <View style={styles.botSelectorRight}>
              <Text style={[styles.botSelectorCount, { color: tokens.mutedForeground }]}>
                {selectedBot
                  ? (countsByBotId.get(selectedBot.id) ?? 0)
                  : globalRoutines.stats.total}
              </Text>
              <NativeSymbol
                ios="chevron.up.chevron.down"
                android="chevron-down"
                size={13}
                color={tokens.mutedForeground}
              />
            </View>
          </Pressable>
        ) : null}

        {/* Compact iOS-style segmented status control */}
        <View
          accessibilityRole="tablist"
          style={[
            styles.segmentedTrack,
            { backgroundColor: brand.surfaceMuted, borderColor: brand.hairline },
          ]}
        >
          {statusTabs.map((tab) => {
            const selected = statusFilter === tab.id;
            return (
              <Pressable
                key={tab.id}
                testID={`routines-filter-status-${tab.id}`}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                onPress={() => {
                  hapticSelection();
                  setStatusFilter(tab.id);
                }}
                style={[
                  styles.segmentButton,
                  selected && [
                    styles.segmentSelected,
                    { backgroundColor: brand.surface, shadowColor: cardShadowColor },
                  ],
                ]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.segmentLabel,
                    { color: selected ? tokens.foreground : tokens.mutedForeground },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {/* Loading, Error, Empty, or Live Routine Cards */}
        {loading && globalRoutines.items.length === 0 ? (
          <View style={styles.stateBox}>
            <ActivityIndicator color={brand.accent} />
            <Text style={[styles.stateSubtitle, { color: tokens.mutedForeground }]}>
              {t`Loading routines…`}
            </Text>
          </View>
        ) : loadError && globalRoutines.items.length === 0 ? (
          <View
            testID="global-routines-error"
            style={[
              styles.stateCard,
              { backgroundColor: brand.surface, borderColor: brand.hairline },
            ]}
          >
            <View style={[styles.stateIconWrap, { backgroundColor: brand.surfaceMuted }]}>
              <NativeSymbol
                ios="wifi.exclamationmark"
                android="cloud-offline-outline"
                size={24}
                color={tokens.destructive}
              />
            </View>
            <Text style={[styles.stateTitle, { color: tokens.foreground }]}>
              {t`Could not load routines`}
            </Text>
            <Text style={[styles.stateSubtitle, { color: tokens.mutedForeground }]}>
              {errorText(loadError, t`Check your connection and try again.`)}
            </Text>
            <NativeActionButton
              label={t`Try again`}
              variant="text"
              prominence="secondary"
              onPress={() => void handleRefresh()}
            />
          </View>
        ) : filtered.length === 0 ? (
          <View
            testID="global-routines-empty"
            style={[
              styles.stateCard,
              { backgroundColor: brand.surface, borderColor: brand.hairline },
            ]}
          >
            <View style={[styles.stateIconWrap, { backgroundColor: brand.accentSoft }]}>
              <NativeSymbol
                ios="calendar.badge.clock"
                android="calendar-outline"
                size={24}
                color={brand.accent}
              />
            </View>
            <Text style={[styles.stateTitle, { color: tokens.foreground }]}>
              {globalRoutines.items.length === 0
                ? t`No routines yet`
                : t`No routines match your filters`}
            </Text>
            <Text style={[styles.stateSubtitle, { color: tokens.mutedForeground }]}>
              {globalRoutines.items.length === 0
                ? t`Schedule a recurring task for any bot to run automatically.`
                : t`Try selecting a different bot or status filter.`}
            </Text>
            {hasFilters && globalRoutines.items.length > 0 ? (
              <NativeActionButton
                label={t`Clear filters`}
                variant="text"
                prominence="secondary"
                onPress={() => {
                  hapticSelection();
                  setBotFilter("all");
                  setStatusFilter("all");
                }}
              />
            ) : bots.length > 0 ? (
              <Pressable
                testID="global-routines-empty-create"
                accessibilityRole="button"
                onPress={handleQuickCreate}
                style={[styles.primaryButton, { backgroundColor: brand.accentFill }]}
              >
                <Text style={[styles.primaryButtonText, { color: brand.accentForeground }]}>
                  {t`Create Routine`}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <View style={styles.cards}>
            {filtered.map((item) => (
              <GlobalRoutineCard
                key={item.routine.id}
                item={item}
                scheduleText={routineRowDetail(item.routine, timeZone)}
                nextRunText={formatNextRun(item.routine.nextRunAt)}
                isTriggeringRun={runNow.pending && runNow.input === item.routine.id}
                onPress={() =>
                  router.push({
                    pathname: "/routine",
                    params: {
                      botId: item.botId,
                      botName: item.botName,
                      routineId: item.routine.id,
                      origin: "profile",
                    },
                  })
                }
                onRunNow={() => {
                  hapticSelection();
                  runNow.run(item.routine.id);
                }}
                onViewDetails={() =>
                  router.push({
                    pathname: "/routine",
                    params: {
                      botId: item.botId,
                      botName: item.botName,
                      routineId: item.routine.id,
                      origin: "profile",
                    },
                  })
                }
                onViewHistory={() =>
                  router.push({
                    pathname: "/routine-runs",
                    params: {
                      botId: item.botId,
                      routineId: item.routine.id,
                      name: item.routine.name,
                    },
                  })
                }
                onEdit={() =>
                  router.push({
                    pathname: "/routine",
                    params: {
                      botId: item.botId,
                      botName: item.botName,
                      routineId: item.routine.id,
                      origin: "profile",
                      mode: "edit",
                    },
                  })
                }
                onToggleActive={() => handleToggle(item, !item.routine.active)}
                onDelete={() => confirmDelete(item)}
              />
            ))}
          </View>
        )}
      </ScrollView>

      <RoutineBotPickerSheet
        visible={botSheetOpen}
        bots={bots}
        selectedBotId={botFilter}
        totalCount={globalRoutines.stats.total}
        countsByBotId={countsByBotId}
        onSelect={setBotFilter}
        onClose={() => setBotSheetOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 12,
  },
  headerAddButton: {
    width: 34,
    height: 34,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  statsRow: {
    flexDirection: "row",
    gap: 10,
  },
  statCard: {
    flex: 1,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 6,
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  statTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  statIconWrap: {
    width: 26,
    height: 26,
    borderRadius: 13,
    alignItems: "center",
    justifyContent: "center",
  },
  statValue: {
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.5,
    fontVariant: ["tabular-nums"],
  },
  statLabel: {
    fontSize: 12,
    fontWeight: "600",
  },
  botSelector: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  botSelectorLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  botSelectorLabel: {
    fontSize: 14,
    fontWeight: "600",
    flexShrink: 1,
  },
  botSelectorRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  botSelectorCount: {
    fontSize: 13,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  segmentedTrack: {
    flexDirection: "row",
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 3,
    gap: 2,
  },
  segmentButton: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 7,
    paddingHorizontal: 6,
    borderRadius: 9,
  },
  segmentSelected: {
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 1,
  },
  segmentLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  stateBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 52,
    gap: 10,
  },
  stateCard: {
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 24,
    paddingVertical: 32,
    gap: 10,
  },
  stateIconWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 2,
  },
  stateTitle: {
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  stateSubtitle: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
  },
  primaryButton: {
    marginTop: 6,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: "600",
  },
  cards: {
    gap: 12,
  },
});
