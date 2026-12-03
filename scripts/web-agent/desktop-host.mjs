// The installed Node process owns the Runner. Electron only sends fixed
// actions and a short-lived pairing code over the inherited IPC channel.
export async function runDesktopHost(connect) {
  let ownerId,
    pairing,
    controls,
    preparing,
    retiring = false,
    paused = false,
    finished = false;
  const cancellation = new AbortController();
  let finish;
  const lifetime = new Promise((resolve) => {
    finish = resolve;
  });
  let lastState = "",
    sequence = Promise.resolve();
  const send = (message) => {
    if (process.connected) process.send(message, () => {});
  };
  const publish = (status, message = "") => {
    const entry = JSON.stringify([status, message]);
    if (entry !== lastState) {
      lastState = entry;
      send({ type: "state", status, message });
    }
  };
  function end() {
    if (finished) return;
    finished = true;
    cancellation.abort();
    pairing?.reject(Error("连接已取消。"));
    finish();
  }
  async function stop(drain) {
    if (!controls) {
      if (preparing) {
        await preparing.pauseAdmissions();
        const activity = preparing.updateActivity();
        if (activity.tasks.length || activity.unknown.length) {
          if (drain) {
            retiring = true;
            return;
          }
          if (!paused) preparing.resumeAdmissions();
          throw Error("原任务尚未确认结束，请稍后再试。");
        }
      }
      end();
      return;
    }
    await controls.pause();
    const activity = controls.activity();
    if (activity.tasks.length || activity.unknown.length) {
      if (drain) {
        retiring = true;
        publish("draining", "等待当前任务或工作区授权结束后断开。");
        return;
      }
      if (!paused && !retiring) controls.resume();
      throw Error("仍有任务或工作区授权待完成，请结束后再断开。");
    }
    end();
  }
  const enqueue = (fn) => {
    const result = sequence.then(fn);
    sequence = result.catch(() => {});
    return result;
  };
  const host = {
    get ownerId() {
      return ownerId;
    },
    get signal() {
      return cancellation.signal;
    },
    assertStarting() {
      if (finished || (retiring && !preparing)) throw Error("连接已取消。");
    },
    async attach(controller) {
      host.assertStarting();
      preparing = controller;
      if (paused || retiring) await controller.pauseAdmissions();
    },
    pairing() {
      host.assertStarting();
      return new Promise((resolve, reject) => {
        pairing = { resolve, reject };
        send({ type: "need-pairing" });
      });
    },
    progress: (message) => publish("connecting", message),
    async serve(api) {
      controls = api;
      if (paused || retiring) await api.pause();
      const tick = () => {
        if (finished) return;
        if (retiring) {
          void enqueue(() => stop(true)).catch(() => {});
          return;
        }
        const state = api.device();
        publish(state.connectionStatus, state.error || "");
      };
      tick();
      const timer = setInterval(tick, 1000);
      try {
        await lifetime;
      } finally {
        clearInterval(timer);
      }
    },
  };
  async function action(name) {
    if (name === "retire") {
      retiring = true;
      return stop(true);
    }
    if (name === "activity")
      return controls
        ? controls.activity()
        : { tasks: [], unknown: ["官网 Agent 正在连接"] };
    if (name === "stop") {
      await stop(false);
      return { stopped: true };
    }
    if (name === "pause") {
      paused = true;
      if (controls) await controls.pause();
      else await preparing?.pauseAdmissions();
      return { paused: true };
    }
    if (name === "resume") {
      paused = false;
      if (!retiring) {
        if (controls) controls.resume();
        else preparing?.resumeAdmissions();
      }
      return { resumed: true };
    }
    throw Error("不支持的连接操作。");
  }
  const receive = async (m) => {
    if (m?.type === "start" && !ownerId) {
      if (!/^[a-zA-Z0-9_-]{1,100}$/.test(m.ownerId || "")) return end();
      ownerId = m.ownerId;
      try {
        await connect(host, m.repair === true);
      } catch (error) {
        publish(
          error.code === "DEVICE_REVOKED" ? "revoked" : "error",
          error.code === "EADDRINUSE"
            ? "同一账号的连接工具正在运行，请先在原窗口安全退出。"
            : String(error.message || "连接失败").slice(0, 350),
        );
      } finally {
        end();
        process.off("message", receive);
        if (process.connected) process.disconnect();
      }
      return;
    }
    if (m?.type === "pairing" && pairing) {
      const p = pairing;
      pairing = null;
      if (!retiring && /^[a-f0-9]{32}$/.test(m.code || "")) p.resolve(m.code);
      else p.reject(Error("未取得当前账号的配对信息，请确认登录后重试。"));
      return;
    }
    if (m?.type !== "command" || !Number.isSafeInteger(m.id)) return;
    try {
      let value;
      if (["projects", "folder", "create"].includes(m.action)) {
        if (!controls || paused || retiring || finished)
          throw Error("当前状态无法授权工作区。");
        value = await controls.choose(m.action);
      } else value = await enqueue(() => action(m.action));
      send({ type: "reply", id: m.id, value });
    } catch (error) {
      send({ type: "reply", id: m.id, error: error.message });
    }
  };
  process.on("message", receive);
  process.once("disconnect", () => {
    retiring = true;
    pairing?.reject(Error("轻岛连接已关闭。"));
    void enqueue(() => stop(true)).catch(() => {});
  });
}
