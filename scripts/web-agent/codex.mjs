import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { CodexClient } from "../../runner/codex-client.ts";
import { codexRuntime } from "../pi-local/codex-runtime.mjs";
import { discoverCodex } from "../../codex-connector/discovery.mjs";

const exec = promisify(execFile);
const binary = "package/vendor/x86_64-pc-windows-msvc/bin/codex.exe";

// Only the package and SHA-512 from Qingdan's checked-in npm lock are embedded.
// The Runner continues to enforce its execution protocol version.
export async function executionRuntime(
  base,
  service,
  desktop,
  locked,
  report = console.log,
  signal,
) {
  signal?.throwIfAborted();
  const pin = JSON.parse(
    await readFile(path.join(service, "runner/protocol-version.json"), "utf8"),
  );
  if (pin.codexVersion !== locked.version)
    throw Error("轻岛与此连接工具的执行版本不同，请更新连接工具或轻岛。");
  if (desktop?.version === "codex-cli " + locked.version) return desktop;
  const require = createRequire(path.join(service, "runner/dist/index.js"));
  try {
    const cli = require.resolve("@openai/codex/bin/codex.js");
    const args = [cli];
    const { stdout } = await exec(process.execPath, [...args, "--version"], {
      timeout: 10000,
      windowsHide: true,
    });
    if (stdout.trim() === "codex-cli " + pin.codexVersion)
      return { command: process.execPath, args };
  } catch {
    /* The 0.3.13 installer omitted this optional runtime. */
  }
  const engines = path.join(base, "engines"),
    installed = path.join(engines, pin.codexVersion);
  const command = path.join(installed, binary);
  try {
    await access(command);
    return { command };
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  await mkdir(engines, { recursive: true });
  const stage = await mkdtemp(path.join(engines, "prepare-"));
  try {
    report("正在准备项目任务使用的 Codex 兼容组件（首次下载并校验）…");
    const archive = path.join(stage, "package.tgz");
    const response = await fetch(locked.url, {
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(300000),
        ...(signal ? [signal] : []),
      ]),
    });
    if (!response.ok || !response.body)
      throw Error("Codex 兼容组件下载失败，请检查网络后重试。");
    const hash = createHash("sha512");
    let size = 0;
    await pipeline(
      response.body,
      new Transform({
        transform(chunk, _, done) {
          size += chunk.length;
          if (size > 512 * 1024 * 1024)
            return done(Error("Codex 兼容组件大小异常。"));
          hash.update(chunk);
          done(null, chunk);
        },
      }),
      createWriteStream(archive, { flags: "wx" }),
    );
    if ("sha512-" + hash.digest("base64") !== locked.integrity)
      throw Error("Codex 兼容组件校验失败。");
    await exec(
      path.join(process.env.SystemRoot, "System32", "tar.exe"),
      ["-xf", archive, "-C", stage, "package/vendor"],
      { windowsHide: true, timeout: 180000, signal },
    );
    await rm(archive);
    const { stdout } = await exec(path.join(stage, binary), ["--version"], {
      windowsHide: true,
      timeout: 10000,
    });
    if (stdout.trim() !== "codex-cli " + pin.codexVersion)
      throw Error("下载的 Codex 组件版本不符。");
    try {
      await rename(stage, installed);
    } catch (e) {
      if (!["EPERM", "EEXIST", "ENOTEMPTY"].includes(e.code)) throw e;
      await access(command);
    }
    return { command };
  } finally {
    if (
      path.dirname(stage) === engines &&
      path.basename(stage).startsWith("prepare-")
    )
      await rm(stage, { recursive: true, force: true });
  }
}

export async function discoverDesktop() {
  const { candidates } = await discoverCodex();
  for (const candidate of candidates) {
    const runtime = codexRuntime({
      command: candidate.command,
      args: candidate.args,
    });
    try {
      return { ...(await runtime.inspect()), env: runtime.env };
    } catch {
      // A stale PATH entry must not hide a working Windows app installation.
    }
  }
  return null;
}

// Older desktop releases kept their sidebar projects locally.
async function savedProjects() {
  const file = path.join(
    process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
    ".codex-global-state.json",
  );
  let state;
  try {
    state = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const projects = state["local-projects"] || {},
    order = state["project-order"];
  const ids = new Set([
    ...(Array.isArray(order) ? order : []),
    ...Object.keys(projects),
  ]);
  const rows = [];
  for (const id of ids) {
    const project = projects[id];
    if (Array.isArray(project?.rootPaths))
      for (const root of project.rootPaths)
        rows.push({ name: project.name, path: root });
  }
  const oldRoots = state["electron-saved-workspace-roots"];
  for (const root of Array.isArray(oldRoots) ? oldRoots : [])
    rows.push({
      name: state["electron-workspace-root-labels"]?.[root],
      path: root,
    });
  return rows;
}

export function selectableRoots(rows) {
  const seen = new Set();
  return rows.flatMap((row) => {
    if (typeof row?.path !== "string" || !path.isAbsolute(row.path)) return [];
    const root = path.resolve(row.path),
      key = root.toLowerCase();
    if (seen.has(key) || root === path.parse(root).root) return [];
    seen.add(key);
    return [
      {
        path: root,
        name:
          (typeof row.name === "string" && row.name.trim()) ||
          path.basename(root),
      },
    ];
  });
}

export async function listDesktopProjects(options, signal) {
  signal?.throwIfAborted();
  const client = new CodexClient({
    ...options,
    protocolPolicy: "probe",
    requestTimeoutMs: 12000,
  });
  try {
    await client.connect();
    signal?.throwIfAborted();
    const auth = await client.request("account/read", { refreshToken: false });
    if (!auth.account && auth.requiresOpenaiAuth !== false)
      throw Error("请先在 Codex 中登录，再重新读取项目。");
    const rows = [],
      seen = new Set();
    let cursor = null;
    try {
      do {
        signal?.throwIfAborted();
        const result = await client.request("project/list", {
          limit: 100,
          cursor,
        });
        if (!Array.isArray(result?.data))
          throw Error("无法识别 Codex 项目列表。");
        for (const project of result.data)
          for (const root of project.roots || [])
            rows.push({ name: project.name, path: root.path });
        cursor = result.nextCursor;
        if (cursor && (seen.has(cursor) || seen.size >= 1000))
          throw Error("Codex 项目列表分页异常。");
        if (cursor) seen.add(cursor);
      } while (cursor);
      return selectableRoots(rows);
    } catch (error) {
      if (
        error.rpcCode !== -32601 &&
        !(
          error.rpcCode === -32600 &&
          /unknown.*(method|variant)|method not found/i.test(error.message)
        )
      )
        throw error;
      const saved = selectableRoots(await savedProjects());
      if (saved.length) return saved;
      // CLI-only versions have no sidebar project registry. Read only cwd
      // metadata from this account's top-level sessions.
      const sessions = [],
        cursors = new Set();
      let next = null;
      do {
        signal?.throwIfAborted();
        const page = await client.request("thread/list", {
          cursor: next,
          limit: 100,
          archived: false,
          currentAccountOnly: true,
          useStateDbOnly: true,
        });
        for (const thread of page.data || [])
          if (!thread.ephemeral && !thread.parentThreadId && thread.cwd)
            sessions.push({ path: thread.cwd });
        next = page.nextCursor;
        if (next && (cursors.has(next) || cursors.size >= 1000))
          throw Error("Codex 会话目录分页异常。");
        if (next) cursors.add(next);
      } while (next);
      return selectableRoots(sessions);
    }
  } finally {
    await client.close();
  }
}

export async function directoryForGrant(directory) {
  if (typeof directory !== "string" || !path.isAbsolute(directory))
    throw Error("请选择一个本机项目文件夹。");
  const root = await realpath(directory);
  if (root === path.parse(root).root || !(await stat(root)).isDirectory())
    throw Error("请选择一个具体的项目文件夹。");
  // Keep the selected path so the registry can detect a later junction change.
  return path.resolve(directory);
}

export async function createWorkspaceFolder(parent, name) {
  if (
    typeof parent !== "string" ||
    !path.isAbsolute(parent) ||
    typeof name !== "string" ||
    !name ||
    name.length > 255 ||
    name !== name.trim() ||
    /[<>:"/\\|?*\x00-\x1f]|\.$/u.test(name) ||
    /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/iu.test(
      name,
    )
  )
    throw Error("请输入有效的 Windows 文件夹名称。");
  const root = path.join(await realpath(parent), name);
  try {
    await mkdir(root);
  } catch (error) {
    if (error.code === "EEXIST")
      throw Error("这里已有同名文件或文件夹，请换一个名称。");
    throw error;
  }
  return root;
}
