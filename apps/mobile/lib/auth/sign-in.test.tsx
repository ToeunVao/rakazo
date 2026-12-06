// @vitest-environment jsdom
import { deferred } from "@rakazo/core/test-async";
import { tokensForAppearance } from "@rakazo/ui-tokens";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SignIn from "../../app/sign-in";
import { rpc } from "../api/api";
import { loadSessionToken } from "../api/session";
import type { NativeActionButtonProps } from "../native/native-controls";
import { confirmUnsentSendLoss } from "../thread/send/unsent-send-warning";
import {
  passwordResetCapabilities,
  requestPasswordReset,
  sendSignInCode,
  signIn,
  signInWithCode,
} from "./api-auth";
import { EdgeAccessRequiredError, startEdgeAccessSignIn } from "./edge-access";
import { passkeysAvailable, signInWithPasskey } from "./passkey";
import { continueWithSso } from "./sso";

const route = vi.hoisted(() => ({ mode: "in", waiting: false, redirect: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
const server = vi.hoisted(() => ({ base: "https://ai.sedabuy.com", refocus: () => {} }));

vi.mock("expo-router", () => ({
  Redirect: ({ href }: { href: string }) => {
    route.redirect(href);
    return null;
  },
  useRouter: () => router,
  useLocalSearchParams: () => route,
  useFocusEffect: (effect: () => void) => {
    server.refocus = effect;
  },
}));
vi.mock("react-native", () => {
  const Container = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Platform: { OS: "ios" },
    Alert: { alert: vi.fn() },
    StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 },
    Keyboard: { dismiss: vi.fn() },
    AccessibilityInfo: { announceForAccessibility: vi.fn() },
    KeyboardAvoidingView: Container,
    TouchableWithoutFeedback: Container,
    ActivityIndicator: ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
      <div role="progressbar" aria-label={accessibilityLabel} />
    ),
    View: Container,
    ScrollView: Container,
    Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    TextInput: ({
      accessibilityLabel,
      placeholder,
      secureTextEntry,
      textContentType,
      autoComplete,
      keyboardType,
      maxLength,
      value,
      onChangeText,
      onSubmitEditing,
    }: {
      accessibilityLabel?: string;
      placeholder?: string;
      secureTextEntry?: boolean;
      textContentType?: string;
      autoComplete?: string;
      keyboardType?: string;
      maxLength?: number;
      value?: string;
      onChangeText?: (value: string) => void;
      onSubmitEditing?: () => void;
    }) => (
      <input
        aria-label={accessibilityLabel ?? placeholder}
        type={secureTextEntry ? "password" : "text"}
        data-text-content-type={textContentType}
        autoComplete={autoComplete}
        inputMode={keyboardType === "number-pad" ? "numeric" : undefined}
        maxLength={maxLength}
        value={value}
        onChange={(event) => onChangeText?.(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") onSubmitEditing?.();
        }}
      />
    ),
    Pressable: ({
      children,
      onPress,
      accessibilityLabel,
      disabled,
      testID,
    }: {
      children?: ReactNode;
      onPress?: () => void;
      accessibilityLabel?: string;
      disabled?: boolean;
      testID?: string;
    }) => (
      <button
        type="button"
        data-testid={testID}
        aria-label={accessibilityLabel}
        disabled={disabled}
        onClick={() => onPress?.()}
      >
        {children}
      </button>
    ),
    useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
  };
});
vi.mock("react-native-safe-area-context", () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/i18n/language-globe-button", () => ({
  LanguageGlobeButton: ({ testID }: { testID?: string }) => (
    <button type="button" data-testid={testID ?? "language-globe"} aria-label="Language">
      EN
    </button>
  ),
}));
vi.mock("../../components/ui/app-mark", () => ({
  AppMark: () => <div data-testid="seda-app-mark" />,
}));
vi.mock("../../components/native/native-symbol", () => ({
  NativeSymbol: ({ ios }: { ios: string }) => <span data-symbol={ios} />,
}));
vi.mock("../../components/native/native-action-button", () => ({
  NativeActionButton: ({
    label,
    accessibilityLabel,
    prominence = "primary",
    onPress,
    disabled,
  }: NativeActionButtonProps) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      data-prominence={prominence}
      disabled={disabled}
      onClick={onPress}
    >
      {label}
    </button>
  ),
}));
vi.mock("../native/native", () => ({
  useMobileTokens: () => tokensForAppearance("light"),
  useResolvedAppearance: () => "light",
}));
vi.mock("../native/haptics", () => ({
  hapticImpact: vi.fn(),
  hapticSelection: vi.fn(),
}));
vi.mock("expo-secure-store", () => ({
  canUseBiometricAuthentication: () => false,
  getItemAsync: vi.fn(async () => null),
  setItemAsync: vi.fn(async () => undefined),
  deleteItemAsync: vi.fn(async () => undefined),
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  CryptoEncoding: { BASE64: "base64", HEX: "hex" },
  getRandomBytesAsync: vi.fn(async (n: number) => new Uint8Array(n)),
  digestStringAsync: vi.fn(async () => "digest"),
}));
vi.mock("./edge-access", async (original) => {
  const actual = await original<typeof import("./edge-access")>();
  return {
    ...actual,
    startEdgeAccessSignIn: vi.fn(async () => false),
  };
});
vi.mock("./biometric-lock", () => ({
  isBiometricHardwareAvailable: () => false,
  getBiometricLockSnapshot: () => ({
    available: false,
    enabled: false,
    locked: false,
    loaded: true,
  }),
  enableBiometricLock: vi.fn(async () => false),
}));
vi.mock("expo-apple-authentication", () => ({
  isAvailableAsync: vi.fn(async () => true),
  AppleAuthenticationButton: ({
    onPress,
    accessibilityLabel,
  }: {
    onPress: () => void;
    accessibilityLabel?: string;
  }) => (
    <button type="button" data-native-provider="true" onClick={onPress}>
      {accessibilityLabel ?? "Continue with Apple"}
    </button>
  ),
  AppleAuthenticationButtonType: { CONTINUE: 1, SIGN_IN: 0, SIGN_UP: 2 },
  AppleAuthenticationButtonStyle: { WHITE: 0, WHITE_OUTLINE: 1, BLACK: 2 },
}));
vi.mock("react-native-svg", () => ({
  default: () => null,
  Path: () => null,
}));
vi.mock("../api/api", () => ({
  currentApiBase: () => server.base,
  selectedSpaceId: () => null,
  captureApiRequestContext: async () => ({
    apiBase: server.base,
    sessionGeneration: 1,
    headers: {},
  }),
  rpc: vi.fn(),
}));
vi.mock("../api/session", () => ({
  currentSessionGeneration: () => 1,
  loadSessionToken: vi.fn().mockResolvedValue(null),
}));
vi.mock("./api-auth", () => ({
  passwordResetCapabilities: vi.fn(),
  requestPasswordReset: vi.fn(),
  sendSignInCode: vi.fn(),
  signIn: vi.fn(),
  signInWithCode: vi.fn(),
  signUp: vi.fn(),
}));
vi.mock("../composer/incoming-share", () => ({ hasIncomingShare: () => route.waiting }));
vi.mock("./sso", () => ({ continueWithSso: vi.fn() }));
vi.mock("./passkey", () => ({ passkeysAvailable: vi.fn(), signInWithPasskey: vi.fn() }));
vi.mock("../thread/send/unsent-send-warning", () => ({ confirmUnsentSendLoss: vi.fn() }));
vi.mock("../api/user-error", () => ({
  credentialIssueText: vi.fn((issue: string) => `Invalid ${issue}`),
  errorText: vi.fn((_err: unknown, fallback: string) => fallback),
}));

const capabilities = {
  passwordAuth: true,
  passwordReset: true,
  resetUrl: "https://ai.sedabuy.com/reset-password",
  sso: null,
};
const exampleSso = { name: "Example", availability: "available" as const };
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  route.mode = "in";
  route.waiting = false;
  server.base = "https://ai.sedabuy.com";
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(loadSessionToken).mockResolvedValue(null as never);
  vi.mocked(passwordResetCapabilities).mockResolvedValue(capabilities);
  vi.mocked(passkeysAvailable).mockReset().mockResolvedValue(false);
  vi.mocked(signInWithPasskey).mockReset();
  vi.mocked(confirmUnsentSendLoss).mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function render() {
  await act(async () => root.render(<SignIn />));
}

function labelOf(node: Element) {
  return node.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function button(label: string) {
  return [...host.querySelectorAll("button")].find(
    (btn) => labelOf(btn) === label || btn.getAttribute("aria-label") === label,
  );
}

function input(label: string) {
  return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
}

async function type(field: HTMLInputElement, value: string) {
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(label: string) {
  const btn = button(label);
  expect(btn, `Missing button "${label}"`).toBeDefined();
  await act(async () => btn!.click());
}

it("renders minimal SEDA Bot login with zero server URL, server selector, Rakazo branding, or fake social buttons", async () => {
  await render();
  expect(host.textContent).toContain("SEDA Bot");
  expect(host.textContent).not.toContain("SEDA AI");
  expect(host.textContent).toContain("Your intelligent AI team.");
  expect(host.textContent).toContain("Welcome back");
  expect(host.querySelector('[data-testid="seda-app-mark"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="login-language-globe"]')).not.toBeNull();
  expect(input("Email address")).not.toBeNull();
  expect(input("Password")).not.toBeNull();
  expect(button("Sign In")).toBeDefined();
  expect(button("Forgot password?")).toBeDefined();

  // Mandatory invisible server configuration & clean branding
  expect(host.textContent).not.toContain("ai.sedabuy.com");
  expect(host.textContent).not.toContain("http");
  expect(host.textContent).not.toContain("Server");
  expect(host.textContent).not.toContain("Rakazo");
  expect(host.textContent).not.toContain("Continue with");
});

it("toggles password visibility with the show/hide password control", async () => {
  await render();
  expect(input("Password")?.type).toBe("password");
  await press("Show password");
  expect(input("Password")?.type).toBe("text");
  await press("Hide password");
  expect(input("Password")?.type).toBe("password");
});

it("asks before sign-in deletes an unsent queue and navigates into SEDA AI on success", async () => {
  vi.mocked(confirmUnsentSendLoss).mockResolvedValue(false);
  vi.mocked(signIn).mockResolvedValue({ verificationRequired: false });
  await render();
  await type(input("Email address")!, "ada@sedabuy.com");
  await type(input("Password")!, "example-password");
  await press("Sign In");
  expect(confirmUnsentSendLoss).toHaveBeenCalledExactlyOnceWith("sign-in");
  expect(signIn).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();

  vi.mocked(confirmUnsentSendLoss).mockResolvedValue(true);
  vi.mocked(rpc).mockResolvedValue({ needsSignupSurvey: false } as never);
  await press("Sign In");
  expect(signIn).toHaveBeenCalledExactlyOnceWith("ada@sedabuy.com", "example-password");
  expect(router.replace).toHaveBeenCalledWith("/");
});

it("handles password reset flow and hides password input while recovering", async () => {
  vi.mocked(requestPasswordReset).mockResolvedValue();
  await render();
  await press("Forgot password?");
  expect(input("Password")).toBeNull();
  expect(button("Send reset link")).toBeDefined();
  await type(input("Email address")!, "ada@sedabuy.com");
  await press("Send reset link");
  expect(requestPasswordReset).toHaveBeenCalledExactlyOnceWith(
    "ada@sedabuy.com",
    "https://ai.sedabuy.com/reset-password",
  );
  expect(host.textContent).toContain("Check your email");
  await press("Back to sign in");
  expect(input("Password")).not.toBeNull();
});

it("signs in with an emailed one-time code when password is left blank and server supports emailCode", async () => {
  vi.mocked(passwordResetCapabilities).mockResolvedValue({ ...capabilities, emailCode: true });
  vi.mocked(sendSignInCode).mockResolvedValue();
  vi.mocked(signInWithCode).mockResolvedValue();
  vi.mocked(rpc).mockResolvedValue({ needsSignupSurvey: false } as never);
  await render();
  await type(input("Email address")!, "ada@sedabuy.com");
  await press("Continue");
  expect(sendSignInCode).toHaveBeenCalledWith("ada@sedabuy.com");
  const codeField = input("Code")!;
  expect(codeField).not.toBeNull();
  expect(codeField.maxLength).toBe(6);
  await type(codeField, "123456");
  expect(signInWithCode).toHaveBeenCalledWith("ada@sedabuy.com", "123456", undefined);
  expect(router.replace).toHaveBeenCalledWith("/");
});

it("offers server-configured SSO providers in SSO-only mode and guards duplicate taps", async () => {
  vi.mocked(passwordResetCapabilities).mockResolvedValue({
    ...capabilities,
    passwordAuth: false,
    sso: exampleSso,
  });
  const decide = deferred<boolean>();
  vi.mocked(confirmUnsentSendLoss).mockReturnValue(decide.promise);
  await render();
  const ssoBtn = button("Continue with Example")!;
  expect(ssoBtn).toBeDefined();
  await act(async () => ssoBtn.click());
  await act(async () => ssoBtn.click());
  expect(confirmUnsentSendLoss).toHaveBeenCalledOnce();
  await act(async () => decide.resolve(false));
  expect(continueWithSso).not.toHaveBeenCalled();
});

it("offers passkey sign-in when available and signs in on tap", async () => {
  vi.mocked(passkeysAvailable).mockResolvedValue(true);
  vi.mocked(signInWithPasskey).mockResolvedValue(true);
  vi.mocked(rpc).mockResolvedValue({ needsSignupSurvey: false } as never);
  await render();
  await press("Sign in with passkey");
  expect(signInWithPasskey).toHaveBeenCalledOnce();
  expect(router.replace).toHaveBeenCalledWith("/");
});

it("redirects straight to the workspace when an active session already exists", async () => {
  vi.mocked(loadSessionToken).mockResolvedValue("valid-session-token");
  await render();
  expect(route.redirect).toHaveBeenCalledWith("/");
});

it("shows loading state, prevents duplicate taps, surfaces failure feedback, and retries on Verify access", async () => {
  vi.mocked(passwordResetCapabilities).mockRejectedValueOnce(new EdgeAccessRequiredError());
  const firstAttempt = deferred<boolean>();
  vi.mocked(startEdgeAccessSignIn).mockReturnValueOnce(firstAttempt.promise);
  await render();

  const verifyBtn = button("Verify access")!;
  expect(verifyBtn).toBeDefined();
  expect(host.textContent).not.toContain("https://ai.sedabuy.com");

  await act(async () => verifyBtn.click());
  await act(async () => verifyBtn.click());
  expect(startEdgeAccessSignIn).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("Opening secure sign-in…");
  expect(host.querySelector('[role="progressbar"]')).not.toBeNull();

  await act(async () => firstAttempt.resolve(false));
  expect(host.textContent).toContain("Access verification did not complete. Please try again.");

  vi.mocked(startEdgeAccessSignIn).mockResolvedValueOnce(true);
  vi.mocked(passwordResetCapabilities).mockResolvedValueOnce(capabilities);
  await press("Verify access");
  expect(startEdgeAccessSignIn).toHaveBeenCalledTimes(2);
  expect(input("Email address")).not.toBeNull();
});
