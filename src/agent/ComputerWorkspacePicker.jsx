import React, { useEffect, useRef, useState } from "react";
import { api } from "../api.js";
import {
  webPickerPath,
  pickerPort,
} from "../../shared/agent/workspace-picker.mjs";
import "./workspace-browser.css";

const modes = {
  projects: "选择 Codex 项目",
  folder: "浏览电脑文件夹",
  create: "新建文件夹",
};
async function localRequest(userId, runnerId, op, signal, requestCloud) {
  const operation = JSON.stringify(op);
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(operation),
  );
  const digest = Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  const { ticket } = await requestCloud(
    "/api/agent/devices/workspace-picker-ticket",
    {
      accountId: userId,
      method: "POST",
      body: { runnerId, digest },
      signal,
      isCurrentSession: () => !signal.aborted,
    },
  );
  let response;
  try {
    response = await fetch(
      "http://127.0.0.1:" + pickerPort(runnerId) + webPickerPath,
      {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        targetAddressSpace: "loopback",
        headers: { "Content-Type": "application/json", "X-Qingdan-Local": "1" },
        body: JSON.stringify({ ownerId: userId, runnerId, ticket, operation }),
        signal,
      },
    );
  } catch (error) {
    signal.throwIfAborted();
    throw Error(
      "无法读取这台电脑。请在执行电脑上打开网页，确认轻岛已更新到 0.3.15 并连接，并允许浏览器访问本地网络。",
      { cause: error },
    );
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Error(
      data.error || "此设备暂不支持网页选择，请更新轻岛到 0.3.15 后重试。",
    );
  return data;
}

export default function ComputerWorkspacePicker({
  userId,
  runnerId,
  onGranted,
  requestCloud = api,
}) {
  const [mode, setMode] = useState(null),
    [page, setPage] = useState(null),
    [trail, setTrail] = useState([]);
  const [checked, setChecked] = useState([]),
    [name, setName] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(null);
  const pending = useRef(null);
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [userId, runnerId],
  );
  async function perform(op, progress, apply) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy({ kind: op.kind, text: progress });
    setMessage("");
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(op.kind === "grant" ? 90000 : 20000),
    ]);
    try {
      const result = await localRequest(
        userId,
        runnerId,
        op,
        signal,
        requestCloud,
      );
      if (!signal.aborted) apply(result);
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(
          signal.aborted ? "请求超时，可重试或关闭选择器。" : error.message,
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(null);
      }
    }
  }
  function open(next) {
    setMode(next);
    setPage(null);
    setChecked([]);
    setName("");
    setTrail([]);
    void perform(
      { kind: "open", mode: next },
      "正在读取" + (next === "projects" ? "Codex 项目…" : "本机文件夹…"),
      setPage,
    );
  }
  function navigate(id, nextTrail, offset = 0) {
    void perform(
      { kind: "list", session: page.session, id, offset },
      "正在读取目录…",
      (result) => {
        setPage(
          offset
            ? {
                ...result,
                entries: [
                  ...new Map(
                    [...page.entries, ...result.entries].map((e) => [e.id, e]),
                  ).values(),
                ],
              }
            : result,
        );
        setTrail(nextTrail);
      },
    );
  }
  function close() {
    pending.current?.abort();
    pending.current = null;
    setBusy(null);
    setMode(null);
    setPage(null);
    setChecked([]);
    setMessage(
      busy?.kind === "grant"
        ? "已停止等待。已提交的授权可通过「刷新设备」核对。"
        : "",
    );
    if (busy?.kind === "grant") onGranted?.();
  }
  function grant() {
    const ids = mode === "projects" ? checked : [page.location.id];
    void perform(
      {
        kind: "grant",
        session: page.session,
        ids,
        ...(mode === "create" ? { name } : {}),
      },
      "正在确认并保存授权…",
      (result) => {
        setMessage(result.message);
        setMode(null);
        setPage(null);
        setChecked([]);
        if (result.granted) onGranted?.();
      },
    );
  }
  const creating = mode === "create";
  return (
    <div className="agent-binding-feedback web-workspace-picker">
      {!mode && (
        <div className="agent-actions">
          {Object.entries(modes).map(([kind, title]) => (
            <button key={kind} type="button" onClick={() => open(kind)}>
              {title}
            </button>
          ))}
        </div>
      )}
      {mode && (
        <section className="web-workspace-browser" aria-label={modes[mode]}>
          <div className="web-workspace-heading">
            <strong>{modes[mode]}</strong>
            <button type="button" onClick={close}>
              {busy ? "取消等待" : "关闭"}
            </button>
          </div>
          {page && (
            <>
              {mode !== "projects" && (
                <div className="web-workspace-location">
                  {trail.length > 0 && (
                    <button
                      type="button"
                      disabled={!!busy}
                      onClick={() => navigate(trail.at(-1), trail.slice(0, -1))}
                    >
                      上一级
                    </button>
                  )}
                  <span>{page.location?.path || "此电脑"}</span>
                </div>
              )}
              <div
                className="web-workspace-entries"
                aria-label={
                  mode === "projects" ? "Codex 项目目录列表" : "电脑文件夹列表"
                }
              >
                {page.entries.map((entry) =>
                  mode === "projects" ? (
                    <label key={entry.id}>
                      <input
                        type="checkbox"
                        disabled={
                          !!busy ||
                          (checked.length >= 100 && !checked.includes(entry.id))
                        }
                        checked={checked.includes(entry.id)}
                        onChange={(e) =>
                          setChecked((old) =>
                            e.target.checked
                              ? [...old, entry.id]
                              : old.filter((id) => id !== entry.id),
                          )
                        }
                      />
                      <span>
                        {entry.name}
                        <small>{entry.path}</small>
                      </span>
                    </label>
                  ) : (
                    <button
                      type="button"
                      key={entry.id}
                      disabled={!!busy}
                      onClick={() =>
                        navigate(entry.id, [
                          ...trail,
                          page.location?.id ?? null,
                        ])
                      }
                    >
                      {entry.name}
                      <span aria-hidden="true">›</span>
                    </button>
                  ),
                )}
              </div>
              {!page.entries.length && (
                <p>
                  {mode === "projects"
                    ? "没有找到 Codex 项目，可关闭后浏览电脑文件夹。"
                    : "此位置没有可浏览的子文件夹。"}
                </p>
              )}
              {page.next !== null && (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() =>
                    navigate(page.location?.id ?? null, trail, page.next)
                  }
                >
                  加载更多
                </button>
              )}
              {creating && page.location && (
                <label className="web-workspace-name">
                  新文件夹名称
                  <input
                    value={name}
                    maxLength={255}
                    disabled={!!busy}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
              {(mode === "projects" ||
                (creating ? page.location : page.location?.selectable)) && (
                <button
                  className="web-workspace-confirm"
                  type="button"
                  disabled={
                    !!busy ||
                    (mode === "projects"
                      ? !checked.length
                      : creating && !name.trim())
                  }
                  onClick={grant}
                >
                  {creating
                    ? "新建并授权"
                    : mode === "projects"
                      ? "授权所选项目"
                      : "授权当前文件夹"}
                </button>
              )}
            </>
          )}
          {!page && !busy && message && (
            <button type="button" onClick={() => open(mode)}>
              重新读取
            </button>
          )}
        </section>
      )}
      {(busy || message) && <p role="status">{busy?.text || message}</p>}
    </div>
  );
}
