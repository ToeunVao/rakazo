import type { MenuAction } from "@expo/ui/community/menu";
import { MenuView } from "@expo/ui/community/menu";
import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { Routine, RunStatus } from "@rakazo/contracts";
import { runStatusLabel } from "@rakazo/i18n/activity";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { useBrandTokens } from "../../lib/appearance/brand";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native/native";
import type { GlobalRoutineItem } from "../../lib/routines/global-routines";
import { BotAvatar } from "../bots/bot-avatar";
import { NativeSymbol } from "../native/native-symbol";

export interface GlobalRoutineCardProps {
  item: GlobalRoutineItem;
  scheduleText: string;
  nextRunText: string;
  isTriggeringRun: boolean;
  onPress: () => void;
  onRunNow: () => void;
  onViewDetails: () => void;
  onViewHistory: () => void;
  onEdit: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
}

function isFailedStatus(status: RunStatus | null): boolean {
  return status === "failed" || status === "cancelled";
}

function isCompletedStatus(status: RunStatus | null): boolean {
  return status === "completed";
}

function botRoleText(item: GlobalRoutineItem): string | null {
  const bot = item.bot;
  if (!bot || !("description" in bot) || typeof bot.description !== "string") return null;
  const trimmed = bot.description.trim();
  return trimmed || null;
}

/** Modern rectangular routine card following Apple Reminders hierarchy with clear status separation. */
export function GlobalRoutineCard({
  item,
  scheduleText,
  nextRunText,
  isTriggeringRun,
  onPress,
  onRunNow,
  onViewDetails,
  onViewHistory,
  onEdit,
  onToggleActive,
  onDelete,
}: GlobalRoutineCardProps) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const appearance = useResolvedAppearance();
  const { routine } = item;

  const runningNow = item.isRunning || isTriggeringRun;
  const scheduleStatus = runningNow
    ? {
        label: t`Running`,
        color: tokens.success,
        bg: appearance === "dark" ? "rgba(48, 209, 88, 0.16)" : "rgba(52, 199, 89, 0.12)",
      }
    : routine.active
      ? {
          label: t`Active`,
          color: brand.accent,
          bg: brand.accentSoft,
        }
      : {
          label: t`Paused`,
          color: tokens.mutedForeground,
          bg: brand.surfaceMuted,
        };

  const role = botRoleText(item);
  const failed = isFailedStatus(item.lastRunStatus);
  const completed = isCompletedStatus(item.lastRunStatus);

  function menuActions(target: Routine): MenuAction[] {
    return [
      {
        id: "run_now",
        title: t`Run Now`,
        attributes: runningNow ? { disabled: true } : undefined,
        image: Platform.OS === "ios" ? "play.fill" : undefined,
      },
      {
        id: "details",
        title: t`View Details`,
        image: Platform.OS === "ios" ? "doc.text" : undefined,
      },
      {
        id: "history",
        title: t`Execution History`,
        image: Platform.OS === "ios" ? "clock.arrow.circlepath" : undefined,
      },
      {
        id: "edit",
        title: t`Edit Routine`,
        image: Platform.OS === "ios" ? "pencil" : undefined,
      },
      {
        id: "toggle",
        title: target.active ? t`Pause` : t`Resume`,
        image: Platform.OS === "ios" ? (target.active ? "pause.circle" : "play.circle") : undefined,
      },
      {
        id: "delete",
        title: t`Delete Routine`,
        attributes: { destructive: true },
        image: Platform.OS === "ios" ? "trash" : undefined,
      },
    ];
  }

  return (
    <View
      style={[
        styles.card,
        {
          backgroundColor: brand.surface,
          borderColor: runningNow ? tokens.success : brand.hairline,
          shadowColor: appearance === "dark" ? brand.canvas : tokens.foreground,
        },
      ]}
    >
      <Pressable
        testID={`routine-card-${routine.id}`}
        accessibilityRole="button"
        onPress={onPress}
        style={styles.cardBody}
      >
        {/* Top section: title, scheduling status pill, action menu */}
        <View style={styles.topRow}>
          <Text numberOfLines={2} style={[styles.title, { color: tokens.foreground }]}>
            {routine.name}
          </Text>

          <View style={styles.trailing}>
            <View
              testID={`routine-status-${routine.id}`}
              style={[styles.statusBadge, { backgroundColor: scheduleStatus.bg }]}
            >
              {runningNow ? (
                <ActivityIndicator
                  size="small"
                  color={scheduleStatus.color}
                  style={styles.spinner}
                />
              ) : (
                <View style={[styles.statusDot, { backgroundColor: scheduleStatus.color }]} />
              )}
              <Text style={[styles.statusText, { color: scheduleStatus.color }]}>
                {scheduleStatus.label}
              </Text>
            </View>

            <MenuView
              actions={menuActions(routine)}
              colorScheme={appearance}
              onPressAction={({ nativeEvent }) => {
                switch (nativeEvent.event) {
                  case "run_now":
                    if (!runningNow) onRunNow();
                    break;
                  case "details":
                    onViewDetails();
                    break;
                  case "history":
                    onViewHistory();
                    break;
                  case "edit":
                    onEdit();
                    break;
                  case "toggle":
                    onToggleActive();
                    break;
                  case "delete":
                    onDelete();
                    break;
                }
              }}
            >
              <View
                testID={`routine-menu-${routine.id}`}
                accessibilityRole="button"
                accessibilityLabel={t`Manage ${ph({ name: routine.name })}`}
                style={[styles.menuButton, { backgroundColor: brand.surfaceMuted }]}
              >
                <NativeSymbol
                  ios="ellipsis"
                  android="ellipsis-horizontal"
                  size={16}
                  color={tokens.mutedForeground}
                />
              </View>
            </MenuView>
          </View>
        </View>

        {/* Bot info row */}
        <View style={styles.botRow}>
          {item.bot ? (
            <BotAvatar
              color={item.bot.color}
              identity={item.bot.id}
              avatarSet={item.bot.avatarSet}
              size={22}
            />
          ) : null}
          <Text numberOfLines={1} style={[styles.botName, { color: tokens.foreground }]}>
            {item.botName}
          </Text>
          {role ? (
            <Text numberOfLines={1} style={[styles.botRole, { color: tokens.mutedForeground }]}>
              {role}
            </Text>
          ) : null}
        </View>

        <View style={[styles.divider, { backgroundColor: brand.hairline }]} />

        {/* Schedule & execution metadata */}
        <View style={styles.metaList}>
          {scheduleText ? (
            <View style={styles.metaRow}>
              <NativeSymbol
                ios="clock"
                android="time-outline"
                size={14}
                color={tokens.mutedForeground}
              />
              <Text numberOfLines={1} style={[styles.metaText, { color: tokens.mutedForeground }]}>
                {t`Schedule`}: {scheduleText}
              </Text>
            </View>
          ) : null}

          <View style={styles.metaRow}>
            <NativeSymbol
              ios="calendar"
              android="calendar-outline"
              size={14}
              color={tokens.mutedForeground}
            />
            <Text numberOfLines={1} style={[styles.metaText, { color: tokens.mutedForeground }]}>
              {t`Next run`}: {nextRunText}
            </Text>
          </View>

          {item.lastRunStatus ? (
            <View style={styles.metaRow}>
              <NativeSymbol
                ios={
                  failed
                    ? "exclamationmark.triangle.fill"
                    : completed
                      ? "checkmark.circle.fill"
                      : "arrow.triangle.2.circlepath"
                }
                android={
                  failed
                    ? "warning-outline"
                    : completed
                      ? "checkmark-circle-outline"
                      : "sync-outline"
                }
                size={14}
                color={
                  failed ? tokens.destructive : completed ? tokens.success : tokens.mutedForeground
                }
              />
              <Text
                numberOfLines={2}
                style={[
                  styles.metaText,
                  {
                    color: failed
                      ? tokens.destructive
                      : completed
                        ? tokens.success
                        : tokens.mutedForeground,
                  },
                ]}
              >
                {t`Last run`}: {runStatusLabel(item.lastRunStatus)}
                {failed && item.lastRunError ? `: ${item.lastRunError}` : ""}
              </Text>
            </View>
          ) : null}
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 1,
  },
  cardBody: {
    padding: 16,
    gap: 10,
  },
  topRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  title: {
    flex: 1,
    minWidth: 0,
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.2,
    lineHeight: 21,
  },
  trailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    flexShrink: 0,
  },
  statusBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 10,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  spinner: {
    transform: [{ scale: 0.65 }],
  },
  statusText: {
    fontSize: 12,
    fontWeight: "600",
  },
  menuButton: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: "center",
    justifyContent: "center",
  },
  botRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  botName: {
    fontSize: 14,
    fontWeight: "500",
    flexShrink: 1,
  },
  botRole: {
    fontSize: 13,
    flexShrink: 1,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  metaList: {
    gap: 6,
  },
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  metaText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
});
