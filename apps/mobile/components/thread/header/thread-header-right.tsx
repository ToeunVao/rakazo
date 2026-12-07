import { t } from "@lingui/core/macro";
import type { ImperativeRouter, NativeStackNavigationOptions } from "expo-router";
import { Pressable } from "react-native";
import { iosAtLeast } from "../../../lib/native/native-controls";
import { GlassIconButton } from "../../native/glass-icon-button";
import { NativeSymbol } from "../../native/native-symbol";

export function openInvite(router: ImperativeRouter) {
  router.push("/invite");
}

/**
 * A chat header's right side: the group's settings button in a group, or the circular horizontal
 * three-dot Bot Settings button in an individual bot chat. The chat route declares it when the
 * screen is created, so the title is centred against it from the first frame; both use this one
 * builder so the item never changes shape.
 */
export function threadHeaderRight({
  inGroup,
  readOnly,
  color,
  onGroupSettings,
  onBotSettings,
  onInvite,
}: {
  inGroup: boolean;
  readOnly: boolean;
  color: string;
  onGroupSettings: () => void;
  /** Opens the full Bot Settings dashboard directly for the current bot. */
  onBotSettings?: () => void;
  /** Opens the invite sheet when no bot settings target is present. */
  onInvite?: () => void;
}): NativeStackNavigationOptions {
  const isBotSettings = !inGroup && Boolean(onBotSettings);
  const label = inGroup ? t`Group settings` : isBotSettings ? t`Bot settings` : t`Invite a friend`;
  const onPress = inGroup ? onGroupSettings : (onBotSettings ?? onInvite);
  // Undefined, not an empty list, so an older iOS header keeps a Restore button set elsewhere.
  if (readOnly || !onPress) return { headerRight: undefined, unstable_headerRightItems: undefined };
  const iosIcon = inGroup ? "gearshape" : isBotSettings ? "ellipsis" : "gift";
  const androidIcon = inGroup
    ? "settings-outline"
    : isBotSettings
      ? "ellipsis-horizontal"
      : "gift-outline";
  return {
    ...(iosAtLeast(26)
      ? {
          unstable_headerRightItems: () => [
            {
              type: "button" as const,
              label,
              accessibilityLabel: label,
              icon: { type: "sfSymbol" as const, name: iosIcon },
              onPress,
            },
          ],
        }
      : { unstable_headerRightItems: undefined }),
    headerRight: () =>
      isBotSettings ? (
        <GlassIconButton
          testID="chat-header-bot-settings"
          accessibilityLabel={label}
          ios={iosIcon}
          android={androidIcon}
          size={40}
          iconSize={20}
          color={color}
          onPress={onPress}
        />
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={label}
          hitSlop={8}
          onPress={onPress}
        >
          <NativeSymbol ios={iosIcon} android={androidIcon} size={21} color={color} />
        </Pressable>
      ),
  };
}
