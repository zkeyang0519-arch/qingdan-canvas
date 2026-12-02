import React, { useEffect, useRef, useState } from "react";
import { History } from "lucide-react";
import WorkspaceDrawer from "./WorkspaceDrawer.jsx";
import "./chat-history.css";

const historyApi = "/api/agent/chat";
const maxProjects = 12;
const sameBinding = (a, b) =>
  a.bindingId === b.bindingId && a.bindingRevision === b.bindingRevision;

function ScopeDialog({ call, binding, selection, onApply, onClose }) {
  const [projects, setProjects] = useState(null);
  const [checked, setChecked] = useState([]);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setProjects(null);
    call(historyApi + "/history-projects", { signal: controller.signal })
      .then(({ projects: authorized }) => {
        if (controller.signal.aborted) return;
        const initial = selection.length
          ? selection
          : [
              {
                bindingId: binding.bindingId,
                bindingRevision: binding.revision,
              },
            ];
        setProjects(authorized);
        setChecked(
          authorized.filter((p) => initial.some((s) => sameBinding(s, p))),
        );
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [call, attempt]);
  return (
    <WorkspaceDrawer
      title="查询聊天历史"
      description="选择本次提问可以查阅的项目。"
      onClose={onClose}
    >
      {error ? (
        <p role="alert" className="agent-error">
          {error}{" "}
          <button type="button" onClick={() => setAttempt((v) => v + 1)}>
            重新读取
          </button>
        </p>
      ) : projects === null ? (
        <p role="status">正在读取可查询的项目…</p>
      ) : !projects.length ? (
        <p>暂无可查询的项目。</p>
      ) : (
        <fieldset className="agent-history-projects">
          <legend>项目范围（最多 {maxProjects} 个）</legend>
          {projects.map((project) => {
            const included = checked.some((item) => sameBinding(item, project));
            return (
              <label key={project.bindingId}>
                <input
                  type="checkbox"
                  checked={included}
                  disabled={!included && checked.length >= maxProjects}
                  onChange={() =>
                    setChecked((items) =>
                      included
                        ? items.filter((p) => !sameBinding(p, project))
                        : [...items, project],
                    )
                  }
                />
                <span>
                  {project.projectTitle}
                  {project.canvasTitle && <small>{project.canvasTitle}</small>}
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      <div className="agent-actions">
        <button
          type="button"
          className="primary"
          disabled={!projects || !checked.length}
          onClick={() => onApply(checked)}
        >
          用于本次提问
        </button>
        {selection.length > 0 && (
          <button type="button" onClick={() => onApply([])}>
            取消本次历史查询
          </button>
        )}
      </div>
    </WorkspaceDrawer>
  );
}

export function HistoryScopePicker({
  call,
  binding,
  selection,
  disabled,
  onChange,
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="agent-history-toggle"
        disabled={disabled}
        aria-haspopup="dialog"
        title={selection.map((p) => p.projectTitle).join("、") || undefined}
        onClick={() => setOpen(true)}
      >
        <History size={13} aria-hidden="true" />
        {selection.length ? `查历史 · ${selection.length} 个项目` : "查历史"}
      </button>
      {open && !disabled && (
        <ScopeDialog
          {...{ call, binding, selection }}
          onClose={() => setOpen(false)}
          onApply={(projects) => {
            onChange(projects);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}

function SourceWindow({ source, call, onClose, onUnavailable }) {
  const [windowData, setWindowData] = useState(null);
  const [error, setError] = useState("");
  const target = useRef(null);
  const located = useRef(false);
  const { bindingId, bindingRevision, chatId, messageId } = source;
  useEffect(() => {
    let pending;
    const clear = () => {
      pending?.abort();
      pending = null;
      setWindowData(null);
    };
    const read = async (background = false) => {
      if (background && pending) return;
      if (!background) clear();
      setError("");
      if (document.visibilityState === "hidden") return;
      const controller = new AbortController();
      pending = controller;
      try {
        const params = new URLSearchParams({
          bindingId,
          bindingRevision,
          chatId,
          messageId,
        });
        const data = await call(historyApi + "/history-window?" + params, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (
          !data.source ||
          !sameBinding(source, data.source) ||
          data.source.chatId !== chatId ||
          data.source.messageId !== messageId ||
          !data.messages.some((m) => m.messageId === messageId)
        )
          throw Error("这条来源已不可用。");
        setWindowData(data);
      } catch (err) {
        if (!controller.signal.aborted) {
          setWindowData(null);
          setError(err.message || "这条来源已不可用。");
          if ([401, 403, 404, 409, 410].includes(err.status))
            onUnavailable(source);
        }
      } finally {
        if (pending === controller) pending = null;
      }
    };
    void read();
    const visible = () => {
      if (document.visibilityState === "hidden") clear();
      else void read();
    };
    const focus = () => void read();
    const timer = setInterval(() => void read(true), 15000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", focus);
    return () => {
      pending?.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", focus);
    };
  }, [bindingId, bindingRevision, chatId, messageId, call, onUnavailable]);
  useEffect(() => {
    if (windowData && !located.current) {
      target.current?.scrollIntoView?.({ block: "center" });
      located.current = true;
    }
  }, [windowData]);
  return (
    <WorkspaceDrawer
      title="历史原文"
      onClose={onClose}
      description={
        windowData
          ? [windowData.source.projectTitle, windowData.source.threadTitle]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
    >
      {error ? (
        <p role="alert" className="agent-error">
          {error}
        </p>
      ) : !windowData ? (
        <p role="status">正在定位原消息…</p>
      ) : (
        <ol className="agent-history-window">
          {windowData.messages.map((message) => {
            const hit = message.messageId === messageId;
            return (
              <li
                key={message.messageId}
                ref={hit ? target : null}
                aria-current={hit || undefined}
              >
                <strong>{message.role === "user" ? "你" : "助手"}</strong>
                {hit && <small>引用原文</small>}
                <p>{message.text}</p>
              </li>
            );
          })}
        </ol>
      )}
    </WorkspaceDrawer>
  );
}

export function HistorySources({ sources, call, onUnavailable }) {
  const [opened, setOpened] = useState(null);
  const active =
    opened &&
    sources.find(
      (item) =>
        sameBinding(item, opened) &&
        item.chatId === opened.chatId &&
        item.messageId === opened.messageId,
    );
  return (
    <>
      <details className="agent-history-sources">
        <summary>查看 {sources.length} 条历史来源</summary>
        <div className="agent-history-source-list">
          {sources.map((source) => (
            <button
              type="button"
              key={JSON.stringify([
                source.bindingId,
                source.chatId,
                source.messageId,
              ])}
              onClick={() => setOpened(source)}
              aria-haspopup="dialog"
            >
              {[
                source.projectTitle,
                source.threadTitle,
                source.createdAt &&
                  new Date(source.createdAt).toLocaleString("zh-CN"),
              ]
                .filter(Boolean)
                .join(" · ") || "查看原文"}
            </button>
          ))}
        </div>
      </details>
      {active && (
        <SourceWindow
          source={active}
          call={call}
          onUnavailable={onUnavailable}
          onClose={() => setOpened(null)}
        />
      )}
    </>
  );
}
