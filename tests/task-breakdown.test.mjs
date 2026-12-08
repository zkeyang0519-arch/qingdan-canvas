import test from "node:test";
import assert from "node:assert/strict";
import {
  createObject,
  createWorkspace,
  makeBlock,
} from "../src/canvas/model.js";
import { panePages } from "../src/canvas/arranged-model.js";
import {
  describeTask,
  evaluateTask,
  splitDecision,
} from "../src/assessment/rules.js";
import { reviewAdvice } from "../src/agent/review-advice.js";
import { taskEstimate, splitRequest } from "../src/agent/task-breakdown.js";
import { snapshotTasks, modelTargets } from "../src/agent/todo-language.js";
import { prepareOperations } from "../src/agent/todo-actions.js";

const now = Date.parse("2026-12-08T09:00:00+08:00");
const high = { template: "", values: [2, 2, 1, 0, 0, 0] };
const low = { template: "", values: [0, 0, 0, 2, 2, 2] };
function setup(title, children = []) {
  const state = createWorkspace(),
    board = state.boards[0].id;
  const note = {
    ...createObject(board, "note"),
    id: "note",
    noteKind: "checklist",
    blocks: [
      { ...makeBlock(title), id: "parent" },
      ...children.map((text, index) => ({
        ...makeBlock(text),
        id: "child" + index,
        parentTaskId: "parent",
        done: true,
        completedAt: new Date(now).toISOString(),
      })),
    ],
  };
  state.objects = [note];
  const page = panePages(state, board).page;
  const task = page.tasks[0];
  const job = {
    id: crypto.randomUUID(),
    pageId: page.id,
    focus: "t1",
    snapshot: snapshotTasks(page, ["parent"]),
    entries: [{ text: "帮我拆解这条待办", at: new Date(now).toISOString() }],
    timeZone: "Asia/Shanghai",
  };
  const advice = (rating, reason = "soon") =>
    reviewAdvice(
      { task, page, title, reason, activity: now - 4 * 86400000, minutes: 15 },
      { completed: 2, count: 4 },
      now,
      rating,
    );
  const library = (correction) => ({
    enabled: true,
    records: [
      {
        id: task.key,
        project: page.id,
        revision: describeTask(task).revision,
        correction,
      },
    ],
  });
  const plan = (tasks, correction, round = job) =>
    prepareOperations(
      state,
      board,
      round,
      { tasks, commands: [], local: false },
      {},
      { library: library(correction) },
    );
  return { state, task, job, page, advice, library, plan };
}
test("只按个人难度已知分数判定，复杂度、临期和数量不能单独触发建议", () => {
  for (const [facts, decision] of [
    [[0, 0, 0], "keep"],
    [[1, 1, 1], "keep"],
    [[0, 0, null], "keep"],
    [[2, 1, null], "uncertain"],
    [[2, null, null], "uncertain"],
    [[2, 2, null], "eligible"],
    [[1, 1, 2], "eligible"],
  ]) {
    const score = evaluateTask("", { values: [...facts, 2, 2, 2] });
    assert.equal(splitDecision(score), decision);
  }
  const f = setup("发布官网和 Windows 安装包");
  assert.equal(evaluateTask(f.task.block.runs[0].text).complexity.label, "高");
  assert.equal(f.advice().steps.length, 0);
  assert.equal(f.advice().copy, "");
});
test("普通待办只展示客观信息，联系类也不主动写稿；用户约好的跟进仍然到时询问", () => {
  for (const title of ["发给客户", "整理本周反馈", "设计子待办拖动手势"]) {
    const f = setup(title);
    for (const reason of [
      "follow",
      "morning",
      "evening",
      "soon",
      "late",
      "idle",
    ]) {
      for (const estimate of [
        null,
        evaluateTask(""),
        evaluateTask("", low),
        evaluateTask("", { values: [2, 1, null, 2, 2, 2] }),
      ]) {
        const d = f.advice(estimate, reason);
        assert.equal(d.copy, "");
        assert.deepEqual(d.steps, []);
        assert(!d.communication && !d.draft);
        assert.doesNotMatch(d.status, /建议|可以先|拆解|请先|优先做/);
        if (reason === "follow") assert.match(d.status, /15 分钟/);
      }
    }
  }
});
test("高难任务只补缺的可验收步骤，单一步骤、无匹配流程和锁定项保持安静", () => {
  const f = setup("整理本周用户反馈", ["整理反馈原文与来源"]);
  const ideas = f.advice(evaluateTask("", high)).steps;
  assert.equal(ideas.length, 2);
  assert(
    ideas.every((step) => step.detail && step.title !== "整理反馈原文与来源"),
  );
  const left = setup("整理本周用户反馈", [
    "整理反馈原文与来源",
    ideas[0].title,
  ]);
  assert.equal(left.advice(evaluateTask("", high)).steps.length, 0);
  assert.equal(setup("思考这个问题").advice(evaluateTask("", high)).copy, "");
  f.task.locked = true;
  assert.equal(f.advice(evaluateTask("", high)).copy, "");
});
test("相同标题优先按本机有效评估判断，改动备注后旧记录失效", () => {
  const f = setup("设计拖动手势");
  const lib = f.library(low);
  const rate = () => taskEstimate(f.task, f.page.id, lib);
  assert.equal(splitDecision(rate()), "keep");
  assert.equal(
    splitDecision(taskEstimate(f.task, "another-project", lib)),
    "eligible",
  );
  f.task.block.remark = { text: "我第一次做，从零探索" };
  assert.equal(splitDecision(rate()), "eligible");
  const scoped = {
    current: {
      sessionAssessment: () => ({
        estimate: evaluateTask("", low),
        subject: describeTask(f.task),
      }),
    },
  };
  assert.equal(
    splitDecision(taskEstimate(f.task, f.page.id, null, scoped)),
    "keep",
  );
});
test("模型生成的子项需高难度及确认，手动指定的具体子项仍可直接添加", () => {
  const f = setup("整理本周反馈");
  const steps = ["合并重复反馈", "核对反馈来源"].map((title) => ({
    title,
    detail: "核对原始记录",
    parent: "t1",
  }));
  const reviewed = f.plan(steps, high);
  assert(reviewed.approve);
  const declined = f.plan(steps, low);
  assert.equal(declined.next, f.state);
  assert.match(declined.skipped.reason, /个人难度为低/);
  assert(f.plan(steps.slice(0, 1), high).skipped);
  assert(f.plan([steps[0], steps[0]], high).skipped);
  const supplied = {
    ...f.job,
    entries: [{ text: "添加子待办：合并重复反馈、核对反馈来源" }],
  };
  assert.equal(splitRequest(supplied), null);
  assert.equal(f.plan(steps, low, supplied).created.length, 2);
});
test("模型不能为新建的简单待办强行添加子项，去掉建议后原待办可保留", () => {
  const f = setup("之前的待办");
  const round = { ...f.job, entries: [{ text: "记一条买牛奶" }] };
  const result = f.plan(
    [
      { title: "买牛奶", detail: "两瓶" },
      { title: "选择商店", parent: "n1" },
      { title: "核对单价", parent: "n1" },
    ],
    low,
    round,
  );
  assert.equal(result.next, f.state);
  assert.equal(result.skipped.keepParent.title, "买牛奶");
  assert.equal(result.skipped.keepParent.detail, "两瓶");
});
test("请求拆解时只补入相关的已完成子项，不发送本机评估和备注", () => {
  const f = setup("整理用户反馈", ["核对反馈来源"]);
  f.task.block.remark = { text: "本机私有内容" };
  const targets = modelTargets(f.job);
  assert.equal(targets.length, 2);
  assert(targets[1].done);
  assert.doesNotMatch(
    JSON.stringify(targets),
    /本机私有内容|correction|rating|stamp/,
  );
  assert.equal(
    modelTargets({ ...f.job, entries: [{ text: "今天有哪些待办" }] }).length,
    1,
  );
  assert.equal(
    splitRequest({
      ...f.job,
      entries: [{ text: "完成「整理子任务拆解意见」" }],
    }),
    null,
  );
});
