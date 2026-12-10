import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Bell,
  ArrowUp,
  ArrowUpRight,
  CalendarDays,
  Check,
  Copy,
  FilePlus2,
  ChevronDown,
  ChevronLeft,
  CircleAlert,
  Clock3,
  CornerDownLeft,
  ListChecks,
  LockKeyhole,
  MessagesSquare,
  RotateCcw,
  Settings2,
  X,
} from "lucide-react";
import { Calendar } from "../components/ui/calendar.jsx";
import { resolveCaptureTimes } from "../../shared/agent/capture-time";
import { parseCaptureDeadline } from "../../shared/deadline.js";
import {
  appendPageObjects,
  setPageDeadline,
} from "../canvas/arranged-model.js";
import { blockText, createObject, makeBlock } from "../canvas/model.js";
import AgentComingSoon from "./AgentComingSoon.jsx";
import AgentNotebook from "./AgentNotebook.jsx";
import AgentPanelFrame from "./AgentPanelFrame.jsx";
import AssistantPresence from "./AssistantPresence.jsx";
import { useWorkspaceDraft } from "./workspace-state.js";
import { localDay, useArrangedCapture } from "./useArrangedCapture.js";
import "./workspace-agent-dock.css";
import {
  AssistantReviewContext,
  useAssistantReview,
} from "./useAssistantReview.js";
import ReviewPanel, { ReviewIcon } from "./ReviewPanel.jsx";
import "./assistant-review.css";

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dateFormat = new Intl.DateTimeFormat("zh-CN", {
  month: "long",
  day: "numeric",
});

function PaperMark({ busy = false }) {
  return (
    <span
      aria-hidden="true"
      className="capture-mark"
      data-active={busy || undefined}
    >
      <i />
    </span>
  );
}

function EmptyJournal({ today, onToday }) {
  return (
    <div className="capture-empty">
      <AgentNotebook />
      <h3>{today ? "今天想记点什么？" : "这天还没有随记"}</h3>
      {today ? (
        <p>写下待办，或让我拆子项、改时间、调整顺序。</p>
      ) : (
        <button type="button" onClick={onToday}>
          回到今天
        </button>
      )}
    </div>
  );
}

// Older receipts keep the original messages under the same round ID. Offer a
// repair only for untouched dates. A manually cleared deadline is explicitly null.
function missingWeekTimes(history, taskIndex) {
  const entries = new Map();
  const missing = new Map();
  const eligible = (task) =>
    task && !task.locked && !task.block.done && task.block.dueAt === undefined;
  for (const item of history) {
    if (typeof item.id !== "string" || !Number.isFinite(Date.parse(item.at)))
      continue;
    const round = item.id.split(":")[0];
    if (item.role === "user") {
      if (!entries.has(round)) entries.set(round, []);
      entries.get(round).push(item);
      continue;
    }
    const source = entries.get(round);
    if (
      !Array.isArray(item.noteIds) ||
      !source?.some((e) => /(?:这|本|下)个?(?:周|星期|礼拜)/u.test(e.text))
    )
      continue;
    const tasks = item.noteIds.map((id) => taskIndex.get(id));
    if (!tasks.some(eligible)) continue;
    const zone =
      item.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
      const dates = resolveCaptureTimes(
        source,
        zone,
        tasks.map((t) => ({ title: t ? blockText(t.block) : "" })),
      );
      tasks.forEach((task, index) => {
        if (eligible(task) && dates[index]) {
          missing.set(task.note.id, parseCaptureDeadline(dates[index], zone));
        }
      });
    } catch {
      // A malformed historical entry must not prevent the rest of the journal from opening.
    }
  }
  return missing;
}

function JournalEntry({
  item,
  taskIndex,
  onLocate,
  showTime,
  missingTimes,
  onRestore,
  onSaveText,
}) {
  const [message, setMessage] = useState("");
  const tasks = Array.isArray(item.noteIds)
    ? item.noteIds.map((id) => taskIndex.get(id)).filter(Boolean)
    : [];
  const at = new Date(item.at);
  return (
    <>
      {showTime && Number.isFinite(at.getTime()) && (
        <time dateTime={item.at}>{timeFormat.format(at)}</time>
      )}
      {item.role === "user" ? (
        <p className="capture-user-message">{item.text}</p>
      ) : (
        <div className="capture-answer">
          <PaperMark />
          {tasks.length ? (
            <div className="capture-receipt">
              <div className="capture-saved">
                <Check size={15} strokeWidth={2.4} />
                {item.operations ? "已更新清单" : "已加入未完成清单"}
                <small>{item.noteIds.length} 项</small>
              </div>
              {item.operations && <p className="capture-effect">{item.text}</p>}
              {tasks.map(({ note, block }) => {
                const due = block.dueAt && new Date(block.dueAt);
                const missing = missingTimes.get(note.id);
                const title = blockText(block);
                return (
                  <React.Fragment key={note.id}>
                    <button
                      type="button"
                      className="capture-task"
                      aria-label={"定位待办：" + title}
                      onClick={() => onLocate(note.id)}
                    >
                      <span className="capture-task-info">
                        <span>{title}</span>
                        {due && Number.isFinite(due.getTime()) && (
                          <time dateTime={block.dueAt}>
                            <Clock3 size={12} />
                            {dateFormat.format(due)} {timeFormat.format(due)}
                          </time>
                        )}
                      </span>
                      <ArrowUpRight size={16} aria-hidden="true" />
                    </button>
                    {missing && (
                      <button
                        className="capture-restore-time"
                        type="button"
                        aria-label={"补上截止时间：" + title}
                        onClick={() => onRestore(note.id, block.id, missing)}
                      >
                        <Clock3 size={13} />
                        补上截止时间 · {dateFormat.format(
                          new Date(missing),
                        )}{" "}
                        {timeFormat.format(new Date(missing))}
                      </button>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          ) : item.formatted || item.hits?.length ? (
            <div className="capture-result">
              <p>{item.text}</p>
              {item.hits?.map((hit, i) => (
                <button
                  type="button"
                  className="capture-task"
                  key={i}
                  onClick={() => onLocate(hit.id)}
                >
                  <span className="capture-task-info">
                    <small>{hit.project}</small>
                    <span>
                      {hit.done ? "✓ " : ""}
                      {hit.title}
                    </span>
                  </span>
                  <ArrowUpRight size={16} />
                </button>
              ))}
              {item.formatted && (
                <div className="capture-result-actions">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(item.text);
                        setMessage("已复制");
                      } catch {
                        setMessage("未获得剪贴板权限，请选中文字复制。");
                      }
                    }}
                  >
                    <Copy size={14} />
                    复制文字
                  </button>
                  <button
                    type="button"
                    onClick={() => setMessage(onSaveText(item))}
                  >
                    <FilePlus2 size={14} />
                    另存为便签
                  </button>
                </div>
              )}
              {message && <small role="status">{message}</small>}
            </div>
          ) : (
            <p>{item.text}</p>
          )}
        </div>
      )}
    </>
  );
}

export default function WorkspaceAgentDock({
  anchor,
  pages,
  onComplete,
  onToast,
  open,
  onOpen,
  onClose,
  onLocate,
  onTodosAdded,
  onProjectCreated,
  workspaceActions,
  taskAPI,
  target,
  clearTarget,
  arranged,
  enabled,
  account,
  canvas,
  page,
  workspace,
  blocked = false,
  request,
  children,
}) {
  const inbox = useAssistantReview({
    account,
    canvas,
    enabled,
    pages,
    objects: workspace.state?.objects,
  });
  const capture = useArrangedCapture({
    account,
    canvas,
    page,
    pages,
    workspace,
    onTodosAdded,
    onProjectCreated,
    workspaceActions,
    inbox,
    taskAPI,
    target,
    onClose,
    onLocate,
    isPanelOpen: open === "capture",
    enabled,
    request,
  });
  const draftKey = JSON.stringify([
    "arranged-capture",
    account,
    canvas,
    capture.targetId,
  ]);
  const [draft, setDraft] = useWorkspaceDraft(
    draftKey,
    "",
    enabled && !!capture.targetId,
  );
  const panelId = useId(),
    host = useRef(null),
    handle = useRef(null);
  const timer = useRef(null),
    log = useRef(null),
    writer = useRef(null);
  const dateButton = useRef(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const review = enabled && capture.job?.review;
  const waiting = enabled && capture.job?.awaitingReply;
  const busy =
    enabled && !!capture.job && !capture.job.error && !review && !waiting;
  const focusTask =
    target?.pageId === page?.id && target
      ? page?.tasks.find((t) => t.key === target.id)
      : null;
  const error = enabled && capture.job?.error;
  const compact = open === "capture" && enabled;
  const reminders = open === "reminders" && enabled;
  const openedByHover = useRef(false);
  const unread = inbox.unread.length;
  const today = localDay();
  const viewingToday = capture.date === today;
  useEffect(() => {
    if (compact && focusTask && !capture.job)
      writer.current?.focus({ preventScroll: true });
  }, [compact, target?.id]);
  const selectedDate = new Date(capture.date + "T12:00");
  const taskIndex = useMemo(() => {
    const index = new Map();
    if (compact && onLocate) {
      for (const task of page?.tasks || []) {
        if (!index.has(task.note.id)) index.set(task.note.id, task);
      }
    }
    return index;
  }, [compact, page?.tasks, onLocate]);
  const missingTimes = useMemo(
    () =>
      compact && !workspace.readOnly
        ? missingWeekTimes(capture.history, taskIndex)
        : new Map(),
    [compact, capture.history, taskIndex, workspace.readOnly],
  );
  function saveText(item) {
    if (
      !page ||
      capture.targetId !== page.id ||
      workspace.readOnly ||
      taskAPI?.current?.canApplyAssistant?.() === false
    )
      return "请回到原项目并结束编辑后再保存。";
    const id = "text-" + item.id.split(":")[0];
    if (workspace.current.current.objects.some((o) => o.id === id))
      return "已保存过这份文字。";
    const note = {
      ...createObject(canvas, "note"),
      id,
      noteKind: "text",
      blocks: item.text.split("\n").map((line) => makeBlock(line)),
    };
    workspace.update((state) =>
      appendPageObjects(state, canvas, page.id, [note]),
    );
    if (!workspace.current.current.objects.some((o) => o.id === id))
      return "便签未保存，请检查项目锁定及同步状态。";
    onTodosAdded?.(page.id, [id]);
    return "已另存为文字便签，原待办保留。";
  }
  function restoreDeadline(noteId, blockId, dueAt) {
    if (!page || workspace.readOnly) return;
    workspace.update((state) => {
      const original = state.objects
        .find((note) => note.id === noteId)
        ?.blocks?.find((b) => b.id === blockId);
      if (!original || original.done || original.dueAt !== undefined)
        return state;
      return setPageDeadline(state, canvas, page.id, noteId, blockId, dueAt);
    });
  }
  const reveal = () => onOpen(enabled ? "capture" : "workspace");
  const close = useCallback(
    (restoreFocus = false) => {
      clearTimeout(timer.current);
      onClose();
      if (restoreFocus)
        requestAnimationFrame(() =>
          handle.current?.focus({ preventScroll: true }),
        );
    },
    [onClose],
  );

  function showDate(date) {
    if (!date) return;
    capture.setDate(localDay(date));
    setCalendarOpen(false);
    requestAnimationFrame(() =>
      dateButton.current?.focus({ preventScroll: true }),
    );
  }

  useEffect(() => {
    clearTimeout(timer.current);
    if (!compact || blocked) {
      setCalendarOpen(false);
      setExamplesOpen(false);
    }
    return () => clearTimeout(timer.current);
  }, [compact, blocked, open]);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    const dock = host.current;
    if (!open || blocked || !dock) return;
    // A phone keyboard can shrink the visual viewport without resizing the page.
    const fit = () => {
      const height = viewport?.height ?? window.innerHeight;
      const offset = Math.max(
        0,
        window.innerHeight - height - (viewport?.offsetTop ?? 0),
      );
      dock.style.setProperty("--dock-keyboard", offset + "px");
      dock.style.setProperty("--dock-height", height + "px");
      if (anchor) {
        const rect = anchor.getBoundingClientRect();
        const top = Math.max(8, Math.min(rect.bottom + 10, height - 330));
        dock.style.setProperty("--agent-anchor-top", top + "px");
        dock.style.setProperty(
          "--agent-anchor-x",
          rect.left + rect.width / 2 + "px",
        );
      } else {
        dock.style.removeProperty("--agent-anchor-top");
        dock.style.removeProperty("--agent-anchor-x");
      }
    };
    fit();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    if (anchor) observer?.observe(anchor);
    window.addEventListener("resize", fit);
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", fit);
      viewport?.removeEventListener("resize", fit);
      viewport?.removeEventListener("scroll", fit);
      // The departing surface uses its last anchor until the exit finishes.
    };
  }, [open, blocked, anchor]);
  useEffect(() => {
    if (!open || blocked) return;
    function outside(event) {
      if (
        (compact || reminders) &&
        !host.current?.contains(event.target) &&
        !handle.current?.contains(event.target)
      )
        close();
    }
    function escape(event) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229
      )
        return;
      const dialog = event.target.closest?.('[role="dialog"]');
      if (dialog && dialog.id !== panelId) return;
      event.preventDefault();
      if (examplesOpen) setExamplesOpen(false);
      else if (calendarOpen) {
        setCalendarOpen(false);
        dateButton.current?.focus();
      } else close(true);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [
    open,
    compact,
    reminders,
    blocked,
    close,
    panelId,
    calendarOpen,
    examplesOpen,
  ]);

  useLayoutEffect(() => {
    const field = writer.current;
    if (!field) return;
    const fit = () => {
      field.style.height = "auto";
      field.style.height = field.scrollHeight + "px";
    };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    let width = field.clientWidth;
    const observer = new ResizeObserver(() => {
      if (width === field.clientWidth) return;
      width = field.clientWidth;
      fit();
    });
    observer.observe(field);
    return () => observer.disconnect();
  }, [draft, compact, calendarOpen]);
  useLayoutEffect(() => {
    if (compact && log.current) {
      const menu = log.current.querySelector(".capture-examples");
      const end = log.current.scrollHeight - log.current.clientHeight;
      log.current.scrollTop = menu
        ? Math.min(
            end,
            log.current.scrollTop +
              menu.getBoundingClientRect().top -
              log.current.getBoundingClientRect().top -
              12,
          )
        : end;
    }
  }, [
    compact,
    calendarOpen,
    capture.historyVersion,
    capture.date,
    capture.targetId,
    busy,
    review,
    examplesOpen,
  ]);

  function send() {
    if (capture.submit(draft)) {
      setDraft("");
      setExamplesOpen(false);
      clearTarget?.();
      writer.current?.focus({ preventScroll: true });
    }
  }
  const sendLabel = waiting ? "回复助手" : busy || error ? "引导本轮" : "发送";
  const showReminders = () => onOpen("reminders");
  const attention = busy || review || error || waiting;
  const entry = (
    <div className="workspace-agent-dock agent-top-entry">
      <button
        type="button"
        className="workspace-agent-handle"
        disabled={blocked}
        ref={handle}
        aria-label={
          busy
            ? "Agent 正在整理，可继续引导"
            : unread
              ? "轻单助手，" + unread + " 条未读提醒"
              : "Agent"
        }
        title={unread ? undefined : "轻单助手"}
        aria-haspopup="dialog"
        aria-expanded={!!open}
        aria-controls={open ? panelId : undefined}
        data-busy={busy || undefined}
        data-unread={unread || undefined}
        data-attention={error || review || waiting ? "true" : undefined}
        onPointerEnter={(event) => {
          if (
            open ||
            unread ||
            blocked ||
            event.buttons ||
            event.pointerType === "touch"
          )
            return;
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            openedByHover.current = true;
            reveal();
          }, 360);
        }}
        onPointerLeave={() => clearTimeout(timer.current)}
        onPointerDown={() => clearTimeout(timer.current)}
        onClick={() => {
          clearTimeout(timer.current);
          if (compact && openedByHover.current) writer.current?.focus();
          else if (open) close(true);
          else if (unread && !attention) showReminders();
          else {
            reveal();
            requestAnimationFrame(() =>
              writer.current?.focus({ preventScroll: true }),
            );
          }
          openedByHover.current = false;
        }}
      >
        <PaperMark busy={busy} />
        <span className="ar-brand">
          {busy
            ? "整理中"
            : review
              ? "待确认"
              : waiting
                ? "待补充"
                : error
                  ? "待处理"
                  : "轻单助手"}
        </span>
        {!!unread && (
          <span className="ar-unread">
            <i />
            {unread}
            <span>条新提醒</span>
          </span>
        )}
        <ChevronDown className="ar-down" size={14} />
      </button>
      {!open && !blocked && !!unread && (
        <div className="ar-peek" role="status">
          <span>
            {inbox.unread[0].page.title} · {unread} 条新提醒
          </span>
          <strong>
            {inbox.unread[0].reason === "morning"
              ? "开工概览"
              : inbox.unread[0].reason === "evening"
                ? "收工前回顾"
                : inbox.unread[0].title}
          </strong>
        </div>
      )}
    </div>
  );
  return (
    <AssistantReviewContext.Provider value={inbox}>
      <AssistantPresence
        host={host}
        hidden={blocked}
        view={open}
        enabled={enabled}
        entry={anchor ? createPortal(entry, anchor) : entry}
      >
        {(compact || reminders) && (
          <button
            type="button"
            className="capture-backdrop"
            aria-label="返回清单"
            onClick={() => close()}
          />
        )}
        {reminders ? (
          <ReviewPanel
            panelId={panelId}
            account={account}
            canvas={canvas}
            workspace={workspace}
            taskAPI={taskAPI}
            focusTask={target?.follow ? focusTask : null}
            clearTarget={clearTarget}
            onClose={close}
            onLocate={onLocate}
            onChat={reveal}
            onTodosAdded={onTodosAdded}
            onComplete={onComplete}
            onToast={onToast}
          />
        ) : (
          open && (
            <AgentPanelFrame
              id={panelId}
              compact={compact}
              expanded={enabled && !compact}
              heading={
                <>
                  <PaperMark busy={busy} />
                  <strong>轻单助手</strong>
                </>
              }
              onClose={() => close(true)}
              actions={
                <>
                  {enabled && (
                    <ReviewIcon
                      label={
                        "待办提醒" + (unread ? "，" + unread + " 条未读" : "")
                      }
                      onClick={showReminders}
                    >
                      <Bell size={16} />
                      {!!unread && <i className="ar-dot" />}
                    </ReviewIcon>
                  )}
                  {compact && (
                    <button
                      className="capture-day"
                      type="button"
                      ref={dateButton}
                      title="查看其他日期的随记"
                      aria-label={"查看哪天的随记，当前为 " + capture.date}
                      aria-expanded={calendarOpen}
                      onClick={() => setCalendarOpen((value) => !value)}
                    >
                      <CalendarDays size={15} />
                      {viewingToday ? "今天" : dateFormat.format(selectedDate)}
                      <ChevronDown size={13} />
                    </button>
                  )}
                  {compact && children && (
                    <button
                      type="button"
                      aria-label="助手模型设置"
                      title="轻单助手模型与 BYOK"
                      onClick={() => onOpen("settings")}
                    >
                      <Settings2 size={16} />
                    </button>
                  )}
                  {enabled && children && (
                    <button
                      type="button"
                      aria-label={compact ? "完整对话" : "写待办"}
                      title={compact ? "打开完整对话" : "返回轻单助手"}
                      onClick={() => onOpen(compact ? "workspace" : "capture")}
                    >
                      {compact ? (
                        <MessagesSquare size={16} />
                      ) : (
                        <ChevronLeft size={16} />
                      )}
                      <span
                        className={
                          compact ? "capture-screen-reader" : undefined
                        }
                      >
                        {compact ? "完整对话" : "写待办"}
                      </span>
                    </button>
                  )}
                </>
              }
            >
              {!enabled ? (
                <AgentComingSoon
                  onBack={() => close(true)}
                  backLabel={arranged ? "返回排列" : "返回画布"}
                />
              ) : open === "workspace" ? (
                children
              ) : calendarOpen ? (
                <div className="capture-calendar">
                  <Calendar
                    mode="single"
                    autoFocus
                    required
                    selected={selectedDate}
                    defaultMonth={selectedDate}
                    endMonth={new Date()}
                    disabled={{ after: new Date() }}
                    onSelect={showDate}
                  />
                  <button type="button" onClick={() => showDate(new Date())}>
                    回到今天
                  </button>
                </div>
              ) : (
                <>
                  <div
                    className="capture-log"
                    ref={log}
                    role="log"
                    aria-label="随记与回复"
                    aria-live="polite"
                  >
                    {!capture.history.length &&
                      !busy &&
                      !waiting &&
                      !error &&
                      !review &&
                      !examplesOpen && (
                        <EmptyJournal
                          today={viewingToday}
                          onToday={() => showDate(new Date())}
                        />
                      )}
                    {capture.history.map((item, i, items) => (
                      <JournalEntry
                        key={item.id}
                        item={item}
                        showTime={
                          !i ||
                          Date.parse(item.at) - Date.parse(items[i - 1].at) >=
                            300000
                        }
                        taskIndex={taskIndex}
                        onLocate={onLocate}
                        missingTimes={missingTimes}
                        onRestore={restoreDeadline}
                        onSaveText={saveText}
                      />
                    ))}
                    {examplesOpen && !capture.job && (
                      <section
                        className="capture-examples"
                        aria-label="清单操作示例"
                      >
                        <strong>右键待办，选「交给助手」可指定目标</strong>
                        <small>点一条例子放入输入框，修改后再发送。</small>
                        {(focusTask
                          ? [
                              "添加子待办：确认场地、核对清单",
                              "这个任务半小时后问我一次进度",
                              "截止时间改到周五下午三点",
                              "追加备注：带两份文件",
                              "把这条移为独立待办",
                              "完成",
                              "打开常用清单",
                            ]
                          : [
                              "新建灵感板「春季拍摄」",
                              "把未完成待办整理成编号文字",
                              "全局搜索「拍摄」",
                              "所有项目的未完成待办都延期两天",
                              "把「写脚本」移到灵感板「春季拍摄」",
                              "新建待办「准备拍摄」，子待办：选场地、写脚本",
                              "给「准备拍摄」添加子待办：确认服装、核对器材",
                              "把「写脚本」移到「客户交付」下面",
                              "把「准备拍摄」的未完成子待办都延期两天",
                              "按截止时间排序",
                              "列出已完成待办",
                              "从回收站恢复「核对器材」",
                              "帮助",
                            ]
                        ).map((text) => (
                          <button
                            type="button"
                            key={text}
                            onClick={() => {
                              setDraft(text);
                              setExamplesOpen(false);
                              writer.current?.focus();
                            }}
                          >
                            {text}
                            <ArrowUpRight size={14} />
                          </button>
                        ))}
                      </section>
                    )}
                    {busy && (
                      <div className="capture-thinking" role="status">
                        <span aria-hidden="true">
                          <i />
                          <i />
                          <i />
                        </span>
                        正在整理，可以继续补充
                      </div>
                    )}
                    {waiting && (
                      <section className="capture-review" aria-label="等待补充">
                        {!capture.history.some(
                          (item) =>
                            item.id ===
                            capture.job.id +
                              ":question:" +
                              capture.job.entries.length,
                        ) && <p>{capture.job.questions.at(-1)?.text}</p>}
                        <div className="capture-review-actions">
                          <button type="button" onClick={capture.cancel}>
                            取消本轮
                          </button>
                        </div>
                      </section>
                    )}
                    {review && (
                      <section
                        className="capture-review"
                        aria-label="核对清单操作"
                      >
                        <div className="capture-review-head">
                          <ListChecks size={16} />
                          <strong>
                            {review.choice
                              ? "请选择目标待办"
                              : "请核对操作范围"}
                          </strong>
                        </div>
                        <small>
                          {review.scope ?? capture.targetTitle} · 暂未执行
                        </small>
                        {review.choice ? (
                          <>
                            <p>{review.choice.name}</p>
                            {review.choice.options.map((t, i) => (
                              <button
                                type="button"
                                key={t.id}
                                onClick={() => capture.choose(t.id)}
                                className="capture-choice"
                              >
                                {i + 1}. {t.label}
                              </button>
                            ))}
                          </>
                        ) : (
                          <ul>
                            {review.lines.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        )}
                        <div className="capture-review-actions">
                          <button
                            type="button"
                            disabled={capture.committing}
                            onClick={capture.cancel}
                          >
                            取消
                          </button>
                          {!review.choice && (
                            <button
                              type="button"
                              disabled={capture.committing}
                              onClick={capture.approve}
                            >
                              {capture.committing ? "处理中…" : "确认执行"}
                            </button>
                          )}
                        </div>
                      </section>
                    )}
                    {error && (
                      <div className="capture-error" role="alert">
                        <CircleAlert size={16} />
                        <div>
                          <p>
                            {capture.connection?.message ||
                              "上次整理失败。" + error}
                          </p>
                          <div className="capture-recovery">
                            <button type="button" onClick={capture.retry}>
                              <RotateCcw size={13} />
                              重试
                            </button>
                            {!capture.job.plan && (
                              <button
                                type="button"
                                onClick={capture.checkConnection}
                                disabled={capture.connection?.checking}
                                title="只查询当前服务的模型列表"
                              >
                                {capture.connection?.checking
                                  ? "检查中…"
                                  : "检查连接"}
                              </button>
                            )}
                            <button type="button" onClick={capture.finish}>
                              仅保留原话
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                    {capture.notice &&
                      !error &&
                      !capture.history.some(
                        (item) => item.text === capture.notice,
                      ) && (
                        <p className="capture-status" role="status">
                          {capture.notice}
                        </p>
                      )}
                  </div>
                  <form
                    className="capture-composer"
                    onSubmit={(event) => {
                      event.preventDefault();
                      send();
                    }}
                  >
                    {focusTask && !capture.job && (
                      <div className="capture-focus">
                        <span>已选 · {blockText(focusTask.block)}</span>
                        <button
                          type="button"
                          aria-label="取消引用待办"
                          onClick={clearTarget}
                        >
                          <X size={14} />
                        </button>
                      </div>
                    )}
                    <textarea
                      ref={writer}
                      aria-label={
                        busy || waiting ? "补充本轮要求" : "今天的事或问题"
                      }
                      rows={2}
                      maxLength={12000}
                      value={draft}
                      disabled={!capture.targetId || capture.committing}
                      placeholder={
                        focusTask && !capture.job
                          ? "比如：添加子待办：核对附件、发送邮件"
                          : waiting
                            ? "直接回答上面的问题…"
                            : review
                              ? "继续补充，或在上方确认…"
                              : busy || error
                                ? "继续补充，或改一下截止时间…"
                                : "记一件事，或问个问题…"
                      }
                      onChange={(event) => setDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          !event.shiftKey &&
                          !event.nativeEvent.isComposing &&
                          event.keyCode !== 229
                        ) {
                          event.preventDefault();
                          send();
                        }
                      }}
                    />
                    <div className="capture-compose-actions">
                      <div
                        className="capture-destination"
                        title={"操作范围为「" + capture.targetTitle + "」"}
                      >
                        <ListChecks size={16} />
                        <span>{capture.targetTitle}</span>
                        <span aria-hidden="true">/</span>
                        当前清单
                      </div>
                      <button
                        type="submit"
                        className="capture-send"
                        aria-label={sendLabel}
                        title={sendLabel}
                        disabled={
                          !draft.trim() ||
                          !capture.targetId ||
                          capture.committing
                        }
                      >
                        {(busy || error) && <span>补充</span>}
                        <ArrowUp size={18} strokeWidth={2.2} />
                      </button>
                    </div>
                  </form>
                  <footer className="capture-foot">
                    <span>
                      <LockKeyhole size={12} />
                      随记仅自己可见
                    </span>
                    {!capture.job && !draft && (
                      <button
                        type="button"
                        className="capture-show-examples"
                        aria-expanded={examplesOpen}
                        onClick={() => setExamplesOpen((v) => !v)}
                      >
                        {examplesOpen ? "收起示例" : "操作示例"}
                      </button>
                    )}
                    <span className="capture-keys">
                      <CornerDownLeft size={12} />
                      发送<span>Shift + Enter 换行</span>
                    </span>
                  </footer>
                </>
              )}
            </AgentPanelFrame>
          )
        )}
      </AssistantPresence>
    </AssistantReviewContext.Provider>
  );
}
