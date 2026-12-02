import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  CheckCheck,
  ArrowLeft,
  ChevronDown,
  CornerDownLeft,
  LockKeyhole,
  Pin,
  Plus,
  Settings2,
  X,
} from "lucide-react";
import { blockText, createObject, makeBlock } from "../canvas/model.js";
import {
  appendPageObjects,
  choosePanePage,
  panePages,
  setPageDeadline,
  writablePage,
} from "../canvas/arranged-model.js";
import { deadlineInfo } from "../../shared/deadline.js";
import {
  TaskDeadlineButton,
  TaskDeadlinePicker,
  useDeadlineClock,
} from "../canvas/TaskDeadline.jsx";
import { getIslandPreferences, setIslandPreferences } from "./preferences.js";
import {
  IslandDesktopHeader,
  IslandSideTab,
} from "../desktop/IslandDesktopHeader.jsx";
import "./dynamic-island.css";
import { useAnimalRunner } from "./animal-runners.js";
import TwinIslandHeader from "../desktop/TwinIslandHeader.jsx";
import IslandSettings from "../desktop/IslandSettings.jsx";
import { useIslandAppearance } from "../desktop/useIslandAppearance.js";
import {
  fitIslandSize,
  islandSizeBounds,
  IslandResizeHandle,
  IslandSizeSettings,
} from "../desktop/IslandResize.jsx";
import { islandAppearanceStyle } from "../desktop/island-appearance.js";
import "./island-deadline.css";

const syncLabels = {
  loading: "连接中",
  saved: "已同步",
  saving: "同步中",
  uploading: "图片上传中",
  offline: "离线 · 保留草稿",
  conflict: "请先处理同步冲突",
  error: "尚未同步",
};

export default function DynamicIsland({
  workspace,
  boardId,
  onDisable,
  onOpenWorkspace,
  beforeAction,
  top,
  hidden = false,
  panelToolbar,
  panelNotice,
  updateBridge,
  closeLabel = "隐藏轻岛",
  closeText = "隐藏到托盘",
  closeOnWindowBlur = false,
  onDraftsChange,
  initialDrafts = {},
  dragHandleTitle,
  desktop,
}) {
  const { state, readOnly } = workspace;
  const { pages, page } = panePages(state, boardId);
  const pinned = getIslandPreferences(state, boardId).pinned;
  const [expanded, setExpanded] = useState(pinned);
  const shown = expanded && !desktop?.dragging;
  const side = desktop?.dock === "left" || desktop?.dock === "right";
  const jade = desktop?.supportsJade === true;
  const twins = jade && desktop?.supportsTwinIsland === true;
  const retained = twins && desktop?.supportsRetainedTwinIsland === true;
  const appearance = useIslandAppearance(twins);
  const resizable = twins && desktop.supportsIslandResize === true;
  const [sizeDraft, setSizeDraft] = useState(null);
  const sizeInput = useRef(null),
    focusSize = useRef(false);
  const [peek, setPeek] = useState(false);
  const Surface = dragHandleTitle ? "div" : React.Fragment;
  const [drafts, setDrafts] = useState(initialDrafts);
  const draftValues = useRef(drafts);
  const changeDrafts = (next) => {
    draftValues.current = next;
    setDrafts(next);
    // Notify synchronously: a quit IPC can arrive before React's next effect.
    onDraftsChange?.(next);
  };
  const [feedback, setFeedback] = useState("");
  const [showCompleted, setShowCompleted] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [deadlineEditor, setDeadlineEditor] = useState(null);
  const editingDeadline =
    deadlineEditor?.boardId === boardId && deadlineEditor.pageId === page?.id
      ? deadlineEditor
      : null;
  const deadlineClock = useDeadlineClock(state.objects);
  const deadlineView = useRef(null),
    deadlineTrigger = useRef(null),
    returnDeadlineFocus = useRef(false);
  const [offset, setOffset] = useState(top ?? 76);
  const dock = useRef(null),
    island = useRef(null),
    panel = useRef(null),
    settingsTrigger = useRef(null),
    settingsBack = useRef(null),
    trigger = useRef(null),
    input = useRef(null);
  const enterTimer = useRef(null),
    leaveTimer = useRef(null);
  const returnFocus = useRef(false);
  const returnSettingsFocus = useRef(false);
  const pointerInside = useRef(false),
    pointerPosition = useRef(null),
    hoverClickOrigin = useRef(null),
    hoverDismissed = useRef(false),
    keyboard = useRef(false),
    composing = useRef(false),
    clickHeld = useRef(false);
  const live = useRef({ pinned, expanded, settingsOpen, editingDeadline });
  live.current = { pinned, expanded, settingsOpen, editingDeadline };
  const panelId = useId(),
    inputId = useId();
  const tasks = page?.tasks || [];
  const completed = tasks.filter((task) => task.block.done).length;
  const nextTask = tasks.find((task) => !task.block.done);
  const sizeBounds = resizable && islandSizeBounds(desktop, side, !nextTask);
  const size =
    resizable && fitIslandSize(sizeDraft ?? appearance.value.size, sizeBounds);
  const wideSide = side && resizable && size.extraWidth >= 110;
  const saveSize = (value) => appearance.update({ size: value });
  const pendingTasks = tasks.filter((task) => !task.block.done);
  const animal = useAnimalRunner(
    jade && !hidden && !desktop.dragging && (twins || pendingTasks.length > 0),
    island,
  );
  const draft = drafts[page?.id] || "";
  const writable =
    !readOnly && !!page && !!writablePage(state, boardId, page.id);

  const clearTimers = () => {
    clearTimeout(enterTimer.current);
    clearTimeout(leaveTimer.current);
  };
  const savePin = (value) =>
    workspace.update(
      (current) =>
        setIslandPreferences(current, boardId, {
          enabled: true,
          pinned: value,
        }),
      { record: false, navigation: true },
    );
  const open = () => {
    clearTimers();
    hoverClickOrigin.current = null;
    setPeek(false);
    setExpanded(true);
  };
  const scheduleOpen = (event) => {
    if (
      event.pointerType === "touch" ||
      event.buttons ||
      desktop?.dragging ||
      (twins && hoverDismissed.current)
    )
      return;
    clearTimers();
    pointerPosition.current = { x: event.screenX, y: event.screenY };
    if (!expanded)
      enterTimer.current = setTimeout(() => {
        open();
        // A short display can force the native window upward. Screen points
        // keep a stationary click from hitting a task that moved underneath it.
        if (twins) hoverClickOrigin.current = pointerPosition.current;
      }, 120);
  };
  const close = ({ focus = false, unpin = false } = {}) => {
    clearTimers();
    hoverClickOrigin.current = null;
    hoverDismissed.current = twins && pointerInside.current;
    clickHeld.current = false;
    if (unpin && live.current.pinned) savePin(false);
    if (focus && twins) returnFocus.current = true;
    else if (focus)
      (side && !twins
        ? dock.current?.querySelector(".island-side-toggle")
        : trigger.current
      )?.focus();
    setExpanded(false);
    setPeek(false);
  };
  const scheduleClose = () => {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      const active = document.activeElement;
      const editing = active === input.current;
      const editingAppearance = active?.matches?.(
        ".island-appearance-settings input",
      );
      const keyboardFocus =
        keyboard.current && (twins ? dock : panel).current?.contains(active);
      if (
        !live.current.pinned &&
        !live.current.settingsOpen &&
        !live.current.editingDeadline &&
        !clickHeld.current &&
        !pointerInside.current &&
        !editing &&
        !editingAppearance &&
        !keyboardFocus
      ) {
        setExpanded(false);
        setPeek(false);
      }
    }, 300);
  };

  useLayoutEffect(() => {
    // Collapsing hides (rather than unmounts) the panel. Reset its transient
    // views so entering the small capsule always returns to remaining tasks.
    if (twins && !shown) {
      setSettingsOpen(false);
      setShowCompleted(false);
    }
  }, [shown, twins]);

  useLayoutEffect(() => {
    if (!shown || settingsOpen || !editingDeadline) setDeadlineEditor(null);
  }, [shown, settingsOpen, editingDeadline]);

  useLayoutEffect(() => {
    if (editingDeadline) {
      deadlineView.current
        ?.querySelector('.rdp-day_button[tabindex="0"]')
        ?.focus({ preventScroll: true });
    } else if (returnDeadlineFocus.current) {
      returnDeadlineFocus.current = false;
      if (shown && deadlineTrigger.current?.isConnected)
        deadlineTrigger.current.focus({ preventScroll: true });
    }
  }, [editingDeadline, shown]);

  useLayoutEffect(() => {
    if (settingsOpen && focusSize.current) {
      sizeInput.current?.focus();
      focusSize.current = false;
    } else if (settingsOpen)
      settingsBack.current?.focus({ preventScroll: true });
    else if (returnSettingsFocus.current) {
      returnSettingsFocus.current = false;
      settingsTrigger.current?.focus({ preventScroll: true });
    }
  }, [settingsOpen]);

  useLayoutEffect(() => {
    if (!shown && returnFocus.current) {
      returnFocus.current = false;
      keyboard.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [shown]);

  useEffect(() => {
    const pointerDown = (event) => {
      keyboard.current = false;
      if (!dock.current?.contains(event.target) && !live.current.pinned) {
        clearTimers();
        clickHeld.current = false;
        setExpanded(false);
        setPeek(false);
      }
    };
    const keyDown = (event) => {
      if (event.key === "Tab") keyboard.current = true;
    };
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("keydown", keyDown, true);
    return () => {
      clearTimers();
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("keydown", keyDown, true);
    };
  }, []);

  useEffect(() => {
    if (!closeOnWindowBlur) return;
    const blurred = () => {
      // A native color picker temporarily owns window focus. Keep its control
      // mounted/visible until it returns; ordinary window blur is unchanged.
      if (
        document.activeElement?.matches?.(
          '.island-appearance-settings input[type="color"]',
        )
      )
        return;
      clearTimers();
      pointerInside.current = false;
      keyboard.current = false;
      clickHeld.current = false;
      if (!live.current.pinned) setExpanded(false);
      setPeek(false);
    };
    window.addEventListener("blur", blurred);
    return () => window.removeEventListener("blur", blurred);
  }, [closeOnWindowBlur]);

  useEffect(() => {
    if (hidden) {
      clearTimers();
      pointerInside.current = false;
      clickHeld.current = false;
      setExpanded(false);
      setPeek(false);
    } else if (pinned) {
      setExpanded(true);
    }
  }, [hidden, pinned]);

  useEffect(() => {
    if (desktop?.dragging) {
      clearTimers();
      clickHeld.current = false;
      pointerInside.current = false;
      setExpanded(false);
      setPeek(false);
    } else if (pinned && !hidden) setExpanded(true);
  }, [desktop?.dragging, pinned, hidden]);

  useLayoutEffect(() => {
    const measure = () => {
      if (!panel.current || hidden) return;
      island.current?.style.setProperty(
        "--island-height",
        `${panel.current.scrollHeight + 52}px`,
      );
      const nav = dock.current
        ?.closest(".cloud-canvas")
        ?.querySelector(".topbar");
      setOffset(top ?? (nav ? nav.getBoundingClientRect().bottom + 12 : 76));
    };
    measure();
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(panel.current);
    const nav = dock.current
      ?.closest(".cloud-canvas")
      ?.querySelector(".topbar");
    if (nav) observer?.observe(nav);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [
    top,
    hidden,
    tasks.length,
    page?.id,
    feedback,
    shown,
    desktop?.dock,
    !!editingDeadline,
  ]);

  const closeDeadline = () => {
    returnDeadlineFocus.current = true;
    setDeadlineEditor(null);
  };
  const openDeadline = (task, event) => {
    if (workspace.readOnly || !page) return;
    beforeAction?.();
    const latest = writablePage(
      workspace.current.current,
      boardId,
      page.id,
    )?.tasks.find(
      (entry) =>
        entry.note.id === task.note.id &&
        entry.key === task.key &&
        !entry.locked,
    );
    if (!latest) {
      setFeedback("这条待办已被锁定、收纳或删除。");
      return;
    }
    clearTimers();
    deadlineTrigger.current = event.currentTarget;
    setSettingsOpen(false);
    setFeedback("");
    setDeadlineEditor({
      boardId,
      pageId: page.id,
      noteId: latest.note.id,
      blockId: latest.key,
      dueAt: latest.block.dueAt ?? null,
      dueStartAt: latest.block.dueStartAt ?? null,
      title: blockText(latest.block),
    });
  };
  const saveDeadline = (dueAt, dueStartAt = null) => {
    if (!editingDeadline) return "截止时间选择已关闭。";
    if (workspace.readOnly) return "这条待办当前无法编辑。";
    beforeAction?.();
    const editor = editingDeadline;
    workspace.update((current) =>
      setPageDeadline(
        current,
        boardId,
        editor.pageId,
        editor.noteId,
        editor.blockId,
        dueAt,
        editor.dueAt,
        { dueStartAt, expectedDueStartAt: editor.dueStartAt },
      ),
    );
    const latest = writablePage(
      workspace.current.current,
      boardId,
      editor.pageId,
    )?.tasks.find(
      (task) =>
        task.note.id === editor.noteId &&
        task.key === editor.blockId &&
        !task.locked,
    );
    if (!latest) return "这条待办已被锁定、收纳或删除，请返回后重试。";
    if (
      (latest.block.dueAt ?? null) !== dueAt ||
      (latest.block.dueStartAt ?? null) !== dueStartAt
    )
      return "截止时间已被协作者修改，请返回后重新设置。";
    closeDeadline();
    return "";
  };
  const deadlineWritable =
    writable &&
    !!editingDeadline &&
    tasks.some(
      (task) =>
        task.note.id === editingDeadline.noteId &&
        task.key === editingDeadline.blockId &&
        !task.locked,
    );

  const changePage = (event) => {
    if (composing.current) return;
    beforeAction?.();
    const pageId = event.target.value;
    workspace.update(
      (current) => choosePanePage(current, boardId, "left", pageId),
      { record: false, navigation: true },
    );
    setFeedback("");
    setShowCompleted(false);
  };
  const toggleTask = (task, done = !task.block.done) => {
    if (workspace.readOnly) return;
    beforeAction?.();
    const current = workspace.current.current;
    const latest = writablePage(current, boardId, page.id)?.tasks.find(
      (entry) =>
        entry.note.id === task.note.id &&
        entry.key === task.key &&
        !entry.locked,
    );
    if (!latest) {
      setFeedback("这条待办已被锁定、收纳或删除。");
      return;
    }
    if (!!latest.block.done === done) return;
    workspace.toggleBlock(latest.note.id, latest.key);
    setFeedback("");
    return true;
  };
  const addTask = async () => {
    if (composing.current || workspace.readOnly || !page) return;
    const text = draft.trim();
    if (!text) {
      input.current?.focus();
      return;
    }
    beforeAction?.();
    const pageId = page.id;
    if (!writablePage(workspace.current.current, boardId, pageId)) {
      setFeedback("当前项目暂时无法添加，输入已保留。");
      return;
    }
    const note = {
      ...createObject(boardId, "note"),
      noteKind: "checklist",
      blocks: [makeBlock(text)],
    };
    workspace.update((current) =>
      appendPageObjects(current, boardId, pageId, [note]),
    );
    if (
      !workspace.current.current.objects.some((object) => object.id === note.id)
    ) {
      setFeedback("暂时未能添加，输入已保留，请重试。");
      return;
    }
    try {
      // Keep the input until the new task is durable, including while offline.
      await workspace.flushLocal?.();
    } catch (error) {
      setFeedback(`待办本地保存未完成，输入已保留：${error.message}`);
      return;
    }
    if (draftValues.current[pageId] === draft)
      changeDrafts({ ...draftValues.current, [pageId]: "" });
    setShowCompleted(false);
    setFeedback("");
    input.current?.focus();
  };

  const toggle = () => {
    if (shown) close({ focus: true, unpin: true });
    else {
      clickHeld.current = true;
      open();
    }
  };
  const summary = shown
    ? "项目待办"
    : nextTask
      ? blockText(nextTask.block) || "未命名待办"
      : tasks.length
        ? "都完成了，休息一下"
        : "顺手记一件事";
  const projectControls = (
    <div className="island-panel-heading">
      <select
        className="island-project-select"
        aria-label="轻岛项目"
        value={page?.id || ""}
        onChange={changePage}
      >
        {pages.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}
          </option>
        ))}
      </select>
      <button
        className="island-pin"
        type="button"
        aria-label={pinned ? "取消钉住轻岛" : "钉住轻岛"}
        aria-pressed={pinned}
        onClick={() => {
          savePin(!pinned);
          clickHeld.current = false;
          if (!pinned) open();
          else scheduleClose();
        }}
      >
        <Pin size={14} />
        <span>{pinned ? "已钉住" : "钉住"}</span>
      </button>
    </div>
  );
  const visibleTasks = jade
    ? showCompleted
      ? tasks.filter((task) => task.block.done)
      : pendingTasks
    : tasks;
  return (
    <div
      ref={dock}
      className="dynamic-island-dock"
      {...desktop?.handlers}
      onPointerDown={(event) => {
        clearTimers();
        desktop?.handlers.onPointerDown(event);
      }}
      onClickCapture={(event) => {
        desktop?.handlers.onClickCapture?.(event);
        if (event.isPropagationStopped()) return;
        const origin = hoverClickOrigin.current;
        hoverClickOrigin.current = null;
        if (
          twins &&
          shown &&
          origin &&
          (!retained || !event.target.closest(".island-twin-header")) &&
          event.detail > 0 &&
          Math.hypot(event.screenX - origin.x, event.screenY - origin.y) < 5
        ) {
          event.preventDefault();
          event.stopPropagation();
          clickHeld.current = true;
        }
      }}
      hidden={hidden}
      style={{ top: offset, "--island-top": `${offset}px` }}
    >
      <section
        ref={island}
        className="dynamic-island"
        data-open={shown}
        data-appearance={jade ? "jade" : undefined}
        data-layout={twins ? "twins" : undefined}
        data-retained={retained || undefined}
        data-fixed-frame={
          (retained &&
            desktop.supportsFixedTwinFrame &&
            !desktop.dragging &&
            desktop.dock !== "free") ||
          undefined
        }
        data-settings={(twins && settingsOpen) || undefined}
        data-deadline-editor={!!editingDeadline || undefined}
        data-material={
          twins
            ? appearance.value.design === "glass"
              ? "clear-glass"
              : appearance.value.design === "meadow"
                ? "seasonal-meadow"
                : appearance.value.design === "pixel"
                  ? "pixel-garden"
                  : "color-flow"
            : undefined
        }
        data-design={twins ? appearance.value.design : undefined}
        data-extra-width={resizable ? size.extraWidth : undefined}
        data-extra-height={resizable ? size.extraHeight : undefined}
        data-wide-side={wideSide || undefined}
        data-glass-motion={twins && animal.playing}
        data-peek={twins && peek && !shown && !desktop?.dragging}
        data-empty={!nextTask}
        data-dock={desktop?.dragging ? "free" : desktop?.dock}
        data-dragging={desktop?.dragging || undefined}
        data-target-dock={
          desktop?.dragging
            ? desktop.targetDock
            : desktop?.settledDock || undefined
        }
        style={
          desktop
            ? {
                "--desktop-rail-offset": `${Math.max(0, (desktop.railOffset || 12) - 12)}px`,
                ...(retained && Number.isFinite(desktop.headerOffset)
                  ? { "--twin-header-offset": `${desktop.headerOffset}px` }
                  : {}),
                ...(twins ? islandAppearanceStyle(appearance.value) : {}),
                ...(resizable
                  ? {
                      "--twin-extra-width": size.extraWidth + "px",
                      "--twin-extra-height": size.extraHeight + "px",
                    }
                  : {}),
              }
            : undefined
        }
        aria-label="轻岛"
        onPointerEnter={(event) => {
          if (event.pointerType === "touch" || desktop?.dragging) return;
          pointerInside.current = true;
          hoverDismissed.current = false;
          clearTimers();
          if (!twins) scheduleOpen(event);
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "touch") return;
          pointerInside.current = false;
          hoverDismissed.current = false;
          hoverClickOrigin.current = null;
          clickHeld.current = false;
          clearTimeout(enterTimer.current);
          scheduleClose();
        }}
        onPointerMove={(event) => {
          pointerPosition.current = { x: event.screenX, y: event.screenY };
          const origin = hoverClickOrigin.current;
          if (
            origin &&
            Math.hypot(event.screenX - origin.x, event.screenY - origin.y) >= 5
          )
            hoverClickOrigin.current = null;
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            clickHeld.current = false;
          scheduleClose();
        }}
        onFocus={(event) => {
          if (event.target.closest?.(".island-resize-handle")) return;
          if (twins && keyboard.current && !expanded) setPeek(true);
        }}
        onKeyDown={(event) => {
          event.stopPropagation();
          keyboard.current = true;
          if (
            event.key === "Escape" &&
            !event.nativeEvent.isComposing &&
            !composing.current
          ) {
            event.preventDefault();
            if (editingDeadline) closeDeadline();
            else if (settingsOpen) {
              returnSettingsFocus.current = true;
              setSettingsOpen(false);
            } else close({ focus: true, unpin: true });
          }
        }}
      >
        {side && !twins && !desktop?.dragging && (
          <IslandSideTab
            dock={desktop.dock}
            summary={summary}
            expanded={shown}
            remaining={tasks.length - completed}
            toggle={toggle}
            panelId={panelId}
            animal={jade ? animal : undefined}
          />
        )}
        <Surface
          {...(dragHandleTitle
            ? {
                className: "island-desktop-surface",
                inert: !twins && side && !shown,
              }
            : {})}
        >
          {twins ? (
            <TwinIslandHeader
              key={`${boardId}/${page?.id}`}
              task={nextTask}
              remaining={pendingTasks.length}
              animal={animal}
              appearance={appearance.value}
              disabled={!writable || nextTask?.locked}
              onComplete={toggleTask}
              toggle={toggle}
              onOpenWorkspace={onOpenWorkspace}
              onPointerEnter={scheduleOpen}
              onPointerLeave={() => {
                clearTimeout(enterTimer.current);
                hoverDismissed.current = false;
              }}
              panelId={panelId}
              trigger={trigger}
              side={side && !desktop?.dragging}
              wideSide={wideSide}
              dock={desktop?.dragging ? "free" : desktop?.dock}
              peek={peek}
              expanded={shown}
              retained={retained}
              resizeHandle={
                resizable &&
                !desktop.dragging && (
                  <IslandResizeHandle
                    size={size}
                    bounds={sizeBounds}
                    left={desktop.resizeLeft === true}
                    up={desktop.resizeUp === true}
                    onPreview={setSizeDraft}
                    onCommit={saveSize}
                    onSettings={() => {
                      if (settingsOpen) {
                        sizeInput.current?.focus();
                        return;
                      }
                      focusSize.current = true;
                      open();
                      setSettingsOpen(true);
                    }}
                  />
                )
              }
              project={page?.title}
            />
          ) : dragHandleTitle ? (
            <IslandDesktopHeader
              title={dragHandleTitle}
              summary={summary}
              completed={completed}
              total={tasks.length}
              expanded={shown}
              toggle={toggle}
              panelId={panelId}
              trigger={trigger}
              animal={jade ? animal : undefined}
            />
          ) : (
            <button
              ref={trigger}
              type="button"
              className="island-toggle"
              aria-label={expanded ? "收起轻岛" : "展开轻岛"}
              aria-expanded={expanded}
              aria-controls={panelId}
              onClick={() => {
                if (expanded) close({ focus: true, unpin: true });
                else {
                  clickHeld.current = true;
                  open();
                }
              }}
            >
              <span
                className={`island-logo${dragHandleTitle ? " island-logo-placeholder" : ""}`}
                aria-hidden={!!dragHandleTitle}
              >
                {!dragHandleTitle && <CheckCheck size={17} />}
              </span>
              <span
                className="island-summary"
                title={
                  expanded
                    ? page?.title
                    : nextTask
                      ? blockText(nextTask.block)
                      : "全部完成"
                }
              >
                <span>轻岛</span>
                {expanded
                  ? "项目待办"
                  : nextTask
                    ? blockText(nextTask.block) || "未命名待办"
                    : tasks.length
                      ? "都完成了，休息一下"
                      : "顺手记一件事"}
              </span>
              <span className="island-progress" aria-label="待办进度">
                {completed} / {tasks.length}
              </span>
              <ChevronDown
                size={14}
                className="island-chevron"
                aria-hidden="true"
              />
            </button>
          )}
          <div
            ref={panel}
            id={panelId}
            className="island-panel"
            role={
              editingDeadline || (twins && settingsOpen) ? "dialog" : "region"
            }
            aria-label={
              editingDeadline
                ? "截止时间"
                : twins && settingsOpen
                  ? "轻岛设置"
                  : "轻岛待办"
            }
            aria-hidden={!shown}
            inert={!shown}
          >
            {editingDeadline ? (
              <header
                className="island-deadline-heading"
                data-desktop-drag="true"
                title={dragHandleTitle}
              >
                <button
                  type="button"
                  aria-label="返回待办列表"
                  onClick={closeDeadline}
                >
                  <ArrowLeft size={16} />
                </button>
                <strong>截止时间</strong>
                <button
                  type="button"
                  aria-label="关闭截止时间选择"
                  onClick={closeDeadline}
                >
                  <X size={16} />
                </button>
              </header>
            ) : twins ? (
              <header
                className="island-twin-panel-heading"
                data-desktop-drag="true"
                title="拖动轻岛"
              >
                {settingsOpen ? (
                  <div className="island-settings-heading">
                    <button
                      ref={settingsBack}
                      type="button"
                      aria-label="返回待办列表"
                      onClick={() => {
                        returnSettingsFocus.current = true;
                        setSettingsOpen(false);
                      }}
                    >
                      <ArrowLeft size={16} />
                    </button>
                    <strong>轻岛设置</strong>
                  </div>
                ) : (
                  projectControls
                )}
                <button
                  ref={settingsTrigger}
                  className="island-options-trigger"
                  type="button"
                  aria-label="轻岛设置"
                  aria-haspopup="dialog"
                  aria-expanded={settingsOpen}
                  aria-controls={panelId}
                  title="外观、本地服务与更新"
                  hidden={settingsOpen}
                  onClick={() => {
                    clearTimers();
                    setSettingsOpen(true);
                  }}
                >
                  <Settings2 size={15} />
                </button>
                <button
                  className="island-twin-collapse"
                  type="button"
                  aria-label="收起轻岛"
                  onClick={toggle}
                >
                  <ChevronDown size={16} />
                </button>
              </header>
            ) : jade ? (
              <>
                <details className="island-options">
                  <summary aria-label="轻岛设置" title="项目、钉住与画布操作">
                    <Settings2 size={15} />
                  </summary>
                  <div className="island-options-content">
                    {panelToolbar}
                    {projectControls}
                  </div>
                </details>
                <header className="island-list-heading">
                  <div className="island-list-meta">
                    <span>{showCompleted ? "完成记录" : "项目待办"}</span>
                    <span>
                      {showCompleted
                        ? `${completed} 件已完成`
                        : `${pendingTasks.length} 件待办`}
                    </span>
                  </div>
                </header>
              </>
            ) : (
              <>
                {panelToolbar}
                {projectControls}
              </>
            )}
            {panelNotice}
            {editingDeadline && (
              <div className="island-deadline-view" ref={deadlineView}>
                <TaskDeadlinePicker
                  key={`${editingDeadline.boardId}/${editingDeadline.pageId}/${editingDeadline.noteId}/${editingDeadline.blockId}`}
                  task={editingDeadline}
                  disabled={!deadlineWritable}
                  onClose={closeDeadline}
                  onSave={saveDeadline}
                  showHint={false}
                />
              </div>
            )}
            {twins && (
              <div
                className="island-settings-view"
                hidden={!settingsOpen}
                inert={!settingsOpen}
              >
                <IslandSettings
                  appearance={appearance}
                  sizeControls={
                    resizable && (
                      <IslandSizeSettings
                        size={size}
                        bounds={sizeBounds}
                        onChange={saveSize}
                        focusRef={sizeInput}
                      />
                    )
                  }
                  bridge={updateBridge}
                  toolbar={panelToolbar}
                />
              </div>
            )}
            <div
              className="island-tasks-view"
              hidden={!!editingDeadline || (twins && settingsOpen)}
              inert={!!editingDeadline || (twins && settingsOpen)}
            >
              <div className="island-task-list">
                {visibleTasks.length ? (
                  visibleTasks.map((task) => {
                    const text = blockText(task.block) || "未命名待办";
                    const deadline = deadlineInfo(task.block, deadlineClock);
                    return (
                      <div
                        className="island-task-row"
                        data-done={task.block.done}
                        data-deadline={deadline.status}
                        key={`${task.note.id}/${task.key}`}
                      >
                        <label className="island-task-main">
                          <input
                            className="island-check"
                            type="checkbox"
                            checked={!!task.block.done}
                            disabled={!writable || task.locked}
                            aria-label={`${task.block.done ? "恢复" : "完成"}待办：${text}`}
                            onChange={() => toggleTask(task)}
                          />
                          <span className="island-task-text" title={text}>
                            {text}
                          </span>
                          {task.locked && (
                            <LockKeyhole
                              size={12}
                              className="island-task-lock"
                              aria-label="已锁定"
                            />
                          )}
                        </label>
                        <TaskDeadlineButton
                          info={deadline}
                          dueAt={task.block.dueAt}
                          dueStartAt={task.block.dueStartAt}
                          text={text}
                          disabled={!writable || task.locked}
                          aria-haspopup="dialog"
                          aria-controls={panelId}
                          onClick={(event) => openDeadline(task, event)}
                        />
                      </div>
                    );
                  })
                ) : (
                  <div className="island-empty">
                    {jade && showCompleted
                      ? "还没有已完成事项。"
                      : jade && tasks.length
                        ? "都完成了，休息一下。"
                        : "还没有待办，记下第一件小事。"}
                  </div>
                )}
              </div>
              <form
                className="island-compose"
                onSubmit={(event) => {
                  event.preventDefault();
                  addTask();
                }}
              >
                <Plus size={15} aria-hidden="true" />
                <label htmlFor={inputId} className="island-sr-only">
                  新增待办
                </label>
                <textarea
                  id={inputId}
                  ref={input}
                  aria-label="新增待办"
                  rows={1}
                  value={draft}
                  disabled={!writable}
                  placeholder={jade ? "记下一件事，回车添加…" : "顺手记一件事…"}
                  maxLength={20000}
                  onFocus={() => {
                    clearTimeout(leaveTimer.current);
                    open();
                  }}
                  onChange={(event) => {
                    const value = event.target.value;
                    changeDrafts({ ...draftValues.current, [page.id]: value });
                  }}
                  onCompositionStart={() => {
                    composing.current = true;
                  }}
                  onCompositionEnd={() => {
                    composing.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (
                      composing.current ||
                      event.nativeEvent.isComposing ||
                      event.keyCode === 229
                    )
                      return;
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      addTask();
                    }
                  }}
                />
                <button
                  className="island-add"
                  type="submit"
                  aria-label="添加待办"
                  disabled={!writable || !draft.trim()}
                >
                  <CornerDownLeft size={16} />
                </button>
              </form>
              {feedback && (
                <div className="island-feedback" role="status">
                  {feedback}
                </div>
              )}
              {jade && (
                <button
                  className="island-completed-toggle"
                  type="button"
                  aria-pressed={showCompleted}
                  onClick={() => setShowCompleted((value) => !value)}
                >
                  <CheckCheck size={13} />
                  {showCompleted ? "返回待办" : `已完成 ${completed}`}
                </button>
              )}
              <div className="island-footer">
                <span className="island-sync" role="status">
                  {readOnly
                    ? "只读 · 请先处理同步冲突"
                    : syncLabels[workspace.status] || "待办与画布同步"}
                </span>
                <button
                  className="island-close"
                  type="button"
                  aria-label={closeLabel}
                  onClick={onDisable}
                >
                  <X size={13} />
                  {closeText}
                </button>
              </div>
              {desktop && !jade && (
                <p className="island-sync">
                  更新本机代码并重启轻岛，即可使用雾玉双舱和动物奔跑。
                </p>
              )}
            </div>
          </div>
        </Surface>
      </section>
    </div>
  );
}
