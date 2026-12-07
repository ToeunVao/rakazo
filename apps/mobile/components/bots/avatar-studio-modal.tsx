import { useLingui } from "@lingui/react/macro";
import type {
  AvatarState,
  BotAvatarSet,
  OpenBotAvatarConfig,
  OpenBotAvatarMaterial,
} from "@rakazo/contracts";
import {
  BOT_COLORS,
  decodeOpenBotAvatarValue,
  encodeOpenBotAvatarValue,
  OPEN_BOT_AVATAR_MAX_DEPTH,
  OPEN_BOT_AVATAR_MIN_DEPTH,
  parseOpenBotAvatarJson,
  resolveBotAvatarSet,
  validateOpenBotAvatarInput,
} from "@rakazo/contracts";
import {
  botLookState,
  buildOpenBotAvatarPrompt,
  DEFAULT_BOT_AVATAR_COLOR,
  OPEN_BOT_AVATAR_GALLERY,
} from "@rakazo/core";
import { DEFAULT_EYE_COLOR } from "open-bot-avatar";
import { useEffect, useMemo, useState } from "react";
import {
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useBrandTokens } from "../../lib/appearance/brand";
import { native, useMobileTokens } from "../../lib/native/native";
import { NativeActionButton } from "../native/native-action-button";
import { NativeSymbol } from "../native/native-symbol";
import { MenuPicker } from "../ui/menu-picker";
import { BotAvatar } from "./bot-avatar";
import { BotLookPicker } from "./bot-look-picker";

type StudioTab = "open" | "rakazo";

const PREVIEW_STATES: readonly AvatarState[] = [
  "idle",
  "thinking",
  "working",
  "waiting",
  "blocked",
  "done",
];

const MATERIALS: readonly OpenBotAvatarMaterial[] = ["flat", "glass", "fluffy"];

const EYE_SWATCHES: readonly string[] = [DEFAULT_EYE_COLOR, ...BOT_COLORS.slice(0, 6)];

function defaultOpenConfig(fallbackColor: string): OpenBotAvatarConfig {
  const ghost =
    OPEN_BOT_AVATAR_GALLERY.find((item) => item.id === "ghost") ?? OPEN_BOT_AVATAR_GALLERY[0]!;
  return {
    definition: ghost,
    color: fallbackColor,
    eyeColor: DEFAULT_EYE_COLOR,
    depth: 6,
    material: "flat",
  };
}

export interface AvatarStudioModalProps {
  visible: boolean;
  botName: string;
  identity: string;
  initialColor: string;
  initialAvatarSet: BotAvatarSet;
  initialTab?: StudioTab;
  organicIdentities?: readonly string[];
  onClose: () => void;
  onApply: (next: { color: string; avatarSet: BotAvatarSet; identity?: string }) => void;
}

/**
 * Full Bot Avatar Studio modal supporting the reviewed Open Bot Avatar gallery, custom JSON
 * import/export, AI generation prompt, eye/depth/material controls, live expression previews,
 * and the existing Rakazo avatar collection.
 */
export function AvatarStudioModal({
  visible,
  botName,
  identity,
  initialColor,
  initialAvatarSet,
  initialTab,
  organicIdentities,
  onClose,
  onApply,
}: AvatarStudioModalProps) {
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();

  const initialDecoded = useMemo(() => decodeOpenBotAvatarValue(initialColor), [initialColor]);
  const resolvedInitialTab: StudioTab = initialTab ?? (initialDecoded ? "open" : "rakazo");
  const [tab, setTab] = useState<StudioTab>(resolvedInitialTab);
  const [previewState, setPreviewState] = useState<AvatarState>("idle");
  const [draftOpen, setDraftOpen] = useState<OpenBotAvatarConfig>(
    () =>
      initialDecoded ??
      defaultOpenConfig(botLookState(initialColor).color || DEFAULT_BOT_AVATAR_COLOR),
  );
  const [draftLegacyColor, setDraftLegacyColor] = useState(
    initialDecoded ? initialDecoded.color : initialColor,
  );
  const [draftAvatarSet, setDraftAvatarSet] = useState<BotAvatarSet>(initialAvatarSet);
  const [draftIdentity, setDraftIdentity] = useState<string | undefined>(undefined);

  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);

  const [aiOpen, setAiOpen] = useState(false);
  const [aiDescription, setAiDescription] = useState("");
  const [adjustError, setAdjustError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    const decoded = decodeOpenBotAvatarValue(initialColor);
    setTab(initialTab ?? (decoded ? "open" : "rakazo"));
    setPreviewState("idle");
    setDraftOpen(
      decoded ?? defaultOpenConfig(botLookState(initialColor).color || DEFAULT_BOT_AVATAR_COLOR),
    );
    setDraftLegacyColor(decoded ? decoded.color : initialColor);
    setDraftAvatarSet(initialAvatarSet);
    setDraftIdentity(undefined);
    setImportOpen(false);
    setImportText("");
    setImportError(null);
    setAiOpen(false);
    setAiDescription("");
    setAdjustError(null);
  }, [visible, initialColor, initialAvatarSet, initialTab]);

  function stateLabel(state: AvatarState): string {
    if (state === "thinking") return t`Thinking`;
    if (state === "working") return t`Working`;
    if (state === "waiting") return t`Waiting`;
    if (state === "blocked") return t`Blocked`;
    if (state === "done") return t`Done`;
    return t`Idle`;
  }

  function materialLabel(material: OpenBotAvatarMaterial): string {
    if (material === "glass") return t`Glass`;
    if (material === "fluffy") return t`Fluffy`;
    return t`Flat`;
  }

  function updateEyes(patch: Partial<OpenBotAvatarConfig["definition"]["eyes"]>) {
    const candidate: OpenBotAvatarConfig = {
      ...draftOpen,
      definition: {
        ...draftOpen.definition,
        eyes: { ...draftOpen.definition.eyes, ...patch },
      },
    };
    const checked = validateOpenBotAvatarInput(candidate);
    if (!checked.ok) {
      setAdjustError(checked.errors[0] ?? t`Eyes must stay inside the avatar body.`);
      return;
    }
    setAdjustError(null);
    setDraftOpen(checked.value);
  }

  function updateDepth(delta: number) {
    const nextDepth = Math.min(
      OPEN_BOT_AVATAR_MAX_DEPTH,
      Math.max(OPEN_BOT_AVATAR_MIN_DEPTH, Math.round((draftOpen.depth + delta) * 2) / 2),
    );
    setDraftOpen((current) => ({ ...current, depth: nextDepth }));
  }

  function handleImportJson() {
    const result = parseOpenBotAvatarJson(importText, {
      color: draftOpen.color,
      eyeColor: draftOpen.eyeColor,
      depth: draftOpen.depth,
      material: draftOpen.material,
    });
    if (!result.ok) {
      setImportError(result.errors[0] ?? t`Invalid avatar JSON.`);
      return;
    }
    setImportError(null);
    setAdjustError(null);
    setDraftOpen(result.value);
    setTab("open");
    setImportOpen(false);
    setImportText("");
  }

  function handleExportJson() {
    const json = JSON.stringify(draftOpen, null, 2);
    void Share.share({ message: json });
  }

  function handleShareAiPrompt() {
    if (!aiDescription.trim()) return;
    const prompt = buildOpenBotAvatarPrompt(aiDescription);
    void Share.share({ message: prompt });
  }

  function handleReset() {
    const decoded = decodeOpenBotAvatarValue(initialColor);
    setDraftOpen(
      decoded ?? defaultOpenConfig(botLookState(initialColor).color || DEFAULT_BOT_AVATAR_COLOR),
    );
    setDraftLegacyColor(decoded ? decoded.color : initialColor);
    setDraftAvatarSet(initialAvatarSet);
    setDraftIdentity(undefined);
    setPreviewState("idle");
    setAdjustError(null);
    setImportError(null);
  }

  function handleSave() {
    if (tab === "open") {
      const encoded = encodeOpenBotAvatarValue(draftOpen);
      onApply({ color: encoded, avatarSet: draftAvatarSet });
      onClose();
      return;
    }
    onApply({ color: draftLegacyColor, avatarSet: draftAvatarSet, identity: draftIdentity });
    onClose();
  }

  if (!visible) return null;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={[styles.container, { backgroundColor: tokens.background }]}>
        <View style={[styles.topBar, { borderBottomColor: tokens.border }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t`Cancel`}
            onPress={onClose}
            style={styles.barButton}
          >
            <Text style={[styles.barButtonText, { color: tokens.mutedForeground }]}>
              {t`Cancel`}
            </Text>
          </Pressable>
          <Text accessibilityRole="header" style={[styles.barTitle, { color: tokens.foreground }]}>
            {t`Avatar Studio`}
          </Text>
          <Pressable
            testID="avatar-studio-save"
            accessibilityRole="button"
            accessibilityLabel={t`Done`}
            onPress={handleSave}
            style={styles.barButton}
          >
            <Text style={[styles.barSaveText, { color: brand.accent }]}>{t`Done`}</Text>
          </Pressable>
        </View>

        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
        >
          {/* Large live preview */}
          <View
            style={[
              styles.previewCard,
              { backgroundColor: tokens.card, borderColor: tokens.border },
            ]}
          >
            {tab === "open" ? (
              <BotAvatar
                color={encodeOpenBotAvatarValue(draftOpen)}
                identity={identity}
                size={120}
                status={previewState}
              />
            ) : (
              <BotAvatar
                color={draftLegacyColor}
                identity={draftIdentity ?? identity}
                avatarSet={draftAvatarSet}
                size={120}
              />
            )}
            <Text style={[styles.previewName, { color: tokens.foreground }]}>
              {botName || t`Your Bot`}
            </Text>
            {tab === "open" ? (
              <View style={styles.previewMetaRow}>
                <Text style={[styles.previewMeta, { color: tokens.mutedForeground }]}>
                  {draftOpen.definition.name}
                </Text>
                <Text style={[styles.previewMeta, { color: tokens.mutedForeground }]}>
                  {materialLabel(draftOpen.material)}
                </Text>
                <Text style={[styles.previewMeta, { color: brand.accent }]}>
                  {stateLabel(previewState)}
                </Text>
              </View>
            ) : (
              <Text style={[styles.previewMeta, { color: tokens.mutedForeground }]}>
                {t`Rakazo`}
              </Text>
            )}
          </View>

          {/* Collection toggle */}
          <View style={styles.segmentedRow}>
            <Pressable
              testID="avatar-studio-tab-open"
              accessibilityRole="button"
              accessibilityState={{ selected: tab === "open" }}
              onPress={() => setTab("open")}
              style={[
                styles.segmentButton,
                {
                  backgroundColor: tab === "open" ? brand.accent : brand.surfaceMuted,
                  borderColor: tab === "open" ? brand.accent : tokens.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.segmentText,
                  { color: tab === "open" ? brand.accentForeground : tokens.foreground },
                ]}
              >
                {t`Open Bot Avatar`}
              </Text>
            </Pressable>
            <Pressable
              testID="avatar-studio-tab-rakazo"
              accessibilityRole="button"
              accessibilityState={{ selected: tab === "rakazo" }}
              onPress={() => setTab("rakazo")}
              style={[
                styles.segmentButton,
                {
                  backgroundColor: tab === "rakazo" ? brand.accent : brand.surfaceMuted,
                  borderColor: tab === "rakazo" ? brand.accent : tokens.border,
                },
              ]}
            >
              <Text
                style={[
                  styles.segmentText,
                  { color: tab === "rakazo" ? brand.accentForeground : tokens.foreground },
                ]}
              >
                {t`Rakazo`}
              </Text>
            </Pressable>
          </View>

          {tab === "open" ? (
            <>
              {/* Preview expression */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: tokens.foreground }]}>
                  {t`Preview expression`}
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.pillRow}
                >
                  {PREVIEW_STATES.map((state) => {
                    const selected = previewState === state;
                    return (
                      <Pressable
                        key={state}
                        testID={`avatar-studio-state-${state}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => setPreviewState(state)}
                        style={[
                          styles.pill,
                          {
                            backgroundColor: selected ? brand.accent : brand.surfaceMuted,
                            borderColor: selected ? brand.accent : tokens.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.pillText,
                            { color: selected ? brand.accentForeground : tokens.foreground },
                          ]}
                        >
                          {stateLabel(state)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>

              {/* Open Bot Avatar gallery grid */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: tokens.foreground }]}>
                  {t`Body style`}
                </Text>
                <View style={styles.galleryGrid}>
                  {OPEN_BOT_AVATAR_GALLERY.map((preset) => {
                    const selected = draftOpen.definition.id === preset.id;
                    return (
                      <Pressable
                        key={preset.id}
                        testID={`avatar-preset-${preset.id}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => {
                          setAdjustError(null);
                          setDraftOpen((current) => ({ ...current, definition: preset }));
                        }}
                        style={[
                          styles.galleryCard,
                          {
                            backgroundColor: tokens.card,
                            borderColor: selected ? brand.accent : tokens.border,
                            borderWidth: selected ? 2 : StyleSheet.hairlineWidth,
                          },
                        ]}
                      >
                        <BotAvatar
                          color={encodeOpenBotAvatarValue({
                            ...draftOpen,
                            definition: preset,
                          })}
                          identity={preset.id}
                          size={44}
                        />
                        <Text
                          numberOfLines={1}
                          style={[styles.galleryLabel, { color: tokens.foreground }]}
                        >
                          {preset.name}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Body color */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: tokens.foreground }]}>
                  {t`Body color`}
                </Text>
                <View style={styles.swatchRow}>
                  {BOT_COLORS.map((hex) => {
                    const selected = draftOpen.color.toLowerCase() === hex.toLowerCase();
                    return (
                      <Pressable
                        key={hex}
                        accessibilityRole="button"
                        accessibilityLabel={hex}
                        accessibilityState={{ selected }}
                        onPress={() => setDraftOpen((current) => ({ ...current, color: hex }))}
                        style={[
                          styles.swatch,
                          {
                            backgroundColor: hex,
                            borderColor: selected ? brand.accent : tokens.border,
                            borderWidth: selected ? 2.5 : StyleSheet.hairlineWidth,
                          },
                        ]}
                      >
                        {selected ? (
                          <NativeSymbol
                            ios="checkmark"
                            android="checkmark"
                            size={14}
                            color={tokens.foreground}
                          />
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Eye color */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: tokens.foreground }]}>
                  {t`Eye color`}
                </Text>
                <View style={styles.swatchRow}>
                  {EYE_SWATCHES.map((hex) => {
                    const selected = draftOpen.eyeColor.toLowerCase() === hex.toLowerCase();
                    return (
                      <Pressable
                        key={hex}
                        accessibilityRole="button"
                        accessibilityLabel={hex}
                        accessibilityState={{ selected }}
                        onPress={() => setDraftOpen((current) => ({ ...current, eyeColor: hex }))}
                        style={[
                          styles.swatch,
                          {
                            backgroundColor: hex,
                            borderColor: selected ? brand.accent : tokens.border,
                            borderWidth: selected ? 2.5 : StyleSheet.hairlineWidth,
                          },
                        ]}
                      />
                    );
                  })}
                </View>
              </View>

              {/* Material selector */}
              <View style={styles.section}>
                <Text style={[styles.sectionTitle, { color: tokens.foreground }]}>
                  {t`Material`}
                </Text>
                <View style={styles.pillRow}>
                  {MATERIALS.map((material) => {
                    const selected = draftOpen.material === material;
                    return (
                      <Pressable
                        key={material}
                        testID={`avatar-studio-material-${material}`}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        onPress={() => setDraftOpen((current) => ({ ...current, material }))}
                        style={[
                          styles.pill,
                          {
                            backgroundColor: selected ? brand.accent : brand.surfaceMuted,
                            borderColor: selected ? brand.accent : tokens.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.pillText,
                            { color: selected ? brand.accentForeground : tokens.foreground },
                          ]}
                        >
                          {materialLabel(material)}
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>

              {/* Eye size, eye spacing, and body depth steppers */}
              <View
                style={[
                  styles.controlsCard,
                  { backgroundColor: tokens.card, borderColor: tokens.border },
                ]}
              >
                <StepperRow
                  label={t`Eye size`}
                  value={draftOpen.definition.eyes.scale.toFixed(2)}
                  onDecrement={() =>
                    updateEyes({
                      scale: Math.max(
                        0.6,
                        Math.round((draftOpen.definition.eyes.scale - 0.1) * 100) / 100,
                      ),
                    })
                  }
                  onIncrement={() =>
                    updateEyes({
                      scale: Math.min(
                        1.6,
                        Math.round((draftOpen.definition.eyes.scale + 0.1) * 100) / 100,
                      ),
                    })
                  }
                />
                <StepperRow
                  label={t`Eye spacing`}
                  value={String(Math.round(draftOpen.definition.eyes.spacing))}
                  onDecrement={() =>
                    updateEyes({ spacing: Math.max(8, draftOpen.definition.eyes.spacing - 2) })
                  }
                  onIncrement={() =>
                    updateEyes({ spacing: Math.min(36, draftOpen.definition.eyes.spacing + 2) })
                  }
                />
                <StepperRow
                  label={t`Body depth`}
                  value={String(draftOpen.depth)}
                  onDecrement={() => updateDepth(-2)}
                  onIncrement={() => updateDepth(2)}
                />
                {adjustError ? (
                  <Text style={[styles.errorText, { color: tokens.destructive }]}>
                    {adjustError}
                  </Text>
                ) : null}
              </View>

              {/* Import JSON / Generate with AI / Export JSON */}
              <View style={styles.actionsList}>
                <Pressable
                  testID="avatar-studio-import-toggle"
                  accessibilityRole="button"
                  onPress={() => setImportOpen((open) => !open)}
                  style={[
                    styles.actionRow,
                    { backgroundColor: tokens.card, borderColor: tokens.border },
                  ]}
                >
                  <NativeSymbol
                    ios="doc.text"
                    android="code-slash-outline"
                    size={18}
                    color={brand.accent}
                  />
                  <Text style={[styles.actionRowText, { color: tokens.foreground }]}>
                    {t`Import custom avatar JSON`}
                  </Text>
                  <NativeSymbol
                    ios={importOpen ? "chevron.down" : "chevron.right"}
                    android={importOpen ? "chevron-down" : "chevron-forward"}
                    size={15}
                    color={tokens.mutedForeground}
                  />
                </Pressable>

                {importOpen ? (
                  <View
                    style={[
                      styles.panelBox,
                      { backgroundColor: tokens.card, borderColor: tokens.border },
                    ]}
                  >
                    <TextInput
                      testID="avatar-studio-import-input"
                      multiline
                      value={importText}
                      onChangeText={setImportText}
                      placeholder='{"version":1,"id":"custom","name":"Custom","body":{"path":"..."},"eyes":{...}}'
                      placeholderTextColor={tokens.mutedForeground}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={[
                        styles.jsonInput,
                        { backgroundColor: native.fill, color: tokens.foreground },
                      ]}
                    />
                    {importError ? (
                      <Text style={[styles.errorText, { color: tokens.destructive }]}>
                        {importError}
                      </Text>
                    ) : null}
                    <NativeActionButton label={t`Apply JSON`} onPress={handleImportJson} />
                  </View>
                ) : null}

                <Pressable
                  testID="avatar-studio-ai-toggle"
                  accessibilityRole="button"
                  onPress={() => setAiOpen((open) => !open)}
                  style={[
                    styles.actionRow,
                    { backgroundColor: tokens.card, borderColor: tokens.border },
                  ]}
                >
                  <NativeSymbol
                    ios="sparkles"
                    android="sparkles-outline"
                    size={18}
                    color={brand.accent}
                  />
                  <Text style={[styles.actionRowText, { color: tokens.foreground }]}>
                    {t`Generate avatar with AI`}
                  </Text>
                  <NativeSymbol
                    ios={aiOpen ? "chevron.down" : "chevron.right"}
                    android={aiOpen ? "chevron-down" : "chevron-forward"}
                    size={15}
                    color={tokens.mutedForeground}
                  />
                </Pressable>

                {aiOpen ? (
                  <View
                    style={[
                      styles.panelBox,
                      { backgroundColor: tokens.card, borderColor: tokens.border },
                    ]}
                  >
                    <TextInput
                      testID="avatar-studio-ai-input"
                      value={aiDescription}
                      onChangeText={setAiDescription}
                      placeholder={t`Describe your bot avatar (e.g. a playful coffee mug)`}
                      placeholderTextColor={tokens.mutedForeground}
                      style={[
                        styles.aiInput,
                        { backgroundColor: native.fill, color: tokens.foreground },
                      ]}
                    />
                    <NativeActionButton
                      label={t`Share AI avatar prompt`}
                      disabled={!aiDescription.trim()}
                      onPress={handleShareAiPrompt}
                    />
                  </View>
                ) : null}

                <NativeActionButton
                  label={t`Export avatar JSON`}
                  prominence="secondary"
                  onPress={handleExportJson}
                />
              </View>
            </>
          ) : (
            <View style={styles.section}>
              {botLookState(draftLegacyColor).photo ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setDraftLegacyColor(botLookState(initialColor).color)}
                  style={{ marginBottom: 12 }}
                >
                  <Text style={{ color: tokens.mutedForeground, fontSize: 15 }}>
                    {t`Remove photo`}
                  </Text>
                </Pressable>
              ) : null}
              <MenuPicker
                label={t`Icon set`}
                choices={[
                  { key: "organic", label: t`Original` },
                  { key: "rakazo", label: t`Geometric` },
                ]}
                value={draftAvatarSet}
                onChange={(next) => {
                  const resolved = resolveBotAvatarSet(next);
                  const nextColor = botLookState(draftLegacyColor).color;
                  setDraftAvatarSet(resolved);
                  setDraftLegacyColor(nextColor);
                  onApply({ color: nextColor, avatarSet: resolved });
                }}
                plain
              />
              <View style={{ marginTop: 12 }}>
                <BotLookPicker
                  value={draftLegacyColor}
                  identity={draftIdentity ?? identity}
                  organicIdentities={organicIdentities}
                  avatarSet={draftAvatarSet}
                  onChange={(nextColor, nextIdentity) => {
                    setDraftLegacyColor(nextColor);
                    if (nextIdentity) setDraftIdentity(nextIdentity);
                  }}
                />
              </View>
            </View>
          )}

          {/* Reset & Apply footer */}
          <View style={styles.footerRow}>
            <NativeActionButton
              label={t`Reset`}
              prominence="secondary"
              onPress={handleReset}
              style={styles.footerButton}
            />
            <NativeActionButton
              fill
              label={t`Apply`}
              onPress={handleSave}
              style={styles.footerButton}
            />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function StepperRow({
  label,
  value,
  onDecrement,
  onIncrement,
}: {
  label: string;
  value: string;
  onDecrement: () => void;
  onIncrement: () => void;
}) {
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  return (
    <View style={styles.stepperRow}>
      <Text style={[styles.stepperLabel, { color: tokens.foreground }]}>{label}</Text>
      <View style={styles.stepperControls}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label} -`}
          onPress={onDecrement}
          style={[
            styles.stepButton,
            { backgroundColor: brand.surfaceMuted, borderColor: tokens.border },
          ]}
        >
          <NativeSymbol ios="minus" android="remove" size={14} color={tokens.foreground} />
        </Pressable>
        <Text style={[styles.stepperValue, { color: tokens.foreground }]}>{value}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${label} +`}
          onPress={onIncrement}
          style={[
            styles.stepButton,
            { backgroundColor: brand.surfaceMuted, borderColor: tokens.border },
          ]}
        >
          <NativeSymbol ios="plus" android="add" size={14} color={tokens.foreground} />
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  barButton: { minWidth: 60, minHeight: 36, justifyContent: "center" },
  barButtonText: { fontSize: 16 },
  barTitle: { fontSize: 17, fontWeight: "700" },
  barSaveText: { fontSize: 16, fontWeight: "700", textAlign: "right" },
  scrollContent: { padding: 18, gap: 20, paddingBottom: 40 },
  previewCard: {
    alignItems: "center",
    paddingVertical: 20,
    paddingHorizontal: 16,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  previewName: { fontSize: 20, fontWeight: "700" },
  previewMetaRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  previewMeta: { fontSize: 13 },
  segmentedRow: { flexDirection: "row", gap: 10 },
  segmentButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
  },
  segmentText: { fontSize: 14, fontWeight: "600" },
  section: { gap: 10 },
  sectionTitle: { fontSize: 15, fontWeight: "600" },
  pillRow: { flexDirection: "row", gap: 8 },
  pill: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pillText: { fontSize: 13, fontWeight: "600" },
  galleryGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 10,
  },
  galleryCard: {
    width: "22.5%",
    flexGrow: 1,
    alignItems: "center",
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 14,
    gap: 6,
  },
  galleryLabel: { fontSize: 11, fontWeight: "500", textAlign: "center" },
  swatchRow: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  swatch: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: "center",
    justifyContent: "center",
  },
  controlsCard: {
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 14,
    gap: 12,
  },
  stepperRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  stepperLabel: { fontSize: 15, fontWeight: "500" },
  stepperControls: { flexDirection: "row", alignItems: "center", gap: 10 },
  stepButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  stepperValue: { minWidth: 38, textAlign: "center", fontSize: 14, fontWeight: "600" },
  actionsList: { gap: 10 },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionRowText: { flex: 1, fontSize: 15, fontWeight: "500" },
  panelBox: {
    padding: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  jsonInput: {
    minHeight: 90,
    borderRadius: 10,
    padding: 10,
    fontSize: 12,
    textAlignVertical: "top",
  },
  aiInput: {
    height: 44,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 14,
  },
  errorText: { fontSize: 13 },
  footerRow: { flexDirection: "row", gap: 12, marginTop: 4 },
  footerButton: { flex: 1 },
});
