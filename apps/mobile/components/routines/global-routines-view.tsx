import type { MenuAction } from "@expo/ui/community/menu";
import { MenuView } from "@expo/ui/community/menu";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Routine } from "@rakazo/contracts";
import { runStatusLabel } from "@rakazo/i18n/activity";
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
import { native, useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import { iosAtLeast } from "../../lib/native/native-controls";
import { rpcQuery } from "../../lib/query/query";
import { useScreenQuery } from "../../lib/query/screen-query";
import type { GlobalRoutineItem } from "../../lib/routines/global-routines";
import { invalidateGlobalRoutines, useGlobalRoutines } from "../../lib/routines/global-routines";
import { deviceTimeZone, routineRowDetail } from "../../lib/routines/routine";
import { removeBotRoutine, setRoutineActive } from "../../lib/routines/routine-store";
import { BotAvatar } from "../bots/bot-avatar";
import { GlassIconButton } from "../native/glass-icon-button";
import { GlassSurface } from "../native/glass-surface";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";

type StatusFilter = "all" | "active" | "running" | "paused";

/** Centralized Global Routines screen showing routines across all accessible workspace bots. */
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
    if (botFilter !== "all") {
      const selected = bots.find((bot) => bot.id === botFilter);
      if (selected) {
        openCreateForBot(selected);
        return;
      }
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

  function routineMenuActions(routine: Routine): MenuAction[] {
    return [
      {
        id: "edit",
        title: t`Edit`,
        image: Platform.OS === "ios" ? "pencil" : undefined,
      },
      {
        id: "toggle",
        title: routine.active ? t`Pause` : t`Resume`,
        image:
          Platform.OS === "ios" ? (routine.active ? "pause.circle" : "play.circle") : undefined,
      },
      {
        id: "history",
        title: t`Run history`,
        image: Platform.OS === "ios" ? "clock.arrow.circlepath" : undefined,
      },
      {
        id: "delete",
        title: t`Delete`,
        attributes: { destructive: true },
        image: Platform.OS === "ios" ? "trash" : undefined,
      },
    ];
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
          style={styles.headerAddButton}
        >
          <NativeSymbol ios="plus" android="add" size={20} color={brand.accent} />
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
              headerRight: () => headerRight,
            }
      }
    />
  );

  const loading = botsQuery.isLoading || globalRoutines.isLoading;
  const loadError = botsQuery.error ?? globalRoutines.error;

  const statusTabs: Array<{ id: StatusFilter; label: string }> = [
    { id: "all", label: t`All` },
    { id: "active", label: t`Active` },
    { id: "running", label: t`Running` },
    { id: "paused", label: t`Paused` },
  ];

  const cardSurface = {
    backgroundColor: brand.surface,
    borderColor: brand.hairline,
  };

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
        {/* Statistics cards */}
        <View style={styles.statsRow}>
          {[
            {
              id: "active" as const,
              label: t`Active`,
              value: globalRoutines.stats.active,
              color: globalRoutines.stats.active > 0 ? brand.accent : tokens.foreground,
            },
            {
              id: "running" as const,
              label: t`Running`,
              value: globalRoutines.stats.running,
              color: globalRoutines.stats.running > 0 ? tokens.success : tokens.foreground,
            },
            {
              id: "paused" as const,
              label: t`Paused`,
              value: globalRoutines.stats.paused,
              color: tokens.mutedForeground,
            },
          ].map((stat) => {
            const selected = statusFilter === stat.id;
            return (
              <GlassSurface
                key={stat.id}
                style={styles.statSurface}
                fallbackStyle={[
                  styles.statFallback,
                  cardSurface,
                  selected && { borderColor: brand.accent },
                ]}
              >
                <Pressable
                  testID={`routines-stat-${stat.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    hapticSelection();
                    setStatusFilter((current) => (current === stat.id ? "all" : stat.id));
                  }}
                  style={styles.statButton}
                >
                  <Text style={[styles.statValue, { color: stat.color }]}>{stat.value}</Text>
                  <Text style={[styles.statLabel, { color: tokens.mutedForeground }]}>
                    {stat.label}
                  </Text>
                </Pressable>
              </GlassSurface>
            );
          })}
        </View>

        {/* Bot filter pills */}
        {bots.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.filterRow}
          >
            <Pressable
              testID="routines-filter-bot-all"
              accessibilityRole="button"
              accessibilityState={{ selected: botFilter === "all" }}
              onPress={() => {
                hapticSelection();
                setBotFilter("all");
              }}
              style={[
                styles.filterPill,
                {
                  backgroundColor: botFilter === "all" ? brand.accentFill : brand.surface,
                  borderColor: botFilter === "all" ? brand.accentFill : brand.hairline,
                },
              ]}
            >
              <Text
                style={[
                  styles.filterLabel,
                  { color: botFilter === "all" ? brand.accentForeground : tokens.foreground },
                ]}
              >
                {t`All Bots`}
              </Text>
            </Pressable>
            {bots.map((bot) => {
              const selected = botFilter === bot.id;
              return (
                <Pressable
                  key={bot.id}
                  testID={`routines-filter-bot-${bot.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    hapticSelection();
                    setBotFilter(bot.id);
                  }}
                  style={[
                    styles.filterPill,
                    {
                      backgroundColor: selected ? brand.accentFill : brand.surface,
                      borderColor: selected ? brand.accentFill : brand.hairline,
                    },
                  ]}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.filterLabel,
                      { color: selected ? brand.accentForeground : tokens.foreground },
                    ]}
                  >
                    {bot.name}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        ) : null}

        {/* Status filter pills */}
        <View style={styles.filterRow}>
          {statusTabs.map((tab) => {
            const selected = statusFilter === tab.id;
            return (
              <Pressable
                key={tab.id}
                testID={`routines-filter-status-${tab.id}`}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => {
                  hapticSelection();
                  setStatusFilter(tab.id);
                }}
                style={[
                  styles.filterPill,
                  {
                    backgroundColor: selected ? brand.accentSoft : brand.surface,
                    borderColor: selected ? brand.accent : brand.hairline,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.filterLabel,
                    { color: selected ? brand.accent : tokens.mutedForeground },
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
          </View>
        ) : loadError && globalRoutines.items.length === 0 ? (
          <View testID="global-routines-error" style={styles.stateBox}>
            <Text style={[styles.stateText, { color: tokens.mutedForeground }]}>
              {t`Could not load routines`}
            </Text>
            <NativeActionButton
              label={t`Try again`}
              variant="text"
              prominence="secondary"
              onPress={() => void handleRefresh()}
            />
          </View>
        ) : filtered.length === 0 ? (
          <View testID="global-routines-empty" style={styles.stateBox}>
            <Text style={[styles.stateText, { color: tokens.mutedForeground }]}>
              {globalRoutines.items.length === 0
                ? t`No routines yet.`
                : t`No routines match this filter.`}
            </Text>
            {bots.length > 0 ? (
              <NativeActionButton
                label={t`New routine`}
                variant="text"
                prominence="secondary"
                onPress={handleQuickCreate}
              />
            ) : null}
          </View>
        ) : (
          <View style={styles.cards}>
            {filtered.map((item) => {
              const { routine } = item;
              const statusBadge = item.isRunning
                ? { label: t`Running`, color: tokens.success }
                : routine.active
                  ? { label: t`Active`, color: brand.accent }
                  : { label: t`Paused`, color: tokens.mutedForeground };
              const schedule = routineRowDetail(routine, timeZone);

              return (
                <GlassSurface
                  key={routine.id}
                  style={styles.cardSurface}
                  fallbackStyle={[styles.cardFallback, cardSurface]}
                >
                  <Pressable
                    testID={`routine-card-${routine.id}`}
                    accessibilityRole="button"
                    onPress={() =>
                      router.push({
                        pathname: "/routine",
                        params: {
                          botId: item.botId,
                          botName: item.botName,
                          routineId: routine.id,
                          origin: "profile",
                        },
                      })
                    }
                    style={styles.cardBody}
                  >
                    <View style={styles.cardTop}>
                      <View style={styles.cardTitleGroup}>
                        <Text
                          numberOfLines={1}
                          style={[styles.cardTitle, { color: tokens.foreground }]}
                        >
                          {routine.name}
                        </Text>
                        <View style={styles.botRow}>
                          {item.bot ? (
                            <BotAvatar
                              color={item.bot.color}
                              identity={item.bot.id}
                              avatarSet={item.bot.avatarSet}
                              size={18}
                            />
                          ) : null}
                          <Text
                            numberOfLines={1}
                            style={[styles.botName, { color: tokens.mutedForeground }]}
                          >
                            {item.botName}
                          </Text>
                        </View>
                      </View>

                      <View style={styles.cardTrailing}>
                        <View
                          style={[
                            styles.statusPill,
                            { backgroundColor: brand.surfaceMuted, borderColor: statusBadge.color },
                          ]}
                        >
                          <Text style={[styles.statusPillText, { color: statusBadge.color }]}>
                            {statusBadge.label}
                          </Text>
                        </View>
                        <MenuView
                          actions={routineMenuActions(routine)}
                          colorScheme={appearance}
                          onPressAction={({ nativeEvent }) => {
                            if (nativeEvent.event === "edit") {
                              router.push({
                                pathname: "/routine",
                                params: {
                                  botId: item.botId,
                                  botName: item.botName,
                                  routineId: routine.id,
                                  origin: "profile",
                                },
                              });
                            } else if (nativeEvent.event === "toggle") {
                              handleToggle(item, !routine.active);
                            } else if (nativeEvent.event === "history") {
                              router.push({
                                pathname: "/routine-runs",
                                params: {
                                  botId: item.botId,
                                  routineId: routine.id,
                                  name: routine.name,
                                },
                              });
                            } else if (nativeEvent.event === "delete") {
                              confirmDelete(item);
                            }
                          }}
                        >
                          <View
                            testID={`routine-menu-${routine.id}`}
                            accessibilityRole="button"
                            accessibilityLabel={t`Manage ${ph({ name: routine.name })}`}
                            style={styles.menuButton}
                          >
                            <NativeSymbol
                              ios="ellipsis.circle"
                              android="ellipsis-horizontal-circle-outline"
                              size={20}
                              color={tokens.mutedForeground}
                            />
                          </View>
                        </MenuView>
                      </View>
                    </View>

                    {schedule ? (
                      <Text
                        numberOfLines={2}
                        style={[styles.metaLine, { color: tokens.mutedForeground }]}
                      >
                        {schedule}
                      </Text>
                    ) : null}

                    <View style={styles.metaFooter}>
                      <Text style={[styles.metaSmall, { color: tokens.mutedForeground }]}>
                        {t`Next run`}: {formatNextRun(routine.nextRunAt)}
                      </Text>
                      {item.lastRunStatus ? (
                        <Text style={[styles.metaSmall, { color: tokens.mutedForeground }]}>
                          {runStatusLabel(item.lastRunStatus)}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                </GlassSurface>
              );
            })}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 16,
    paddingTop: 12,
    gap: 14,
  },
  headerAddButton: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  statsRow: {
    flexDirection: "row",
    gap: 10,
  },
  statSurface: {
    flex: 1,
    borderRadius: 16,
  },
  statFallback: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statButton: {
    paddingVertical: 12,
    paddingHorizontal: 10,
    alignItems: "center",
    gap: 2,
  },
  statValue: {
    fontSize: 22,
    fontWeight: "700",
    letterSpacing: -0.4,
  },
  statLabel: {
    fontSize: 12,
    fontWeight: "500",
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  filterPill: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 160,
  },
  filterLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
  stateBox: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 48,
    gap: 10,
  },
  stateText: {
    fontSize: 16,
    textAlign: "center",
  },
  cards: {
    gap: 10,
  },
  cardSurface: {
    borderRadius: 18,
  },
  cardFallback: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardBody: {
    padding: 14,
    gap: 8,
  },
  cardTop: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  cardTitleGroup: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: "700",
    letterSpacing: -0.2,
  },
  botRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  botName: {
    flexShrink: 1,
    fontSize: 13,
    fontWeight: "500",
  },
  cardTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  statusPill: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statusPillText: {
    fontSize: 11,
    fontWeight: "600",
  },
  menuButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  metaLine: {
    fontSize: 13,
    lineHeight: 18,
  },
  metaFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingTop: 2,
  },
  metaSmall: {
    fontSize: 12,
  },
  empty: {
    color: native.secondaryLabel,
  },
});
