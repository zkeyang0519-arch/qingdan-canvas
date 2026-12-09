import React, { useLayoutEffect, useRef, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { useWorkspaceDraft } from "./workspace-state.js";
import {
  adjustPanel,
  fitPanel,
  panelBounds,
  validPanelLayout,
} from "./panel-layout.js";

const edges = ["n", "e", "s", "w", "nw", "ne", "sw", "se"];
const arrows = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

function viewport() {
  const width = window.innerWidth;
  const height = width <= 640 ? window.visualViewport?.height : null;
  return { width, height: Math.round(height ?? window.innerHeight) };
}

export default function AgentPanelFrame({
  id,
  account,
  compact,
  enabled,
  blocked,
  label = "项目助手",
  className = "",
  heading,
  actions,
  onClose,
  children,
}) {
  const panel = useRef(null);
  const gesture = useRef(null);
  const [screen, setScreen] = useState(viewport);
  const bounds = panelBounds(screen.width, screen.height, compact);
  const { phone } = bounds;
  const mode = compact ? "capture" : "workspace";
  const key = JSON.stringify([account, mode, phone ? "sheet" : "window"]);
  const [saved, save] = useWorkspaceDraft(key, null, enabled && !!account, {
    storageKey: "qingdan.agent-layout:" + key,
    validate: validPanelLayout,
  });
  const [preview, setPreview] = useState(null);
  const box = preview ?? (saved && fitPanel(saved, bounds));
  const [measured, setMeasured] = useState(null);
  const size = box ?? measured;
  const usingDefaultLayout = !box;
  useLayoutEffect(() => {
    if (!enabled || blocked || !usingDefaultLayout) return;
    const node = panel.current;
    // Report the actual CSS dimensions to the keyboard resize handles.
    const measure = () =>
      setMeasured({ width: node.offsetWidth, height: node.offsetHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [enabled, blocked, usingDefaultLayout, key]);
  const style = !box
    ? undefined
    : phone
      ? { height: box.height }
      : {
          width: box.width,
          height: box.height,
          right: box.right,
          top: box.top,
          bottom: "auto",
          transform: "none",
          maxHeight: "none",
        };

  function readBox() {
    const rect = panel.current.getBoundingClientRect();
    return fitPanel(
      {
        width: rect.width,
        height: rect.height,
        top: rect.top,
        right: screen.width - rect.right,
      },
      bounds,
    );
  }

  function finish(commit) {
    const drag = gesture.current;
    if (!drag) return;
    gesture.current = null;
    if (drag.node.hasPointerCapture?.(drag.id))
      drag.node.releasePointerCapture(drag.id);
    if (commit && drag.last) save(drag.last);
    setPreview(null);
  }

  useLayoutEffect(() => {
    if (!enabled || blocked) return;
    const resize = () => {
      const next = viewport();
      if (next.width === screen.width && next.height === screen.height) return;
      finish(false);
      setScreen(next);
    };
    const cancel = () => finish(false);
    const escape = (event) => {
      if (event.key !== "Escape" || !gesture.current) return;
      event.preventDefault();
      cancel();
    };
    resize();
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    window.addEventListener("blur", cancel);
    document.addEventListener("keydown", escape, true);
    return () => {
      cancel();
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("keydown", escape, true);
    };
  }, [enabled, blocked, screen, key]);

  function start(event, edge) {
    if (
      !enabled ||
      event.button !== 0 ||
      event.isPrimary === false ||
      gesture.current ||
      event.target.closest("button")
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const node = event.currentTarget;
    node.setPointerCapture?.(event.pointerId);
    gesture.current = {
      node,
      id: event.pointerId,
      edge,
      box: readBox(),
      x: event.clientX,
      y: event.clientY,
    };
  }

  function move(event) {
    const drag = gesture.current;
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x,
      dy = event.clientY - drag.y;
    if (!drag.last && Math.hypot(dx, dy) < 3) return;
    drag.last = adjustPanel(drag.box, drag.edge, dx, dy, bounds);
    setPreview(drag.last);
  }

  function nudge(event, edge) {
    const delta = arrows[event.key];
    if (!delta || gesture.current) return;
    event.preventDefault();
    event.stopPropagation();
    const [x, y] = delta;
    const action = event.shiftKey && !phone ? "move" : edge;
    if ((action === "n" && !y) || (action === "w" && !x)) return;
    save(adjustPanel(readBox(), action, x * 12, y * 12, bounds));
  }

  const reset = () => save(null);
  return (
    <section
      id={id}
      ref={panel}
      role="dialog"
      aria-label={label}
      className={`workspace-agent-panel ${className}`.trimEnd()}
      data-expanded={!compact && enabled ? "true" : undefined}
      data-capture={compact || undefined}
      data-adjusting={preview ? gesture.current?.edge : undefined}
      style={style}
      onPointerMove={move}
      onPointerUp={(event) => {
        if (event.pointerId === gesture.current?.id) finish(true);
      }}
      onPointerCancel={(event) => {
        if (event.pointerId === gesture.current?.id) finish(false);
      }}
      onLostPointerCapture={(event) => {
        if (event.pointerId === gesture.current?.id) finish(false);
      }}
    >
      <header
        className="workspace-agent-heading"
        onPointerDown={(event) => start(event, phone ? "n" : "move")}
        onDoubleClick={(event) => {
          if (enabled && !event.target.closest("button")) reset();
        }}
      >
        <div
          className="capture-identity"
          title={
            enabled
              ? phone
                ? "上下拖动调整高度"
                : "拖动标题栏移动窗口，双击恢复默认"
              : undefined
          }
        >
          {heading}
        </div>
        <div className="workspace-agent-actions">
          {actions}
          {saved && (
            <button
              type="button"
              className="agent-layout-reset"
              aria-label="恢复助手默认布局"
              title={phone ? "恢复默认高度" : "恢复默认大小和位置"}
              onClick={reset}
            >
              <RotateCcw size={15} />
            </button>
          )}
          <button
            type="button"
            aria-label="收起助手"
            title="收起助手 (Esc)"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
      </header>
      {children}
      {preview && gesture.current?.edge !== "move" && (
        <span className="agent-panel-measure" aria-hidden="true">
          {phone ? `高度 ${box.height} px` : `${box.width} × ${box.height}`}
        </span>
      )}
      {enabled &&
        (phone ? ["n"] : edges).map((edge) => {
          const keyboard = edge === "n" || edge === "w";
          const vertical = edge === "w";
          return (
            <span
              key={edge}
              className="agent-panel-edge"
              data-edge={edge}
              role={keyboard ? "separator" : undefined}
              tabIndex={keyboard ? 0 : undefined}
              aria-orientation={
                keyboard ? (vertical ? "vertical" : "horizontal") : undefined
              }
              aria-controls={keyboard ? id : undefined}
              aria-valuenow={
                keyboard ? (vertical ? size?.width : size?.height) : undefined
              }
              aria-valuemin={
                keyboard
                  ? vertical
                    ? bounds.minWidth
                    : bounds.minHeight
                  : undefined
              }
              aria-valuemax={
                keyboard
                  ? vertical
                    ? bounds.maxWidth
                    : bounds.maxHeight
                  : undefined
              }
              aria-description={
                keyboard
                  ? phone
                    ? "上下方向键调整高度"
                    : "方向键调整大小，按住 Shift 加方向键移动窗口"
                  : undefined
              }
              aria-label={
                keyboard
                  ? vertical
                    ? "调整助手宽度"
                    : "调整助手高度"
                  : undefined
              }
              title={phone ? "上下拖动调整高度" : "拖动调整大小，双击恢复默认"}
              onKeyDown={(event) => nudge(event, edge)}
              onPointerDown={(event) => start(event, edge)}
              onDoubleClick={reset}
            />
          );
        })}
    </section>
  );
}
