import { useEffect, useMemo, useRef, useState } from "react";
import { canNestTask } from "./task-tree.js";

const dwellMs = 480;
export const taskDragDistance = 5;

export default function useTaskDrag({
  root,
  tasks,
  disabled,
  orderDisabled,
  completionPanel,
  onComplete,
  onDrop,
}) {
  const gesture = useRef(null);
  const [dragging, setDragging] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const byId = useMemo(() => new Map(tasks?.map((t) => [t.key, t])), [tasks]);

  function showTarget(next) {
    setDropTarget((current) => {
      if (!current || !next) return next;
      // Pointer moves inside one drop zone shouldn't re-render its task list.
      if (
        current.key === next.key &&
        current.orderKey === next.orderKey &&
        current.placement === next.placement &&
        current.joinParent === next.joinParent &&
        current.canNest === next.canNest &&
        current.transfer === next.transfer
      )
        return current;
      return next;
    });
  }

  function finish() {
    const drag = gesture.current;
    if (!drag) return;
    gesture.current = null;
    clearTimeout(drag.timer);
    if (drag.element.hasPointerCapture?.(drag.pointerId))
      drag.element.releasePointerCapture(drag.pointerId);
    setDragging(null);
    setDropTarget(null);
  }

  useEffect(() => {
    const drag = gesture.current;
    if (!drag) return;
    const source = byId.get(drag.key);
    if (
      disabled ||
      (drag.reorder && orderDisabled) ||
      !source ||
      source.note.id !== drag.noteId ||
      source.block.done !== drag.done ||
      source.parentKey !== drag.parentKey ||
      source.locked ||
      !drag.element.isConnected ||
      (drag.hover && !canNestTask(byId, drag.key, drag.hover.key))
    )
      finish();
  }, [byId, disabled, orderDisabled]);

  useEffect(() => {
    const escape = (event) => {
      if (event.key === "Escape" && gesture.current) {
        event.preventDefault();
        finish();
      }
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", finish);
    return () => {
      clearTimeout(gesture.current?.timer);
      gesture.current = null;
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", finish);
    };
  }, []);

  function liftTarget(target, before) {
    let anchor = target;
    while (anchor.rowParent) anchor = byId.get(anchor.rowParent);
    return {
      key: target.key,
      orderKey: anchor.key,
      placement: before && anchor === target ? "lift-before" : "lift-after",
    };
  }

  function blankTarget(body, hit, y) {
    // The gap below the last task and the space beside an indented row
    // both produce an independent task, regardless of the drag direction.
    if (hit !== body && !hit.closest(".todo-empty-row")) return null;
    const rows = body.querySelectorAll(".todo-row-slot > .todo-row");
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i];
      const rect = row.getBoundingClientRect();
      if (rect.top > y && i > 0) continue;
      const target = byId.get(row.dataset.taskId);
      return target && row.dataset.reorderable === "true"
        ? liftTarget(target, y < rect.top + rect.height / 2)
        : null;
    }
    return null;
  }

  function targetAt(drag, x, y) {
    const hit = document.elementFromPoint(x, y);
    const body = drag.element.closest(".todo-panel-body");
    if (
      !body ||
      !root.current?.contains(body) ||
      !hit ||
      !drag.element.isConnected
    )
      return null;
    const source = byId.get(drag.key);
    if (
      !source ||
      source.locked ||
      source.note.id !== drag.noteId ||
      source.parentKey !== drag.parentKey ||
      source.block.done !== drag.done ||
      (drag.reorder && orderDisabled)
    )
      return null;
    // The whole completed panel is a single destination, including its empty
    // state and existing rows. Only the pending pane receives this ref.
    if (!drag.done && completionPanel?.current?.contains(hit))
      return { placement: "complete" };
    if (!drag.reorder || orderDisabled || !body.contains(hit)) return null;
    const row = hit.closest(".todo-row[data-task-id]");
    if (!row) {
      if (!source.parentKey) return null;
      if (drag.done)
        return hit === body ? { key: drag.key, placement: "detach" } : null;
      return blankTarget(body, hit, y);
    }
    if (!drag.done && row.dataset.reorderable !== "true") return null;
    const key = row.dataset.taskId;
    const target = byId.get(key);
    if (!target) return null;
    const rect = row.getBoundingClientRect();
    const offset = y - rect.top;
    const middle =
      rect.height > 0 &&
      offset >= rect.height * 0.25 &&
      offset <= rect.height * 0.75;
    const canNest = middle && canNestTask(byId, drag.key, key);
    const upper = offset < rect.height / 2;
    // A child already has a level. Moving it to a different parent doesn't
    // need the dwell used to create a new level during ordinary sorting.
    if (
      source.parentKey &&
      canNest &&
      (drag.done || !target.rowParent || target.childCount)
    )
      return { key, orderKey: key, placement: "inside", transfer: true };
    if (drag.done)
      return !middle ? { key: drag.key, placement: "detach" } : null;
    if (drag.key === key) return null;
    if (source.parentKey) {
      if (!target.rowParent) return liftTarget(target, upper);
      if (target.rowParent !== source.rowParent) {
        if (!canNestTask(byId, drag.key, target.rowParent)) return null;
        return {
          key,
          orderKey: key,
          placement: upper ? "before" : "after",
          joinParent: target.rowParent,
          canNest,
        };
      }
    }
    // A top-level task dragged over a child sorts after the whole branch.
    let sibling = target;
    while (sibling && sibling.rowParent !== source.rowParent)
      sibling = byId.get(sibling.rowParent);
    const orderKey = sibling?.key === source.key ? null : sibling?.key;
    if (!canNest && !orderKey) return null;
    const before = orderKey === key && upper;
    return {
      key,
      orderKey,
      placement: orderKey ? (before ? "before" : "after") : null,
      canNest,
    };
  }

  function start(event, task) {
    if (
      disabled ||
      (orderDisabled && !completionPanel?.current) ||
      event.button !== 0 ||
      event.pointerType === "touch" ||
      task.locked ||
      (task.block.done && !task.parentKey) ||
      gesture.current ||
      event.target.closest(
        "button,input,textarea,[contenteditable=true],a,.task-deadline-popover",
      )
    )
      return;
    event.preventDefault();
    // Keep clicks on the title targeted there, including the second click
    // of a double click. Pointer moves still bubble up to the task row.
    const element = event.target.closest(".todo-copy") || event.currentTarget;
    gesture.current = {
      key: task.key,
      noteId: task.note.id,
      parentKey: task.parentKey,
      done: task.block.done,
      reorder: !orderDisabled,
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
      element,
    };
    element.setPointerCapture?.(event.pointerId);
  }

  function move(event) {
    const drag = gesture.current;
    if (disabled || !drag || event.pointerId !== drag.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!drag.started && Math.hypot(x - drag.x, y - drag.y) < taskDragDistance)
      return;
    drag.started = true;
    event.preventDefault();
    setDragging(drag.key);
    const target = targetAt(drag, x, y);
    const hover = drag.hover;
    if (
      hover &&
      (!target?.canNest ||
        hover.key !== target.key ||
        (!hover.armed && Math.hypot(x - hover.x, y - hover.y) > 6))
    ) {
      clearTimeout(drag.timer);
      drag.hover = null;
    }
    if (target?.canNest && !drag.hover) {
      const candidate = { key: target.key, x, y, armed: false };
      drag.hover = candidate;
      drag.timer = setTimeout(() => {
        if (gesture.current !== drag || drag.hover !== candidate) return;
        const current = targetAt(drag, candidate.x, candidate.y);
        if (!current?.canNest || current.key !== candidate.key) {
          drag.hover = null;
          setDropTarget(null);
          return;
        }
        candidate.armed = true;
        showTarget({ key: current.key, placement: "inside" });
      }, dwellMs);
    }
    showTarget(
      drag.hover?.armed ? { key: target.key, placement: "inside" } : target,
    );
  }

  function release(event) {
    const drag = gesture.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const target = drag.started && targetAt(drag, event.clientX, event.clientY);
    const nested =
      target?.canNest && drag.hover?.armed && drag.hover.key === target.key;
    finish();
    if (disabled) return;
    if (target?.placement === "complete") {
      onComplete(byId.get(drag.key), drag.element.closest(".todo-row"));
      return;
    }
    if (nested || target?.placement)
      onDrop(
        drag.key,
        nested ? target.key : target.orderKey,
        nested ? "inside" : target.placement,
        nested ? undefined : target.joinParent,
      );
  }

  return { dragging, dropTarget, start, move, release, finish, dwellMs };
}
