import React, { useEffect, useRef, useState } from "react";
import {
  pickerPath,
  pickerPort,
} from "../../shared/agent/workspace-picker.mjs";

export default function ComputerWorkspacePicker({
  userId,
  runnerId,
  onGranted,
}) {
  const [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const pending = useRef(null);
  useEffect(() => {
    setBusy(false);
    setMessage("");
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [userId, runnerId]);
  async function open(mode) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setMessage("请在这台执行电脑上选择并确认授权。");
    try {
      const response = await fetch(
        "http://127.0.0.1:" + pickerPort(runnerId) + pickerPath,
        {
          method: "POST",
          credentials: "omit",
          redirect: "error",
          targetAddressSpace: "loopback",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            "X-Qingdan-Local": "1",
          },
          body: JSON.stringify({ ownerId: userId, runnerId, mode }),
        },
      );
      const result = await response.json();
      if (!response.ok) throw Error(result.error || "授权窗口未能打开。");
      if (!controller.signal.aborted) {
        setMessage(result.message);
        if (result.granted) onGranted?.();
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setMessage(
          error instanceof TypeError
            ? "请在执行电脑上启动新版连接工具，并允许浏览器访问本机。连接窗口也支持 P 选 Codex 项目、F 浏览文件夹、N 新建文件夹。"
            : error.message,
        );
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }
  return (
    <div className="agent-binding-feedback">
      <div className="agent-actions">
        <button type="button" disabled={busy} onClick={() => open("projects")}>
          选择 Codex 项目
        </button>
        <button type="button" disabled={busy} onClick={() => open("folder")}>
          浏览电脑文件夹
        </button>
        <button type="button" disabled={busy} onClick={() => open("create")}>
          新建文件夹
        </button>
      </div>
      {message && <p role="status">{message}</p>}
    </div>
  );
}
