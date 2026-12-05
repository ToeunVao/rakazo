import { useResolvedAppearance } from "../native/native";
import type { ResolvedAppearance } from "./appearance";

export type SedaBrandTokens = {
  /** Sedabuy orange primary brand accent for icons, links, and active states. */
  accent: string;
  /** Sedabuy orange filled CTA surface. */
  accentFill: string;
  /** Sedabuy orange pressed state. */
  accentPressed: string;
  /** High-contrast foreground on accentFill. */
  accentForeground: string;
  /** Soft translucent orange tint for badges and active tab pills. */
  accentSoft: string;
  /** Subtle orange hairline for highlighted cards. */
  accentBorder: string;
  /** Official Sedabuy deep midnight navy from the brand mark. */
  navy: string;
  /** Elevated card surface on the dashboard canvas. */
  surface: string;
  /** Quiet rounded input and chip surface. */
  surfaceMuted: string;
  /** Primary screen canvas behind cards. */
  canvas: string;
  /** Subtle hairline card border. */
  hairline: string;
  /** Floating tab bar fallback surface (non-iOS 26). */
  tabBarBg: string;
  /** Floating tab bar hairline border. */
  tabBarBorder: string;
};

const LIGHT_BRAND: SedaBrandTokens = {
  accent: "#E05225",
  accentFill: "#FA7042",
  accentPressed: "#E25B2D",
  accentForeground: "#FFFFFF",
  accentSoft: "rgba(250, 112, 66, 0.12)",
  accentBorder: "rgba(250, 112, 66, 0.28)",
  navy: "#090830",
  surface: "#FFFFFF",
  surfaceMuted: "#F2F2F5",
  canvas: "#F6F6F8",
  hairline: "rgba(15, 23, 42, 0.08)",
  tabBarBg: "rgba(255, 255, 255, 0.94)",
  tabBarBorder: "rgba(15, 23, 42, 0.09)",
};

const DARK_BRAND: SedaBrandTokens = {
  accent: "#FA7042",
  accentFill: "#FA7042",
  accentPressed: "#E56135",
  accentForeground: "#FFFFFF",
  accentSoft: "rgba(250, 112, 66, 0.18)",
  accentBorder: "rgba(250, 112, 66, 0.36)",
  navy: "#090830",
  surface: "#1C1C1F",
  surfaceMuted: "#26262B",
  canvas: "#111114",
  hairline: "rgba(255, 255, 255, 0.09)",
  tabBarBg: "rgba(28, 28, 32, 0.94)",
  tabBarBorder: "rgba(255, 255, 255, 0.12)",
};

export function brandTokens(appearance: ResolvedAppearance): SedaBrandTokens {
  return appearance === "light" ? LIGHT_BRAND : DARK_BRAND;
}

export function useBrandTokens(): SedaBrandTokens {
  return brandTokens(useResolvedAppearance());
}
