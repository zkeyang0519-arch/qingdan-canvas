"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const originArgument = process.argv.find((value) =>
  value.startsWith("--qingdan-origin="),
);
const expectedOrigin = originArgument?.slice("--qingdan-origin=".length);
const allowedOrigins = new Set([
  expectedOrigin,
  ...process.argv
    .filter((value) => value.startsWith("--qingdan-allow-origin="))
    .map((value) => value.slice("--qingdan-allow-origin=".length)),
]);
if (
  process.isMainFrame &&
  allowedOrigins.has(location.origin) &&
  location.pathname === "/app"
) {
  let beforeQuit = null;
  ipcRenderer.on("qingdan-desktop:prepare-quit", async (_event, token) => {
    if (typeof token !== "string") return;
    try {
      if (!beforeQuit) throw Error("页面尚未准备好保存状态。");
      const result = await beforeQuit();
      ipcRenderer.send("qingdan-desktop:prepared-quit", {
        token,
        ok: true,
        unsynced: result?.unsynced === true,
        hasDraft: result?.hasDraft === true,
        ...(result?.draftsPersisted === true ? { draftsPersisted: true } : {}),
        ...(typeof result?.accountId === "string" &&
        typeof result?.roomId === "string"
          ? { accountId: result.accountId, roomId: result.roomId }
          : {}),
      });
    } catch {
      ipcRenderer.send("qingdan-desktop:prepared-quit", { token, ok: false });
    }
  });
  contextBridge.exposeInMainWorld(
    "qingdanDesktop",
    Object.freeze({
      version: 1,
      getUpdateState: () => ipcRenderer.invoke("qingdan-desktop:update-state"),
      checkForUpdates: () => ipcRenderer.invoke("qingdan-desktop:check-update"),
      installUpdate: () => ipcRenderer.invoke("qingdan-desktop:install-update"),
      cancelUpdate: () => ipcRenderer.invoke("qingdan-desktop:cancel-update"),
      recoverUpdate: () => ipcRenderer.invoke("qingdan-desktop:recover-update"),
      getLocalService: () =>
        ipcRenderer.invoke("qingdan-desktop:local-service", "status"),
      agentConnection: (action) => {
        if (
          ![
            "status",
            "connect",
            "repair",
            "stop",
            "projects",
            "folder",
            "create",
          ].includes(action)
        )
          throw Error("不支持的官网 Agent 操作。");
        return ipcRenderer.invoke("qingdan-desktop:agent", action);
      },
      onAgentConnection: (callback) => {
        if (typeof callback !== "function")
          throw TypeError("A connection callback is required");
        const listener = (_event, state) => callback(state);
        ipcRenderer.on("qingdan-desktop:agent-state", listener);
        return () =>
          ipcRenderer.removeListener("qingdan-desktop:agent-state", listener);
      },
      startLocalService: () =>
        ipcRenderer.invoke("qingdan-desktop:local-service", "start"),
      retryLocalService: () =>
        ipcRenderer.invoke("qingdan-desktop:local-service", "retry"),
      stopLocalService: () =>
        ipcRenderer.invoke("qingdan-desktop:local-service", "stop"),
      openLocalWorkspace: () =>
        ipcRenderer.invoke("qingdan-desktop:local-service", "open"),
      onLocalServiceState: (callback) => {
        if (typeof callback !== "function")
          throw TypeError("A service callback is required");
        const listener = (_event, state) => callback(state);
        ipcRenderer.on("qingdan-desktop:local-service-state", listener);
        return () =>
          ipcRenderer.removeListener(
            "qingdan-desktop:local-service-state",
            listener,
          );
      },
      onUpdateState: (callback) => {
        if (typeof callback !== "function")
          throw new TypeError("An update callback is required");
        const listener = (_event, state) => callback(state);
        ipcRenderer.on("qingdan-desktop:update-state", listener);
        return () =>
          ipcRenderer.removeListener("qingdan-desktop:update-state", listener);
      },
      setLayout: (layout) =>
        ipcRenderer.invoke("qingdan-desktop:layout", layout),
      setContext: (context) =>
        ipcRenderer.invoke("qingdan-desktop:context", context),
      getPlacement: () => ipcRenderer.invoke("qingdan-desktop:placement"),
      drag: (action, origin) =>
        ipcRenderer.invoke("qingdan-desktop:drag", action, origin),
      onPlacement: (callback) => {
        if (typeof callback !== "function")
          throw new TypeError("A placement callback is required");
        const listener = (_event, placement) => callback(placement);
        ipcRenderer.on("qingdan-desktop:placement", listener);
        return () =>
          ipcRenderer.removeListener("qingdan-desktop:placement", listener);
      },
      hide: () => ipcRenderer.invoke("qingdan-desktop:hide"),
      openWorkspace: (roomId) =>
        ipcRenderer.invoke("qingdan-desktop:open-workspace", roomId),
      onBeforeQuit: (callback) => {
        if (typeof callback !== "function")
          throw new TypeError("A save callback is required");
        beforeQuit = callback;
        return () => {
          if (beforeQuit === callback) beforeQuit = null;
        };
      },
    }),
  );
}
