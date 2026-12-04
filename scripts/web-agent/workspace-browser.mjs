import { randomUUID } from "node:crypto";
import { readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createWorkspaceFolder, directoryForGrant } from "./codex.mjs";

async function localRoots() {
  const { stdout } = await promisify(execFile)(
    path.join(
      process.env.SystemRoot,
      "System32/WindowsPowerShell/v1.0/powershell.exe",
    ),
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -in 'Fixed','Removable' -and $_.IsReady } | ForEach-Object { $_.RootDirectory.FullName }",
    ],
    { windowsHide: true, timeout: 5000 },
  );
  return stdout
    .trim()
    .split(/\r?\n/)
    .filter((p) => /^[A-Z]:\\$/i.test(p))
    .map((p) => ({ name: p, path: p }));
}
async function describe(p) {
  const resolved = await realpath(p);
  const s = await stat(resolved, { bigint: true });
  if (!s.isDirectory()) throw Error("此文件夹已不存在。");
  return { root: resolved, identity: [s.dev, s.ino, s.birthtimeNs].join(":") };
}
const key = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const keysAre = (obj, keys) =>
  Object.keys(obj).length === keys.length &&
  keys.every((k) => Object.hasOwn(obj, k));

export function createWorkspaceBrowser({
  listProjects,
  listRoots = localRoots,
  authorize,
  checkDevice,
  now = Date.now,
}) {
  const sessions = new Map();
  let writing = false;
  async function entry(s, dir) {
    const meta = await describe(dir.path);
    const index = key(dir.path);
    const existing = s.paths.get(index);
    if (
      existing &&
      existing.identity === meta.identity &&
      key(existing.root) === key(meta.root)
    )
      return existing;
    if (s.entries.size >= 16000)
      throw Error("已浏览的目录过多，请重新打开选择器。");
    const item = {
      id: randomUUID(),
      path: dir.path,
      name: dir.name || path.basename(dir.path),
      ...meta,
    };
    s.paths.set(index, item);
    s.entries.set(item.id, item);
    return item;
  }
  const view = (e) => ({
    id: e.id,
    name: e.name,
    path: e.path,
    selectable: path.parse(e.root).root !== e.root,
  });
  async function selected(s, id) {
    const item = s.entries.get(id);
    if (!item) throw Error("选择已过期，请重新读取目录。");
    const current = await describe(item.path);
    if (
      key(current.root) !== key(item.root) ||
      current.identity !== item.identity
    )
      throw Error("文件夹已更改，请重新读取后再选择。");
    return item;
  }
  async function list(s, id, offset, signal) {
    let dirs,
      location = null;
    if (s.mode === "projects") {
      if (id !== null) throw Error("项目选择无效。");
      s.projects ??= await listProjects(signal);
      dirs = s.projects;
    } else if (id === null) dirs = await listRoots();
    else {
      location = await selected(s, id);
      dirs = (await readdir(location.root, { withFileTypes: true }))
        .filter((d) => d.isDirectory() && !d.isSymbolicLink())
        .map((d) => ({ name: d.name, path: path.join(location.root, d.name) }))
        .sort((a, b) =>
          a.name.localeCompare(b.name, "zh-CN", { numeric: true }),
        );
    }
    signal?.throwIfAborted();
    const entries = (
      await Promise.all(
        dirs.slice(offset, offset + 100).map(async (d) => {
          try {
            return view(await entry(s, d));
          } catch (error) {
            if (
              ["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EBUSY"].includes(
                error.code,
              )
            )
              return null;
            throw error;
          }
        }),
      )
    ).filter(Boolean);
    checkDevice();
    signal?.throwIfAborted();
    return {
      session: s.id,
      location: location ? view(location) : null,
      entries,
      next: offset + 100 < dirs.length ? offset + 100 : null,
    };
  }
  async function handle(op, signal) {
    checkDevice();
    signal?.throwIfAborted();
    for (const [id, s] of sessions)
      if (s.expires <= now() && !s.pending) sessions.delete(id);
    if (
      op.kind === "open" &&
      keysAre(op, ["kind", "mode"]) &&
      ["projects", "folder", "create"].includes(op.mode)
    ) {
      if (sessions.size >= 24) {
        const oldest = [...sessions.values()]
          .filter((v) => !v.pending)
          .sort((a, b) => a.expires - b.expires)[0];
        if (oldest) sessions.delete(oldest.id);
      }
      const s = {
        id: randomUUID(),
        mode: op.mode,
        expires: now() + 300000,
        entries: new Map(),
        paths: new Map(),
        created: new Map(),
      };
      sessions.set(s.id, s);
      try {
        return await list(s, null, 0, signal);
      } catch (error) {
        sessions.delete(s.id);
        throw error;
      }
    }
    const s = sessions.get(op.session);
    if (!s) throw Error("选择已过期，请重新打开。");
    s.expires = now() + 300000;
    if (
      op.kind === "list" &&
      keysAre(op, ["kind", "session", "id", "offset"]) &&
      (op.id === null || typeof op.id === "string") &&
      Number.isSafeInteger(op.offset) &&
      op.offset >= 0
    )
      return list(s, op.id, op.offset, signal);
    if (
      op.kind !== "grant" ||
      !keysAre(
        op,
        s.mode === "create"
          ? ["kind", "session", "ids", "name"]
          : ["kind", "session", "ids"],
      ) ||
      !Array.isArray(op.ids) ||
      !op.ids.length ||
      op.ids.length > 100 ||
      op.ids.some((id) => typeof id !== "string") ||
      new Set(op.ids).size !== op.ids.length ||
      (s.mode !== "projects" && op.ids.length !== 1)
    )
      throw Error("请重新选择要授权的目录。");
    const requestKey = JSON.stringify([op.ids, op.name]);
    if (s.receipt?.key === requestKey) return s.receipt.value;
    if (writing) throw Error("正在保存另一项工作区授权，请稍后重试。");
    writing = s.pending = true;
    try {
      const items = await Promise.all(op.ids.map((id) => selected(s, id)));
      let granted = 0,
        unsynced = 0;
      const errors = [];
      for (const item of items) {
        checkDevice();
        signal?.throwIfAborted();
        try {
          let root = item.root,
            name = item.name;
          if (s.mode === "create") {
            if (!s.created.has(requestKey)) {
              const created = await createWorkspaceFolder(item.root, op.name);
              s.created.set(
                requestKey,
                (await entry(s, { name: op.name, path: created })).id,
              );
            }
            const child = await selected(s, s.created.get(requestKey));
            root = child.root;
            name = child.name;
          }
          await directoryForGrant(root);
          checkDevice();
          signal?.throwIfAborted();
          const ready = await authorize(root, name);
          granted++;
          if (!ready) unsynced++;
        } catch (error) {
          if (signal?.aborted) throw error;
          errors.push(
            item.name +
              "：" +
              (error.code === "EACCES" || error.code === "EPERM"
                ? "没有此目录的写入权限。"
                : error.message),
          );
        }
      }
      const message = [
        granted ? `已授权 ${granted} 个目录，可在下方选择并绑定。` : "",
        unsynced ? `${unsynced} 个目录仍待同步。` : "",
        ...errors,
      ]
        .filter(Boolean)
        .join(" ");
      if (!granted) throw Error(message);
      const value = { granted, message };
      if (!errors.length) s.receipt = { key: requestKey, value };
      return value;
    } finally {
      s.pending = writing = false;
    }
  }
  return { handle, writing: () => writing };
}
