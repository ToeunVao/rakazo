import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

export interface AutonomousProviderCardProps {
  providerName: string;
  connected: boolean;
  statusLabel: string;
  models: readonly { id: string; label: string }[];
  initialMode?: "cli" | "sdk";
  initialModel?: string;
  initialWorkspace?: string;
  initialRunner?: "local" | "remote";
  initialAccess?: "read-only" | "edit-workspace";
  onTestConnection?: (mode: "cli" | "sdk") => Promise<{ ok: boolean; detail: string }>;
  onSaveConfig?: (config: {
    executionMode: "cli" | "sdk";
    model: string;
    workspace: string;
    runner: "local" | "remote";
    access: "read-only" | "edit-workspace";
  }) => Promise<void>;
  onConnect?: () => void;
  onDisconnect?: () => void;
}

/**
 * Provider-neutral configuration card for autonomous coding agent providers (rendered using the
 * provider name and models supplied by the server catalog).
 */
export function AutonomousProviderCard({
  providerName,
  connected,
  statusLabel,
  models,
  initialMode = "cli",
  initialModel = "auto",
  initialWorkspace = "",
  initialRunner = "local",
  initialAccess = "read-only",
  onTestConnection,
  onSaveConfig,
  onConnect,
  onDisconnect,
}: AutonomousProviderCardProps) {
  const { t } = useLingui();
  const [executionMode, setExecutionMode] = useState<"cli" | "sdk">(initialMode);
  const [model, setModel] = useState(initialModel);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [runner, setRunner] = useState<"local" | "remote">(initialRunner);
  const [access, setAccess] = useState<"read-only" | "edit-workspace">(initialAccess);
  const [testResult, setTestResult] = useState<string | null>(null);

  async function handleTest() {
    if (!onTestConnection) return;
    const res = await onTestConnection(executionMode);
    setTestResult(res.detail);
  }

  async function handleSave() {
    if (!onSaveConfig) return;
    await onSaveConfig({ executionMode, model, workspace, runner, access });
  }

  return (
    <section
      aria-label={providerName}
      className="rounded-xl border border-border bg-card p-5 space-y-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-foreground">{providerName}</h3>
          <p className="text-xs text-muted-foreground">{statusLabel}</p>
        </div>
        <div className="flex items-center gap-2">
          {connected ? (
            <button
              type="button"
              onClick={onDisconnect}
              className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-destructive"
            >
              {t`Disconnect`}
            </button>
          ) : (
            <button
              type="button"
              onClick={onConnect}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
            >
              {t`Connect account`}
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t`Execution mode`}</span>
          <div className="flex gap-2">
            {(["cli", "sdk"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={executionMode === option}
                onClick={() => setExecutionMode(option)}
                className={`flex-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  executionMode === option
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-foreground"
                }`}
              >
                {option === "cli" ? t`CLI` : t`Python SDK`}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t`Execution runner`}</span>
          <div className="flex gap-2">
            {(["local", "remote"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={runner === option}
                onClick={() => setRunner(option)}
                className={`flex-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  runner === option
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-foreground"
                }`}
              >
                {option === "local" ? t`Local` : t`Remote`}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t`Model`}</span>
          <div className="flex flex-wrap gap-1.5">
            {models.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={model === item.id}
                onClick={() => setModel(item.id)}
                className={`rounded-lg border px-2.5 py-1 text-xs ${
                  model === item.id
                    ? "border-primary bg-primary/10 text-primary font-medium"
                    : "border-border text-foreground"
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1">
          <span className="text-xs font-medium text-muted-foreground">{t`Permissions`}</span>
          <div className="flex gap-2">
            {(["read-only", "edit-workspace"] as const).map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={access === option}
                onClick={() => setAccess(option)}
                className={`flex-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                  access === option
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border text-foreground"
                }`}
              >
                {option === "read-only" ? t`Read only` : t`Edit workspace`}
              </button>
            ))}
          </div>
        </div>
      </div>

      <label className="block space-y-1">
        <span className="text-xs font-medium text-muted-foreground">{t`Workspace folder`}</span>
        <input
          type="text"
          value={workspace}
          onChange={(e) => setWorkspace(e.target.value)}
          placeholder="/workspace/project"
          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
        />
      </label>

      {testResult ? <p className="text-xs text-muted-foreground">{testResult}</p> : null}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => void handleTest()}
          className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground"
        >
          {t`Test connection`}
        </button>
        <button
          type="button"
          onClick={() => void handleSave()}
          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground"
        >
          {t`Save`}
        </button>
      </div>
    </section>
  );
}
