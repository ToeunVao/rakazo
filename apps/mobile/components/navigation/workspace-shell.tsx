import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { CreateAction } from "../../lib/inbox/create-chooser";
import { GlobalFloatingFooter } from "./floating-footer";
import type { WorkspaceTab } from "./floating-tab-bar";
import { GlobalHeader } from "./global-header";

const WORKSPACE_TABS = new Set<WorkspaceTab>(["chats", "home", "bots", "activity"]);
export function isWorkspaceTabParam(tab: string | undefined): tab is WorkspaceTab {
  return Boolean(tab && WORKSPACE_TABS.has(tab as WorkspaceTab));
}

export type WorkspaceShellProps = {
  activeTab: WorkspaceTab;
  accountName: string;
  initials: string;
  notificationCount: number;
  attentionCount: number;
  routineCount: number;
  columnInsets: { left: number; right: number };
  onSelectTab: (tab: WorkspaceTab) => void;
  onPressAccount: () => void;
  onPressSearch: () => void;
  onPressRoutines: () => void;
  onCreateAction: (action: CreateAction) => void;
  children: ReactNode;
};

/**
 * Shared signed-in mobile shell: mounts GlobalHeader above and GlobalFloatingFooter below
 * the active workspace pane (Chats by default, or Dashboard / Bots / Activity).
 */
export function WorkspaceShell({
  activeTab,
  accountName,
  initials,
  notificationCount,
  attentionCount,
  routineCount,
  columnInsets,
  onSelectTab,
  onPressAccount,
  onPressSearch,
  onPressRoutines,
  onCreateAction,
  children,
}: WorkspaceShellProps) {
  const { t } = useLingui();
  const title =
    activeTab === "home"
      ? t`Dashboard`
      : activeTab === "bots"
        ? t`Bots`
        : activeTab === "activity"
          ? t`Activity`
          : undefined;
  const toggleActivity = () => onSelectTab(activeTab === "activity" ? "chats" : "activity");

  return (
    <>
      <GlobalHeader
        accountName={accountName}
        initials={initials}
        notificationCount={notificationCount}
        notificationsActive={activeTab === "activity"}
        onBack={activeTab === "chats" ? undefined : () => onSelectTab("chats")}
        title={title}
        onPressAccount={onPressAccount}
        onPressNotifications={toggleActivity}
        onPressSearch={onPressSearch}
        columnInsets={columnInsets}
      />
      {children}
      <GlobalFloatingFooter
        attentionCount={attentionCount}
        routineCount={routineCount}
        onPressAttention={toggleActivity}
        onPressRoutines={onPressRoutines}
        onCreateAction={onCreateAction}
      />
    </>
  );
}
