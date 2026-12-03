import React, { useEffect, useRef, useState } from "react";

export default function AgentConnection({ bridge }) {
  const [state, setState] = useState(null),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState("");
  const live = useRef(false);
  useEffect(() => {
    if (!bridge?.agentConnection) return;
    live.current = true;
    let updated = false;
    const unsubscribe = bridge.onAgentConnection((next) => {
      updated = true;
      setState(next);
      setNotice("");
    });
    bridge
      .agentConnection("status")
      .then((next) => {
        if (live.current && !updated) setState(next);
      })
      .catch(() => {
        if (live.current) setNotice("连接状态暂不可用。");
      });
    return () => {
      live.current = false;
      unsubscribe();
    };
  }, [bridge]);
  if (!bridge?.agentConnection) return null;
  const status = state?.status;
  async function run(action) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await bridge.agentConnection(action);
      if (live.current) {
        if (result?.status) setState(result);
        else setNotice(result?.message || "");
      }
    } catch (e) {
      if (live.current) setNotice(e.message || "连接操作未完成。");
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section
      className="island-local-service island-agent-connection"
      aria-label="官网 Agent 连接"
    >
      <div className="island-settings-row">
        <span>
          官网 Agent{" "}
          <small>
            {{
              online: "已连接",
              connecting: "连接中",
              draining: "正在断开",
              offline: "设备离线",
              revoked: "授权已撤销",
              error: "连接异常",
              idle: "未连接",
            }[status] || ""}
          </small>
        </span>
        {state?.running ? (
          <button
            type="button"
            disabled={busy || status === "draining" || status === "other"}
            onClick={() => run("stop")}
          >
            {status === "connecting" ? "取消连接" : "断开连接"}
          </button>
        ) : (
          <button
            type="button"
            disabled={!state || busy || status === "other"}
            onClick={() => run(status === "revoked" ? "repair" : "connect")}
          >
            {status === "revoked" ? "重新配对" : "连接官网 Agent"}
          </button>
        )}
      </div>
      {status === "online" && (
        <div className="agent-actions">
          <button type="button" disabled={busy} onClick={() => run("projects")}>
            选择 Codex 项目
          </button>
          <button type="button" disabled={busy} onClick={() => run("folder")}>
            浏览文件夹
          </button>
          <button type="button" disabled={busy} onClick={() => run("create")}>
            新建文件夹
          </button>
        </div>
      )}
      {(notice || state?.message) && (
        <p className="island-update-message" role="status">
          {notice || state.message}
        </p>
      )}
    </section>
  );
}
