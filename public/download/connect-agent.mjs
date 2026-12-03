import { createHash } from "node:crypto";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { hostname } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

// Runs on the execution PC using the Node and Runner shipped with Qingdao.
const origin = "https://todo.zky.lol";
async function connect() {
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
  const previous = await readFile(accountFile, "utf8")
    .then(JSON.parse)
    .catch((error) => {
      if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    });
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const lock = createServer((socket) => socket.end());
  let controller;
  try {
    console.log("轻单官网执行设备 · " + origin);
    const line = (
      await prompt.question(
        previous
          ? "回车重新连接上次的账号，或粘贴新账号的官网配对信息："
          : "请粘贴官网「设备管理」生成的配对信息：",
      )
    ).trim();
    const [ownerId, pairingCode, ...rest] = line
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
    controller = new RunnerDeviceController({
      stateDir,
      serverOrigin: origin,
      executionEnabled: true,
    });
    const before = controller.status(ownerId);
    if (!before.paired && !pairingCode)
      throw Error("请重新运行并输入官网配对信息。");
    for (const workspace of before.workspaces)
      console.log("已授权目录：" + workspace.displayPath);
    const directory = (
      await prompt.question(
        before.workspaces.length
          ? "输入要新增授权的项目绝对路径，或回车沿用已授权目录："
          : "允许官网任务使用哪个项目目录？请输入该目录的绝对路径：",
      )
    )
      .trim()
      .replace(/^"(.*)"$/, "$1");
    if (
      (!directory && !before.workspaces.length) ||
      (directory &&
        (!path.isAbsolute(directory) ||
          path.resolve(directory) === path.parse(path.resolve(directory)).root))
    )
      throw Error("请选择一个具体的项目目录。");
    await controller.start();
    if (!before.paired)
      await controller.pair({
        ownerId,
        pairingCode,
        deviceName: hostname().slice(0, 100),
      });
    if (directory)
      await controller.registerWorkspace(ownerId, { root: directory });
    await controller.setEnabled(ownerId, true);
    const pendingAccount = accountFile + "." + process.pid;
    await writeFile(pendingAccount, JSON.stringify({ ownerId, connectionId }));
    await rename(pendingAccount, accountFile);
    console.log("正在连接官网并同步已授权项目…");
    const deadline = Date.now() + 45000;
    let status = controller.status(ownerId);
    while (status.connectionStatus !== "online") {
      if (status.connectionStatus === "revoked" || Date.now() >= deadline)
        throw Error(
          status.error || "设备尚未上线，请检查官网连接和设备授权后重试。",
        );
      await delay(500);
      status = controller.status(ownerId);
    }
    for (const workspace of status.workspaces)
      await controller.executionContext(ownerId, workspace.workspaceId);
    console.log(
      "回到官网，在「项目绑定」选择在线设备和项目。执行期间请保留此窗口。",
    );
    for (;;) {
      await prompt.question("回车断开连接并退出。");
      await controller.pauseAdmissions();
      const active = controller.updateActivity();
      if (!active.tasks.length && !active.unknown.length) break;
      controller.resumeAdmissions();
      console.log("还有任务正在执行或等待确认，请在官网处理后再退出。");
    }
  } finally {
    prompt.close();
    await controller?.close();
    if (lock.listening) lock.close();
  }
}
connect().catch((error) => {
  console.error(
    error.code === "EADDRINUSE"
      ? "此账号的设备连接窗口已在运行。"
      : error.message,
  );
  process.exitCode = 1;
});
