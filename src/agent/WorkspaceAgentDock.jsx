import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ArrowUp,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  CircleAlert,
  Clock3,
  CornerDownLeft,
  ListChecks,
  LockKeyhole,
  Maximize2,
  RotateCcw,
  Settings2,
  X,
} from "lucide-react";
import { Calendar } from "../components/ui/calendar.jsx";
import { resolveCaptureTimes } from "../../shared/agent/capture-time";
import { parseCaptureDeadline } from "../../shared/deadline.js";
import { setPageDeadline } from "../canvas/arranged-model.js";
import { blockText } from "../canvas/model.js";
import AgentComingSoon from "./AgentComingSoon.jsx";
import AgentNotebook from "./AgentNotebook.jsx";
import { useWorkspaceDraft } from "./workspace-state.js";
import { localDay, useArrangedCapture } from "./useArrangedCapture.js";
import "./workspace-agent-dock.css";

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
        <p>写下几件事，我来整理待办和截止时间。</p>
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
}) {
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
                已加入未完成清单<small>{item.noteIds.length} 项</small>
              </div>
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
          ) : (
            <p>{item.text}</p>
          )}
        </div>
      )}
    </>
  );
}

export default function WorkspaceAgentDock({
  open,
  onOpen,
  onClose,
  onLocate,
  onTodosAdded,
  preferCapture,
  enabled,
  account,
  canvas,
  page,
  workspace,
  blocked = false,
  request,
  children,
}) {
  const capture = useArrangedCapture({
    account,
    canvas,
    page,
    workspace,
    onTodosAdded,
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
  const busy = enabled && !!capture.job && !capture.job.error;
  const error = enabled && capture.job?.error;
  const compact = open === "capture" && enabled;
  const today = localDay();
  const viewingToday = capture.date === today;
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
  const reveal = () =>
    onOpen(preferCapture && enabled ? "capture" : "workspace");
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
    if (!compact || blocked) setCalendarOpen(false);
    return () => clearTimeout(timer.current);
  }, [compact, blocked, open]);
  useEffect(() => {
    const viewport = window.visualViewport;
    const dock = host.current;
    if (!open || blocked || !viewport || !dock) return;
    // A phone keyboard can shrink the visual viewport without resizing the page.
    const fit = () => {
      const offset = Math.max(
        0,
        window.innerHeight - viewport.height - viewport.offsetTop,
      );
      dock.style.setProperty("--dock-keyboard", offset + "px");
      dock.style.setProperty("--dock-height", viewport.height + "px");
    };
    fit();
    viewport.addEventListener("resize", fit);
    viewport.addEventListener("scroll", fit);
    return () => {
      viewport.removeEventListener("resize", fit);
      viewport.removeEventListener("scroll", fit);
      dock.style.removeProperty("--dock-keyboard");
      dock.style.removeProperty("--dock-height");
    };
  }, [open, blocked]);
  useEffect(() => {
    if (!open || blocked) return;
    function outside(event) {
      if (compact && !host.current?.contains(event.target)) close();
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
      if (calendarOpen) {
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
  }, [open, compact, blocked, close, panelId, calendarOpen]);

  useLayoutEffect(() => {
    const field = writer.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = field.scrollHeight + "px";
  }, [draft, compact, calendarOpen]);
  useLayoutEffect(() => {
    if (compact && log.current)
      log.current.scrollTop = log.current.scrollHeight;
  }, [
    compact,
    calendarOpen,
    capture.historyVersion,
    capture.date,
    capture.targetId,
    busy,
  ]);

  function send() {
    if (capture.submit(draft)) {
      setDraft("");
      writer.current?.focus({ preventScroll: true });
    }
  }
  const sendLabel = busy || error ? "引导本轮" : "发送";
  return (
    <div className="workspace-agent-dock" ref={host} hidden={blocked}>
      <button
        type="button"
        className="workspace-agent-handle"
        ref={handle}
        aria-label={busy ? "Agent 正在整理，可继续引导" : "Agent"}
        aria-haspopup="dialog"
        aria-expanded={!!open}
        aria-controls={open ? panelId : undefined}
        data-busy={busy || undefined}
        data-attention={error ? "true" : undefined}
        onPointerEnter={(event) => {
          if (open || blocked || event.buttons || event.pointerType === "touch")
            return;
          clearTimeout(timer.current);
          timer.current = setTimeout(reveal, 360);
        }}
        onPointerLeave={() => clearTimeout(timer.current)}
        onPointerDown={() => clearTimeout(timer.current)}
        onClick={() => {
          clearTimeout(timer.current);
          if (compact) writer.current?.focus();
          else if (open) close(true);
          else {
            reveal();
            requestAnimationFrame(() =>
              writer.current?.focus({ preventScroll: true }),
            );
          }
        }}
      >
        <PaperMark busy={busy} />
        <span>{busy ? "整理中" : error ? "待处理" : "Agent"}</span>
      </button>
      {compact && (
        <button
          type="button"
          className="capture-backdrop"
          aria-label="返回清单"
          onClick={() => close()}
        />
      )}
      {open && (
        <section
          id={panelId}
          role="dialog"
          aria-label="项目助手"
          className="workspace-agent-panel"
          data-expanded={open === "workspace" && enabled ? "true" : undefined}
          data-capture={compact || undefined}
        >
          <header className="workspace-agent-heading">
            <div className="capture-identity">
              <PaperMark busy={busy} />
              <strong>轻单助手</strong>
            </div>
            <div className="workspace-agent-actions">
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
                  title="排列助手模型与 BYOK"
                  onClick={() => onOpen("settings")}
                >
                  <Settings2 size={16} />
                </button>
              )}
              {enabled && preferCapture && children && (
                <button
                  type="button"
                  className="capture-expand"
                  aria-label={compact ? "完整对话" : "写待办"}
                  title={compact ? "打开完整对话" : "返回排列助手"}
                  onClick={() => onOpen(compact ? "workspace" : "capture")}
                >
                  {compact ? (
                    <Maximize2 size={16} />
                  ) : (
                    <ChevronLeft size={16} />
                  )}
                  <span
                    className={compact ? "capture-screen-reader" : undefined}
                  >
                    {compact ? "完整对话" : "写待办"}
                  </span>
                </button>
              )}
              <button
                type="button"
                aria-label="收起助手"
                title="收起助手 (Esc)"
                onClick={() => close(true)}
              >
                <X size={18} />
              </button>
            </div>
          </header>
          {!enabled ? (
            <AgentComingSoon
              onBack={() => close(true)}
              backLabel={preferCapture ? "返回排列" : "返回画布"}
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
                {!capture.history.length && !busy && !error && (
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
                  />
                ))}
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
                <textarea
                  ref={writer}
                  aria-label={busy ? "补充本轮要求" : "今天的事或问题"}
                  rows={2}
                  maxLength={12000}
                  value={draft}
                  disabled={!capture.targetId}
                  placeholder={
                    busy || error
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
                    title={
                      "待办将加入「" + capture.targetTitle + "」的未完成清单"
                    }
                  >
                    <ListChecks size={16} />
                    <span>{capture.targetTitle}</span>
                    <span aria-hidden="true">/</span>
                    未完成
                  </div>
                  <button
                    type="submit"
                    className="capture-send"
                    aria-label={sendLabel}
                    title={sendLabel}
                    disabled={!draft.trim() || !capture.targetId}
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
                <span className="capture-keys">
                  <CornerDownLeft size={12} />
                  发送<span>Shift + Enter 换行</span>
                </span>
              </footer>
            </>
          )}
        </section>
      )}
    </div>
  );
}
