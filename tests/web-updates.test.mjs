import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const bundle = await build({
  stdin: {
    contents:
      'export {webUpdatesEndpoint} from "./worker/web-updates.ts"; export {webUpdatePosts} from "./worker/web-update-posts.ts";',
    resolveDir: process.cwd(),
  },
  platform: "node",
  format: "esm",
  bundle: true,
  write: false,
});
const { webUpdatesEndpoint, webUpdatePosts } = await import(
  "data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64")
);

const regular = "web-20261211-deadline",
  major = "web-20261210-replies";
function fixture(t, { launch = false } = {}) {
  // Exercise the different alert policies independently from our first
  // rollout, where older announcements are kept in history only.
  if (!launch) {
    const posts = webUpdatePosts.slice();
    const samples = posts.map((item) => {
      if (item.id === regular) return { ...item, level: "regular" };
      if (item.id === major) return { ...item, level: "major" };
      return item;
    });
    webUpdatePosts.splice(0, posts.length, ...samples);
    t.after(() => webUpdatePosts.splice(0, samples.length, ...posts));
  }
  t.mock.method(Date, "now", () => Date.parse("2026-12-12T10:00:00Z"));
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const file of ["0002_accounts.sql", "0012_account_web_updates.sql"])
    db.exec(
      readFileSync(new URL("../migrations/" + file, import.meta.url), "utf8"),
    );
  for (const [id, created] of [
    ["first", "2026-10-01"],
    ["second", "2026-10-01"],
    ["middle", "2026-12-10T22:30:00+08:00"],
    ["new", "2026-12-12"],
  ]) {
    db.prepare(
      "INSERT INTO accounts(id,username,name,password_hash,created_at) VALUES(?,?,?,'unused',?)",
    ).run(id, id, id, created);
  }
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          const query = db.prepare(sql);
          return {
            all: () => ({ results: query.all(...args) }),
            run: () => ({ meta: query.run(...args) }),
          };
        },
      };
    },
    batch(statements) {
      return statements.map((s) => s.run());
    },
  };
  const send = async (account, input, env = "test") => {
    const request = new Request(
      "https://app.test/api/profile/web-updates",
      input
        ? {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          }
        : {},
    );
    const result = await webUpdatesEndpoint(
      request,
      { APP_ENV: env, DB },
      account,
    );
    return result.json();
  };
  return {
    send,
    db,
    items: async (account, env) => (await send(account, null, env)).items,
  };
}
const unread = (items) => items.filter((p) => p.unread).map((p) => p.id);

test("首次发布仅本期亮红点，未启用助手时只介绍通用修复", async (t) => {
  const { items, send } = fixture(t, { launch: true });
  const id = "web-20261213-workflow";
  const now = Date.parse(webUpdatePosts.find((p) => p.id === id).publishedAt);
  assert.deepEqual(unread(await items("first")), []);
  t.mock.method(Date, "now", () => now);
  const list = await items("first");
  assert.deepEqual(unread(list), [id]);
  assert.equal(list[0].level, "dot");
  assert.equal(list[0].target, "multiHandoff");
  assert.match(list[0].description, /Shift.*位置.*误删/);
  const preview = await items("first", "preview");
  assert.deepEqual(unread(preview), [id]);
  assert.equal(preview[0].target, undefined);
  assert.doesNotMatch(JSON.stringify(preview), /助手|multiHandoff/);
  await send("first", { action: "read", ids: [id] });
  assert.deepEqual(unread(await items("first")), []);
});

test("网页版更新按时间倒序、ID 唯一，未发布、未开放及注册前的功能不误报", async (t) => {
  const { items } = fixture(t);
  const stamps = webUpdatePosts.map((p) => Date.parse(p.publishedAt));
  assert.ok(stamps.every(Number.isFinite));
  assert.deepEqual(
    stamps,
    stamps.toSorted((a, b) => b - a),
  );
  assert.equal(
    new Set(webUpdatePosts.map((p) => p.id)).size,
    webUpdatePosts.length,
  );
  const list = await items("first");
  assert.ok(
    list.some((p) => p.id === major && p.level === "major" && p.unread),
  );
  assert.ok(list.some((p) => p.level === "history" && !p.unread));
  assert.deepEqual(unread(await items("middle")), [regular]);
  assert.deepEqual(unread(await items("new")), []);
  assert.equal((await items("new")).length, list.length);
  assert.ok((await items("first", "preview")).every((p) => !p.agent));
  t.mock.method(Date, "now", () => Date.parse("2026-12-10T23:00:00+08:00"));
  assert.ok(!(await items("first")).some((p) => p.id === regular));
});

test("同账号多窗口只有一个能弹出，关闭后仍有红点，重复已读不影响其他账号", async (t) => {
  const { items, send, db } = fixture(t);
  const show = () => send("first", { action: "show", ids: [major] });
  assert.equal(
    (await Promise.all([show(), show()])).filter((x) => x.claimed).length,
    1,
  );
  let item = (await items("first")).find((p) => p.id === major);
  assert.ok(item.shown && item.unread);
  await send("first", { action: "read", ids: [major] });
  await send("first", { action: "read", ids: [major] });
  assert.equal((await show()).claimed, false);
  assert.equal(unread(await items("first")).includes(major), false);
  assert.equal(unread(await items("second")).includes(major), true);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM account_web_updates").get().n,
    1,
  );
});

test("摘要只清除显示过的未读 ID，先读后展示不会补弹，不接受任意编号", async (t) => {
  const { items, send } = fixture(t);
  const subset = unread(await items("first")).filter((id) => id !== regular);
  await send("first", { action: "show", ids: subset });
  assert.ok(
    (await items("first"))
      .filter((p) => subset.includes(p.id))
      .every((p) => p.shown && p.unread),
  );
  await send("first", { action: "read", ids: subset });
  assert.deepEqual(unread(await items("first")), [regular]);
  await send("first", { action: "read", ids: [regular] });
  assert.equal(
    (await send("first", { action: "show", ids: [regular] })).claimed,
    false,
  );
  for (const ids of [[], ["unknown"], [regular, regular], [regular, "unknown"]])
    await assert.rejects(send("second", { action: "read", ids }), {
      status: 400,
    });
  await assert.rejects(
    send("second", { action: "read", ids: [major] }, "preview"),
    { status: 400 },
  );
  await assert.rejects(send("second", { action: "delete", ids: [regular] }), {
    status: 400,
  });
  assert.ok(unread(await items("second")).includes(regular));
});
