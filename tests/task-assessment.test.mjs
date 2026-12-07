import assert from "node:assert/strict";
import test from "node:test";
import { IDBFactory } from "fake-indexeddb";
import {
  dayKey,
  loadLibrary,
  configureLibrary,
  reservePrompt,
  writeCase,
  pruneCases,
} from "../src/assessment/device.js";
import {
  rate,
  suggestTemplate,
  describeTask,
  evaluateTask,
  personalSummary,
} from "../src/assessment/rules.js";

test("分开计算难度和复杂度，未知不降为零，人工输入可覆盖暂估", () => {
  assert.deepEqual(rate([0, 0, null]), {
    min: 0,
    max: 2,
    missing: 1,
    label: "低至中",
  });
  assert.equal(rate([2, null, null]).label, "待评估");
  assert.equal(rate([2, 1, 0]).label, "中");
  assert.equal(rate([2, 1, 1]).label, "高");
  const title = "按现有流程发布官网和 Windows 安装包";
  const estimate = evaluateTask(title);
  assert.equal(estimate.template, "joint");
  assert.equal(estimate.complexity.min, 6);
  assert.equal(estimate.difficulty.missing, 1);
  const updated = evaluateTask(title, {
    template: "joint",
    values: [0, 0, 0, 2, 2, 2],
  });
  assert.equal(updated.confirmed, true);
  assert.equal(updated.difficulty.label, "低");
  assert.deepEqual(updated.complexity, estimate.complexity);
  assert.equal(suggestTemplate("上线构建吧"), "");
  assert.equal(
    suggestTemplate("这次只更新网站，不用重新出 Windows 安装包"),
    "web",
  );
  assert.equal(suggestTemplate("不发官网，只发 Windows 安装包"), "desktop");
});

test("截止、重复数量、他人的经验和子项数量不能单独提高评分", () => {
  assert.deepEqual(
    evaluateTask("今天必须按模板给 100 个文件批量改名"),
    evaluateTask("按模板给 1 个文件批量改名"),
  );
  assert.equal(evaluateTask("我不是第一次做这件事。").values[2], null);
  assert.equal(evaluateTask("项目第一次上线，小周第一次做。").values[2], null);
  assert.equal(evaluateTask("我第一次尝试").values[2], 2);
  assert.equal(evaluateTask("十条子待办").values[4], null);
});

test("修订标识跟随任务内容变化，单纯勾选或调整截止不改变身份", () => {
  const t = {
    key: "x",
    note: { id: "n" },
    block: { createdAt: "abc", runs: [{ type: "text", text: "准备资料" }] },
  };
  const before = describeTask(t);
  t.block.done = true;
  t.block.completedAt = "now";
  t.block.dueAt = "tomorrow";
  assert.equal(describeTask(t).revision, before.revision);
  t.block.remark = { text: "另有要求" };
  assert.notEqual(describeTask(t).revision, before.revision);
});

test("只统计同流程的有效投入，排除范围变化、等待时间和当前任务", () => {
  const cases = [20, 25, 30, 35, 90].map((active, i) => ({
    id: String(i),
    completedAt: String(i),
    correction: { template: "joint" },
    review: {
      active,
      waiting: 500,
      relative: "harder",
      cause: i < 3 ? "experience" : "wait",
    },
  }));
  assert.equal(personalSummary(cases, "joint", "1").median, null);
  cases.push({ ...cases[0], id: "other", correction: { template: "web" } });
  cases.push({
    ...cases[0],
    id: "changed",
    review: { active: 999, cause: "scope" },
  });
  cases.push({
    ...cases[0],
    id: "missing",
    review: { active: null, waiting: 20 },
  });
  assert.deepEqual(personalSummary(cases, "joint", "new"), {
    median: 30,
    count: 5,
    reconsider: true,
  });
  assert.equal(personalSummary(cases, "", "new"), null);
});

function setup(t) {
  const oldWindow = globalThis.window,
    oldDB = globalThis.indexedDB;
  globalThis.window = new EventTarget();
  globalThis.indexedDB = new IDBFactory();
  t.after(() => {
    globalThis.window = oldWindow;
    globalThis.indexedDB = oldDB;
  });
}
const scope = { account: "a", room: "r", project: "p", epoch: 1 };
const subject = {
  id: "task",
  revision: "revision",
  completedAt: "attempt-1",
  text: "不保存的私人原文",
  title: "不保存的标题",
};
const always = () => true;
const load = (s = scope) => loadLibrary(s.account, s.room, s.project);

test("经验库默认关闭，授权前禁止记录；按本地日历计数，多个项目和标签页原子互斥", async (t) => {
  setup(t);
  assert.equal(dayKey(new Date(2026, 6, 1, 0, 1)), "2026-07-01");
  assert.equal(dayKey(new Date(2026, 11, 31, 23, 59)), "2026-12-31");
  assert.equal((await load()).enabled, false);
  await assert.rejects(
    writeCase({ ...scope, epoch: 0 }, subject, { mine: true }, always),
  );
  await configureLibrary("a", "enable");
  assert.equal(await reservePrompt(scope, () => false), false);
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      reservePrompt({ ...scope, room: "r" + i, project: "p" + i }, always),
    ),
  );
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal((await load()).lastPrompt, dayKey());
  await configureLibrary("a", "disable");
  await configureLibrary("a", "enable");
  await configureLibrary("a", "clear");
  assert.equal(await reservePrompt({ ...scope, epoch: 4 }, always), false);
  await configureLibrary("b", "enable");
  assert.equal(await reservePrompt({ ...scope, account: "b" }, always), true);
});

test("本机记录按账号、画布和项目隔离，关闭保留但不读取，清空不会影响其他账号", async (t) => {
  setup(t);
  await configureLibrary("a", "enable");
  await configureLibrary("b", "enable");
  const b = { ...scope, account: "b" };
  await writeCase(
    scope,
    subject,
    { mine: true, review: { active: 12 } },
    always,
  );
  await writeCase(
    scope,
    subject,
    { mine: true, review: { active: 18 } },
    always,
  );
  assert.equal((await load()).count, 1);
  assert.equal((await load()).records[0].review.active, 18);
  assert.doesNotMatch(JSON.stringify(await load()), /私人原文|不保存的标题/);
  for (const other of [
    b,
    { ...scope, project: "p2" },
    { ...scope, room: "r2" },
  ])
    assert.equal((await load(other)).records.length, 0);
  await writeCase(b, subject, { review: { active: 101 } }, always);
  await configureLibrary("a", "disable");
  assert.equal((await load()).count, 1);
  assert.equal((await load()).records.length, 0);
  await configureLibrary("a", "enable");
  assert.equal((await load()).records.length, 1);
  await configureLibrary("a", "clear");
  await assert.rejects(writeCase(scope, subject, { mine: true }, always));
  assert.equal((await load()).count, 0);
  assert.equal((await load(b)).records[0].review.active, 101);
});

test("本地午夜恢复一次提示额度，切回前一天不会再次领取", async (t) => {
  setup(t);
  const yesterday = new Date(2026, 11, 31, 23, 59, 59);
  t.mock.timers.enable({ apis: ["Date"], now: yesterday.getTime() });
  await configureLibrary("a", "enable");
  assert.equal(await reservePrompt(scope, always), true);
  assert.equal(await reservePrompt(scope, always), false);
  t.mock.timers.tick(2000);
  assert.equal(await reservePrompt(scope, always), true);
  t.mock.timers.setTime(yesterday.getTime());
  assert.equal(await reservePrompt(scope, always), false);
});

test("过期弹窗和撤销的完成轮次不会回写旧反馈，单项删除生效", async (t) => {
  setup(t);
  await configureLibrary("a", "enable");
  await assert.rejects(
    writeCase(scope, subject, { mine: true }, () => false),
    /更新/,
  );
  await writeCase(scope, subject, { review: { active: 21 } }, always);
  await writeCase(
    scope,
    { ...subject, completedAt: "attempt-2" },
    { mine: true },
    always,
  );
  assert.equal((await load()).records[0].review, undefined);
  await pruneCases(scope, (await load()).records, always);
  assert.equal((await load()).count, 0);
  await writeCase(scope, subject, { mine: true }, always);
  await writeCase(scope, subject, null, always);
  assert.equal((await load()).count, 0);
});
