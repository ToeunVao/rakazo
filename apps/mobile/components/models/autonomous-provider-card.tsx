import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useMobileTokens } from "../../lib/native/native";

export interface MobileAutonomousProviderCardProps {
  providerName: string;
  connected: boolean;
  statusLabel: string;
  cliVersion?: string;
  vpsStatus?: "online" | "auth_required" | "offline";
  models: readonly { id: string; label: string }[];
  initialMode?: "cli" | "sdk";
  initialModel?: string;
  initialWorkspace?: string;
  initialRunner?: "vps" | "remote";
  initialAccess?: "read-only" | "edit-workspace";
  onTestConnection?: (mode: "cli" | "sdk") => Promise<{ ok: boolean; detail: string }>;
  onSaveConfig?: (config: {
    executionMode: "cli" | "sdk";
    model: string;
    workspace: string;
    runner: "vps" | "remote";
    access: "read-only" | "edit-workspace";
  }) => Promise<void>;
  onConnect?: () => void;
  onDisconnect?: () => void;
}

/**
 * Mobile configuration card for autonomous agent providers, using the native design tokens
 * and server-provided provider labels (EN + KM, Light + Dark). Defaults to VPS execution.
 */
export function MobileAutonomousProviderCard({
  providerName,
  connected,
  statusLabel,
  cliVersion,
  vpsStatus = "offline",
  models,
  initialMode = "cli",
  initialModel = "auto",
  initialWorkspace = "/opt/ai-team/antigravity/workspaces/sedabuy",
  initialRunner = "vps",
  initialAccess = "read-only",
  onTestConnection,
  onSaveConfig,
  onConnect,
  onDisconnect,
}: MobileAutonomousProviderCardProps) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const [executionMode, setExecutionMode] = useState<"cli" | "sdk">(initialMode);
  const [model, setModel] = useState(initialModel);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [runner, setRunner] = useState<"vps" | "remote">(initialRunner);
  const [access, setAccess] = useState<"read-only" | "edit-workspace">(initialAccess);
  const [testDetail, setTestDetail] = useState<string | null>(null);

  const runtimeLabel =
    vpsStatus === "online"
      ? t`VPS online`
      : vpsStatus === "auth_required"
        ? t`Sign in required`
        : t`VPS offline`;

  return (
    <View style={[styles.card, { backgroundColor: tokens.card, borderColor: tokens.border }]}>
      <View style={styles.headerRow}>
        <View style={styles.flex}>
          <Text style={[styles.title, { color: tokens.foreground }]}>{providerName}</Text>
          <Text style={[styles.subtitle, { color: tokens.mutedForeground }]}>
            {statusLabel} ({runtimeLabel}
            {cliVersion ? `, v${cliVersion}` : ""})
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          onPress={connected ? onDisconnect : onConnect}
          style={[
            styles.pillButton,
            {
              backgroundColor: connected ? "transparent" : tokens.accent,
              borderColor: connected ? tokens.destructive : tokens.accent,
            },
          ]}
        >
          <Text
            style={[
              styles.pillButtonText,
              { color: connected ? tokens.destructive : tokens.accentForeground },
            ]}
          >
            {connected ? t`Disconnect` : t`Connect`}
          </Text>
        </Pressable>
      </View>

      <Text style={[styles.label, { color: tokens.mutedForeground }]}>{t`Execution mode`}</Text>
      <View style={styles.row}>
        {(["cli", "sdk"] as const).map((option) => (
          <Pressable
            key={option}
            accessibilityRole="button"
            onPress={() => setExecutionMode(option)}
            style={[
              styles.chip,
              {
                borderColor: executionMode === option ? tokens.accent : tokens.border,
              },
            ]}
          >
            <Text style={{ color: tokens.foreground, fontSize: 13 }}>
              {option === "cli" ? t`CLI` : t`Python SDK`}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={[styles.label, { color: tokens.mutedForeground }]}>{t`Model`}</Text>
      <View style={styles.wrapRow}>
        {models.map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="button"
            onPress={() => setModel(item.id)}
            style={[
              styles.chip,
              { borderColor: model === item.id ? tokens.accent : tokens.border },
            ]}
          >
            <Text style={{ color: tokens.foreground, fontSize: 13 }}>{item.label}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={[styles.label, { color: tokens.mutedForeground }]}>{t`Execution location`}</Text>
      <View style={styles.row}>
        {(["vps", "remote"] as const).map((option) => (
          <Pressable
            key={option}
            accessibilityRole="button"
            onPress={() => setRunner(option)}
            style={[
              styles.chip,
              { borderColor: runner === option ? tokens.accent : tokens.border },
            ]}
          >
            <Text style={{ color: tokens.foreground, fontSize: 13 }}>
              {option === "vps" ? t`VPS` : t`Remote`}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={[styles.label, { color: tokens.mutedForeground }]}>{t`Permissions`}</Text>
      <View style={styles.row}>
        {(["read-only", "edit-workspace"] as const).map((option) => (
          <Pressable
            key={option}
            accessibilityRole="button"
            onPress={() => setAccess(option)}
            style={[
              styles.chip,
              { borderColor: access === option ? tokens.accent : tokens.border },
            ]}
          >
            <Text style={{ color: tokens.foreground, fontSize: 13 }}>
              {option === "read-only" ? t`Read only` : t`Edit workspace`}
            </Text>
          </Pressable>
        ))}
      </View>

      <Text style={[styles.label, { color: tokens.mutedForeground }]}>{t`Workspace folder`}</Text>
      <TextInput
        value={workspace}
        onChangeText={setWorkspace}
        placeholder="/workspace/project"
        placeholderTextColor={tokens.mutedForeground}
        style={[styles.input, { color: tokens.foreground, borderColor: tokens.border }]}
      />

      {testDetail ? (
        <Text style={[styles.subtitle, { color: tokens.mutedForeground }]}>{testDetail}</Text>
      ) : null}

      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (!onTestConnection) return;
            void onTestConnection(executionMode).then((res) => setTestDetail(res.detail));
          }}
          style={[styles.actionBtn, { borderColor: tokens.border }]}
        >
          <Text style={{ color: tokens.foreground, fontWeight: "600" }}>{t`Test connection`}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          onPress={() => {
            if (!onSaveConfig) return;
            void onSaveConfig({ executionMode, model, workspace, runner, access });
          }}
          style={[styles.actionBtn, { backgroundColor: tokens.accent, borderColor: tokens.accent }]}
        >
          <Text style={{ color: tokens.accentForeground, fontWeight: "600" }}>{t`Save`}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1, padding: 16, gap: 10 },
  headerRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  flex: { flex: 1 },
  title: { fontSize: 16, fontWeight: "600" },
  subtitle: { fontSize: 12, marginTop: 2 },
  label: { fontSize: 12, fontWeight: "600", marginTop: 4 },
  row: { flexDirection: "row", gap: 8 },
  wrapRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8 },
  input: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  pillButton: { borderRadius: 10, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 7 },
  pillButtonText: { fontSize: 13, fontWeight: "600" },
  actionBtn: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 11,
    alignItems: "center",
  },
});
