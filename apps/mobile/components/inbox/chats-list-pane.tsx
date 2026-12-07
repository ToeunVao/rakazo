import type { ReactElement, ReactNode, RefObject } from "react";
import type { FlatListProps, ListViewToken } from "react-native";
import { FlatList, RefreshControl, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { mobileTokens, resolveMobileAppearance } from "../../lib/appearance/appearance";
import type { AvatarViewport } from "../../lib/bots/avatar-life";
import { AvatarViewportScope } from "../../lib/bots/avatar-life";
import type { CreateAction } from "../../lib/inbox/create-chooser";
import type { InboxItem, inboxSignal } from "../../lib/inbox/inbox-spaces";
import { inboxHasNoChats, inboxItemKey } from "../../lib/inbox/inbox-spaces";
import { native, useThemedStyles } from "../../lib/native/native";
import { FLOATING_FOOTER_HEIGHT } from "../navigation/floating-footer";
import { InboxFooter } from "./inbox-footer";
import { InboxHeader } from "./inbox-header";
import { SWIPE_ROWS } from "./inbox-render-item";
import { CompactRowsContext, SelectedChatContext } from "./inbox-rows";
import { createInboxStyles } from "./inbox-styles";
import { NativeInboxList } from "./native-inbox-list";

const AVATAR_VIEWABILITY = { itemVisiblePercentThreshold: 1 };

/** The Chats list surface (shared by the Chats tab, iPad split sidebar, and share target picker). */
export function ChatsListPane({
  embedded,
  sharing,
  showsWorkspaceTabs,
  initials,
  activityMode,
  onToggleActivity,
  runCreateAction,
  columnInsets,
  headerTitle,
  selectedChatId,
  compactRows,
  avatarViewport,
  rows,
  renderItem,
  hasListHeader,
  listHeader,
  listEmpty,
  listFooter,
  width,
  onRefresh,
  onRefreshLists,
  refreshing,
  jumpSignals,
  listRef,
  unreadJumpListProps,
  unreadJumpOverlay,
  onViewableItemsChanged,
}: {
  embedded: boolean;
  sharing: boolean;
  showsWorkspaceTabs: boolean;
  initials: string;
  activityMode: boolean;
  onToggleActivity: () => void;
  runCreateAction: (action: CreateAction) => void;
  columnInsets: { left: number; right: number };
  headerTitle?: ReactNode;
  selectedChatId: string | null;
  compactRows: boolean;
  avatarViewport: AvatarViewport;
  rows: InboxItem[];
  renderItem: (info: { item: InboxItem }) => ReactElement | null;
  hasListHeader: boolean;
  listHeader: ReactElement;
  listEmpty?: ReactElement;
  listFooter?: ReactElement;
  width: number;
  onRefresh: () => Promise<void>;
  onRefreshLists: () => void;
  refreshing: boolean;
  jumpSignals: readonly ReturnType<typeof inboxSignal>[];
  listRef: RefObject<FlatList<InboxItem> | null>;
  unreadJumpListProps: Partial<FlatListProps<InboxItem>>;
  unreadJumpOverlay: ReactNode;
  onViewableItemsChanged: (info: { viewableItems: ListViewToken[] }) => void;
}) {
  const tokens = mobileTokens();
  const appearance = resolveMobileAppearance();
  const styles = useThemedStyles(createInboxStyles);
  const insets = useSafeAreaInsets();

  return (
    <>
      {sharing || showsWorkspaceTabs ? null : (
        <InboxHeader
          embedded={embedded}
          initials={initials}
          activityMode={activityMode}
          toggleActivityMode={onToggleActivity}
          runCreateAction={runCreateAction}
          columnInsets={columnInsets}
          title={headerTitle}
        />
      )}

      <SelectedChatContext.Provider value={embedded ? selectedChatId : null}>
        <CompactRowsContext.Provider value={compactRows}>
          <View style={styles.listArea}>
            <AvatarViewportScope viewport={avatarViewport}>
              {SWIPE_ROWS ? (
                <NativeInboxList<InboxItem>
                  data={rows}
                  keyExtractor={inboxItemKey}
                  renderItem={renderItem}
                  isNativeRow={(item) =>
                    item.type === "heading" ||
                    (!sharing && (item.type === "bot" || item.type === "group"))
                  }
                  header={hasListHeader ? listHeader : null}
                  empty={listEmpty}
                  footer={listFooter}
                  gutters={{
                    left: columnInsets.left - insets.left,
                    right: Math.max(0, columnInsets.right - insets.right),
                  }}
                  column={columnInsets}
                  width={width}
                  avatarViewport={avatarViewport}
                  onRefresh={onRefresh}
                  signals={jumpSignals}
                  showJumpPills={!sharing && !refreshing && !inboxHasNoChats(rows)}
                  bottomBar={showsWorkspaceTabs ? FLOATING_FOOTER_HEIGHT : 0}
                />
              ) : (
                <FlatList<InboxItem>
                  ref={listRef}
                  {...unreadJumpListProps}
                  style={{ flex: 1 }}
                  onViewableItemsChanged={onViewableItemsChanged}
                  viewabilityConfig={AVATAR_VIEWABILITY}
                  data={rows}
                  keyExtractor={inboxItemKey}
                  keyboardDismissMode="interactive"
                  keyboardShouldPersistTaps="handled"
                  indicatorStyle={appearance === "dark" ? "white" : "black"}
                  contentContainerStyle={[
                    styles.list,
                    {
                      paddingLeft: columnInsets.left,
                      paddingRight: columnInsets.right,
                      paddingBottom: showsWorkspaceTabs
                        ? insets.bottom + FLOATING_FOOTER_HEIGHT + 12
                        : undefined,
                    },
                  ]}
                  contentInsetAdjustmentBehavior="automatic"
                  refreshControl={
                    <RefreshControl
                      refreshing={refreshing}
                      onRefresh={onRefreshLists}
                      tintColor={native.secondaryLabel}
                      colors={[tokens.mutedForeground]}
                      progressBackgroundColor={tokens.muted}
                    />
                  }
                  ListHeaderComponent={listHeader}
                  ListEmptyComponent={listEmpty}
                  ListFooterComponent={listFooter}
                  renderItem={renderItem}
                />
              )}
            </AvatarViewportScope>
            {SWIPE_ROWS || sharing || refreshing || inboxHasNoChats(rows)
              ? null
              : unreadJumpOverlay}
          </View>
        </CompactRowsContext.Provider>
      </SelectedChatContext.Provider>
      {embedded && !sharing ? <InboxFooter columnInsets={columnInsets} /> : null}
    </>
  );
}
