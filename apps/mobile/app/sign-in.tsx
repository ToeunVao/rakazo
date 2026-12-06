import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { signInProviders } from "@rakazo/contracts";
import {
  credentialIssue,
  MAX_PASSWORD_LENGTH,
  PASSWORD_RULES,
  suggestEmailCorrection,
} from "@rakazo/core";
import { fetchFresh } from "@rakazo/core/query";
import { bestEffort } from "@rakazo/logging/best-effort";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import type { ComponentRef } from "react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableWithoutFeedback,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { LanguageGlobeButton } from "../components/i18n/language-globe-button";
import { NativeActionButton } from "../components/native/native-action-button";
import { NativeSymbol } from "../components/native/native-symbol";
import { SocialSignInButtons } from "../components/settings/social-sign-in-buttons";
import { AppMark } from "../components/ui/app-mark";
import { currentApiBase } from "../lib/api/api";
import { loadSessionToken } from "../lib/api/session";
import { credentialIssueText, errorText } from "../lib/api/user-error";
import { useBrandTokens } from "../lib/appearance/brand";
import type { PasswordResetCapabilities } from "../lib/auth/api-auth";
import {
  passwordResetCapabilities,
  requestPasswordReset,
  sendSignInCode,
  signIn,
  signInWithCode,
  signUp,
} from "../lib/auth/api-auth";
import type { AuthMode } from "../lib/auth/auth-routing";
import { initialAuthMode } from "../lib/auth/auth-routing";
import {
  enableBiometricLock,
  getBiometricLockSnapshot,
  isBiometricHardwareAvailable,
} from "../lib/auth/biometric-lock";
import { EdgeAccessRequiredError, startEdgeAccessSignIn } from "../lib/auth/edge-access";
import { passkeysAvailable, signInWithPasskey } from "../lib/auth/passkey";
import { continueWithSso } from "../lib/auth/sso";
import { CallKeyboardContext } from "../lib/calls/call-keyboard-context";
import { hasIncomingShare } from "../lib/composer/incoming-share";
import { FORM_COLUMN_WIDTH } from "../lib/layout/adaptive-layout";
import { hapticImpact, hapticSelection } from "../lib/native/haptics";
import { useMobileTokens } from "../lib/native/native";
import { queryClient, rpcQuery } from "../lib/query/query";
import { confirmUnsentSendLoss } from "../lib/thread/send/unsent-send-warning";

const CODE_LENGTH = 6;

export default function SignIn() {
  const call = useContext(CallKeyboardContext);
  const { t } = useLingui();
  const tokens = useMobileTokens();
  const brand = useBrandTokens();
  const router = useRouter();
  const { mode: requestedMode } = useLocalSearchParams<{ mode?: string | string[] }>();
  const [mode, setMode] = useState<AuthMode>(() => initialAuthMode(requestedMode));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [emailBlurred, setEmailBlurred] = useState(false);
  const [warnedEmail, setWarnedEmail] = useState<string | null>(null);
  const emailSuggestion = mode === "up" ? suggestEmailCorrection(email) : null;
  const [password, setPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [focusedField, setFocusedField] = useState<"name" | "email" | "password" | "code" | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [ready, setReady] = useState(false);
  const [hasSession, setHasSession] = useState(false);
  const [apiBase, setApiBase] = useState(() => currentApiBase());
  const [reset, setReset] = useState<PasswordResetCapabilities | null>(null);
  const [capabilityError, setCapabilityError] = useState(false);
  const [edgeAccessRequired, setEdgeAccessRequired] = useState(false);
  const [verifyingAccess, setVerifyingAccess] = useState(false);
  const [edgeFailed, setEdgeFailed] = useState(false);
  const verifyingAccessRef = useRef(false);
  const [capabilityAttempt, setCapabilityAttempt] = useState(0);
  const [resetSent, setResetSent] = useState(false);
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [passkeys, setPasskeys] = useState(false);
  const passwordInputRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    setPasswordVisible(false);
  }, [mode, apiBase]);

  useFocusEffect(
    useCallback(() => {
      setApiBase(currentApiBase());
    }, []),
  );

  useEffect(() => {
    void loadSessionToken().then((token) => {
      setHasSession(Boolean(token));
      setReady(true);
    });
  }, []);

  useEffect(() => {
    let active = true;
    setReset(null);
    setCapabilityError(false);
    setEdgeAccessRequired(false);
    setCodeSent(false);
    setCode("");
    void passwordResetCapabilities()
      .then((capabilities) => {
        if (!active) return;
        setReset(capabilities);
        if (capabilities.registrationOpen === false && mode === "up") {
          setMode("in");
        }
      })
      .catch((caught) => {
        if (!active) return;
        if (caught instanceof EdgeAccessRequiredError) {
          setEdgeAccessRequired(true);
        } else {
          setCapabilityError(true);
        }
      });
    return () => {
      active = false;
    };
  }, [apiBase, capabilityAttempt]);

  useEffect(() => {
    let active = true;
    setPasskeys(false);
    void passkeysAvailable(reset).then((available) => {
      if (active) setPasskeys(available);
    });
    return () => {
      active = false;
    };
  }, [reset]);

  useEffect(() => {
    if (resetSent || codeSent) AccessibilityInfo.announceForAccessibility(t`Check your email`);
  }, [resetSent, codeSent, t]);

  if (!ready) {
    return (
      <View style={[styles.centered, { backgroundColor: tokens.background }]}>
        <ActivityIndicator color={brand.accent} accessibilityLabel={t`Loading…`} />
      </View>
    );
  }
  if (hasSession) return <Redirect href={hasIncomingShare() ? "/share" : "/"} />;

  const providers = reset ? signInProviders(reset) : [];
  const passwordAuthEnabled = reset?.passwordAuth ?? false;
  const codeFlow = Boolean(passwordAuthEnabled && reset?.emailCode && mode !== "forgot");
  const usingCode = codeFlow && (codeSent || !password);
  const codeStep = codeFlow && codeSent;

  async function offerBiometricEnrollment(): Promise<void> {
    const bio = getBiometricLockSnapshot();
    if (!isBiometricHardwareAvailable() || bio.enabled) return;
    await new Promise<void>((resolve) => {
      const title = Platform.OS === "ios" ? t`Enable Face ID?` : t`Enable biometric unlock?`;
      const message =
        Platform.OS === "ios"
          ? t`Use Face ID to unlock SEDA Bot quickly next time you open the app.`
          : t`Use your device biometrics to unlock SEDA Bot quickly next time you open the app.`;
      Alert.alert(
        title,
        message,
        [
          { text: t`Not now`, style: "cancel", onPress: () => resolve() },
          {
            text: t`Enable`,
            onPress: () => {
              void enableBiometricLock(t`Enable biometric unlock for SEDA Bot`).finally(resolve);
            },
          },
        ],
        { cancelable: true, onDismiss: () => resolve() },
      );
    });
  }

  async function openApp() {
    if (hasIncomingShare()) {
      router.replace("/share");
      return;
    }
    const me = await bestEffort(
      "load account after sign-in",
      fetchFresh(queryClient, rpcQuery("me")),
    );
    router.replace(me?.needsSignupSurvey ? "/signup-survey" : "/");
  }

  async function submit(enteredCode = code) {
    if (pending || !passwordAuthEnabled) return;
    const issue = credentialIssue({
      email,
      password: mode === "forgot" || usingCode ? undefined : password,
    });
    if (issue) {
      setError(credentialIssueText(issue));
      return;
    }
    if (emailSuggestion && warnedEmail !== email) {
      setWarnedEmail(email);
      setEmailBlurred(true);
      AccessibilityInfo.announceForAccessibility(
        t`Did you mean ${ph({ email: emailSuggestion })}?`,
      );
      return;
    }
    if (codeStep && enteredCode.length !== CODE_LENGTH) return;
    hapticImpact();
    setPending(true);
    setError(null);
    try {
      if (mode === "forgot") {
        if (!reset?.passwordReset || !reset.resetUrl) {
          throw new Error(t`Password recovery is currently unavailable.`);
        }
        await requestPasswordReset(email.trim(), reset.resetUrl);
        setResetSent(true);
        return;
      }
      if (usingCode && !codeSent) {
        const sentFrom = apiBase;
        await sendSignInCode(email.trim());
        if (currentApiBase() !== sentFrom) return;
        setCode("");
        setCodeSent(true);
        return;
      }
      if (!(await confirmUnsentSendLoss("sign-in"))) return;
      if (usingCode) {
        const trimmedEmail = email.trim();
        await signInWithCode(
          trimmedEmail,
          enteredCode,
          mode === "up" ? name.trim() || trimmedEmail.split("@")[0] || "User" : undefined,
        );
      } else if (mode === "up") {
        const trimmedEmail = email.trim();
        const result = await signUp(
          trimmedEmail,
          password,
          name.trim() || trimmedEmail.split("@")[0] || "User",
        );
        if (result.verificationRequired) {
          setResetSent(true);
          return;
        }
      } else {
        await signIn(email.trim(), password);
      }
      await offerBiometricEnrollment();
      await openApp();
    } catch (err) {
      setError(errorText(err, t`Could not continue`));
    } finally {
      setPending(false);
    }
  }

  async function externalSignIn(run: () => Promise<boolean>) {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (!(await confirmUnsentSendLoss("sign-in"))) return;
      if (await run()) {
        await offerBiometricEnrollment();
        await openApp();
      }
    } catch (err) {
      setError(errorText(err, t`Could not continue`));
    } finally {
      setPending(false);
    }
  }

  function startProvider(provider: (typeof providers)[number]) {
    return externalSignIn(() => continueWithSso("sign-in", provider.id));
  }

  const formHeading =
    resetSent || codeStep
      ? t`Check your email`
      : mode === "forgot"
        ? t`Reset your password`
        : mode === "up"
          ? t`Create your account`
          : t`Welcome back`;

  const primaryLabel = pending
    ? t`Signing in…`
    : usingCode
      ? t`Continue`
      : mode === "in"
        ? t`Sign In`
        : mode === "up"
          ? t`Create account`
          : t`Send reset link`;

  const inputBorder = (field: "name" | "email" | "password" | "code") =>
    focusedField === field ? brand.accentFill : brand.hairline;

  return (
    <SafeAreaView style={[styles.screen, { backgroundColor: tokens.background }]}>
      <View style={styles.topBar}>
        <LanguageGlobeButton testID="login-language-globe" />
      </View>
      <KeyboardAvoidingView
        enabled={!call}
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <TouchableWithoutFeedback onPress={Keyboard.dismiss} accessible={false}>
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            <View style={styles.hero}>
              <AppMark size={76} />
              <Text style={[styles.brandTitle, { color: tokens.foreground }]}>SEDA Bot</Text>
              <Text style={[styles.brandSubtitle, { color: tokens.mutedForeground }]}>
                {t`Your intelligent AI team.`}
              </Text>
            </View>

            <View
              style={[
                styles.formContainer,
                {
                  backgroundColor: brand.surface,
                  borderColor: brand.hairline,
                },
              ]}
            >
              <Text
                accessibilityRole="header"
                style={[styles.formHeading, { color: tokens.foreground }]}
              >
                {formHeading}
              </Text>

              {resetSent ? (
                <View style={styles.resetSentContainer}>
                  <Text style={[styles.resetSentCopy, { color: tokens.mutedForeground }]}>
                    {t`If an account matches that email, we sent instructions to continue.`}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      hapticSelection();
                      setMode("in");
                      setResetSent(false);
                      setCodeSent(false);
                    }}
                    style={[styles.primaryButton, { backgroundColor: brand.accentFill }]}
                  >
                    <Text style={[styles.primaryButtonText, { color: brand.accentForeground }]}>
                      {t`Back to sign in`}
                    </Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  {edgeAccessRequired ? (
                    <View accessibilityRole="alert" style={styles.errorBox}>
                      <Text style={[styles.errorText, { color: tokens.mutedForeground }]}>
                        {t`Verify access to continue signing in to SEDA Bot.`}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        disabled={verifyingAccess}
                        accessibilityState={{ disabled: verifyingAccess, busy: verifyingAccess }}
                        onPress={() => {
                          if (verifyingAccessRef.current) return;
                          verifyingAccessRef.current = true;
                          setVerifyingAccess(true);
                          setEdgeFailed(false);
                          void (async () => {
                            try {
                              const ok = await startEdgeAccessSignIn(apiBase);
                              if (ok) setCapabilityAttempt((value) => value + 1);
                              else setEdgeFailed(true);
                            } catch {
                              setEdgeFailed(true);
                            } finally {
                              verifyingAccessRef.current = false;
                              setVerifyingAccess(false);
                            }
                          })();
                        }}
                        style={[styles.primaryButton, { backgroundColor: brand.accentFill }]}
                      >
                        <View style={styles.edgeButtonContent}>
                          {verifyingAccess ? (
                            <ActivityIndicator
                              size="small"
                              color={brand.accentForeground}
                              accessibilityLabel={t`Loading…`}
                            />
                          ) : null}
                          <Text
                            style={[styles.primaryButtonText, { color: brand.accentForeground }]}
                          >
                            {verifyingAccess ? t`Opening secure sign-in…` : t`Verify access`}
                          </Text>
                        </View>
                      </Pressable>
                      {edgeFailed && (
                        <Text
                          accessibilityRole="alert"
                          style={[styles.errorText, { color: tokens.destructive }]}
                        >
                          {t`Access verification did not complete. Please try again.`}
                        </Text>
                      )}
                      <Pressable
                        accessibilityRole="button"
                        disabled={verifyingAccess}
                        onPress={() => {
                          hapticSelection();
                          setEdgeFailed(false);
                          setCapabilityAttempt((value) => value + 1);
                        }}
                        style={[styles.secondaryButton, { borderColor: brand.hairline }]}
                      >
                        <Text style={[styles.secondaryButtonText, { color: tokens.foreground }]}>
                          {t`Try again`}
                        </Text>
                      </Pressable>
                    </View>
                  ) : capabilityError ? (
                    <View accessibilityRole="alert" style={styles.errorBox}>
                      <Text style={[styles.errorText, { color: tokens.destructive }]}>
                        {t`Could not connect to SEDA Bot. Check your connection and try again.`}
                      </Text>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          hapticSelection();
                          setCapabilityAttempt((value) => value + 1);
                        }}
                        style={[styles.secondaryButton, { borderColor: brand.hairline }]}
                      >
                        <Text style={[styles.secondaryButtonText, { color: tokens.foreground }]}>
                          {t`Try again`}
                        </Text>
                      </Pressable>
                    </View>
                  ) : !reset ? (
                    <ActivityIndicator
                      color={brand.accent}
                      accessibilityLabel={t`Loading…`}
                      style={styles.loader}
                    />
                  ) : null}

                  {reset && !passwordAuthEnabled && mode !== "forgot" && providers.length > 0 ? (
                    <SocialSignInButtons
                      providers={providers}
                      disabled={pending}
                      onPress={(providerId) => {
                        const provider = providers.find((item) => item.id === providerId);
                        if (provider) void startProvider(provider);
                      }}
                    />
                  ) : null}

                  {error && !passwordAuthEnabled ? (
                    <Text
                      accessibilityRole="alert"
                      style={[styles.errorText, { color: tokens.destructive }]}
                    >
                      {error}
                    </Text>
                  ) : null}

                  {passwordAuthEnabled && codeStep ? (
                    <View style={styles.fields}>
                      <TextInput
                        accessibilityLabel={t`Code`}
                        autoComplete="one-time-code"
                        autoFocus
                        keyboardType="number-pad"
                        maxLength={CODE_LENGTH}
                        placeholder={t`Verification code`}
                        placeholderTextColor={tokens.faintForeground}
                        textContentType="oneTimeCode"
                        value={code}
                        onFocus={() => setFocusedField("code")}
                        onBlur={() => setFocusedField(null)}
                        onChangeText={(value) => {
                          const digits = value.replace(/\D/g, "").slice(0, CODE_LENGTH);
                          setCode(digits);
                          if (digits.length === CODE_LENGTH) void submit(digits);
                        }}
                        onSubmitEditing={() => void submit()}
                        style={[
                          styles.input,
                          {
                            backgroundColor: brand.surfaceMuted,
                            borderColor: inputBorder("code"),
                            color: tokens.foreground,
                          },
                        ]}
                      />
                      {error ? (
                        <Text
                          accessibilityRole="alert"
                          style={[styles.errorText, { color: tokens.destructive }]}
                        >
                          {error}
                        </Text>
                      ) : null}
                      <Pressable
                        testID="sign-in-submit"
                        accessibilityRole="button"
                        disabled={pending || code.length < CODE_LENGTH}
                        onPress={() => void submit()}
                        style={({ pressed }) => [
                          styles.primaryButton,
                          {
                            backgroundColor: pressed ? brand.accentPressed : brand.accentFill,
                            opacity: pending || code.length < CODE_LENGTH ? 0.55 : 1,
                          },
                        ]}
                      >
                        {pending ? (
                          <ActivityIndicator color={brand.accentForeground} />
                        ) : (
                          <Text
                            style={[styles.primaryButtonText, { color: brand.accentForeground }]}
                          >
                            {t`Continue`}
                          </Text>
                        )}
                      </Pressable>
                      <NativeActionButton
                        label={t`Back`}
                        prominence="quiet"
                        disabled={pending}
                        onPress={() => {
                          setCodeSent(false);
                          setCode("");
                          setError(null);
                        }}
                        style={styles.centerAction}
                      />
                    </View>
                  ) : passwordAuthEnabled ? (
                    <View style={styles.fields}>
                      {mode === "up" ? (
                        <TextInput
                          accessibilityLabel={t`Name`}
                          autoComplete="name"
                          textContentType="name"
                          placeholder={t`Full name`}
                          placeholderTextColor={tokens.faintForeground}
                          returnKeyType="next"
                          value={name}
                          onFocus={() => setFocusedField("name")}
                          onBlur={() => setFocusedField(null)}
                          onChangeText={setName}
                          style={[
                            styles.input,
                            {
                              backgroundColor: brand.surfaceMuted,
                              borderColor: inputBorder("name"),
                              color: tokens.foreground,
                            },
                          ]}
                        />
                      ) : null}

                      <TextInput
                        testID="sign-in-email"
                        accessibilityLabel={t`Email address`}
                        autoCapitalize="none"
                        autoComplete="email"
                        autoCorrect={false}
                        keyboardType="email-address"
                        textContentType="username"
                        returnKeyType={mode === "forgot" ? "go" : "next"}
                        placeholder={t`Email address`}
                        placeholderTextColor={tokens.faintForeground}
                        value={email}
                        onFocus={() => setFocusedField("email")}
                        onBlur={() => {
                          setFocusedField(null);
                          setEmailBlurred(true);
                        }}
                        onChangeText={(value) => {
                          setEmail(value);
                          setEmailBlurred(false);
                          if (error) setError(null);
                        }}
                        onSubmitEditing={() => {
                          if (mode === "forgot") void submit();
                          else passwordInputRef.current?.focus();
                        }}
                        style={[
                          styles.input,
                          {
                            backgroundColor: brand.surfaceMuted,
                            borderColor: inputBorder("email"),
                            color: tokens.foreground,
                          },
                        ]}
                      />

                      {emailSuggestion && emailBlurred ? (
                        <Pressable
                          accessibilityRole="button"
                          hitSlop={8}
                          onPress={() => setEmail(emailSuggestion)}
                          style={styles.suggestionRow}
                        >
                          <Text style={[styles.suggestionText, { color: brand.accent }]}>
                            {t`Did you mean ${ph({ email: emailSuggestion })}?`}
                          </Text>
                        </Pressable>
                      ) : null}

                      {mode !== "forgot" ? (
                        <View
                          style={[
                            styles.passwordField,
                            {
                              backgroundColor: brand.surfaceMuted,
                              borderColor: inputBorder("password"),
                            },
                          ]}
                        >
                          <TextInput
                            ref={passwordInputRef}
                            testID="sign-in-password"
                            accessibilityLabel={t`Password`}
                            autoComplete={mode === "in" ? "current-password" : "new-password"}
                            textContentType={mode === "in" ? "password" : "newPassword"}
                            passwordRules={mode === "in" ? undefined : PASSWORD_RULES}
                            maxLength={MAX_PASSWORD_LENGTH}
                            placeholder={t`Password`}
                            placeholderTextColor={tokens.faintForeground}
                            returnKeyType="go"
                            autoCapitalize="none"
                            autoCorrect={false}
                            secureTextEntry={!passwordVisible}
                            value={password}
                            onFocus={() => setFocusedField("password")}
                            onBlur={() => setFocusedField(null)}
                            onChangeText={(value) => {
                              setPassword(value);
                              if (error) setError(null);
                            }}
                            onSubmitEditing={() => void submit()}
                            style={[styles.passwordInput, { color: tokens.foreground }]}
                          />
                          <Pressable
                            testID="toggle-password-visibility"
                            accessibilityRole="button"
                            accessibilityLabel={
                              passwordVisible ? t`Hide password` : t`Show password`
                            }
                            hitSlop={8}
                            onPress={() => {
                              hapticSelection();
                              setPasswordVisible((visible) => !visible);
                            }}
                            style={styles.eyeButton}
                          >
                            <NativeSymbol
                              ios={passwordVisible ? "eye.slash" : "eye"}
                              android={passwordVisible ? "eye-off-outline" : "eye-outline"}
                              size={20}
                              color={tokens.mutedForeground}
                            />
                          </Pressable>
                        </View>
                      ) : null}

                      {mode === "in" && reset?.passwordReset && reset.resetUrl ? (
                        <Pressable
                          testID="forgot-password-button"
                          accessibilityRole="button"
                          hitSlop={8}
                          onPress={() => {
                            hapticSelection();
                            setMode("forgot");
                            setError(null);
                          }}
                          style={styles.forgotButton}
                        >
                          <Text style={[styles.forgotText, { color: brand.accent }]}>
                            {t`Forgot password?`}
                          </Text>
                        </Pressable>
                      ) : null}

                      {error ? (
                        <Text
                          accessibilityRole="alert"
                          style={[styles.errorText, { color: tokens.destructive }]}
                        >
                          {error}
                        </Text>
                      ) : null}

                      <Pressable
                        testID="sign-in-submit"
                        accessibilityRole="button"
                        accessibilityLabel={primaryLabel}
                        accessibilityState={{ disabled: pending, busy: pending }}
                        disabled={pending}
                        onPress={() => void submit()}
                        style={({ pressed }) => [
                          styles.primaryButton,
                          {
                            backgroundColor: pressed ? brand.accentPressed : brand.accentFill,
                            opacity: pending ? 0.65 : 1,
                          },
                        ]}
                      >
                        {pending ? (
                          <ActivityIndicator color={brand.accentForeground} />
                        ) : (
                          <Text
                            style={[styles.primaryButtonText, { color: brand.accentForeground }]}
                          >
                            {primaryLabel}
                          </Text>
                        )}
                      </Pressable>

                      {passkeys && mode === "in" ? (
                        <NativeActionButton
                          label={t`Sign in with passkey`}
                          icon={{ ios: "faceid", android: "key-outline" }}
                          prominence="secondary"
                          fill
                          disabled={pending}
                          onPress={() => void externalSignIn(signInWithPasskey)}
                          style={styles.passkeyButton}
                        />
                      ) : null}

                      {mode === "forgot" ? (
                        <Pressable
                          accessibilityRole="button"
                          hitSlop={8}
                          onPress={() => {
                            hapticSelection();
                            setMode("in");
                            setError(null);
                          }}
                          style={styles.centerAction}
                        >
                          <Text style={[styles.switchLink, { color: tokens.mutedForeground }]}>
                            {t`Back to sign in`}
                          </Text>
                        </Pressable>
                      ) : null}
                    </View>
                  ) : null}
                </>
              )}
            </View>
          </ScrollView>
        </TouchableWithoutFeedback>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  centered: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    padding: 24,
  },
  topBar: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 4,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    width: "100%",
    maxWidth: FORM_COLUMN_WIDTH,
    alignSelf: "center",
    paddingHorizontal: 24,
    paddingTop: 8,
    paddingBottom: 36,
  },
  hero: {
    alignItems: "center",
    marginBottom: 28,
  },
  brandTitle: {
    marginTop: 16,
    fontSize: 30,
    fontWeight: "700",
    letterSpacing: -0.6,
    textAlign: "center",
  },
  brandSubtitle: {
    marginTop: 6,
    fontSize: 15,
    textAlign: "center",
    lineHeight: 21,
  },
  formContainer: {
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 22,
    paddingVertical: 26,
  },
  formHeading: {
    fontSize: 22,
    fontWeight: "600",
    letterSpacing: -0.3,
    marginBottom: 20,
  },
  fields: {
    gap: 14,
  },
  input: {
    minHeight: 52,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 16,
    fontSize: 16,
  },
  passwordField: {
    minHeight: 52,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
  },
  passwordInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 50,
    paddingLeft: 16,
    paddingRight: 8,
    fontSize: 16,
  },
  eyeButton: {
    minWidth: 46,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    marginRight: 2,
  },
  forgotButton: {
    alignSelf: "flex-end",
    paddingVertical: 2,
  },
  forgotText: {
    fontSize: 14,
    fontWeight: "600",
  },
  primaryButton: {
    marginTop: 4,
    minHeight: 52,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  edgeButtonContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  primaryButtonText: {
    fontSize: 16,
    fontWeight: "600",
    letterSpacing: -0.1,
  },
  secondaryButton: {
    minHeight: 48,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: "600",
  },
  passkeyButton: {
    marginTop: 4,
  },
  errorBox: {
    gap: 14,
  },
  errorText: {
    fontSize: 14,
    lineHeight: 20,
  },
  loader: {
    marginVertical: 20,
  },
  resetSentContainer: {
    gap: 18,
  },
  resetSentCopy: {
    fontSize: 15,
    lineHeight: 22,
  },
  suggestionRow: {
    paddingHorizontal: 4,
  },
  suggestionText: {
    fontSize: 14,
    fontWeight: "500",
  },
  centerAction: {
    alignSelf: "center",
    paddingVertical: 6,
  },
  switchLink: {
    fontSize: 15,
    fontWeight: "500",
  },
});
