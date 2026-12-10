import React, { useContext, useEffect, useMemo, useState } from "react";
import {
  AlarmClockPlus,
  ArrowUpRight,
  Bell,
  Check,
  CheckCheck,
  ChevronLeft,
  Clock3,
  Inbox,
  ListTree,
  Mail,
  MailOpen,
  MessageCircleQuestion,
  NotebookPen,
  PenLine,
  RefreshCw,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { addArrangedTodos, captureNoteId } from "../canvas/arranged-model.js";
import { blockText } from "../canvas/model.js";
import { AssistantReviewContext } from "./useAssistantReview.js";
import AgentPanelFrame from "./AgentPanelFrame.jsx";
import ReviewSettings, { clockLabel } from "./ReviewSettings.jsx";
import { reviewAdvice } from "./review-advice.js";
import { taskEstimate, stepKey } from "./task-breakdown.js";
import { useLibrary } from "../assessment/useAssessment.js";
import { describeTask } from "../assessment/rules.js";

export function ReviewIcon({ label, onClick, children, disabled = false }) {
  return (
    <button
      className="ar-icon"
      type="button"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
export default function ReviewPanel({
  panelId,
  account,
  canvas,
  workspace,
  taskAPI,
  focusTask,
  onClose,
  onLocate,
  onOpenJournal,
  fullConversation,
  conversation,
  composer,
  scrollRef,
  onTodosAdded,
  onComplete,
  onToast,
  clearTarget,
}) {
  const review = useContext(AssistantReviewContext);
  const { items, unread, data, error, working, request } = review;
  const projects = useMemo(
    () => [...new Set(items.map((item) => item.page.id))],
    [items],
  );
  const library = useLibrary(account, canvas, projects);
  const estimateFor = (n) => taskEstimate(n.task, n.page.id, library, taskAPI);
  const ratingsReady = library.ready || !!library.error;
  const [view, setView] = useState(focusTask ? "follow" : "today");
  const [filter, setFilter] = useState("all");
  const [detail, setDetail] = useState(null);
  const [notice, setNotice] = useState("");
  const [minutes, setMinutes] = useState(15);
  const [now, setNow] = useState(Date.now);
  const later = items.filter((n) => n.until);
  const current = items.filter((n) => !n.until);
  const subset =
    filter === "later" ? later : filter === "unread" ? unread : current;
  const home = () => {
    setView("today");
    setNotice("");
    setDetail(null);
    if (focusTask) clearTarget?.();
  };
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(tick);
  }, []);
  useEffect(() => {
    const escape = (e) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !e.isComposing &&
        !document.getElementById(panelId)?.closest("[inert]") &&
        view !== "today"
      ) {
        e.preventDefault();
        home();
      }
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [view, focusTask, panelId]);
  const read = (n, value = true) => {
    if (!n.until && n.read !== value)
      void request("read", { id: n.id, read: value });
  };
  const locate = (n) => {
    read(n);
    onLocate(n.noteId);
  };
  const alive = (n) => items.find((i) => i.id === n.id);
  const writable = (n) =>
    !workspace.readOnly &&
    !n.task.locked &&
    taskAPI?.current?.canApplyAssistant?.() !== false;
  const schedule = async (t, delay) => {
    if (
      await request("follow", {
        taskId: t.key,
        noteId: t.note.id,
        minutes: delay,
      })
    ) {
      setView("history");
      setFilter("later");
      setNotice(delay + " 分钟后会在这里询问进度。");
      clearTarget?.();
    }
  };
  const done = (n) => {
    const complete = () => {
      if (!n.task.article)
        return onComplete(
          n.page.id,
          { noteId: n.noteId, taskId: n.taskId },
          true,
        );
      const find = () =>
        workspace.current.current.objects
          .find((o) => o.id === n.noteId)
          ?.blocks?.find((b) => b.id === n.taskId);
      if (!find() || find().done) return false;
      workspace.toggleBlock(n.noteId, n.taskId);
      return find()?.done;
    };
    if (!writable(n) || !complete()) {
      setNotice("无法完成，请检查是否正在编辑、已锁定或已移出清单。");
      return;
    }
    setDetail(null);
    setView("today");
    setNotice("已完成，后续不再提醒。");
  };
  function addChildren() {
    const n = alive(detail.item);
    if (
      !n ||
      !writable(n) ||
      n.title !== detail.item.title ||
      n.page.id !== detail.item.page.id ||
      !ratingsReady ||
      describeTask(n.task).revision !== detail.revision ||
      reviewAdvice(n, data, now, estimateFor(n)).steps.length === 0
    ) {
      setNotice("待办或难度评估有变化，请返回提醒重新核对。");
      return;
    }
    const round = crypto.randomUUID();
    const entries = detail.steps
      .filter((step) => step.selected)
      .map((step) => ({
        title: step.title.trim(),
        detail: step.detail.trim(),
        parentTaskId: n.taskId,
      }));
    const existing = new Set([stepKey(n.title)]);
    for (const task of n.page.tasks) {
      if (task.block.parentTaskId === n.taskId)
        existing.add(stepKey(blockText(task.block)));
    }
    const added = entries.map((entry) => stepKey(entry.title));
    if (
      !entries.length ||
      added.some((key) => !key || existing.has(key)) ||
      new Set(added).size !== added.length
    ) {
      setNotice("请检查子待办标题，去掉空白或重复步骤。");
      return;
    }
    try {
      if (!addArrangedTodos(workspace, canvas, n.page.id, entries, round))
        throw Error("未能加入子待办");
      read(n);
      onClose();
      onTodosAdded?.(
        n.page.id,
        entries.map((_, i) => captureNoteId(round, i)),
      );
      onLocate(n.noteId);
      onToast?.("已加入 " + entries.length + " 个子待办，可以在清单中撤销。");
    } catch (e) {
      setNotice(e.message);
    }
  }
  function show(n, kind) {
    const advice = reviewAdvice(n, data, now, estimateFor(n));
    if (kind === "split" && (!ratingsReady || !advice.steps.length)) return;
    read(n);
    setDetail({
      item: n,
      revision: describeTask(n.task).revision,
      steps: advice.steps.map((step) => ({ ...step, selected: true })),
      draft: advice.draft,
    });
    setNotice("");
    setView(kind);
  }
  function editStep(index, patch) {
    setNotice("");
    setDetail((current) => ({
      ...current,
      steps: current.steps.map((step, i) =>
        i === index ? { ...step, ...patch } : step,
      ),
    }));
  }
  function renderItem(n, index) {
    const estimate = ratingsReady ? estimateFor(n) : null;
    const d = reviewAdvice(n, data, now, estimate);
    const urgent = n.reason === "late" || n.reason === "soon";
    const follow = n.reason === "follow" && !n.until;
    const canSplit = ratingsReady && d.steps.length > 0;
    const overview =
      (n.reason === "morning" || n.reason === "evening") && !d.copy;
    const showActions = follow || canSplit || d.communication;
    return (
      <article className="ar-item" data-kind={n.reason} key={n.id}>
        <div className="ar-between">
          <span className="ar-tag">
            {!n.read && !n.until && <i />}
            {n.until ? (
              <AlarmClockPlus />
            ) : follow ? (
              <MessageCircleQuestion />
            ) : urgent ? (
              <Clock3 />
            ) : (
              <ListTree />
            )}
            {n.until ? clockLabel(n.until, data.zone) + " 再问进度" : d.tag}
            {!overview &&
              !n.until &&
              d.detail &&
              n.reason !== "late" &&
              " · " + d.detail}
            {!n.until && n.reason === "late" && d.detail.replace("已超时", "")}
          </span>
          {n.until ? (
            <button
              className="ar-text"
              type="button"
              onClick={() => request("cancel", { id: n.id })}
            >
              取消跟进
            </button>
          ) : (
            <div className="ar-between">
              {!overview && !showActions && (
                <ReviewIcon
                  label="15 分钟后问我"
                  disabled={working}
                  onClick={() => schedule(n.task, 15)}
                >
                  <AlarmClockPlus />
                </ReviewIcon>
              )}
              <ReviewIcon
                label={n.read ? "标为未读" : "标为已读"}
                onClick={() => read(n, !n.read)}
              >
                {n.read ? <Mail /> : <MailOpen />}
              </ReviewIcon>
            </div>
          )}
        </div>
        {!overview && (
          <button
            type="button"
            className="ar-title"
            title={"定位到「" + n.page.title + "」"}
            onClick={() => locate(n)}
          >
            {n.title}
            <ArrowUpRight />
          </button>
        )}
        {view === "history" && (
          <div className="ar-hint">
            {!overview && n.page.title + " · "}
            {clockLabel(n.at, data.zone)}
          </div>
        )}
        {!n.until && (
          <>
            {d.status && <p className="ar-advice">{d.status}</p>}
            {d.copy && <p className="ar-advice">{d.copy}</p>}
            {!overview && showActions && (
              <div className="ar-actions">
                {follow && (
                  <button
                    type="button"
                    className="ar-primary"
                    disabled={!writable(n)}
                    onClick={() => done(n)}
                  >
                    <Check />
                    已完成
                  </button>
                )}
                {d.communication ? (
                  <button
                    type="button"
                    className={index || follow ? "ar-secondary" : "ar-primary"}
                    onClick={() => show(n, "draft")}
                  >
                    <PenLine />
                    帮我写说明
                  </button>
                ) : canSplit ? (
                  <button
                    type="button"
                    className={index || follow ? "ar-secondary" : "ar-primary"}
                    disabled={!writable(n)}
                    onClick={() => show(n, "split")}
                  >
                    <ListTree />
                    智能拆解
                  </button>
                ) : null}
                <button
                  className="ar-text"
                  type="button"
                  disabled={working}
                  onClick={() => schedule(n.task, 15)}
                >
                  <AlarmClockPlus />
                  15 分钟后问我
                </button>
              </div>
            )}
          </>
        )}
      </article>
    );
  }
  const titles = {
    settings: "检查与提醒",
    history: "提醒收件箱",
    split: "智能拆解",
    draft: "发送说明草稿",
    follow: "约个时间跟进",
  };
  const fresh = view === "today";
  const listing = fresh || view === "history";
  const list = fresh ? unread : subset;
  const greeting =
    new Date(now).getHours() < 12
      ? "上午好"
      : new Date(now).getHours() < 18
        ? "下午好"
        : "晚上好";
  return (
    <AgentPanelFrame
      id={panelId}
      compact
      label="轻单助手"
      className="ar-window"
      onClose={() => onClose(true)}
      heading={
        <>
          {fresh ? (
            <span className="ar-sun">
              <Sun />
            </span>
          ) : (
            <ReviewIcon label="返回提醒" onClick={home}>
              <ChevronLeft />
            </ReviewIcon>
          )}
          <h3>
            {fresh
              ? unread.some((n) => n.reason === "follow")
                ? "确认一下进度"
                : greeting +
                  (unread.length ? "，有 " + unread.length + " 条提醒" : "")
              : titles[view]}
          </h3>
        </>
      }
      actions={
        <>
          {fresh && (
            <ReviewIcon
              label="全部提醒"
              onClick={() => {
                setFilter("all");
                setView("history");
                setNotice("");
              }}
            >
              <Inbox />
            </ReviewIcon>
          )}
          {listing && (
            <ReviewIcon
              label="检查与提醒设置"
              onClick={() => {
                setNotice("");
                setView("settings");
              }}
            >
              <SlidersHorizontal />
            </ReviewIcon>
          )}
          {listing && (
            <div className="ar-workspace-tools" data-home={fresh || undefined}>
              <ReviewIcon label="查看随记" onClick={onOpenJournal}>
                <NotebookPen />
              </ReviewIcon>
              {fullConversation}
            </div>
          )}
        </>
      }
    >
      {listing && (
        <div className="ar-between ar-meta">
          {fresh ? (
            <>
              <span className="ar-hint">
                {data?.checked
                  ? clockLabel(data.checked, data.zone) +
                    " 检查了 " +
                    data.count +
                    " 项待办"
                  : data && !data.settings.enabled
                    ? "主动检查已暂停"
                    : data?.next
                      ? "下次 " + clockLabel(data.next, data.zone)
                      : "暂未检查"}
              </span>
              <ReviewIcon
                label="立即检查"
                disabled={working}
                onClick={async () => {
                  setNotice("");
                  if (await request("check"))
                    setNotice("检查完成，相同风险不会重复提醒。");
                }}
              >
                <RefreshCw className={working ? "spin" : ""} />
              </ReviewIcon>
            </>
          ) : (
            <div className="ar-filter">
              {[
                ["all", "全部"],
                ["unread", "未读 " + unread.length],
                ["later", "稍后 " + later.length],
              ].map(([key, label]) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={filter === key}
                  onClick={() => {
                    setFilter(key);
                    setNotice("");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          {!!unread.length && (
            <button
              className="ar-text"
              type="button"
              onClick={() => request("readAll")}
            >
              <CheckCheck />
              全部已读
            </button>
          )}
        </div>
      )}
      <div
        className="ar-scroll"
        key={view}
        ref={listing ? scrollRef : undefined}
      >
        {view !== "settings" && error && (
          <div className="ar-problem" role="alert">
            {error}
            <button type="button" onClick={() => request()}>
              重试
            </button>
          </div>
        )}
        {notice && (
          <div className="ar-notice" role="status">
            {notice}
          </div>
        )}
        {listing && list.length > 0 && (
          <section aria-label="待办提醒列表">{list.map(renderItem)}</section>
        )}
        {listing && list.length === 0 && (!fresh || !conversation) && (
          <div className="ar-empty">
            <Bell />
            <strong>
              {!data
                ? "正在同步提醒…"
                : filter === "later" && !fresh
                  ? "还没有约好的跟进"
                  : "暂时没有新提醒"}
            </strong>
            {later.length > 0 && fresh ? (
              <button
                className="ar-text"
                type="button"
                onClick={() => {
                  setView("history");
                  setFilter("later");
                }}
              >
                查看 {later.length} 条稍后跟进
              </button>
            ) : (
              <p className="ar-hint">
                {data?.next
                  ? "下次检查或跟进 " + clockLabel(data.next, data.zone)
                  : "有新的进展需要关注时，会在这里提醒你。"}
              </p>
            )}
          </div>
        )}
        {listing && conversation}
        {view === "settings" && <ReviewSettings compact onDone={home} />}
        {view === "follow" && focusTask && (
          <div className="ar-detail">
            <strong>{blockText(focusTask.block)}</strong>
            <p className="ar-hint">
              在约好的时间询问进度。提前完成就不再打扰。
            </p>
            <div className="ar-actions">
              {[5, 15, 30, 60].map((n) => (
                <button
                  className="ar-secondary"
                  type="button"
                  key={n}
                  onClick={() => setMinutes(n)}
                >
                  {n} 分钟
                </button>
              ))}
            </div>
            <label>
              在{" "}
              <input
                type="number"
                aria-label="跟进间隔（分钟）"
                min="1"
                max="1440"
                value={minutes}
                onChange={(e) =>
                  setMinutes(
                    e.target.value === "" ? "" : Number(e.target.value),
                  )
                }
              />{" "}
              分钟后
            </label>
            <button
              className="ar-primary"
              type="button"
              disabled={
                working ||
                !Number.isInteger(minutes) ||
                minutes < 1 ||
                minutes > 1440
              }
              onClick={() => schedule(focusTask, minutes)}
            >
              到时问我
            </button>
          </div>
        )}
        {detail && (view === "split" || view === "draft") && (
          <div className="ar-detail">
            <strong>{detail.item.title}</strong>
            {view === "split" ? (
              <>
                <p className="ar-hint">
                  个人难度高 · 勾选要补充的步骤，完成标准会存入备注。
                </p>
                {detail.steps.map((step, i) => (
                  <div key={i} className="ar-step">
                    <input
                      type="checkbox"
                      checked={step.selected}
                      aria-label={"采用子待办 " + (i + 1)}
                      onChange={(e) =>
                        editStep(i, { selected: e.target.checked })
                      }
                    />
                    <div>
                      <input
                        aria-label={"子待办 " + (i + 1)}
                        maxLength={256}
                        value={step.title}
                        disabled={!step.selected}
                        onChange={(e) => editStep(i, { title: e.target.value })}
                      />
                      <textarea
                        rows={2}
                        aria-label={"完成标准 " + (i + 1)}
                        maxLength={500}
                        value={step.detail}
                        disabled={!step.selected}
                        onChange={(e) =>
                          editStep(i, { detail: e.target.value })
                        }
                      />
                    </div>
                  </div>
                ))}
                <button
                  type="button"
                  className="ar-primary"
                  disabled={
                    !detail.steps.some((t) => t.selected) ||
                    detail.steps.some((t) => t.selected && !t.title.trim())
                  }
                  onClick={addChildren}
                >
                  加入子待办
                </button>
              </>
            ) : (
              <>
                <textarea
                  aria-label="说明草稿"
                  rows={5}
                  value={detail.draft}
                  onChange={(e) =>
                    setDetail({ ...detail, draft: e.target.value })
                  }
                />
                <p className="ar-hint">
                  请核实括号里的信息。助手不会代你发送。
                </p>
                <button
                  type="button"
                  className="ar-primary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(detail.draft);
                      setNotice("已复制草稿。");
                    } catch {
                      setNotice("请选中文字手动复制。");
                    }
                  }}
                >
                  复制说明
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {listing && composer}
    </AgentPanelFrame>
  );
}
