import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useId,
  lazy,
  Suspense,
} from "react";
import OpeningPreparation from "../opening/OpeningPreparation.jsx";
import {
  Archive,
  Check,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Outdent,
  Frame,
  ImagePlus,
  LockKeyhole,
  Pencil,
  Plus,
  Undo2,
  Redo2,
  Trash2,
  CalendarDays,
  ListTodo,
  ArrowDownWideNarrow,
  BookmarkPlus,
} from "lucide-react";
import {
  blockText,
  collectObjects,
  createObject,
  id,
  makeBlock,
  objectLabel,
  taskBlockCopier,
  patchObjects,
} from "./model.js";
import { effectivelyLocked } from "./layout.js";
import { todoPages } from "./todoPages.js";
import {
  panePages,
  activatePane,
  choosePanePage,
  createChecklistPage,
  canDeleteChecklistPage,
  deleteChecklistPage,
  renameChecklistPage,
  appendPageObjects,
  addArrangedTodos,
  editPageBlock,
  discardEmptyPageBlock,
  insertPageBlocks,
  deletePageTasks,
  clearCompletedPageTasks,
  takeOutToPage,
  writablePage,
  setPageDeadline,
  setArrangedView,
  sortPendingPageTasks,
  movePendingPageTask,
  moveCompletedChild,
} from "./arranged-model.js";
import { deadlineInfo } from "../../shared/deadline.js";
import {
  TaskDeadlineButton,
  TaskDeadlinePopover,
  formatDeadlineRange,
  useDeadlineClock,
} from "./TaskDeadline.jsx";
import { HoverText } from "./ChecklistParts.jsx";
import ProjectTabs from "./ProjectTabs.jsx";
import ProjectIsland from "./ProjectIsland.jsx";
import { EditableBlock, RichText, ProseBody } from "./Note.jsx";
import { TodoActions, ChecklistMenu, useTodoTools } from "./TodoTools.jsx";
import { TaskAuthorAvatar } from "./TaskAuthors.jsx";
import {
  formatCreatedAt,
  formatTaskDate,
  formatTaskSchedule,
} from "./dateFormat.js";
import QuickTaskLibrary from "./QuickTaskLibrary.jsx";
import { useQuickTasks } from "./useQuickTasks.js";
import { Modal } from "./Panels.jsx";
import ImageContent from "./ImageContent.jsx";
import { parseClipboard } from "./paste.js";
import { prepareImageFile } from "./image-import.js";
import TaskCompletionMotion from "./TaskCompletionMotion.jsx";
import { captureCompletionSource } from "./taskCompletionMotion.js";
import { fadeSlide } from "../ui/fade-slide.js";
import useArrangedClipboard from "./useArrangedClipboard.jsx";
import useTaskDrag, { taskDragDistance } from "./useTaskDrag.js";
import { useAssessment } from "../assessment/useAssessment.js";
import {
  AssessmentBadge,
  AssessmentDialog,
  TaskReview,
} from "../assessment/AssessmentPanel.jsx";
import "./arranged.css";

const DeadlineCalendar = lazy(() => import("./DeadlineCalendar.jsx"));

function PendingTaskTime({ block, created, deadline, clock }) {
  const { createdAt, dueAt, dueStartAt } = block;
  const scheduled = deadline.status !== "none";
  const fullSchedule = scheduled
    ? `${dueStartAt ? "时间" : "截止"} ${formatDeadlineRange(dueAt, dueStartAt)}`
    : "";
  return (
    <>
      {created && (
        <time
          className="todo-creation-time"
          dateTime={createdAt}
          title={`创建于 ${created}`}
          aria-label={`创建于 ${created}`}
        >
          创建于 {formatTaskDate(createdAt, clock)}
        </time>
      )}
      {scheduled && (
        <span
          className="todo-schedule"
          title={`${fullSchedule} · ${deadline.relative}`}
        >
          <time
            className="todo-due-time"
            dateTime={dueAt}
            aria-label={fullSchedule}
          >
            <CalendarDays size={13} aria-hidden="true" />
            <span>{formatTaskSchedule(dueAt, dueStartAt, clock)}</span>
          </time>
          <span className="todo-deadline-status">{deadline.shortRelative}</span>
        </span>
      )}
    </>
  );
}

const sideLabel = (side) => (side === "left" ? "左侧" : "右侧");
const isEditor = (target) =>
  target.closest("input,textarea,[contenteditable=true]");

function DraftRow({ onCommit, onClose, apiRef, label, child, depth }) {
  const input = useRef(null),
    composing = useRef(false),
    saved = useRef(false);
  const [text, setText] = useState("");
  const save = () => {
    if (composing.current) return false;
    if (saved.current) return true;
    const value = input.current.value;
    if (value && !onCommit(value)) return false;
    saved.current = true;
    onClose();
    return true;
  };
  apiRef.current = { save };
  useEffect(() => {
    input.current.focus();
  }, []);
  useLayoutEffect(() => {
    input.current.style.height = "0px";
    input.current.style.height = `${Math.max(32, input.current.scrollHeight)}px`;
  }, [text]);
  useEffect(
    () => () => {
      apiRef.current = null;
    },
    [],
  );
  return (
    <div
      className="todo-draft"
      data-child={child || undefined}
      style={{ "--task-depth": depth }}
    >
      <span className="todo-circle" aria-hidden="true" />
      <textarea
        ref={input}
        value={text}
        aria-label={child ? "新子待办内容" : `${label}新待办内容`}
        placeholder={child ? "添加子待办…" : undefined}
        rows={1}
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
        }}
        onKeyDown={(e) => {
          if (
            composing.current ||
            e.nativeEvent.isComposing ||
            e.keyCode === 229
          )
            return;
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            saved.current = true;
            onClose();
          }
        }}
      />
    </div>
  );
}

function ChecklistPane({
  side,
  page,
  active,
  workspace,
  boardId,
  blocked,
  editing,
  onEdit,
  onExit,
  selected,
  onSelect,
  onCreate,
  onCollect,
  onClearCompleted,
  onPickImages,
  onReference,
  onReferencePicker,
  onImagePreview,
  onCollection,
  onActivate,
  assetUrls,
  objectMap,
  apiRef,
  onToast,
  clock,
  onDeadline,
  deadlineEditor,
  onDeadlineClose,
  onDeadlineSave,
  activeMotions,
  onCompletion,
  completedPanelRef,
  assessment,
  openAssessment,
}) {
  const { state, update } = workspace;
  const root = useRef(null),
    draftApi = useRef(null);
  const [draft, setDraft] = useState(null),
    [revision, setRevision] = useState(0),
    [located, setLocated] = useState(null),
    [collapsed, setCollapsed] = useState(() => new Set());
  const todoTools = useTodoTools();
  const deselect = useRef(null);
  const touchStartButton = useRef(null);
  const frozen =
    blocked ||
    !page ||
    (page.group && effectivelyLocked(state.objects, page.group.id));
  const pending = page?.tasks.filter((t) => !t.block.done) || [],
    completed = page?.tasks.filter((t) => t.block.done) || [];
  const attachments = page?.objects.filter((o) => o.type === "image") || [];
  const orderDisabled =
    frozen ||
    workspace.readOnly ||
    (side === "left" && pending.some((task) => task.locked));
  const hidden = new Set();
  if (collapsed.size) {
    for (const task of page?.tasks || []) {
      if (collapsed.has(task.rowParent) || hidden.has(task.rowParent))
        hidden.add(task.key);
    }
  }
  const toggleChildren = (key) => {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const changeOrder = (action, feedback) => {
    if (orderDisabled) return;
    onExit();
    try {
      const before = workspace.current.current;
      update(action);
      if (feedback && workspace.current.current !== before) onToast(feedback);
    } catch (error) {
      onToast(error.message);
    }
  };
  const toggleTask = (task, row) => {
    if (frozen || workspace.readOnly) return;
    onExit();
    const live = writablePage(
      workspace.current.current,
      boardId,
      page.id,
    )?.tasks.find((t) => t.key === task.key && t.note.id === task.note.id);
    // Another device may already have completed, moved or locked this item.
    // Releasing a drag must never toggle an already completed item back.
    if (!live || live.locked || live.block.done !== task.block.done) return;
    const source = captureCompletionSource(row);
    workspace.toggleBlock(live.note.id, live.key);
    assessment.completed(live);
    if (source)
      onCompletion({
        eventId: id("completion"),
        itemId: live.key,
        source,
        reverse: live.block.done,
        manual: true,
      });
  };
  const drag = useTaskDrag({
    root,
    tasks: page?.tasks,
    disabled: frozen || workspace.readOnly,
    orderDisabled,
    completionPanel: side === "left" ? completedPanelRef : null,
    onComplete: toggleTask,
    onDrop: (source, target, placement, joinParent) => {
      changeOrder((s) =>
        side === "right"
          ? moveCompletedChild(
              s,
              boardId,
              page.id,
              source,
              placement === "inside" ? target : null,
            )
          : movePendingPageTask(
              s,
              boardId,
              page.id,
              source,
              target,
              placement,
              joinParent,
            ),
      );
      if (placement === "inside" && collapsed.has(target))
        toggleChildren(target);
    },
  });
  const { dragging, dropTarget } = drag;
  const completing = dropTarget?.placement === "complete";
  useLayoutEffect(() => {
    if (!completing) return;
    const hint = completedPanelRef.current?.querySelector(".todo-complete-drop-hint");
    const motion = fadeSlide(hint, { offset: 4, duration: 0.15 });
    return () => motion?.stop();
  }, [completing, completedPanelRef]);
  const joinParent =
    dropTarget?.joinParent &&
    pending.find((t) => t.key === dropTarget.joinParent);
  const lifting =
    dropTarget?.placement === "lift-before" ||
    dropTarget?.placement === "lift-after";
  let markerKey = dropTarget?.orderKey || dropTarget?.key;
  if (
    dropTarget?.placement === "after" ||
    dropTarget?.placement === "lift-after"
  ) {
    const start = pending.findIndex((t) => t.key === markerKey);
    const depth = pending[start]?.depth || 0;
    for (
      let i = start + 1;
      i < pending.length && pending[i].depth > depth;
      i++
    ) {
      if (!hidden.has(pending[i].key)) markerKey = pending[i].key;
    }
  }
  const label = sideLabel(side);
  const addTodo = (text) => {
    if (workspace.readOnly || !page) return false;
    const content = text.replace(/\r\n?/g, "\n");
    if (!content.trim()) return true;
    if (
      !addArrangedTodos(workspace, boardId, page.id, [
        { title: content, parentTaskId: draft?.parentKey },
      ])
    ) {
      onToast("这块灵感板暂时无法编辑，输入内容仍保留在当前栏。");
      return false;
    }
    return true;
  };
  const edit = (task) => {
    if (frozen || task.locked) return;
    onSelect(side, [task.key]);
    onExit();
    onEdit(task.note.id, task.key);
  };
  const paneApi = {
    addNote: (parentKey) => {
      if (!frozen) {
        onExit();
        if (parentKey && collapsed.has(parentKey)) toggleChildren(parentKey);
        setDraft({ parentKey });
      } else if (!page) onCreate(side);
    },
    flushDraft: () => draftApi.current?.save() ?? true,
    editTask: edit,
    foldTasks: (keys, fold) =>
      setCollapsed((previous) => {
        const next = new Set(previous);
        for (const key of keys)
          if (fold) next.add(key);
          else next.delete(key);
        return next;
      }),
    editSelected: () => {
      const task = page?.tasks.find(
        (t) => selected.includes(t.key) && t.block.done === (side === "right"),
      );
      if (task) edit(task);
    },
    locate: (...objectIds) => {
      if (collapsed.size) {
        // The assistant may have inserted a child in this same render turn.
        const latest = panePages(workspace.current.current, boardId).pages.find(
          (p) => p.id === page.id,
        );
        const byId = new Map(latest?.tasks.map((t) => [t.key, t]));
        const next = new Set(collapsed);
        for (const task of byId.values()) {
          if (!objectIds.includes(task.note.id)) continue;
          for (
            let parent = byId.get(task.rowParent);
            parent;
            parent = byId.get(parent.rowParent)
          )
            next.delete(parent.key);
        }
        if (next.size !== collapsed.size) setCollapsed(next);
      }
      setLocated(objectIds);
    },
    element: root.current,
  };
  useLayoutEffect(() => {
    apiRef.current = paneApi;
    return () => {
      if (apiRef.current === paneApi) apiRef.current = null;
    };
  });
  useLayoutEffect(() => {
    if (!located?.length) return;
    const lastId = located.at(-1);
    const node = [
      ...(root.current?.querySelectorAll("[data-object-id]") || []),
    ].find((el) => el.dataset.objectId === lastId);
    node?.scrollIntoView?.({
      block: "nearest",
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches
        ? "auto"
        : "smooth",
    });
    const timer = setTimeout(() => setLocated(null), 2200);
    return () => clearTimeout(timer);
  }, [located]);
  const renderTask = (task) => {
    const previewLift =
      dropTarget?.key === task.key &&
      (lifting || dropTarget.placement === "detach");
    const ownDeadlineEditor =
      deadlineEditor?.pageId === page.id &&
      deadlineEditor.noteId === task.note.id &&
      deadlineEditor.blockId === task.key
        ? deadlineEditor
        : null;
    const text = task.article ? objectLabel(task.note) : blockText(task.block),
      deadline = deadlineInfo(task.block, clock),
      created = formatCreatedAt(task.block.createdAt),
      isEditing =
        editing?.noteId === task.note.id &&
        (task.article || editing.blockId === task.key);
    return (
      <div
        key={task.key}
        data-task-id={task.key}
        data-parent-task-id={task.parentKey}
        data-depth={task.depth || 0}
        data-lift-preview={previewLift || undefined}
        data-join-preview={
          (joinParent && dropTarget.key === task.key) || undefined
        }
        data-liftable={
          (!orderDisabled && !task.locked && !isEditing && !!task.parentKey) ||
          undefined
        }
        data-nest-wait={
          (dropTarget?.key === task.key && dropTarget.canNest) || undefined
        }
        style={{ "--nest-delay": drag.dwellMs + "ms" }}
        data-object-id={task.note.id}
        data-deadline={deadline.status}
        className={`todo-row ${task.article ? "is-article" : ""} ${task.block.done ? "is-done" : ""} ${selected.includes(task.key) ? "is-selected" : ""} ${located?.includes(task.note.id) ? "located" : ""} ${dragging === task.key ? "is-reordering" : ""} ${markerKey === task.key && dropTarget?.placement ? `drop-${dropTarget.placement}` : ""}`}
        data-reorderable={!orderDisabled && !task.block.done && !isEditing}
        onKeyDown={(event) => {
          if (
            !event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.isComposing ||
            orderDisabled ||
            task.block.done ||
            isEditing ||
            event.target.closest("input,textarea,[contenteditable=true]")
          )
            return;
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          const up = event.key === "ArrowUp";
          const siblings = pending.filter(
            (item) => item.rowParent === task.rowParent,
          );
          const index = siblings.findIndex((item) => item.key === task.key);
          const neighbor = siblings[index + (up ? -1 : 1)];
          if (neighbor)
            changeOrder(
              (s) =>
                movePendingPageTask(
                  s,
                  boardId,
                  page.id,
                  task.key,
                  neighbor.key,
                  up ? "before" : "after",
                ),
              up ? "待办已上移一位" : "待办已下移一位",
            );
        }}
        onDragStart={(e) => e.preventDefault()}
        onPointerDownCapture={(e) => {
          touchStartButton.current =
            e.pointerType === "touch"
              ? e.target.closest(".todo-row-tools button")
              : null;
        }}
        onClickCapture={(e) => {
          // Touch selection can reveal an action under the finger before
          // the browser synthesizes click. Only accept an original button hit.
          const action = e.target.closest(".todo-row-tools button");
          if (
            action &&
            e.nativeEvent.pointerType === "touch" &&
            action !== touchStartButton.current
          ) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onPointerDown={(e) => {
          deselect.current = null;
          if (
            !e.target.closest(
              "button,input,textarea,a,[contenteditable=true],.task-deadline-popover",
            )
          ) {
            if (e.button === 0 && !e.target.closest("a"))
              e.currentTarget
                .closest(".todo-panel-body")
                ?.focus({ preventScroll: true });
            if (e.button === 2) {
              if (!selected.includes(task.key)) onSelect(side, [task.key]);
              return;
            }
            // Wait for release before deselecting: a second press may start a drag.
            if (
              e.button === 0 &&
              !e.shiftKey &&
              selected.length === 1 &&
              selected[0] === task.key
            ) {
              deselect.current = {
                id: e.pointerId,
                key: task.key,
                x: e.clientX,
                y: e.clientY,
              };
            } else {
              onSelect(
                side,
                e.shiftKey
                  ? selected.includes(task.key)
                    ? selected.filter((k) => k !== task.key)
                    : [...selected, task.key]
                  : [task.key],
              );
            }
          }
          if (!isEditing) drag.start(e, task);
        }}
        onPointerMove={(e) => {
          const press = deselect.current;
          if (
            press &&
            Math.hypot(e.clientX - press.x, e.clientY - press.y) >=
              taskDragDistance
          )
            deselect.current = null;
          drag.move(e);
        }}
        onPointerUp={(e) => {
          const press = deselect.current;
          deselect.current = null;
          drag.release(e);
          if (
            press &&
            press.id === e.pointerId &&
            press.key === task.key &&
            Math.hypot(e.clientX - press.x, e.clientY - press.y) <
              taskDragDistance
          )
            onSelect(side, []);
        }}
        onPointerCancel={() => {
          deselect.current = null;
          drag.finish();
        }}
        onLostPointerCapture={() => {
          deselect.current = null;
          drag.finish();
        }}
      >
        {dropTarget?.key === task.key && dropTarget.placement === "inside" && (
          <span className="todo-nest-hint" role="status">
            <CornerDownRight size={14} />
            {dropTarget.transfer ? "松手移入此待办" : "松手设为子待办"}
          </span>
        )}
        {joinParent && dropTarget.key === task.key && (
          <span className="todo-join-hint" role="status">
            <CornerDownRight size={14} />
            松手移入「<span>{blockText(joinParent.block) || "空白待办"}</span>」
          </span>
        )}
        {previewLift && (
          <span className="todo-lift-hint" role="status">
            <Outdent size={14} />
            松手移为独立待办
          </span>
        )}
        <span className="todo-deadline-glow" aria-hidden="true" />
        <TaskAuthorAvatar block={task.block} />
        <button
          className="todo-circle"
          role="checkbox"
          aria-checked={task.block.done}
          aria-label={`${task.block.done ? "取消完成" : "完成"}：${text || "空白待办"}`}
          disabled={frozen || task.locked}
          onClick={(e) =>
            toggleTask(task, e.currentTarget.closest(".todo-row"))
          }
        >
          {task.block.done && <Check size={12} />}
        </button>
        <div className="todo-main">
          {task.parentTitle && (
            <span className="todo-parent-caption" title={task.parentTitle}>
              <CornerDownRight size={12} aria-hidden="true" />
              {task.parentTitle}
            </span>
          )}
          <div className="todo-copy" onDoubleClick={() => edit(task)}>
            {task.article &&
            isEditing &&
            !frozen &&
            !task.locked &&
            !workspace.readOnly ? (
              <ProseBody
                blocks={task.note.blocks}
                editing
                focusBlock={editing?.blockId}
                objects={objectMap}
                onEdit={() => edit(task)}
                onChange={(blocks) => {
                  if (frozen || workspace.readOnly) return;
                  update(
                    (s) => {
                      const live = writablePage(
                        s,
                        boardId,
                        page.id,
                      )?.objects.find((n) => n.id === task.note.id);
                      return live && !effectivelyLocked(s.objects, live.id)
                        ? patchObjects(s, { [live.id]: { blocks } })
                        : s;
                    },
                    { record: false, source: state },
                  );
                }}
                onExit={onExit}
                onReference={onReference}
                onReferencePicker={(key) =>
                  onReferencePicker(task.note.id, key)
                }
              />
            ) : !task.article && isEditing && !frozen && !task.locked ? (
              <EditableBlock
                key={`${task.key}:${revision}`}
                block={task.block}
                index={task.index}
                checklist
                singleTaskPaste
                objects={objectMap}
                onChange={(block) => {
                  if (!workspace.readOnly)
                    update((s) =>
                      editPageBlock(
                        s,
                        boardId,
                        page.id,
                        task.note.id,
                        task.key,
                        block.runs,
                      ),
                    );
                }}
                onNew={(block, rest, extra) => {
                  const added = extra || [
                    {
                      ...makeBlock(),
                      runs: rest?.length ? rest : [{ type: "text", text: "" }],
                    },
                  ];
                  if (workspace.readOnly) return;
                  try {
                    update((s) =>
                      insertPageBlocks(
                        s,
                        boardId,
                        page.id,
                        task.note.id,
                        task.key,
                        block,
                        added,
                      ),
                    );
                  } catch (error) {
                    setRevision((value) => value + 1);
                    onToast(error.message);
                    return;
                  }
                  setRevision((v) => v + 1);
                  onEdit(task.note.id, added.at(-1)?.id || task.key);
                }}
                onRemove={() =>
                  todoTools?.remove(task.note.id, task.key, frozen)
                }
                onEmpty={() => {
                  if (!workspace.readOnly)
                    update((s) =>
                      discardEmptyPageBlock(
                        s,
                        boardId,
                        page.id,
                        task.note.id,
                        task.key,
                      ),
                    );
                }}
                onExit={onExit}
                onReference={onReference}
                onReferencePicker={() =>
                  onReferencePicker(task.note.id, task.key)
                }
                autoFocus
              />
            ) : (
              <HoverText label={blockText(task.block) || "空白待办"}>
                <RichText
                  runs={task.block.runs}
                  objects={objectMap}
                  onReference={onReference}
                />
              </HoverText>
            )}
          </div>
          {(created || (!task.block.done && deadline.status !== "none")) && (
            <div className="todo-created-meta">
              {task.childCount > 0 &&
                (task.visibleChildren > 0 ? (
                  <button
                    type="button"
                    className="todo-children-toggle"
                    aria-label={
                      (collapsed.has(task.key)
                        ? "展开子待办："
                        : "收起子待办：") + text
                    }
                    aria-expanded={!collapsed.has(task.key)}
                    onClick={() => {
                      onSelect(side, []);
                      toggleChildren(task.key);
                    }}
                  >
                    {collapsed.has(task.key) ? (
                      <ChevronRight size={12} />
                    ) : (
                      <ChevronDown size={12} />
                    )}
                    子待办 {task.completedChildren}/{task.childCount}
                  </button>
                ) : (
                  <span className="todo-child-count">
                    子待办 {task.completedChildren}/{task.childCount}
                  </span>
                ))}
              {task.block.done ? (
                <>
                  <time dateTime={task.block.createdAt} title="待办创建时间">
                    {created}
                  </time>
                  {deadline.status !== "none" && (
                    <span className="todo-deadline-status">
                      {deadline.relative}
                    </span>
                  )}
                </>
              ) : (
                <PendingTaskTime
                  block={task.block}
                  created={created}
                  deadline={deadline}
                  clock={clock}
                />
              )}
              {!isEditing && (
                <AssessmentBadge
                  item={assessment.rows.get(task.key)}
                  onClick={() => openAssessment(task)}
                />
              )}
            </div>
          )}
        </div>
        <div className="todo-row-tools">
          {task.locked && <LockKeyhole size={12} aria-label="已锁定" />}
          <button
            aria-label={`编辑待办：${text || "空白待办"}`}
            title="编辑待办"
            disabled={frozen || task.locked}
            onClick={() => edit(task)}
          >
            <Pencil size={13} />
          </button>
          <TodoActions
            note={task.note}
            block={task.block}
            frozen={frozen}
            showMenu={false}
          />
          <button
            type="button"
            className="todo-delete-trigger"
            aria-label={`删除待办：${text || "空白待办"}`}
            title="删除此待办"
            disabled={frozen || task.locked || workspace.readOnly}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              todoTools?.remove(task.note.id, task.key, frozen);
            }}
          >
            <Trash2 size={13} />
          </button>
          <button
            aria-label={`收纳便签：${text || "空白待办"}`}
            title="收纳此便签的全部事项"
            disabled={frozen || task.locked}
            onClick={() => onCollect(page.id, [task.note.id])}
          >
            <Archive size={14} />
          </button>
        </div>
        <div className="todo-deadline-control" data-deadline-anchor>
          <TaskDeadlinePopover
            open={Boolean(ownDeadlineEditor)}
            onOpenChange={(open) =>
              open
                ? onDeadline(page.id, task)
                : onDeadlineClose(ownDeadlineEditor)
            }
            task={ownDeadlineEditor}
            disabled={frozen || task.locked || workspace.readOnly}
            onClose={() => onDeadlineClose(ownDeadlineEditor)}
            onSave={onDeadlineSave}
          >
            <TaskDeadlineButton
              info={deadline}
              dueAt={task.block.dueAt}
              dueStartAt={task.block.dueStartAt}
              text={text}
              disabled={frozen || task.locked || workspace.readOnly}
            />
          </TaskDeadlinePopover>
        </div>
      </div>
    );
  };
  const renderRows = (done) => {
    const rows = [];
    const draftRow = (depth) => (
      <DraftRow
        key="draft"
        apiRef={draftApi}
        label={label}
        child={!!draft.parentKey}
        depth={depth}
        onCommit={addTodo}
        onClose={() => setDraft(null)}
      />
    );
    let shownDraft = false;
    for (const task of page.tasks) {
      if (task.block.done !== done) {
        const motion = activeMotions.find(
          (m) => m.itemId === task.key && m.reverse === done,
        );
        if (motion)
          rows.push(
            <div
              key={task.key}
              className="completion-source-placeholder"
              data-completion-source={task.key}
              aria-hidden="true"
              style={{ height: motion.source.fromRect.height }}
            />,
          );
        continue;
      }
      if (hidden.has(task.key)) continue;
      // A marker moving up with a shared key would make React reinsert the
      // intervening rows, releasing pointer capture on the dragged row.
      const liftMarker = lifting && markerKey === task.key && (
        <div
          key={`lift-${task.key}-${dropTarget.placement}`}
          className="todo-lift-marker"
          aria-hidden="true"
        />
      );
      if (liftMarker && dropTarget.placement === "lift-before")
        rows.push(liftMarker);
      rows.push(
        <div
          className="todo-row-slot"
          key={task.key}
          data-child={!!task.rowParent || undefined}
          style={{ "--task-depth": task.depth || 0 }}
        >
          {renderTask(task)}
        </div>,
      );
      if (liftMarker && dropTarget.placement === "lift-after")
        rows.push(liftMarker);
      if (draft?.parentKey === task.key) {
        rows.push(draftRow((task.depth || 0) + 1));
        shownDraft = true;
      }
    }
    if (draft && !shownDraft) rows.push(draftRow(draft.parentKey ? 1 : 0));
    return rows;
  };
  return (
    <section
      className={`checklist-pane ${active ? "is-active" : ""}`}
      ref={root}
      data-pane={side}
      data-completion-hover={completing || undefined}
      aria-label={`${label}清单${page ? `：${page.title}` : ""}`}
      onPointerDownCapture={() => onActivate(side)}
      onFocusCapture={() => onActivate(side)}
    >
      {!page ? (
        <div className="checklist-empty">
          <Frame size={30} strokeWidth={1.25} />
          <h2>{side === "left" ? "开始一个新项目" : "已完成"}</h2>
          <button
            className="button"
            disabled={workspace.readOnly}
            onClick={() => onCreate(side)}
          >
            <Plus size={15} />
            新建灵感板
          </button>
        </div>
      ) : (
        <div className="checklist-list">
          {side === "left" ? (
            <section
              className="todo-panel pending-panel"
              aria-label={`${label}未完成事项`}
            >
              <header>
                <h1>
                  未完成 <small>{pending.length}</small>
                </h1>
                {page.group?.createdAt && (
                  <time
                    className="checklist-created-at"
                    dateTime={page.group.createdAt}
                    title={`灵感板创建于 ${formatCreatedAt(page.group.createdAt)}`}
                  >
                    创建于 {formatCreatedAt(page.group.createdAt)}
                  </time>
                )}
                <div className="checklist-panel-actions">
                  {page.group &&
                    effectivelyLocked(state.objects, page.group.id) && (
                      <LockKeyhole size={14} aria-label="灵感板已锁定" />
                    )}
                  <button
                    type="button"
                    className="checklist-sort-deadline"
                    aria-label="按截止时间排序"
                    title={
                      pending.some((task) => task.locked)
                        ? "解锁待办后可排序"
                        : "按截止时间从早到晚排列，未设置时间的放在最后；排序后仍可拖动"
                    }
                    disabled={orderDisabled || pending.length < 2}
                    onClick={() => {
                      changeOrder(
                        (s) => sortPendingPageTasks(s, boardId, page.id),
                        "已按截止时间排列",
                      );
                    }}
                  >
                    <ArrowDownWideNarrow size={14} aria-hidden="true" />
                  </button>
                  <button
                    className="todo-panel-action"
                    aria-label={`添加${label}图片`}
                    title="添加本页图片"
                    disabled={frozen}
                    onClick={() => onPickImages(page.id)}
                  >
                    <ImagePlus size={16} />
                  </button>
                  <ChecklistMenu
                    notes={page.objects.filter(
                      (o) => o.type === "note" && o.noteKind === "checklist",
                    )}
                    frozen={frozen}
                  />
                </div>
              </header>
              <div
                className="todo-panel-body"
                tabIndex={0}
                aria-label={`${label}未完成清单`}
              >
                {renderRows(false)}
                {activeMotions
                  .filter((m) => m.reverse)
                  .map((m) => (
                    <div
                      key={m.eventId}
                      className="completion-target-buffer"
                      data-completion-buffer={m.eventId}
                      aria-hidden="true"
                    />
                  ))}
                {!draft && (
                  <button
                    className="todo-empty-row"
                    aria-label={`${label}添加待办`}
                    disabled={frozen}
                    onClick={() => {
                      onExit();
                      setDraft({});
                    }}
                  >
                    <Plus size={18} />
                    <span>添加待办</span>
                  </button>
                )}
                {attachments.length > 0 && (
                  <details className="todo-attachments" open>
                    <summary>本页资料 · {attachments.length}</summary>
                    <div>
                      {attachments.map((o) => (
                        <article
                          key={o.id}
                          data-object-id={o.id}
                          draggable={
                            !frozen && !effectivelyLocked(state.objects, o.id)
                          }
                          onDragStart={(e) => {
                            e.dataTransfer.setData(
                              "application/x-qingdan-object",
                              JSON.stringify({ id: o.id }),
                            );
                            e.dataTransfer.effectAllowed = "move";
                          }}
                        >
                          <button
                            className="todo-image"
                            aria-label={`预览图片：${o.alt}`}
                            onClick={() =>
                              onImagePreview({
                                object: o,
                                url: assetUrls.get(o.assetId),
                              })
                            }
                          >
                            <ImageContent
                              object={o}
                              url={assetUrls.get(o.assetId)}
                            />
                          </button>
                          <div>
                            <span>{o.alt}</span>
                            <button
                              aria-label={`收纳图片：${o.alt}`}
                              disabled={
                                frozen || effectivelyLocked(state.objects, o.id)
                              }
                              onClick={() => onCollect(page.id, [o.id])}
                            >
                              <Archive size={14} />
                            </button>
                          </div>
                        </article>
                      ))}
                    </div>
                  </details>
                )}
                {page.objects.some((o) => o.type === "collection") && (
                  <div className="todo-boxes">
                    {page.objects
                      .filter((o) => o.type === "collection")
                      .map((o) => (
                        <div key={o.id} data-object-id={o.id}>
                          <button onClick={() => onCollection(o.id)}>
                            <Archive size={18} />
                            {o.title || "收纳框"}
                          </button>
                          <button
                            aria-label={`收纳箱子：${o.title}`}
                            disabled={
                              frozen || effectivelyLocked(state.objects, o.id)
                            }
                            onClick={() => onCollect(page.id, [o.id])}
                          >
                            <Archive size={14} />
                          </button>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </section>
          ) : (
            <section
              ref={completedPanelRef}
              className="todo-panel done-panel"
              aria-label={`${label}已完成事项`}
            >
              <header>
                <h1>
                  已完成 <small>{completed.length}</small>
                </h1>
                <span className="todo-complete-drop-hint" role="status">
                  <Check size={14} aria-hidden="true" />
                  松手标记完成
                </span>
                {page.group?.createdAt && (
                  <time
                    className="checklist-created-at"
                    dateTime={page.group.createdAt}
                    title={`灵感板创建于 ${formatCreatedAt(page.group.createdAt)}`}
                  >
                    创建于 {formatCreatedAt(page.group.createdAt)}
                  </time>
                )}
                <button
                  type="button"
                  className="checklist-clear-completed"
                  aria-label="清空已完成待办"
                  title="清空当前项目的已完成事项，可撤销；锁定事项会保留"
                  disabled={
                    frozen ||
                    workspace.readOnly ||
                    !completed.some((task) => !task.locked)
                  }
                  onClick={() => onClearCompleted(page.id)}
                >
                  <Trash2 size={14} aria-hidden="true" />
                  清空已完成
                </button>
              </header>
              <div
                className="arranged-progress"
                role="progressbar"
                aria-label="项目完成进度"
                aria-valuemin={0}
                aria-valuemax={page.tasks.length || 1}
                aria-valuenow={completed.length}
                aria-valuetext={`${completed.length} / ${page.tasks.length} 项已完成`}
              >
                <span
                  style={{
                    width: `${(completed.length / Math.max(page.tasks.length, 1)) * 100}%`,
                  }}
                />
              </div>
              <div
                className="todo-panel-body"
                tabIndex={0}
                aria-label={`${label}已完成清单`}
              >
                {assessment.offer && !blocked && (
                  <TaskReview
                    compact
                    key={
                      assessment.offer.subject.completedAt +
                      assessment.offer.subject.id
                    }
                    item={assessment.rows.get(assessment.offer.subject.id)}
                    estimate={assessment.offer.estimate}
                    assessment={assessment}
                    onClose={assessment.dismiss}
                  />
                )}
                {renderRows(true)}
                {!completed.length &&
                  !activeMotions.some((motion) => motion.reverse) && (
                    <p className="checklist-empty-done">完成的事项会留在这里</p>
                  )}
                {activeMotions
                  .filter((m) => !m.reverse)
                  .map((m) => (
                    <div
                      key={m.eventId}
                      className="completion-target-buffer"
                      data-completion-buffer={m.eventId}
                      aria-hidden="true"
                    />
                  ))}
              </div>
            </section>
          )}
        </div>
      )}
    </section>
  );
}

export default function ArrangedWorkspace({
  workspace,
  onHistory,
  boardId,
  editing,
  onEdit,
  onExit,
  onCollection,
  collectionAnchorRef,
  onReference,
  onReferencePicker,
  onImagePreview,
  onToast,
  apiRef,
  blocked,
  clipboardBlocked = blocked,
  dockedCollectionId,
  hideCollection = false,
  libraryKey,
  onAskAssistant,
}) {
  const { state, update } = workspace;
  const clock = useDeadlineClock(state.objects);
  const resolved = useMemo(() => panePages(state, boardId), [state, boardId]);
  const panelId = useId();
  const [motions, setMotions] = useState([]);
  const activeMotions = motions.filter(
    (motion) =>
      motion.pageId === resolved.page?.id &&
      resolved.page.tasks.some((task) => task.key === motion.itemId),
  );
  useEffect(() => {
    setMotions((list) =>
      list.filter(
        (motion) =>
          motion.pageId === resolved.page?.id &&
          resolved.page.tasks.some((task) => task.key === motion.itemId),
      ),
    );
  }, [resolved.page?.id, state.objects]);
  const panes = useRef({ left: { current: null }, right: { current: null } });
  const completedPanelRef = useRef(null);
  const main = useRef(null),
    composing = useRef(false),
    pendingNavigation = useRef(null),
    importToken = useRef(0),
    input = useRef(null),
    imagePage = useRef(null),
    pendingLocate = useRef(null),
    pendingAdd = useRef(false);
  const [selected, setSelected] = useState({ side: "left", keys: [] });
  const [foldedPage, setFoldedPage] = useState(null);
  const folded =
    resolved.view === "list" &&
    !!resolved.page &&
    foldedPage === resolved.page.id;
  const surface = JSON.stringify([resolved.page?.id, folded ? "folded" : resolved.view]);
  const previousSurface = useRef(surface);
  useLayoutEffect(() => {
    if (previousSurface.current === surface) return;
    previousSurface.current = surface;
    const panel = main.current?.querySelector('[role="tabpanel"]:not([hidden])');
    const motion = fadeSlide(panel, {
      offset: folded ? 5 : 0,
      duration: 0.16,
      startOpacity: 0.55,
    });
    return () => motion?.stop();
  }, [surface, folded]);
  const [projectMenu, setProjectMenu] = useState(null);
  const [dialog, setDialog] = useState(null),
    [title, setTitle] = useState(""),
    [importing, setImporting] = useState(0);
  const dialogPage = dialog?.pageId
    ? writablePage(state, boardId, dialog.pageId)
    : null;
  const dialogEditable =
    !blocked &&
    !workspace.readOnly &&
    (dialog?.type === "create" ||
      !!dialogPage?.group ||
      !!dialogPage?.objects.length);
  const canDeletePage =
    dialogEditable &&
    !!dialogPage &&
    canDeleteChecklistPage(state, boardId, dialogPage.id);
  const canRenamePage =
    dialogEditable && (!!dialogPage?.group || canDeletePage);
  const pageTitle = resolved.page?.title ?? "未分组";
  const looseDialog = dialog?.pageId === "ungrouped";
  const [quickTaskLibraryOpen, setQuickTaskLibraryOpen] = useState(false);
  const quickTaskLibrary = useQuickTasks(libraryKey, quickTaskLibraryOpen);
  const modalDialog = dialog && dialog.type !== "deadline";
  const assessment = useAssessment({
    account: libraryKey,
    room: boardId,
    page: resolved.page,
    workspace,
    blocked: !!(
      blocked ||
      dialog ||
      quickTaskLibraryOpen ||
      folded ||
      resolved.view !== "list"
    ),
    moving: activeMotions.length > 0,
    onToast,
  });
  const openAssessment = (task, review = false) => {
    const trigger = document.activeElement?.closest?.(".qd-task-assessment");
    navigate(() =>
      setDialog({
        type: "assessment",
        taskId: task.key,
        pageId: resolved.page?.id,
        review,
        trigger,
      }),
    );
  };
  useEffect(() => {
    if (
      dialog?.type === "assessment" &&
      (dialog.pageId !== resolved.page?.id ||
        !assessment.rows.has(dialog.taskId) ||
        blocked)
    )
      setDialog(null);
  }, [dialog, resolved.page?.id, assessment.rows, blocked]);
  const objectMap = useMemo(
    () => new Map(state.objects.map((o) => [o.id, o])),
    [state.objects],
  );
  const assetUrls = useMemo(
    () =>
      new Map(
        [...workspace.assets].map(([key, blob]) => [
          key,
          URL.createObjectURL(blob),
        ]),
      ),
    [workspace.assets, workspace.assetVersion],
  );
  useEffect(
    () => () => {
      assetUrls.forEach((url) => URL.revokeObjectURL(url));
    },
    [assetUrls],
  );
  useEffect(
    () => () => {
      importToken.current++;
    },
    [],
  );
  const activate = (side) =>
    update((s) => activatePane(s, boardId, side), {
      record: false,
      navigation: true,
    });
  const navigate = (action) => {
    if (composing.current) {
      pendingNavigation.current = action;
      return;
    }
    if (
      !["left", "right"].every(
        (side) => panes.current[side].current?.flushDraft() ?? true,
      )
    )
      return;
    document.activeElement?.blur();
    onExit();
    setProjectMenu(null);
    clipboard.close();
    action();
  };
  const toggleProject = () =>
    navigate(() => {
      setDialog(null);
      setMotions([]);
      setSelected({ side: "left", keys: [] });
      setFoldedPage(folded ? null : resolved.page?.id);
    });
  const choose = (side, pageId) =>
    navigate(() => {
      setFoldedPage(null);
      update((s) => choosePanePage(s, boardId, side, pageId), {
        record: false,
        navigation: true,
      });
      setSelected({ side, keys: [] });
      setDialog(null);
    });
  const changeView = (view) =>
    navigate(() => {
      setFoldedPage(null);
      setDialog(null);
      setSelected({ side: "left", keys: [] });
      update((s) => setArrangedView(s, boardId, view), {
        record: false,
        navigation: true,
      });
    });
  const openDeadline = (pageId, task) =>
    dialog?.type === "deadline" &&
    dialog.pageId === pageId &&
    dialog.noteId === task.note.id &&
    dialog.blockId === task.key
      ? setDialog(null)
      : navigate(() =>
          setDialog({
            type: "deadline",
            pageId,
            noteId: task.note.id,
            blockId: task.key,
            dueAt: task.block.dueAt ?? null,
            dueStartAt: task.block.dueStartAt ?? null,
            title: blockText(task.block),
          }),
        );
  const closeDeadline = (editor) =>
    setDialog((current) =>
      current?.type === "deadline" && current === editor ? null : current,
    );
  const saveDeadline = (dueAt, dueStartAt = null) => {
    if (dialog?.type !== "deadline") return "截止时间选择已关闭。";
    if (blocked || workspace.readOnly) return "这条待办当前无法编辑。";
    update((s) =>
      setPageDeadline(
        s,
        boardId,
        dialog.pageId,
        dialog.noteId,
        dialog.blockId,
        dueAt,
        dialog.dueAt,
        { dueStartAt, expectedDueStartAt: dialog.dueStartAt },
      ),
    );
    const latest = writablePage(
      workspace.current.current,
      boardId,
      dialog.pageId,
    )?.tasks.find(
      (task) =>
        task.note.id === dialog.noteId &&
        task.key === dialog.blockId &&
        !task.locked,
    );
    if (!latest) return "这条待办已被锁定、收纳或删除，请关闭后重试。";
    if (
      (latest.block.dueAt ?? null) !== dueAt ||
      (latest.block.dueStartAt ?? null) !== dueStartAt
    )
      return "截止时间已被协作者修改，请关闭后重新设置。";
    setDialog(null);
    return "";
  };
  const create = (side) =>
    navigate(() => {
      setTitle("");
      setDialog({ side, type: "create" });
    });
  const rename = (side, page) =>
    navigate(() => {
      setTitle(page.group?.title ?? "");
      setDialog({ side, type: "rename", pageId: page.id });
    });
  const removePage = () => {
    if (!canDeletePage) return;
    onExit();
    update((s) => deleteChecklistPage(s, boardId, dialog.pageId));
    setSelected({ side: "left", keys: [] });
    setDialog(null);
  };
  const currentPage = () => {
    const live = panePages(workspace.current.current, boardId);
    return live[live.active];
  };
  const useQuickTask = (item) => {
    const page = currentPage();
    if (blocked || workspace.readOnly || !page) return;
    navigate(() => {
      const blocks = parseClipboard(item.text);
      if (!blocks.length) return;
      const note = {
        ...createObject(boardId, "note"),
        noteKind: "checklist",
        blocks,
      };
      update((s) => appendPageObjects(s, boardId, page.id, [note]));
      setQuickTaskLibraryOpen(false);
      if (
        workspace.current.current.objects.some(
          (object) => object.id === note.id,
        )
      ) {
        apiRef.current?.scrollTo(note.id);
        onToast(`已添加常用待办：${item.text}`);
      } else onToast("当前清单暂时无法添加常用待办。");
    });
  };
  const collect = (pageId, ids) => {
    if (blocked || workspace.readOnly) return;
    navigate(() => {
      const before = workspace.current.current;
      update((s) => {
        const page = writablePage(s, boardId, pageId);
        if (!page) return s;
        const allowed = ids.filter(
          (key) =>
            key === page.group?.id || page.objects.some((o) => o.id === key),
        );
        return collectObjects(s, allowed, dockedCollectionId);
      });
      if (workspace.current.current !== before) {
        setSelected({ side: resolved.active, keys: [] });
        onToast("已收纳，可在收纳框中取出。", {
          label: "撤销",
          run: () => {
            onExit();
            if (!workspace.undoIfLast(before))
              onToast("已有后续修改，请从收纳框中取出。 ");
          },
        });
      }
    });
  };
  const clearCompleted = (pageId) => {
    if (blocked || dialog || workspace.readOnly) return;
    const page = writablePage(workspace.current.current, boardId, pageId);
    const count =
      page?.tasks.filter((task) => task.block.done && !task.locked).length || 0;
    if (!count) return;
    if (
      typeof window.confirm === "function" &&
      !window.confirm(`确定清空当前项目的 ${count} 条已完成待办吗？`)
    )
      return;
    navigate(() => {
      const before = workspace.current.current;
      update((s) => clearCompletedPageTasks(s, boardId, pageId));
      const removed =
        workspace.current.current.trash.length - before.trash.length;
      if (!removed) return;
      setSelected({ side: "right", keys: [] });
      onToast(`已清空 ${removed} 条已完成事项。`, {
        label: "撤销",
        run: () => {
          onExit();
          if (!workspace.undoIfLast(before))
            onToast("已有后续修改，请使用工具栏撤销或从回收站恢复。");
        },
      });
    });
  };
  const pasteText = (text, html = "", pageId = currentPage()?.id) => {
    if (blocked || dialog || workspace.readOnly || !pageId) return;
    const content = text.replace(/\r\n?/g, "\n");
    if (!content.trim()) return;
    const blocks = [makeBlock(content)];
    const note = {
      ...createObject(boardId, "note"),
      noteKind: "checklist",
      blocks,
    };
    update((s) => appendPageObjects(s, boardId, pageId, [note]));
    if (workspace.current.current.objects.some((o) => o.id === note.id))
      onToast(`已粘贴 ${blocks.length} 条内容`);
  };
  const selectedHandoff = () =>
    selected.keys.length > 1 && resolved.page
      ? {
          pageId: resolved.page.id,
          ids: [...new Set(selected.keys)],
          done: selected.side === "right",
        }
      : null;
  const clipboard = useArrangedClipboard({
    workspace,
    boardId,
    libraryKey,
    selected,
    blocked: !!(clipboardBlocked || folded || dialog || projectMenu),
    beforeAction: navigate,
    onAssess: libraryKey ? openAssessment : undefined,
    allowReview: assessment.enabled,
    onAskAssistant: onAskAssistant
      ? (task, follow = false) => {
          const side = task.block.done ? "right" : "left";
          const group = !follow && selected.side === side && selectedHandoff();
          if (group && group.ids.includes(task.key)) {
            onAskAssistant(group);
            return;
          }
          setSelected({ side, keys: [task.key] });
          onAskAssistant({ pageId: resolved.page.id, id: task.key, follow });
        }
      : undefined,
    onAddChild: (task) =>
      panes.current[task.block.done ? "right" : "left"].current?.addNote(
        task.key,
      ),
    onToast,
    pasteText,
  });
  const addImages = async (files, pageId = currentPage()?.id) => {
    if (!files.length) return;
    if (
      workspace.readOnly ||
      !pageId ||
      !writablePage(workspace.current.current, boardId, pageId)
    )
      return;
    const accepted = [...files].filter(
      (file) =>
        /^image\/(png|jpeg|webp|gif)$/.test(file.type) &&
        file.size <= 10 * 1024 * 1024,
    );
    if (!accepted.length)
      return onToast("请选择 10 MB 以内的 PNG、JPG、WebP 或 GIF 图片。");
    if (accepted.length !== files.length)
      onToast("已跳过格式不支持或超过 10 MB 的图片。");
    const token = importToken.current;
    setImporting((n) => n + 1);
    try {
      const decoded = await Promise.all(
        accepted.map(async (original) => {
          const file = await prepareImageFile(original);
          const url = URL.createObjectURL(file);
          let size;
          try {
            size = await new Promise((resolve, reject) => {
              const image = new Image();
              image.onload = () =>
                resolve({
                  width: image.naturalWidth,
                  height: image.naturalHeight,
                });
              image.onerror = () =>
                reject(new Error(`无法读取图片：${file.name}`));
              image.src = url;
            });
          } finally {
            URL.revokeObjectURL(url);
          }
          const key = id("asset"),
            scale = Math.min(1, 460 / size.width, 380 / size.height);
          return {
            key,
            file,
            meta: {
              id: key,
              name: file.name || "粘贴图片",
              mime: file.type,
              byteLength: file.size,
            },
            object: {
              ...createObject(boardId, "image"),
              assetId: key,
              alt: file.name || "粘贴图片",
              naturalWidth: size.width,
              naturalHeight: size.height,
              width: Math.max(1, size.width * scale),
              height: Math.max(1, size.height * scale),
            },
          };
        }),
      );
      if (token !== importToken.current || workspace.readOnly) return;
      if (!writablePage(workspace.current.current, boardId, pageId))
        return onToast("原灵感板已被收纳、删除或锁定，请重新选择图片。");
      await workspace.addAssets(decoded.map((d) => [d.key, d.file]));
      if (token !== importToken.current) return;
      update((s) => {
        const next = appendPageObjects(
          s,
          boardId,
          pageId,
          decoded.map((d) => d.object),
        );
        return next === s
          ? s
          : {
              ...next,
              assets: {
                ...s.assets,
                ...Object.fromEntries(decoded.map((d) => [d.key, d.meta])),
              },
            };
      });
      if (
        decoded.every((d) =>
          workspace.current.current.objects.some((o) => o.id === d.object.id),
        )
      )
        onToast(`已添加 ${decoded.length} 张图片`);
      else onToast("原灵感板暂时无法接收图片，请重试。");
    } catch (error) {
      if (token === importToken.current) onToast(error.message);
    } finally {
      if (token === importToken.current) setImporting((n) => n - 1);
    }
  };
  const takeOut = (objectId, pageId = currentPage()?.id) => {
    if (workspace.readOnly || !pageId) return;
    onExit();
    update((s) => takeOutToPage(s, boardId, pageId, objectId));
    const page = todoPages(workspace.current.current, boardId).find(
      (p) => p.id === objectId || p.objects.some((o) => o.id === objectId),
    );
    if (page) {
      changeView("list");
      const tasks = page.tasks.filter((task) => task.note.id === objectId);
      const side =
        tasks.length && tasks.every((task) => task.block.done)
          ? "right"
          : "left";
      choose(side, page.id);
      pendingLocate.current = { side, objectId };
    }
  };
  useLayoutEffect(() => {
    if (pendingAdd.current && resolved.view === "list") {
      pendingAdd.current = false;
      panes.current.left.current?.addNote();
    }
    if (!pendingLocate.current || resolved.view !== "list") return;
    const { side, objectId } = pendingLocate.current;
    panes.current[side].current?.locate(objectId);
    pendingLocate.current = null;
  });
  apiRef.current = {
    isBlocked: () => !!dialog || !!projectMenu || clipboard.isOpen || blocked,
    selectedTasks: () => selected.keys,
    selectedHandoff,
    showList: () => {
      if (folded || resolved.view !== "list") changeView("list");
    },
    switchProject: (id) => choose("left", id),
    sessionAssessment: (pageId, taskId) => {
      if (assessment.enabled || resolved.page?.id !== pageId) return null;
      const item = assessment.rows.get(taskId);
      return item?.estimate.confirmed ? item : null;
    },
    revealChanges: (pageId, effects) => {
      if (folded || resolved.view !== "list" || pageId !== resolved.page?.id)
        return;
      const current = currentPage();
      // Match the manual transition for individual checks without animating
      // hundreds of rows or opening the user's private review prompt.
      if (effects.length === 1) {
        const key = effects[0].id;
        const before = resolved.page.tasks.find((t) => t.key === key);
        const after = current?.tasks.find((t) => t.key === key);
        if (before && after && before.block.done !== after.block.done) {
          const node = [
            ...(main.current?.querySelectorAll("[data-task-id]") || []),
          ].find((n) => n.dataset.taskId === key);
          const source = captureCompletionSource(node);
          if (source)
            setMotions((list) => [
              ...list,
              {
                pageId,
                eventId: id("completion"),
                itemId: key,
                reverse: before.block.done,
                source,
                manual: false,
              },
            ]);
        }
      }
      for (const side of ["left", "right"]) {
        const ids = effects
          .filter((effect) =>
            current?.tasks.some(
              (t) => t.key === effect.id && t.block.done === (side === "right"),
            ),
          )
          .map((effect) => effect.noteId);
        if (ids.length) panes.current[side].current?.locate(...ids);
      }
    },
    canApplyAssistant: () =>
      !blocked && !dialog && !editing && !projectMenu && !quickTaskLibraryOpen,
    runTaskUI: ({ op, items, value }, pageId) => {
      if (folded) setFoldedPage(null);
      if (
        blocked ||
        dialog ||
        editing ||
        quickTaskLibraryOpen ||
        resolved.page?.id !== pageId
      )
        throw Error("请回到原项目并结束正在进行的编辑。");
      const task = items[0];
      const side = task?.block.done ? "right" : "left";
      const pane = panes.current[side].current;
      if (op === "calendar" || op === "list") {
        changeView(op);
        return;
      }
      if (op === "quick") {
        setQuickTaskLibraryOpen(true);
        return;
      }
      if (op === "attach") {
        imagePage.current = pageId;
        input.current.click();
        return;
      }
      if (op === "paste") {
        pasteText(value, "", pageId);
        return;
      }
      if (op === "useQuick") {
        useQuickTask({ text: value });
        return;
      }
      if (op === "assessment" || op === "review") {
        if (op === "review" && (!assessment.enabled || !task.block.done))
          throw Error("请先开启本机经验库，再为已完成待办复盘。");
        openAssessment(task, op === "review");
        return;
      }
      if (!pane || resolved.view !== "list")
        throw Error("请切回排列的清单视图后重试。");
      if (op === "deselect") {
        setSelected({ side, keys: [] });
        return;
      }
      if (op === "select") {
        if (items.some((t) => t.block.done !== task.block.done))
          throw Error("请在同一栏选择待办。");
        activate(side);
        setSelected({ side, keys: items.map((t) => t.key) });
        pane.locate(...items.map((t) => t.note.id));
        return;
      }
      if (op === "expand" || op === "collapse") {
        if (!items.some((t) => t.visibleChildren))
          throw Error("指定待办没有可折叠的同栏子项。");
        for (const name of ["left", "right"]) {
          panes.current[name].current?.foldTasks(
            items
              .filter((t) => t.block.done === (name === "right"))
              .map((t) => t.key),
            op === "collapse",
          );
        }
        return;
      }
      if (op === "edit" || op === "editTime") {
        if (task.locked) throw Error("待办已锁定。");
        pane.locate(task.note.id);
        if (op === "edit") pane.editTask(task);
        else openDeadline(pageId, task);
        return;
      }
      throw Error("当前界面不支持此操作。");
    },
    beforeNavigate: navigate,
    revealAddedTodos: (pageId, noteIds) => {
      if (
        folded ||
        resolved.view !== "list" ||
        resolved.page?.id !== pageId ||
        blocked ||
        dialog ||
        editing
      )
        return;
      panes.current.left.current?.locate(...noteIds);
    },
    addNote: () => {
      if (folded || resolved.view === "calendar") {
        pendingAdd.current = true;
        changeView("list");
        return;
      }
      activate("left");
      panes.current.left.current?.addNote();
    },
    addImages,
    pasteText,
    takeOutArranged: takeOut,
    cancelImports: () => {
      importToken.current++;
    },
    editSelected: () => {
      if (resolved.view === "list")
        panes.current[resolved.active].current?.editSelected();
    },
    removeSelected: () => {
      const page = currentPage();
      if (
        resolved.view === "calendar" ||
        blocked ||
        dialog ||
        !page ||
        selected.side !== resolved.active
      )
        return;
      onExit();
      const keys = page.tasks
        .filter(
          (task) =>
            selected.keys.includes(task.key) &&
            task.block.done === (resolved.active === "right"),
        )
        .map((task) => task.key);
      update((s) => deletePageTasks(s, boardId, page.id, keys));
      setSelected({ side: resolved.active, keys: [] });
    },
    duplicateSelected: () => {
      const page = currentPage();
      if (
        resolved.view === "calendar" ||
        blocked ||
        dialog ||
        !page ||
        selected.side !== resolved.active
      )
        return;
      const tasks = page.tasks.filter(
        (t) =>
          selected.keys.includes(t.key) &&
          t.block.done === (resolved.active === "right"),
      );
      const copyBlock = taskBlockCopier(
        tasks.flatMap((task) =>
          task.article ? task.note.blocks : [task.block],
        ),
      );
      const articles = tasks
        .filter((t) => t.article)
        .map((t) => ({
          ...createObject(boardId, "note"),
          noteKind: "text",
          color: t.note.color,
          blocks: t.note.blocks.map(copyBlock),
        }));
      const blocks = tasks
        .filter((t) => !t.article)
        .map((t) => copyBlock(t.block));
      const entries = [
        ...articles,
        ...(blocks.length
          ? [
              {
                ...createObject(boardId, "note"),
                noteKind: "checklist",
                blocks,
              },
            ]
          : []),
      ];
      if (entries.length)
        update((s) => appendPageObjects(s, boardId, page.id, entries));
    },
    clearSelection: () => setSelected({ side: resolved.active, keys: [] }),
    selectAll: () => {
      if (folded || resolved.view === "calendar") return;
      const page = currentPage();
      if (page)
        setSelected({
          side: resolved.active,
          keys: page.tasks
            .filter((t) => t.block.done === (resolved.active === "right"))
            .map((t) => t.key),
        });
    },
    getPoint: () => {
      const page = currentPage();
      return { x: (page?.group?.x || 0) + 24, y: (page?.group?.y || 0) + 48 };
    },
    scrollTo: (objectId) => {
      const live = panePages(workspace.current.current, boardId),
        page = live.pages.find(
          (p) => p.id === objectId || p.objects.some((o) => o.id === objectId),
        );
      if (!page) return;
      changeView("list");
      const tasks = page.tasks.filter((task) => task.note.id === objectId);
      const side =
        tasks.length && tasks.every((task) => task.block.done)
          ? "right"
          : "left";
      choose(side, page.id);
      pendingLocate.current = { side, objectId };
    },
  };
  return (
    <main
      className="todo-document arranged-workspace"
      ref={main}
      aria-label="排列视图"
      tabIndex={-1}
      onContextMenu={clipboard.onContextMenu}
      onCopy={clipboard.onCopy}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        queueMicrotask(() => {
          const action = pendingNavigation.current;
          pendingNavigation.current = null;
          if (action) navigate(action);
        });
      }}
      onPaste={(e) => {
        if (e.defaultPrevented || isEditor(e.target) || blocked || dialog)
          return;
        e.preventDefault();
        const side =
            e.target.closest("[data-pane]")?.dataset.pane || resolved.active,
          pageId = resolved[side]?.id;
        if (e.clipboardData.files.length)
          void addImages([...e.clipboardData.files], pageId);
        else
          pasteText(
            e.clipboardData.getData("text/plain"),
            e.clipboardData.getData("text/html"),
            pageId,
          );
      }}
      onDragOver={(e) => {
        if (!blocked) e.preventDefault();
      }}
      onDrop={(e) => {
        if (blocked || dialog || isEditor(e.target)) return;
        e.preventDefault();
        const side =
            e.target.closest("[data-pane]")?.dataset.pane || resolved.active,
          pageId = resolved[side]?.id;
        if (!pageId) return;
        const raw = e.dataTransfer.getData("application/x-qingdan-object");
        if (raw) {
          let objectId = raw;
          try {
            objectId = JSON.parse(raw).id || raw;
          } catch {}
          takeOut(objectId, pageId);
        } else void addImages([...e.dataTransfer.files], pageId);
      }}
    >
      <div className="arranged-toolbar">
        <div className="arranged-project-heading">
          <ProjectTabs
            pages={resolved.pages}
            page={resolved.page}
            folded={folded}
            onToggle={resolved.view === "list" ? toggleProject : undefined}
            onChoose={(pageId) => choose("left", pageId)}
            onCreate={() => create("left")}
            onRename={(page) => rename("left", page)}
            onDelete={(page) =>
              navigate(() => setDialog({ type: "delete", pageId: page.id }))
            }
            canEdit={(page) => !!writablePage(state, boardId, page.id)}
            menu={projectMenu}
            onMenuChange={setProjectMenu}
            readOnly={workspace.readOnly || blocked || !!dialog}
            panelId={panelId}
          />
          <span className="arranged-project-divider" aria-hidden="true" />
          <div className="arranged-project-actions">
            <button
              type="button"
              className="project-fold-trigger"
              aria-controls={panelId}
              aria-expanded={resolved.view === "list" ? !folded : undefined}
              aria-label={
                (resolved.view === "calendar"
                  ? "返回项目清单："
                  : folded
                    ? "展开项目清单："
                    : "收起项目清单：") + pageTitle
              }
              title={
                resolved.view === "calendar"
                  ? "返回项目清单"
                  : folded
                    ? "展开项目清单"
                    : "收起清单，查看最近截止的待办"
              }
              onClick={
                resolved.view === "calendar"
                  ? () => changeView("list")
                  : toggleProject
              }
            >
              <ChevronDown
                size={15}
                className="project-fold-chevron"
                aria-hidden="true"
              />
            </button>
            {resolved.page?.group && (
              <>
                <button
                  type="button"
                  aria-label="重命名当前灵感板"
                  title="重命名灵感板"
                  disabled={
                    blocked ||
                    workspace.readOnly ||
                    !writablePage(state, boardId, resolved.page.id)
                  }
                  onClick={() => rename("left", resolved.page)}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  aria-label="收纳当前灵感板"
                  title="收纳整个灵感板"
                  disabled={
                    blocked ||
                    workspace.readOnly ||
                    !writablePage(state, boardId, resolved.page.id)
                  }
                  onClick={() =>
                    collect(resolved.page.id, [resolved.page.group.id])
                  }
                >
                  <Archive size={14} />
                </button>
              </>
            )}
          </div>
        </div>
        <div className="arranged-toolbar-actions">
          <button
            type="button"
            className="arranged-quick-tasks"
            aria-label="打开常用清单"
            title="打开常用清单库"
            disabled={blocked || workspace.readOnly}
            onClick={() => {
              setFoldedPage(null);
              setQuickTaskLibraryOpen(true);
            }}
          >
            <BookmarkPlus size={15} />
            常用
          </button>
          <div
            className="arranged-view-switch"
            role="group"
            aria-label="清单展示方式"
          >
            <button
              type="button"
              aria-label="切换到清单"
              aria-pressed={resolved.view === "list" && !folded}
              onClick={() => changeView("list")}
            >
              <ListTodo size={14} />
              清单
            </button>
            <button
              type="button"
              aria-label="切换到月历"
              aria-pressed={resolved.view === "calendar"}
              onClick={() => changeView("calendar")}
            >
              <CalendarDays size={14} />
              月历
            </button>
          </div>
          {importing > 0 && <span role="status">正在读取图片…</span>}
          <button
            aria-label="排列撤销"
            title="撤销"
            disabled={!workspace.canUndo || workspace.readOnly}
            onClick={() =>
              navigate(() => (onHistory ? onHistory("undo") : workspace.undo()))
            }
          >
            <Undo2 size={16} />
          </button>
          <button
            aria-label="排列重做"
            title="重做"
            disabled={!workspace.canRedo || workspace.readOnly}
            onClick={() =>
              navigate(() => (onHistory ? onHistory("redo") : workspace.redo()))
            }
          >
            <Redo2 size={16} />
          </button>
          {!hideCollection && (
            <button
              ref={collectionAnchorRef}
              className="arranged-collection"
              aria-label="打开排列收纳框"
              onClick={() => navigate(() => onCollection(dockedCollectionId))}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (blocked) return;
                try {
                  const data = JSON.parse(
                    e.dataTransfer.getData("application/x-qingdan-object"),
                  );
                  const page = todoPages(
                    workspace.current.current,
                    boardId,
                  ).find((p) => p.objects.some((o) => o.id === data.id));
                  if (page) collect(page.id, [data.id]);
                } catch {}
              }}
            >
              <Archive size={16} />
              收纳框{" "}
              <span>
                {
                  state.objects.filter((o) => o.parentId === dockedCollectionId)
                    .length
                }
              </span>
            </button>
          )}
        </div>
      </div>
      {resolved.view === "calendar" ? (
        <div
          className="arranged-calendar-panel"
          role="tabpanel"
          id={panelId}
          aria-label={resolved.page?.title || "项目月历"}
        >
          <Suspense
            fallback={
              <OpeningPreparation id="calendar" status="loading" reloadOnRetry>
                <p role="status">正在加载月历…</p>
              </OpeningPreparation>
            }
          >
            <DeadlineCalendar
              key={resolved.page?.id || "empty"}
              page={resolved.page}
              clock={clock}
              disabled={blocked || workspace.readOnly || !!modalDialog}
              deadlineEditor={dialog?.type === "deadline" ? dialog : null}
              onDeadline={openDeadline}
              onDeadlineClose={closeDeadline}
              onDeadlineSave={saveDeadline}
              onToggle={(task) => {
                if (blocked || workspace.readOnly || dialog) return;
                const latest = writablePage(
                  workspace.current.current,
                  boardId,
                  resolved.page.id,
                )?.tasks.find(
                  (t) =>
                    t.note.id === task.note.id &&
                    t.key === task.key &&
                    !t.locked,
                );
                if (latest) workspace.toggleBlock(latest.note.id, latest.key);
              }}
              onLocate={(task) => {
                changeView("list");
                const side = task.block.done ? "right" : "left";
                activate(side);
                pendingLocate.current = { side, objectId: task.note.id };
              }}
              onList={() => changeView("list")}
            />
          </Suspense>
        </div>
      ) : (
        <>
          {folded && (
            <ProjectIsland
              page={resolved.page}
              id={panelId}
              clock={clock}
              onExpand={toggleProject}
              blocked={blocked || !!dialog || workspace.readOnly}
              onComplete={(task) => {
                const live = writablePage(
                  workspace.current.current,
                  boardId,
                  resolved.page.id,
                )?.tasks.find(
                  (item) =>
                    item.key === task.key && item.note.id === task.note.id,
                );
                if (
                  !live ||
                  live.block.done ||
                  live.locked ||
                  blocked ||
                  workspace.readOnly
                )
                  return;
                workspace.toggleBlock(live.note.id, live.key);
                assessment.completed(live);
              }}
            />
          )}
          <div
            className="arranged-columns"
            hidden={folded}
            role="tabpanel"
            id={folded ? undefined : panelId}
            aria-label={resolved.page?.title || "项目清单"}
          >
            {["left", "right"].map((side) => (
              <ChecklistPane
                key={`${side}:${resolved[side]?.id || "empty"}`}
                side={side}
                page={resolved[side]}
                active={resolved.active === side}
                workspace={workspace}
                boardId={boardId}
                blocked={blocked || !!modalDialog}
                editing={editing}
                onEdit={onEdit}
                onExit={onExit}
                selected={selected.side === side ? selected.keys : []}
                onSelect={(side, keys) => {
                  activate(side);
                  setSelected({ side, keys });
                }}
                onCreate={create}
                onCollect={collect}
                onClearCompleted={clearCompleted}
                onPickImages={(pageId) => {
                  imagePage.current = pageId;
                  input.current.click();
                }}
                onReference={onReference}
                onReferencePicker={onReferencePicker}
                onImagePreview={onImagePreview}
                onCollection={onCollection}
                onActivate={activate}
                assetUrls={assetUrls}
                objectMap={objectMap}
                apiRef={panes.current[side]}
                onToast={onToast}
                clock={clock}
                activeMotions={activeMotions}
                completedPanelRef={completedPanelRef}
                assessment={assessment}
                openAssessment={openAssessment}
                onCompletion={(motion) =>
                  setMotions((list) => [
                    ...list,
                    { ...motion, pageId: resolved.page.id },
                  ])
                }
                onDeadline={openDeadline}
                deadlineEditor={dialog?.type === "deadline" ? dialog : null}
                onDeadlineClose={closeDeadline}
                onDeadlineSave={saveDeadline}
              />
            ))}
          </div>
        </>
      )}
      {activeMotions.map((entry) => (
        <TaskCompletionMotion
          key={entry.eventId}
          entry={entry}
          listElement={main.current}
          onFinished={() =>
            setMotions((list) =>
              list.filter((motion) => motion.eventId !== entry.eventId),
            )
          }
        />
      ))}
      {dialog?.type === "assessment" && dialog.pageId === resolved.page?.id && (
        <AssessmentDialog
          assessment={assessment}
          taskId={dialog.taskId}
          review={dialog.review}
          onClose={() => {
            if (dialog.review && assessment.offer?.subject.id === dialog.taskId)
              assessment.dismiss();
            setDialog(null);
            // navigate() blurs the checklist before opening any dialog.
            if (dialog.trigger)
              requestAnimationFrame(() => {
                if (
                  dialog.trigger.isConnected &&
                  document.activeElement === document.body
                )
                  dialog.trigger.focus({ preventScroll: true });
              });
          }}
        />
      )}
      {quickTaskLibraryOpen && (
        <QuickTaskLibrary
          items={quickTaskLibrary.items}
          busy={quickTaskLibrary.busy}
          ready={quickTaskLibrary.ready}
          error={quickTaskLibrary.error}
          onRetry={quickTaskLibrary.refresh}
          existingTasks={resolved.page?.tasks || []}
          onClose={() => setQuickTaskLibraryOpen(false)}
          onUse={useQuickTask}
          onCreate={quickTaskLibrary.add}
          onRemove={quickTaskLibrary.remove}
        />
      )}
      <input
        type="file"
        ref={input}
        hidden
        multiple
        accept="image/png,image/jpeg,image/webp,image/gif"
        onChange={(e) => {
          void addImages([...e.target.files], imagePage.current);
          e.target.value = "";
        }}
      />
      {dialog?.type === "delete" && (
        <Modal
          title={looseDialog ? "清空未分组" : "删除标签"}
          onClose={() => setDialog(null)}
        >
          {looseDialog ? (
            <p>
              未分组中的待办、图片及其他内容将移入回收站。「未分组」标签会保留，其他灵感板不受影响。
            </p>
          ) : (
            <p>
              「{dialogPage?.title || "此标签"}
              」标签及其中的待办、图片和子分组将一起移入回收站，可在此浏览器的回收站恢复。
            </p>
          )}
          {!dialogEditable && (
            <p role="status">当前标签无法修改，请关闭后重试。</p>
          )}
          {dialogEditable && !canDeletePage && (
            <p role="status">标签内有锁定内容，请先解锁后再删除。</p>
          )}
          <div className="modal-actions">
            <button className="button" onClick={() => setDialog(null)}>
              取消
            </button>
            <button
              className="button danger-button"
              disabled={!canDeletePage}
              onClick={removePage}
            >
              {looseDialog ? "清空未分组" : "删除标签"}
            </button>
          </div>
        </Modal>
      )}
      {(dialog?.type === "create" || dialog?.type === "rename") && (
        <Modal
          title={
            dialog.type === "create"
              ? "新建灵感板"
              : looseDialog
                ? "整理为灵感板"
                : "重命名灵感板"
          }
          onClose={() => setDialog(null)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (
                !title.trim() ||
                !(dialog.type === "create" ? dialogEditable : canRenamePage)
              )
                return;
              onExit();
              if (dialog.type === "create") {
                update((s) => createChecklistPage(s, boardId, title));
                const created = workspace.current.current.objects.at(-1);
                if (created?.type === "frame") choose(dialog.side, created.id);
              } else
                update((s) =>
                  renameChecklistPage(s, boardId, dialog.pageId, title),
                );
              setDialog(null);
            }}
          >
            {dialog.type === "rename" && dialog.pageId === "ungrouped" && (
              <p>
                将当前未分组的内容整理为一个灵感板。新板会避开已有灵感板，保留卡片之间的相对位置。「未分组」标签会保留。
              </p>
            )}
            {dialog.type === "rename" && !canRenamePage && (
              <p role="status">
                {dialogEditable
                  ? "标签内有锁定内容，请先解锁后再重命名。"
                  : "当前标签无法修改，请关闭后重试。"}
              </p>
            )}
            <input
              className="text-field"
              autoFocus
              aria-label="灵感板名称"
              value={title}
              maxLength={80}
              placeholder="例如：产品想法、生活计划"
              onChange={(e) => setTitle(e.target.value)}
            />
            <div className="modal-actions">
              <button
                className="button primary"
                disabled={
                  !title.trim() ||
                  !(dialog.type === "create" ? dialogEditable : canRenamePage)
                }
                type="submit"
              >
                {dialog.type === "create" || looseDialog
                  ? "创建灵感板"
                  : "保存名称"}
              </button>
            </div>
          </form>
        </Modal>
      )}
      {clipboard.overlay}
    </main>
  );
}
