/**
 * Native React Native SVG renderer for Open Bot Avatar definitions.
 *
 * Uses ONLY the DOM-independent `avatarFrame` and `createAnimator` APIs from `open-bot-avatar`
 * (v0.5.2, MIT License — Copyright (c) 2026 Dominik Scholz) rendered via `react-native-svg`.
 * Never imports browser DOM or WebGL code.
 */
import type { AvatarState, OpenBotAvatarConfig } from "@rakazo/contracts";
import { bestEffort } from "@rakazo/logging/best-effort";
import type { AvatarFrame } from "open-bot-avatar";
import { avatarFrame, createAnimator } from "open-bot-avatar";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, AppState, View } from "react-native";
import Svg, { G, Path, Rect } from "react-native-svg";

export interface OpenBotAvatarNativeProps {
  config: OpenBotAvatarConfig;
  size?: number;
  state?: AvatarState;
  /**
   * Enables live animation via `createAnimator`. Defaults to false for lightweight static
   * rendering in long chat lists; enable selectively in previews and hero headers.
   */
  animated?: boolean;
}

const TARGET_FRAME_INTERVAL_MS = 42; // ~24fps for smooth, battery-friendly vector animation

export const OpenBotAvatarNative = memo(function OpenBotAvatarNative({
  config,
  size = 40,
  state = "idle",
  animated = false,
}: OpenBotAvatarNativeProps) {
  const [reducedMotion, setReducedMotion] = useState(false);
  const [appActive, setAppActive] = useState(() => AppState.currentState === "active");
  const [clock, setClock] = useState<{ time: number; stateAge: number }>({ time: 0, stateAge: 0 });
  const animatorRef = useRef<ReturnType<typeof createAnimator> | null>(null);

  useEffect(() => {
    let mounted = true;
    void bestEffort(
      "open-bot-avatar reduce motion",
      AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
        if (mounted) setReducedMotion(enabled);
      }),
    );
    const sub = AccessibilityInfo.addEventListener?.("reduceMotionChanged", (enabled) => {
      if (mounted) setReducedMotion(enabled);
    });
    return () => {
      mounted = false;
      sub?.remove?.();
    };
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener?.("change", (next) => {
      setAppActive(next === "active");
    });
    return () => sub?.remove?.();
  }, []);

  const shouldAnimate = animated && !reducedMotion && appActive && size > 28;

  useEffect(() => {
    if (!shouldAnimate) {
      setClock({ time: 0, stateAge: 0 });
      return;
    }
    const animator = createAnimator();
    animatorRef.current = animator;
    let rafId = 0;
    let lastPaint = 0;
    let startMs: number | null = null;

    const tick = (now: number) => {
      if (startMs === null) startMs = now;
      if (now - lastPaint >= TARGET_FRAME_INTERVAL_MS) {
        lastPaint = now;
        const step = animator.step({
          now,
          state,
          target: null,
          reducedMotion: false,
        });
        setClock({ time: (now - startMs) / 1000, stateAge: step.stateAge });
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      animatorRef.current = null;
    };
  }, [shouldAnimate, state]);

  const frame = useMemo<AvatarFrame | null>(() => {
    try {
      return avatarFrame(config.definition, {
        color: config.color,
        eyeColor: config.eyeColor,
        depth: config.depth,
        size,
        state,
        time: shouldAnimate ? clock.time : 0,
        stateAge: shouldAnimate ? clock.stateAge : 0,
        reducedMotion: !shouldAnimate,
      });
    } catch {
      return null;
    }
  }, [
    config.definition,
    config.color,
    config.eyeColor,
    config.depth,
    size,
    state,
    shouldAnimate,
    clock.time,
    clock.stateAge,
  ]);

  if (!frame) {
    return <View style={{ width: size, height: size }} />;
  }

  const pathById = new Map(frame.paths.map((item) => [item.id, item]));
  // Static fallback styling for glass/fluffy materials on native (no WebGL/DOM).
  const bodyOpacity = config.material === "glass" ? 0.84 : 1;
  const svgMatrix = (m: readonly number[]) => `matrix(${m.join(" ")})`;

  return (
    <View
      testID={`open-bot-avatar-${config.definition.id}`}
      style={{ width: size, height: size, alignItems: "center", justifyContent: "center" }}
    >
      <Svg width={size} height={size} viewBox="0 0 100 100">
        <G transform={svgMatrix(frame.root)}>
          {frame.shapes.map((shape) => {
            if (shape.kind === "slice") {
              const path = pathById.get(shape.path);
              if (!path) return null;
              return (
                <G key={shape.key} transform={svgMatrix(shape.matrix)}>
                  <Path
                    d={path.d}
                    fill={frame.color}
                    fillOpacity={bodyOpacity}
                    fillRule={path.evenOdd ? "evenodd" : "nonzero"}
                  />
                </G>
              );
            }
            if (shape.kind === "eye") {
              return (
                <G key={shape.key} transform={svgMatrix(shape.matrix)}>
                  {shape.mark.shape === "pill" ? (
                    <Rect
                      x={shape.mark.x}
                      y={shape.mark.y}
                      width={shape.mark.width}
                      height={shape.mark.height}
                      rx={shape.mark.radius}
                      ry={shape.mark.radius}
                      fill={frame.ink}
                    />
                  ) : shape.mark.shape === "arc" ? (
                    <Path
                      d={shape.mark.d}
                      fill="none"
                      stroke={frame.ink}
                      strokeWidth={shape.mark.strokeWidth}
                      strokeLinecap="round"
                    />
                  ) : (
                    <Path d={shape.mark.d} fill={frame.ink} />
                  )}
                </G>
              );
            }
            return (
              <G key={shape.key} transform={svgMatrix(shape.matrix)}>
                <Path d={shape.d} fill={shape.fill} />
              </G>
            );
          })}
        </G>
      </Svg>
    </View>
  );
});
