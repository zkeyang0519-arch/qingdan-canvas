import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  readFile,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { hostname } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  discoverDesktop,
  executionRuntime,
  listDesktopProjects,
  directoryForGrant,
  createWorkspaceFolder,
} from "./codex.mjs";
import { createWorkspaceBrowser } from "./workspace-browser.mjs";
import { nativePicker, openPickerBridge } from "./workspace-picker.mjs";
import { runDesktopHost } from "./desktop-host.mjs";

const origin = "https://todo.zky.lol";
// Injected from the release lockfile when building the standalone download.
const locked = __QINGDAN_EXECUTION_PACKAGE__;
async function readConnection(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}
async function connect(host, repair = false) {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA)
    throw Error("请在 Windows 执行电脑上运行此连接工具。");
  const runtime = path.join(
    path.dirname(process.execPath),
    "runner",
    "dist",
    "index.js",
  );
  await access(runtime).catch(() => {
    throw Error(
      "请使用轻岛原版安装目录中的 resources\\local-service\\node.exe 运行此文件。",
    );
  });
  const { RunnerDeviceController } = await import(pathToFileURL(runtime).href);
  const base = path.join(process.env.LOCALAPPDATA, "QingdanRunner", "website");
  await mkdir(base, { recursive: true });
  const accountFile = path.join(base, "last-connection.json");
  const last = await readConnection(accountFile);
  const accountPath = (id) =>
    path.join(
      base,
      "account-" + createHash("sha256").update(id).digest("hex") + ".json",
    );
  const previous = host
    ? ((await readConnection(accountPath(host.ownerId))) ?? last)
    : last;
  const prompt = host
    ? null
    : createInterface({
        input: process.stdin,
        output: process.stdout,
      });
  const lock = createServer((socket) => socket.end());
  let controller, bridge;
  try {
    console.log("轻单官网执行设备 · " + origin);
    const reuse =
      !repair &&
      previous?.ownerId === host?.ownerId &&
      /^[a-f0-9]{32}$/.test(previous?.connectionId || "");
    const line = host
      ? reuse
        ? ""
        : host.ownerId + ":" + (await host.pairing())
      : (
          await prompt.question(
            previous
              ? "回车重新连接上次的账号，或粘贴新账号的官网配对信息："
              : "请粘贴官网「设备管理」生成的配对信息：",
          )
        ).trim();
    let [ownerId, pairingCode, ...rest] = line
      ? line.split(":")
      : [previous?.ownerId];
    if (
      typeof ownerId !== "string" ||
      !/^[a-zA-Z0-9_-]{1,100}$/.test(ownerId) ||
      rest.length ||
      (line && !/^[a-f0-9]{32}$/.test(pairingCode || ""))
    )
      throw Error("配对信息不完整，请重新从官网复制。");
    const accountKey = createHash("sha256").update(ownerId).digest("hex");
    const connectionId = line
      ? createHash("sha256").update(line).digest("hex").slice(0, 32)
      : previous.connectionId;
    if (!/^[a-f0-9]{32}$/.test(connectionId))
      throw Error("连接记录无效，请使用新的官网配对信息。");
    const stateDir = path.join(base, connectionId);
    await new Promise((resolve, reject) => {
      lock.once("error", reject);
      lock.listen("\\\\.\\pipe\\qingdan-web-runner-" + accountKey, resolve);
    });
    await mkdir(stateDir, { recursive: true });
    const desktop = await discoverDesktop();
    const report = host ? host.progress : console.log;
    report(
      desktop
        ? "已自动找到 Codex：" + desktop.version
        : "正在准备轻单的兼容 Codex。",
    );
    const engine = await executionRuntime(
      base,
      path.dirname(process.execPath),
      desktop,
      locked,
      report,
      host?.signal,
    );
    host?.assertStarting();
    controller = new RunnerDeviceController({
      stateDir,
      serverOrigin: origin,
      executionEnabled: true,
      executionCodex: engine,
    });
    await host?.attach(controller);
    host?.assertStarting();
    const before = controller.status(ownerId);
    if (host && !before.paired && !pairingCode)
      pairingCode = await host.pairing();
    if (!before.paired && !pairingCode)
      throw Error("请重新运行并输入官网配对信息。");
    for (const workspace of before.workspaces)
      console.log("已授权目录：" + workspace.displayPath);
    await controller.start();
    host?.assertStarting();
    if (!before.paired)
      await controller.pair({
        ownerId,
        pairingCode,
        deviceName: hostname().slice(0, 100),
      });
    host?.assertStarting();
    await controller.setEnabled(ownerId, true);
    for (const file of [accountPath(ownerId), accountFile]) {
      const pendingAccount = file + "." + process.pid;
      await writeFile(
        pendingAccount,
        JSON.stringify({ ownerId, connectionId }),
      );
      await rename(pendingAccount, file);
    }
    report("正在连接官网并同步已授权项目…");
    const deadline = Date.now() + 45000;
    let status = controller.status(ownerId);
    while (status.connectionStatus !== "online") {
      host?.assertStarting();
      if (status.connectionStatus === "revoked")
        throw Object.assign(
          Error("设备授权已撤销。请点重新配对后再次选择工作区。"),
          { code: "DEVICE_REVOKED" },
        );
      if (Date.now() >= deadline)
        throw Error(
          status.error || "设备尚未上线，请检查官网连接和设备授权后重试。",
        );
      await delay(500);
      status = controller.status(ownerId);
    }
    const runnerId = status.runnerId;
    let disconnecting = false;
    const checkDevice = () => {
      const state = controller.status(ownerId);
      if (
        disconnecting ||
        !state.paired ||
        state.runnerId !== runnerId ||
        state.connectionStatus !== "online"
      )
        throw Error("设备连接已变化，请等设备上线后重新选择。");
    };
    const sync = async (workspace) => {
      try {
        await controller.executionContext(ownerId, workspace.workspaceId);
        return true;
      } catch (error) {
        console.error(
          "目录已授权，项目上下文同步失败：",
          workspace.displayPath,
          error.message,
        );
        return false;
      }
    };
    let choosing = false;
    const authorize = async (root, name) => {
      checkDevice();
      const canonical = await realpath(root);
      checkDevice();
      const state = await controller.registerWorkspace(ownerId, {
        root,
        name: (name || path.basename(root)).slice(0, 100),
      });
      const workspace = state.workspaces.find(
        (w) => w.displayPath.toLowerCase() === canonical.toLowerCase(),
      );
      return !!workspace && (await sync(workspace));
    };
    const listProjects = (signal) =>
      listDesktopProjects(desktop || engine, signal);
    const browser = createWorkspaceBrowser({
      listProjects,
      authorize,
      checkDevice,
    });
    const choose = async (mode, signal) => {
      if (choosing) throw Error("请先完成这台电脑上已打开的授权窗口。");
      checkDevice();
      choosing = true;
      try {
        const projects =
          mode === "projects"
            ? await listDesktopProjects(desktop || engine)
            : [];
        signal?.throwIfAborted();
        const selected = await nativePicker(mode, projects, signal);
        let granted = 0,
          pending = 0,
          failed = 0;
        for (const item of selected) {
          signal?.throwIfAborted();
          checkDevice();
          try {
            const root = item.parent
              ? await createWorkspaceFolder(item.parent, item.name)
              : await directoryForGrant(item.path);
            checkDevice();
            const ready = await authorize(root, item.name);
            granted++;
            if (!ready) pending++;
          } catch (error) {
            failed++;
            console.error("目录授权未完成：", error.message);
          }
        }
        const message = !selected.length
          ? "已取消选择。"
          : `已授权 ${granted} 个目录。` +
            (pending
              ? `其中 ${pending} 个等待同步，请在连接窗口核对后重新选择。`
              : "") +
            (failed ? `另有 ${failed} 个未完成，请查看连接窗口。` : "");
        console.log(message);
        return { granted, message };
      } finally {
        choosing = false;
      }
    };
    try {
      bridge = await openPickerBridge({
        ownerId,
        runnerId,
        choose: host ? undefined : choose,
        browse: browser.handle,
      });
    } catch (error) {
      if (host)
        throw Error(
          "网页项目选择入口未能启动，请检查连接工具是否重复运行后重试。",
        );
      console.error(
        "浏览器授权入口未启动，仍可在此窗口选择项目。",
        error.code || "",
      );
    }
    for (const workspace of status.workspaces) await sync(workspace);
    if (host) {
      await host.serve({
        device: () => controller.status(ownerId),
        activity: () => {
          const activity = controller.updateActivity();
          return choosing || browser.writing()
            ? {
                ...activity,
                unknown: [...activity.unknown, "工作区授权窗口已打开"],
              }
            : activity;
        },
        pause: async () => {
          disconnecting = true;
          await controller.pauseAdmissions();
        },
        resume: () => {
          disconnecting = false;
          controller.resumeAdmissions();
        },
      });
      return;
    }
    console.log(
      "设备已上线。可在官网「项目绑定」选择 Codex 项目或浏览这台电脑的文件夹。执行期间请保留此窗口。",
    );
    if (!status.workspaces.length)
      await choose("projects").catch((error) => console.error(error.message));
    for (;;) {
      const action = (
        await prompt.question(
          "[P] 选择 Codex 项目  [F] 浏览电脑文件夹  [N] 新建文件夹  [回车] 断开并退出：",
        )
      )
        .trim()
        .toLowerCase();
      if (["p", "f", "n"].includes(action)) {
        await choose({ p: "projects", f: "folder", n: "create" }[action]).catch(
          (error) => console.error(error.message),
        );
        continue;
      }
      if (action || choosing || browser.writing()) continue;
      disconnecting = true;
      await controller.pauseAdmissions();
      const active = controller.updateActivity();
      if (!active.tasks.length && !active.unknown.length) break;
      controller.resumeAdmissions();
      disconnecting = false;
      console.log("还有任务正在执行或等待确认，请在官网处理后再退出。");
    }
  } finally {
    bridge?.close();
    prompt?.close();
    await controller?.close();
    if (lock.listening) lock.close();
  }
}
(process.send && process.argv.includes("--desktop")
  ? runDesktopHost(connect)
  : connect()
).catch((error) => {
  console.error(
    error.code === "EADDRINUSE"
      ? "此账号的设备连接窗口已在运行。"
      : error.message,
  );
  process.exitCode = 1;
});
