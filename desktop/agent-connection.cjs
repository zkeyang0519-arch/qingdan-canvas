"use strict";
const { spawn } = require("node:child_process");
const path = require("node:path");

function createAgentConnection({
  runtimeRoot,
  connector,
  changed = () => {},
  spawnImpl = spawn,
}) {
  let active = null,
    owner = null,
    paused = false,
    lost = false,
    serial = 0;
  let state = { status: "idle", message: "", running: false };
  function publish(status, message = "") {
    state = { status, message, running: !!active };
    changed(state);
    return state;
  }
  function view(accountId) {
    if (active && active.ownerId !== accountId)
      return {
        status: "other",
        message: "正在等待原账号的连接安全退出。",
        running: false,
      };
    if (owner && owner !== accountId)
      return { status: "idle", message: "", running: false };
    return { ...state };
  }
  function rpc(s, action, timeoutMs = 12000) {
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        s.pending.delete(id);
        reject(Error("等待官网 Agent 确认超时，请查看连接状态后重试。"));
      }, timeoutMs);
      s.pending.set(id, {
        action,
        done: (error, value) => {
          clearTimeout(timer);
          error ? reject(error) : resolve(value);
        },
      });
      s.child.send({ type: "command", id, action }, (error) => {
        if (error && s.pending.has(id)) {
          s.pending.get(id).done(error);
          s.pending.delete(id);
        }
      });
    });
  }
  function start(ownerId, pair, repair = false) {
    if (paused) throw Error("更新或退出期间暂不能连接 Agent。");
    if (active) {
      if (active.ownerId !== ownerId || active.retiring)
        throw Error("请等待原账号的 Agent 安全断开。");
      return view(ownerId);
    }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawnImpl(
      path.join(runtimeRoot, "node.exe"),
      [connector, "--desktop"],
      {
        cwd: runtimeRoot,
        env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "ignore", "ignore", "ipc"],
      },
    );
    let exit;
    const s = {
      child,
      ownerId,
      pending: new Map(),
      pairRequested: false,
      retiring: false,
      ready: false,
      exited: new Promise((r) => {
        exit = r;
      }),
    };
    active = s;
    owner = ownerId;
    publish("connecting", "正在准备官网 Agent…");
    function ended(error) {
      if (active !== s) return;
      active = null;
      const graceful = !error && (s.stopping || s.retiring);
      if (s.ready && !graceful) lost = true;
      for (const p of s.pending.values())
        p.done(
          graceful && p.action === "stop"
            ? null
            : Error("Agent 连接进程已退出。"),
          { stopped: true },
        );
      s.pending.clear();
      exit();
      if (graceful) publish("idle");
      else if (["error", "revoked"].includes(state.status))
        publish(state.status, state.message);
      else
        publish(
          "error",
          error?.code === "ENOENT"
            ? "安装包缺少连接组件，请更新或修复轻岛。"
            : "Agent 连接已中断，请重新连接。",
        );
    }
    child.once("error", ended);
    child.once("exit", (code, signal) =>
      ended(code === 0 && !signal ? null : Error("连接进程退出。")),
    );
    child.on("message", async (m) => {
      if (active !== s || !m) return;
      if (m.type === "reply") {
        const p = s.pending.get(m.id);
        if (p) {
          s.pending.delete(m.id);
          p.done(m.error ? Error(m.error) : null, m.value);
        }
      } else if (m.type === "need-pairing" && !s.pairRequested) {
        s.pairRequested = true;
        let code;
        try {
          if (!s.retiring) code = await pair();
        } catch {
          /* Child reports the failed verification. */
        }
        if (active === s && child.connected)
          child.send(
            { type: "pairing", code: s.retiring ? undefined : code },
            () => {},
          );
      } else if (
        m.type === "state" &&
        [
          "connecting",
          "online",
          "offline",
          "error",
          "revoked",
          "draining",
        ].includes(m.status)
      ) {
        if (m.status === "online") {
          s.ready = true;
          lost = false;
        }
        publish(
          s.retiring ? "draining" : m.status,
          String(m.message || "").slice(0, 350),
        );
      }
    });
    child.send({ type: "start", ownerId, repair }, (err) => {
      if (err && active === s) publish("error", "无法启动官网 Agent。");
    });
    return view(ownerId);
  }
  async function stopSession(s) {
    s.stopping = true;
    try {
      const result = await rpc(s, "stop");
      if (!result?.stopped) throw Error("官网 Agent 尚未确认停止。");
      let timer;
      try {
        await Promise.race([
          s.exited,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(Error("官网 Agent 尚未退出。")),
              45000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      return { stopped: true };
    } catch (error) {
      s.stopping = false;
      throw error;
    }
  }
  function stop() {
    const s = active;
    if (!s) return Promise.resolve({ stopped: true });
    if (!s.stopWork)
      s.stopWork = stopSession(s).finally(() => {
        s.stopWork = null;
      });
    return s.stopWork;
  }
  return {
    view,
    start,
    stop,
    async pick(ownerId, mode) {
      if (
        paused ||
        !active ||
        active.ownerId !== ownerId ||
        active.retiring ||
        state.status !== "online" ||
        !["projects", "folder", "create"].includes(mode)
      )
        throw Error("请先连接当前账号的官网 Agent。");
      return rpc(active, mode, 10 * 60 * 1000);
    },
    retireUnless(accountId) {
      const s = active;
      if (!s || s.ownerId === accountId || s.retiring) return;
      s.retiring = true;
      publish("draining", "正在安全断开原账号。");
      void rpc(s, "retire").catch(() => {});
    },
    async activity() {
      if (!active)
        return {
          tasks: [],
          unknown: lost
            ? ["上次官网 Agent 意外退出，请重新连接以核对任务。"]
            : [],
        };
      return rpc(active, "activity");
    },
    async pause() {
      paused = true;
      if (active) await rpc(active, "pause");
      return { paused: true };
    },
    async resume() {
      paused = false;
      if (active && !active.retiring) await rpc(active, "resume");
      return { resumed: true };
    },
  };
}
module.exports = { createAgentConnection };
