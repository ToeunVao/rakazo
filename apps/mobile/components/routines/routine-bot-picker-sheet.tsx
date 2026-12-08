import { useLingui } from "@lingui/react/macro";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBrandTokens } from "../../lib/appearance/brand";
import type { DashboardBot } from "../../lib/dashboard/dashboard-metrics";
import { hapticSelection } from "../../lib/native/haptics";
import { useMobileTokens } from "../../lib/native/native";
import { BotAvatar } from "../bots/bot-avatar";
import { NativeSymbol } from "../native/native-symbol";

export interface RoutineBotPickerSheetProps {
  visible: boolean;
  bots: readonly DashboardBot[];
  selectedBotId: string;
  totalCount: number;
  countsByBotId: ReadonlyMap<string, number>;
  onSelect: (botId: string) => void;
  onClose: () => void;
}

function botSubtitle(bot: DashboardBot): string | null {
  const raw = "description" in bot && typeof bot.description === "string" ? bot.description : null;
  const trimmed = raw?.trim();
  return trimmed || null;
}

/** Native-style bottom sheet for selecting All Bots or an individual workspace bot. */
export function RoutineBotPickerSheet({
  visible,
  bots,
  selectedBotId,
  totalCount,
  countsByBotId,
  onSelect,
  onClose,
}: RoutineBotPickerSheetProps) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <View style={styles.backdrop}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t`Close bot filter`}
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <View
          testID="routines-bot-picker-sheet"
          style={[
            styles.sheet,
            {
              backgroundColor: brand.surface,
              borderColor: brand.hairline,
              paddingBottom: Math.max(insets.bottom, 16) + 8,
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: brand.hairline }]} />
          <View style={styles.sheetHeader}>
            <Text style={[styles.sheetTitle, { color: tokens.foreground }]}>
              {t`Filter by Bot`}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t`Done`}
              hitSlop={10}
              onPress={onClose}
            >
              <Text style={[styles.doneLabel, { color: brand.accent }]}>{t`Done`}</Text>
            </Pressable>
          </View>

          <ScrollView
            style={styles.list}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
          >
            <Pressable
              testID="routines-bot-option-all"
              accessibilityRole="button"
              accessibilityState={{ selected: selectedBotId === "all" }}
              onPress={() => {
                hapticSelection();
                onSelect("all");
                onClose();
              }}
              style={[
                styles.row,
                { borderBottomColor: brand.hairline },
                selectedBotId === "all" && { backgroundColor: brand.accentSoft },
              ]}
            >
              <View style={[styles.allIcon, { backgroundColor: brand.surfaceMuted }]}>
                <NativeSymbol
                  ios="square.grid.2x2"
                  android="grid-outline"
                  size={18}
                  color={brand.accent}
                />
              </View>
              <View style={styles.rowText}>
                <Text style={[styles.rowTitle, { color: tokens.foreground }]}>{t`All Bots`}</Text>
              </View>
              <Text style={[styles.countText, { color: tokens.mutedForeground }]}>
                {totalCount}
              </Text>
              <View style={styles.checkSlot}>
                {selectedBotId === "all" ? (
                  <NativeSymbol
                    ios="checkmark"
                    android="checkmark"
                    size={17}
                    color={brand.accent}
                  />
                ) : null}
              </View>
            </Pressable>

            {bots.map((bot, index) => {
              const selected = selectedBotId === bot.id;
              const role = botSubtitle(bot);
              const count = countsByBotId.get(bot.id) ?? 0;
              return (
                <Pressable
                  key={bot.id}
                  testID={`routines-bot-option-${bot.id}`}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  onPress={() => {
                    hapticSelection();
                    onSelect(bot.id);
                    onClose();
                  }}
                  style={[
                    styles.row,
                    index < bots.length - 1 && { borderBottomColor: brand.hairline },
                    index === bots.length - 1 && styles.rowLast,
                    selected && { backgroundColor: brand.accentSoft },
                  ]}
                >
                  <BotAvatar
                    color={bot.color}
                    identity={bot.id}
                    avatarSet={bot.avatarSet}
                    size={32}
                  />
                  <View style={styles.rowText}>
                    <Text numberOfLines={1} style={[styles.rowTitle, { color: tokens.foreground }]}>
                      {bot.name}
                    </Text>
                    {role ? (
                      <Text
                        numberOfLines={1}
                        style={[styles.rowSubtitle, { color: tokens.mutedForeground }]}
                      >
                        {role}
                      </Text>
                    ) : null}
                  </View>
                  <Text style={[styles.countText, { color: tokens.mutedForeground }]}>{count}</Text>
                  <View style={styles.checkSlot}>
                    {selected ? (
                      <NativeSymbol
                        ios="checkmark"
                        android="checkmark"
                        size={17}
                        color={brand.accent}
                      />
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.36)",
    justifyContent: "flex-end",
  },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    maxHeight: "72%",
    paddingTop: 10,
  },
  handle: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: 2,
    marginBottom: 12,
  },
  sheetHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  sheetTitle: {
    fontSize: 17,
    fontWeight: "600",
    letterSpacing: -0.2,
  },
  doneLabel: {
    fontSize: 16,
    fontWeight: "600",
  },
  list: {
    flexGrow: 0,
  },
  listContent: {
    paddingHorizontal: 12,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  allIcon: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  rowText: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontSize: 15,
    fontWeight: "600",
  },
  rowSubtitle: {
    fontSize: 13,
  },
  countText: {
    fontSize: 13,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  checkSlot: {
    width: 20,
    alignItems: "center",
    justifyContent: "center",
  },
});
