import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import {
  addArrangedTodos,
  captureNoteId,
  panePages,
} from "../canvas/arranged-model.js";
import { loadLibrary } from "../assessment/device.js";
import {
  splitExplanation,
  splitRequest,
  taskEstimate,
} from "./task-breakdown.js";
import { directRequest, modelTargets, snapshotTasks } from "./todo-language.js";
import { normalizeAnswer, prepareOperations } from "./todo-actions.js";
import { runTodoUI } from "./todo-ui.js";
import { checkAssistantConnection } from "./assistant-connection.js";

export function localDay(at = new Date()) {
  const d = new Date(at);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}

function readStored(kind, key, fallback) {
  try {
    const value = JSON.parse(window[kind].getItem(key));
    if (Array.isArray(fallback))
      return Array.isArray(value)
        ? value.filter(
            (row) =>
              typeof row?.text === "string" &&
              typeof row.at === "string" &&
              ["user", "assistant"].includes(row.role),
          )
        : fallback;
    return value?.id && value?.pageId && Array.isArray(value.entries)
      ? value
      : fallback;
  } catch {
    return fallback;
  }
}

function dayKey(account, canvas, project, day) {
  return (
    "qingdan.capture.day:" + JSON.stringify([account, canvas, project, day])
  );
}

export function useArrangedCapture({
  account,
  canvas,
  page,
  workspace,
  onTodosAdded,
  onProjectCreated,
  workspaceActions,
  inbox,
  taskAPI,
  target,
  onClose,
  onLocate,
  isPanelOpen,
  enabled = true,
  request = api,
}) {
  const storageKey =
    "qingdan.capture.pending:" + JSON.stringify([account, canvas]);
  const [job, setJob] = useState(() =>
    readStored("sessionStorage", storageKey, null),
  );
  const current = useRef(job);
  const live = useRef(null);
  live.current = {
    workspace,
    onTodosAdded,
    onProjectCreated,
    workspaceActions,
    inbox,
    taskAPI,
    page,
    onClose,
    onLocate,
  };
  const applying = useRef(false);
  const [committing, setCommitting] = useState(false);
  const [notice, setNotice] = useState("");
  const [connection, setConnection] = useState(null);
  const inspection = useRef(null);
  const [date, setDate] = useState(() => localDay());
  const [historyVersion, refreshHistory] = useState(0);
  const cache = useRef(new Map());
  const targetId = job?.pageId ?? page?.id;
  const targetTitle = job?.pageTitle ?? page?.title;
  const logKey = dayKey(account, canvas, targetId, date);
  if (targetId && !cache.current.has(logKey))
    cache.current.set(logKey, readStored("localStorage", logKey, []));
  const history = cache.current.get(logKey) ?? [];

  useEffect(() => {
    setConnection(null);
    return () => {
      inspection.current?.abort();
      inspection.current = null;
    };
  }, [account, canvas, enabled, job, isPanelOpen]);

  async function checkConnection() {
    if (!enabled || !job?.error || job.plan || inspection.current) return;
    const controller = new AbortController();
    inspection.current = controller;
    const active = () => !controller.signal.aborted && current.current === job;
    setConnection({ checking: true });
    try {
      const report = await checkAssistantConnection(
        request,
        { canvasId: canvas, sectionId: job.pageId },
        {
          accountId: account,
          signal: controller.signal,
          isCurrentSession: active,
        },
      );
      if (active()) setConnection(report);
    } catch (error) {
      if (active()) setConnection({ message: error.message });
    } finally {
      if (inspection.current === controller) inspection.current = null;
    }
  }

  function persistJob(next) {
    try {
      if (next) sessionStorage.setItem(storageKey, JSON.stringify(next));
      else sessionStorage.removeItem(storageKey);
    } catch {
      setNotice("浏览器存储不可用，请在本页完成这轮整理。");
    }
  }

  function saveJob(next) {
    current.current = next;
    persistJob(next);
    setJob(next);
  }

  function record(project, message) {
    const key = dayKey(account, canvas, project, localDay(message.at));
    const stored = readStored("localStorage", key, []);
    const rows = new Map(
      [...stored, ...(cache.current.get(key) || [])].map((row) => [
        row.id,
        row,
      ]),
    );
    rows.set(message.id, message);
    const next = [...rows.values()].sort((a, b) => a.at.localeCompare(b.at));
    cache.current.set(key, next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setNotice("随记暂时保留在本页，浏览器存储空间不足。");
    }
    refreshHistory((n) => n + 1);
  }

  useEffect(() => {
    function receive(event) {
      if (event.key === logKey || event.key === null) {
        cache.current.delete(logKey);
        refreshHistory((n) => n + 1);
      }
    }
    window.addEventListener("storage", receive);
    return () => window.removeEventListener("storage", receive);
  }, [logKey]);

  function receipt(
    round,
    text,
    noteIds = [],
    operations = false,
    localOnly = false,
    extra = {},
  ) {
    record(round.pageId, {
      id: round.id + ":reply",
      role: "assistant",
      text,
      ...extra,
      ...(localOnly && { localOnly: true }),
      at: new Date().toISOString(),
      ...(noteIds.length && { noteIds, timeZone: round.timeZone, operations }),
    });
    setNotice(text);
    saveJob(null);
    if (noteIds.length) live.current.onTodosAdded?.(round.pageId, noteIds);
  }

  async function ratingsFor(pageId) {
    const library = await loadLibrary(account, canvas, pageId).catch(
      () => null,
    );
    return { library, taskAPI: live.current.taskAPI };
  }

  async function apply(round, plan, latest, approved = false) {
    const { workspace, taskAPI } = live.current;
    if (!latest()) return;
    const commands = plan.commands ?? [];
    if (!commands.length && !plan.tasks.some((t) => t.parent)) {
      if (
        plan.tasks.length &&
        !addArrangedTodos(workspace, canvas, round.pageId, plan.tasks, round.id)
      )
        throw Error("当前项目暂时无法写入，请检查锁定或同步状态后重试。");
      const ids = plan.tasks.map((_, i) => captureNoteId(round.id, i));
      receipt(
        round,
        ids.length
          ? "已加入「" +
              round.pageTitle +
              "」未完成清单，共 " +
              ids.length +
              " 项。"
          : plan.text,
        ids,
      );
      return;
    }
    if (workspace.readOnly) throw Error("清单目前只读，未执行本轮操作。");
    const ratings =
      !plan.local && plan.tasks.some((t) => t.parent)
        ? await ratingsFor(round.pageId)
        : null;
    if (!latest()) return;
    const before = workspace.current.current;
    const change = prepareOperations(
      before,
      canvas,
      round,
      plan,
      round.answers,
      ratings,
      { inbox: live.current.inbox, room: live.current.workspaceActions?.room },
    );
    if (change.skipped) {
      const { reason, keepParent } = change.skipped;
      if (keepParent && !commands.length && !approved) {
        if (
          !addArrangedTodos(
            workspace,
            canvas,
            round.pageId,
            [keepParent],
            round.id,
          )
        )
          throw Error("当前项目暂时无法写入，请检查锁定或同步状态后重试。");
        receipt(round, "已加入「" + keepParent.title + "」。", [
          captureNoteId(round.id, 0),
        ]);
      } else receipt(round, reason, [], false, true);
      return;
    }
    if (!change.ui && change.next === before) {
      receipt(round, "当前清单已经符合要求，没有重复修改。");
      return;
    }
    if (!approved && change.approve) {
      saveJob({
        ...round,
        plan,
        review: {
          lines: change.lines,
          signature: change.signature,
          scope: change.scope,
        },
        error: null,
      });
      return;
    }
    if (approved && change.signature !== round.review?.signature)
      throw Error("清单或操作范围已变化，请重新核对。");
    if (change.ui) {
      const text = await runTodoUI(change.ui, {
        account,
        pageId: round.pageId,
        request,
        live,
        latest,
      });
      if (latest())
        receipt(round, text, [], false, !!change.localOnly, {
          ...(change.ui.formatted && { formatted: true }),
          ...(change.ui.hits?.length && { hits: change.ui.hits }),
        });
      return;
    }
    if (taskAPI?.current?.canApplyAssistant?.() === false)
      throw Error("请先结束正在进行的编辑，确认后再试。");
    if (!latest() || workspace.current.current !== before)
      throw Error("清单已更新，请重试。");
    // Exactly one shared edit, so no partial application and one undo step.
    workspace.update((s) => (s === before ? change.next : s));
    if (workspace.current.current === before)
      throw Error("未能写入清单，请检查同步状态。");
    const childCount = plan.tasks.filter((t) => t.parent).length;
    const text =
      childCount && !commands.length
        ? "已创建 " +
          plan.tasks.length +
          " 项，其中 " +
          childCount +
          " 项为子待办。"
        : change.lines.length <= 4
          ? "已处理 · " + change.lines.join("\n")
          : "已完成这批清单操作。\n" +
            change.lines.slice(0, 3).join("\n") +
            "\n…";
    if (change.createdProject) {
      const destination = change.createdProject;
      // If a background round finishes after the user changed projects, leave
      // their view alone. Keep their original request and reply together.
      if (live.current.page?.id === round.pageId)
        live.current.onProjectCreated?.(destination.id);
      receipt(round, text);
      if (change.created.length)
        live.current.onTodosAdded?.(destination.id, change.created);
      return;
    }
    receipt(
      round,
      change.summary ?? text,
      change.created,
      true,
      !!change.localOnly,
    );
    if (!change.created.length && change.effects.length)
      taskAPI?.current?.revealChanges?.(round.pageId, change.effects);
  }

  function problem(round, plan, error) {
    if (error.choice) {
      saveJob({
        ...round,
        plan,
        review: { choice: error.choice },
        error: null,
      });
      return;
    }
    saveJob({
      ...round,
      plan,
      review: null,
      error: error.message || "处理失败，请重试。",
    });
  }

  async function approve() {
    const round = current.current;
    if (!enabled || !round?.review?.signature || applying.current) return;
    applying.current = true;
    setCommitting(true);
    const latest = () => current.current === round;
    try {
      await apply(round, round.plan, latest, true);
    } catch (error) {
      if (latest()) problem(round, round.plan, error);
    } finally {
      applying.current = false;
      setCommitting(false);
    }
  }
  useEffect(() => {
    if (!enabled || !job || job.error || job.review) return;
    const abort = new AbortController();
    const latest = () => !abort.signal.aborted && current.current === job;
    async function process() {
      let plan = job.plan;
      try {
        if (!latest()) return;
        if (!plan) {
          const local = directRequest(job);
          const split = !local && splitRequest(job);
          if (split?.target) {
            const { library, taskAPI } = await ratingsFor(job.pageId);
            if (!latest()) return;
            const parent = panePages(
              live.current.workspace.current.current,
              canvas,
            )
              .pages.find((p) => p.id === job.pageId)
              ?.tasks.find(
                (t) =>
                  t.key === split.target.id &&
                  t.note.id === split.target.noteId,
              );
            if (!parent || parent.locked || parent.block.done) {
              receipt(job, "请指定一条未完成且可编辑的待办。");
              return;
            }
            const reason = splitExplanation(
              taskEstimate(parent, job.pageId, library, taskAPI),
            );
            if (reason) {
              receipt(
                job,
                "「" + split.target.title + "」" + reason,
                [],
                false,
                true,
              );
              return;
            }
          }
          const answer =
            local ??
            (await request("/api/agent/chat/arranged-capture", {
              method: "POST",
              accountId: account,
              signal: abort.signal,
              isCurrentSession: latest,
              body: {
                canvasId: canvas,
                sectionId: job.pageId,
                title: job.pageTitle,
                roundId: job.id,
                timeZone: job.timeZone,
                entries: job.entries,
                history: job.history,
                ...(job.snapshot
                  ? { targets: modelTargets(job) }
                  : { pending: job.pending }),
              },
            }));
          if (!latest()) return;
          if (
            !Array.isArray(answer?.tasks) ||
            (!local && typeof answer.text !== "string")
          )
            throw Error("助手回复不完整，请重试。");
          plan = {
            ...normalizeAnswer(answer, job.timeZone, job),
            local: !!local,
          };
          if (
            split &&
            !split.target &&
            plan.tasks.length > 1 &&
            plan.tasks.every((t) => !t.parent)
          ) {
            receipt(job, "没有明确的父待办，未添加子项。");
            return;
          }
          if (
            !plan.commands.length &&
            plan.tasks.length &&
            plan.tasks.every((t) => !t.parent) &&
            (split?.target || /子待办|子任务/.test(job.entries.at(-1).text)) &&
            !/不要|取消|不用|不需要|独立待办/.test(job.entries.at(-1).text)
          ) {
            const matches =
              job.snapshot?.filter(
                (t) => t.title && job.entries.at(-1).text.includes(t.title),
              ) || [];
            const parent =
              split?.target?.ref ||
              job.focus ||
              (matches.length === 1 && matches[0].ref);
            if (
              !parent ||
              job.snapshot?.some(
                (t) =>
                  t.ref === parent &&
                  plan.tasks.some((n) => n.title === t.title),
              )
            ) {
              plan = null;
              throw Error(
                "还没有明确子待办的父项。请右键目标待办，选择「交给助手」后再添加。",
              );
            }
            plan.tasks = plan.tasks.map((t) => ({ ...t, parent }));
          }
          persistJob({ ...job, plan });
        }
        await apply(job, plan, latest);
      } catch (error) {
        if (latest()) problem(job, plan, error);
      }
    }
    void process();
    return () => abort.abort();
  }, [job, account, canvas, enabled, request]);

  function submit(input) {
    const text = input.trim();
    const prior = current.current;
    if (!enabled || !text || applying.current || (!page && !prior))
      return false;
    if (
      prior &&
      /^(?:取消|取消操作|算了|停止整理|不要执行)[。！!]*$/.test(text)
    ) {
      receipt(prior, "已取消，本轮没有修改清单。");
      return true;
    }
    const at = new Date().toISOString();
    const entries = [...(prior?.entries || []), { text, at }];
    if (
      entries.length > 50 ||
      entries.reduce((n, item) => n + item.text.length, 0) > 12000
    ) {
      setNotice("这一轮最多容纳 12000 字和 50 条消息，请缩短补充内容。");
      return false;
    }
    const today = localDay(at);
    const key = dayKey(account, canvas, page?.id, today);
    const previous =
      cache.current.get(key) ?? readStored("localStorage", key, []);
    const focus = target?.pageId === page?.id ? target?.id : null;
    const snapshot =
      prior?.snapshot ??
      (page &&
        snapshotTasks(
          page,
          focus ? [focus] : (taskAPI?.current?.selectedTasks?.() ?? []),
        ));
    const next = prior || {
      id: crypto.randomUUID(),
      pageId: page.id,
      pageTitle: page.title,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      history: previous
        .filter((message) => !message.localOnly)
        .slice(-12)
        .map(({ role, text: value }) => ({ role, text: value.slice(0, 2000) })),
      snapshot,
      focus: snapshot?.find((t) => t.id === focus)?.ref,
    };
    setNotice("");
    setDate(today);
    record(next.pageId, {
      id: next.id + ":" + entries.length,
      role: "user",
      text,
      at,
    });
    saveJob({
      ...next,
      entries,
      error: null,
      plan: null,
      review: null,
      answers: {},
    });
    return true;
  }

  return {
    job,
    history,
    historyVersion,
    date,
    setDate,
    targetId,
    targetTitle,
    notice,
    connection,
    checkConnection,
    submit,
    committing,
    approve,
    choose: (id) => {
      const round = current.current;
      const choice = round?.review?.choice;
      if (choice?.options.some((t) => t.id === id))
        saveJob({
          ...round,
          review: null,
          answers: { ...round.answers, [choice.slot]: id },
        });
    },
    cancel: () => {
      if (current.current?.review && !applying.current)
        receipt(current.current, "已取消，本轮没有修改清单。");
    },
    retry: () => {
      if (current.current?.error) saveJob({ ...current.current, error: null });
    },
    finish: () => {
      if (current.current?.error) {
        saveJob(null);
        setNotice("原话已保留在当天随记。");
      }
    },
  };
}
