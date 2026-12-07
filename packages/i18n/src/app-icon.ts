import { t } from "@lingui/core/macro";
import type { AppIcon } from "@rakazo/contracts";

export function appIconLabel(icon: AppIcon): string {
  switch (icon) {
    case "default":
      return t`Original`;
    case "sunset":
      return t`Sunset`;
    case "ocean":
      return t`Ocean`;
    case "galaxy":
      return t`Galaxy`;
    case "light":
      return t`Light`;
    case "glass":
      return t`Glass`;
    case "forest":
      return t`Forest`;
    case "fire":
      return t`Fire`;
    case "cloud":
      return t`Cloud`;
    case "sakura":
      return t`Sakura`;
  }
}
