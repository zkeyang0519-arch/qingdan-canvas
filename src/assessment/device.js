// Separate from room drafts and backups. Never send any part of this database
// through the shared object or model APIs.
const databaseName = "qingdan-task-experience";
const changed = "qingdan-experience-changed";
const unavailable = "当前环境无法使用本机经验库，清单和基础评估仍可用。";

export function dayKey(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
}

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(databaseName, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore("settings");
      const rows = db.createObjectStore("records", {
        keyPath: ["account", "room", "project", "id"],
      });
      rows.createIndex("owner", "account");
      rows.createIndex("scope", ["account", "room", "project"]);
    };
    r.onerror = () => reject(r.error);
    r.onsuccess = () => resolve(r.result);
  });
}

function read(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function transaction(account, mode, fn) {
  if (!account) throw Error("请先登录账号。");
  const db = await open().catch(() => {
    throw Error(unavailable);
  });
  try {
    const tx = db.transaction(["settings", "records"], mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () =>
        reject(Error("本机记录未能保存，请检查浏览器存储空间。"));
    });
    const settings = tx.objectStore("settings");
    const rows = tx.objectStore("records");
    try {
      const pref = (await read(settings.get(account))) ?? {
        enabled: false,
        epoch: 0,
      };
      const result = await fn(pref, rows, settings);
      await done;
      return result;
    } catch (error) {
      try {
        tx.abort();
      } catch {}
      await done.catch(() => {});
      throw error;
    }
  } finally {
    db.close();
  }
}

function channelForUpdates() {
  try {
    return typeof window.BroadcastChannel === "function"
      ? new window.BroadcastChannel(changed)
      : null;
  } catch {
    return null;
  }
}

function notify(account) {
  window.dispatchEvent(new CustomEvent(changed, { detail: account }));
  const channel = channelForUpdates();
  if (channel) {
    channel.postMessage(account);
    channel.close();
  }
}

export function subscribe(account, refresh) {
  const onLocal = (e) => {
    if (e.detail === account) refresh();
  };
  window.addEventListener(changed, onLocal);
  const channel = channelForUpdates();
  if (channel)
    channel.onmessage = (e) => {
      if (e.data === account) refresh();
    };
  window.addEventListener("focus", refresh);
  return () => {
    window.removeEventListener(changed, onLocal);
    window.removeEventListener("focus", refresh);
    channel?.close();
  };
}

export function loadLibrary(account, room, project) {
  return transaction(account, "readonly", async (pref, rows) => {
    const count = await read(rows.index("owner").count(account));
    const projects = Array.isArray(project) ? project : [project];
    const records =
      pref.enabled && room && project
        ? (
            await Promise.all(
              projects.map((id) =>
                read(rows.index("scope").getAll([account, room, id])),
              ),
            )
          ).flat()
        : [];
    return { ...pref, count, records };
  });
}

export async function configureLibrary(account, action) {
  await transaction(account, "readwrite", async (pref, rows, settings) => {
    if (action === "clear") {
      const keys = await read(rows.index("owner").getAllKeys(account));
      for (const k of keys) rows.delete(k);
    } else if (action === "enable" || action === "disable") {
      pref.enabled = action === "enable";
    } else throw Error("不支持的经验库操作。");
    // Keep today's quota across toggles and clears. Invalidate stale dialogs.
    settings.put({ ...pref, epoch: pref.epoch + 1 }, account);
  });
  notify(account);
}

function checked(scope, pref) {
  if (
    !pref.enabled ||
    pref.epoch !== scope.epoch ||
    !scope.room ||
    !scope.project
  )
    throw Error("经验库设置已变化，请重新打开。");
}

export function reservePrompt(scope, valid) {
  return transaction(scope.account, "readwrite", (pref, rows, settings) => {
    checked(scope, pref);
    const today = dayKey();
    // Read and claim in the same transaction, including across browser tabs.
    if (pref.lastPrompt >= today || !valid()) return false;
    settings.put({ ...pref, lastPrompt: today }, scope.account);
    return true;
  });
}

export async function writeCase(scope, subject, patch, valid) {
  const { account, room, project } = scope;
  const { id, revision, completedAt } = subject;
  await transaction(account, "readwrite", async (pref, rows) => {
    checked(scope, pref);
    const key = [account, room, project, id];
    const old = await read(rows.get(key));
    if (!valid()) throw Error("待办已更新，请重新打开。");
    if (patch === null) {
      rows.delete(key);
      return;
    }
    const current =
      old?.revision === revision &&
      (!old.completedAt || old.completedAt === completedAt)
        ? old
        : null;
    const review = patch.review ?? current?.review;
    const correction = patch.correction ?? current?.correction;
    const mine = patch.mine ?? current?.mine ?? false;
    if (!review && !correction && !mine) rows.delete(key);
    else
      rows.put({
        account,
        room,
        project,
        id,
        revision,
        completedAt,
        correction,
        mine,
        review,
        updatedAt: Date.now(),
      });
  });
  notify(account);
}

export async function pruneCases(scope, stale, valid) {
  const { account, room, project } = scope;
  const removed = await transaction(
    account,
    "readwrite",
    async (pref, rows) => {
      checked(scope, pref);
      let count = 0;
      for (const item of stale) {
        const key = [account, room, project, item.id];
        const old = await read(rows.get(key));
        if (old?.updatedAt !== item.updatedAt || !valid()) continue;
        rows.delete(key);
        count++;
      }
      return count;
    },
  );
  if (removed) notify(account);
}
