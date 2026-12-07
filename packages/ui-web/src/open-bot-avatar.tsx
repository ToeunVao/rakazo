/**
 * Web renderer for Open Bot Avatar definitions.
 *
 * Uses upstream `renderAvatarSvg` for lightweight static/SSR rendering and dynamically mounts
 * `open-bot-avatar/dom` (`mountAvatar` + optional `glass`/`fluffy` materials) in the browser
 * when live animation is enabled and the element is visible.
 *
 * MIT License notice for `open-bot-avatar` v0.5.2 — Copyright (c) 2026 Dominik Scholz.
 */
import type { AvatarState, OpenBotAvatarConfig } from "@rakazo/contracts";
import { renderAvatarSvg } from "open-bot-avatar";
import type { AvatarMaterial } from "open-bot-avatar/dom";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "./lib/utils.js";

export interface OpenBotAvatarWebProps {
  config: OpenBotAvatarConfig;
  size?: number;
  state?: AvatarState;
  animated?: boolean;
  className?: string;
}

export const OpenBotAvatarWeb = memo(function OpenBotAvatarWeb({
  config,
  size = 36,
  state = "idle",
  animated = true,
  className,
}: OpenBotAvatarWebProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [mounted, setMounted] = useState(false);

  const staticSvg = useMemo(() => {
    try {
      return renderAvatarSvg(config.definition, {
        color: config.color,
        eyeColor: config.eyeColor,
        depth: config.depth,
        size,
        state,
        reducedMotion: true,
      });
    } catch {
      return null;
    }
  }, [config.definition, config.color, config.eyeColor, config.depth, size, state]);

  useEffect(() => {
    if (!animated || typeof window === "undefined" || !hostRef.current) return;
    const host = hostRef.current;
    let cancelled = false;
    let destroy: (() => void) | null = null;

    void (async () => {
      try {
        const domMod = await import("open-bot-avatar/dom");
        if (cancelled) return;
        let material: AvatarMaterial | undefined;
        if (config.material === "glass") {
          const glassMod = await import("open-bot-avatar/materials/glass");
          material = glassMod.glass;
        } else if (config.material === "fluffy") {
          const fluffyMod = await import("open-bot-avatar/materials/fluffy");
          material = fluffyMod.fluffy;
        }
        if (cancelled) return;
        host.innerHTML = "";
        const handle = domMod.mountAvatar(host, {
          definition: config.definition,
          color: config.color,
          eyeColor: config.eyeColor,
          depth: config.depth,
          state,
          ...(material ? { material } : {}),
        });
        destroy = () => handle.destroy();
        setMounted(true);
      } catch {
        // Fallback silently to the static SVG already rendered by `renderAvatarSvg`.
        setMounted(false);
      }
    })();

    return () => {
      cancelled = true;
      destroy?.();
      setMounted(false);
    };
  }, [
    animated,
    config.definition,
    config.color,
    config.eyeColor,
    config.depth,
    config.material,
    size,
    state,
  ]);

  return (
    <div
      className={cn(
        "rakazo-bot-avatar rakazo-open-bot-avatar relative inline-flex shrink-0 select-none items-center justify-center",
        className,
      )}
      data-open-bot-avatar={config.definition.id}
      data-avatar-state={state}
      data-avatar-material={config.material}
      style={{ width: size, height: size }}
    >
      <div
        ref={hostRef}
        className="h-full w-full"
        style={{ width: size, height: size }}
        // Static SVG is generated solely by `open-bot-avatar` from validated numeric geometry.
        {...(!mounted && staticSvg ? { dangerouslySetInnerHTML: { __html: staticSvg } } : {})}
      />
    </div>
  );
});
