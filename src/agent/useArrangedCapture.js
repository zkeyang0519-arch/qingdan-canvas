import { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import { addArrangedTodos, captureNoteId } from "../canvas/arranged-model.js";
import { blockText } from "../canvas/model.js";
import { parseCaptureDeadline } from "../../shared/deadline.js";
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
  live.current = { workspace, onTodosAdded };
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

  useEffect(() => {
    if (!enabled || !job || job.error) return;
    const abort = new AbortController();
    const latest = () => !abort.signal.aborted && current.current === job;
    async function process() {
      let plan = job.plan;
      try {
        if (!latest()) return;
        if (!plan) {
          const answer = await request("/api/agent/chat/arranged-capture", {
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
              pending: job.pending,
            },
          });
          if (!latest()) return;
          if (!Array.isArray(answer?.tasks) || typeof answer.text !== "string")
            throw Error("助手回复不完整，请重试。");
          const tasks = answer.tasks.map(({ title, detail, dueLocal }) => {
            if (
              typeof title !== "string" ||
              !title.trim() ||
              typeof detail !== "string"
            )
              throw Error("助手返回了不完整的待办，请重试。");
            return {
              title: title.trim(),
              detail,
              dueAt: parseCaptureDeadline(dueLocal, job.timeZone),
            };
          });
          // Keep retry IDs durable, then edit the canvas in this same completion turn.
          plan = { text: answer.text, tasks };
          persistJob({ ...job, plan });
        }
        if (
          plan.tasks.length &&
          !addArrangedTodos(
            live.current.workspace,
            canvas,
            job.pageId,
            plan.tasks,
            job.id,
          )
        )
          throw Error("当前项目暂时无法写入，请检查锁定或同步状态后重试。");
        const noteIds = plan.tasks.map((_, index) =>
          captureNoteId(job.id, index),
        );
        const count = noteIds.length;
        const text = count
          ? "已加入「" + job.pageTitle + "」未完成清单，共 " + count + " 项。"
          : plan.text;
        record(job.pageId, {
          id: job.id + ":reply",
          role: "assistant",
          text,
          at: new Date().toISOString(),
          ...(count && { noteIds, timeZone: job.timeZone }),
        });
        setNotice(count ? text : "");
        saveJob(null);
        if (count) live.current.onTodosAdded?.(job.pageId, noteIds);
      } catch (error) {
        if (latest())
          saveJob({
            ...job,
            plan,
            error: error.message || "处理失败，请重试。",
          });
      }
    }
    void process();
    return () => abort.abort();
  }, [job, account, canvas, enabled, request]);

  function submit(input) {
    const text = input.trim();
    const prior = current.current;
    if (!enabled || !text || (!page && !prior)) return false;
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
    const next = prior || {
      id: crypto.randomUUID(),
      pageId: page.id,
      pageTitle: page.title,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      history: previous
        .slice(-12)
        .map(({ role, text: value }) => ({ role, text: value.slice(0, 2000) })),
      pending: page.tasks
        .filter((task) => !task.block.done)
        .slice(0, 50)
        .map((task) => blockText(task.block).slice(0, 500)),
    };
    setNotice("");
    setDate(today);
    record(next.pageId, {
      id: next.id + ":" + entries.length,
      role: "user",
      text,
      at,
    });
    saveJob({ ...next, entries, error: null, plan: null });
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
