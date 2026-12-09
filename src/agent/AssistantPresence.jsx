import React, { useLayoutEffect, useRef } from "react";
import { AnimatePresence, usePresence } from "motion/react";
import { fadeSlide } from "../ui/fade-slide.js";

function Surface({ view, children }) {
  const layer = useRef(null);
  const previousView = useRef(null);
  const running = useRef(null);
  const scrim = useRef(null);
  const [present, remove] = usePresence();

  useLayoutEffect(() => {
    const panel = layer.current.querySelector(".workspace-agent-panel");
    const switching =
      present && previousView.current && previousView.current !== view;
    previousView.current = present ? view : null;
    const phone = window.innerWidth <= 640;
    const offset = phone ? 16 : -12;
    const body =
      switching &&
      panel?.querySelector(".capture-log, .ar-scroll, .agent-workspace");
    const node = body || panel;
    if (!switching && phone) {
      const backdrop = layer.current.querySelector(".capture-backdrop");
      scrim.current?.stop(scrim.current.element === backdrop);
      scrim.current = fadeSlide(backdrop, {
        offset: 0,
        duration: present ? 0.18 : 0.1,
        exit: !present,
      });
    }
    running.current?.stop(running.current.element === node);
    running.current = present
      ? fadeSlide(node, {
          offset: body ? 4 : offset,
          startOpacity: body ? 0.45 : 0,
          duration: body ? 0.15 : 0.22,
        })
      : fadeSlide(
          node,
          { offset: offset / 2, duration: 0.12, exit: true },
          remove,
        );
  }, [view, present, remove]);
  useLayoutEffect(
    () => () => {
      running.current?.stop();
      scrim.current?.stop();
    },
    [],
  );

  return (
    <div
      className="assistant-surface"
      ref={layer}
      inert={!present}
      aria-hidden={!present || undefined}
      onPointerDownCapture={(event) => {
        if (event.target.closest(".workspace-agent-heading, .agent-panel-edge"))
          running.current?.finish();
      }}
      onKeyDownCapture={(event) => {
        if (event.target.closest(".agent-panel-edge"))
          running.current?.finish();
      }}
    >
      {children}
    </div>
  );
}

export default function AssistantPresence({
  host,
  hidden,
  view,
  enabled,
  entry,
  children,
}) {
  return (
    <div className="workspace-agent-dock" ref={host} hidden={hidden}>
      {entry}
      {typeof window !== "undefined" && window.Element?.prototype.animate ? (
        <AnimatePresence key={String(enabled)} presenceAffectsLayout={false}>
          {view && (
            <Surface key="assistant" view={view}>
              {children}
            </Surface>
          )}
        </AnimatePresence>
      ) : (
        view && children
      )}
    </div>
  );
}
