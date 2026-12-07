import { t } from "@lingui/core/macro";
import type { ImperativeRouter, NativeStackNavigationOptions } from "expo-router";
import { Pressable, View } from "react-native";
import { iosAtLeast } from "../../../lib/native/native-controls";
import { GlassIconButton } from "../../native/glass-icon-button";
import { NativeSymbol } from "../../native/native-symbol";
import { trailingHeaderOptions } from "../../native/sheet-header";

export function openInvite(router: ImperativeRouter) {
  router.push("/invite");
}

/**
 * A chat header's right side: the group's settings button in a group, or the circular horizontal
 * three-dot Bot Settings button in an individual bot chat, alongside pins/restore actions.
 */
export function threadHeaderRight({
  inGroup,
  readOnly,
  color,
  onGroupSettings,
  onBotSettings,
  onInvite,
  onShowPins,
  restore,
}: {
  inGroup: boolean;
  readOnly: boolean;
  color: string;
  onGroupSettings: () => void;
  /** Opens the full Bot Settings dashboard directly for the current bot. */
  onBotSettings?: () => void;
  onInvite?: () => void;
  onShowPins?: () => void;
  restore?: { onPress: () => void; pending?: boolean };
}): NativeStackNavigationOptions {
  const isBotSettings = !inGroup && Boolean(onBotSettings);
  const onChatAction = readOnly ? undefined : inGroup ? onGroupSettings : (onBotSettings ?? onInvite);
  const chatAction = onChatAction
    ? ({
        title: inGroup ? t`Group settings` : isBotSettings ? t`Bot settings` : t`Invite a friend`,
        ios: inGroup ? "gearshape" : isBotSettings ? "ellipsis" : "gift",
        android: inGroup ? "settings-outline" : isBotSettings ? "ellipsis-horizontal" : "gift-outline",
        onPress: onChatAction,
        isBotSettings,
      } as const)
    : null;
  const pinsAction = onShowPins
    ? ({
        title: t`Pinned messages`,
        ios: "pin",
        android: "pin-outline",
        onPress: onShowPins,
        isBotSettings: false,
      } as const)
    : null;
  const actions = [chatAction, pinsAction].filter((action) => action !== null);
  const restoreOptions = restore
    ? trailingHeaderOptions(t`Restore`, restore.onPress, restore.pending)
    : undefined;
  if (!actions.length) {
    return restoreOptions ?? { headerRight: undefined, unstable_headerRightItems: undefined };
  }
  return {
    unstable_headerRightItems: iosAtLeast(26)
      ? () => [
          ...(restoreOptions?.unstable_headerRightItems?.() ?? []),
          ...actions.map(
            ({ title, ios, onPress }) =>
              ({
                type: "button",
                label: title,
                accessibilityLabel: title,
                icon: { type: "sfSymbol", name: ios },
                onPress,
              }) as const,
          ),
        ]
      : undefined,
    headerRight: () => (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        {actions.toReversed().map(({ title, ios, android, onPress, isBotSettings: botBtn }) =>
          botBtn ? (
            <GlassIconButton
              key={ios}
              testID="chat-header-bot-settings"
              accessibilityLabel={title}
              ios={ios}
              android={android}
              size={40}
              iconSize={20}
              color={color}
              onPress={onPress}
            />
          ) : (
            <Pressable
              key={ios}
              accessibilityRole="button"
              accessibilityLabel={title}
              hitSlop={8}
              onPress={onPress}
            >
              <NativeSymbol ios={ios} android={android} size={21} color={color} />
            </Pressable>
          ),
        )}
        {restoreOptions?.headerRight?.()}
      </View>
    ),
  };
}
