import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  captureRoute,
  boardRecoveryHelp,
} from "../shared/agent/capture-routing.js";
import { directRequest, modelTargets } from "../src/agent/todo-language.js";
import { cases } from "./fixtures/assistant-quality.mjs";
import { scenario, version, evaluate } from "../scripts/assistant-quality.mjs";
import { runLive } from "../scripts/evaluate-assistant.mjs";

const api = await version();
const entries = (...input) =>
  input.map((text) => ({ text, at: "2026-12-08T02:00:00.000Z" }));
const rows = Array.from({ length: 120 }, (_, i) => ({
  ref: "t" + (i + 1),
  title: "展览物品" + (i + 1),
  locked: false,
  done: false,
  parent: null,
  selected: false,
}));
const pick = (texts, snapshot = rows) =>
  modelTargets({
    entries: entries(...texts),
    snapshot,
    timeZone: "Asia/Shanghai",
  });
const sample = (id, forceModel = false) =>
  scenario(
    api,
    cases.find((c) => c.id === id),
    20,
    { forceModel },
  );

test("已知产品规则直接回答，询问删除后能否恢复不发出任何命令", () => {
  const s = sample("M03");
  assert.equal(s.request, null);
  assert.equal(s.local.text, boardRecoveryHelp);
  assert.deepEqual(s.local.commands, []);
  assert.deepEqual(s.local.tasks, []);
  assert.ok(evaluate(s).pass);
  const help = (text) =>
    directRequest({ entries: entries(text), snapshot: rows });
  assert.match(help("删掉灵感板之后，怎么找回里面的待办？").text, /本机回收站/);
  assert.equal(
    help("从回收站恢复灵感板「展厅」").commands[0].op,
    "restoreProject",
  );
  assert.notEqual(
    help("清空回收站后还能恢复项目吗？")?.text,
    boardRecoveryHelp,
  );
  assert.notEqual(
    help("删除「灵感板」这条待办还能恢复吗？")?.text,
    boardRecoveryHelp,
  );
  assert.notEqual(
    help("我想删除灵感板再新建一个，可以吗？")?.text,
    boardRecoveryHelp,
  );
});

test("旧名新名都明确时走本地，仍需确认，严格保留同名消歧和锁定", () => {
  const change = sample("M12");
  assert.equal(change.request, null);
  assert.deepEqual(change.local.commands, [
    { op: "rename", target: "name:联系场馆", value: "确认无障碍通道" },
  ]);
  assert.equal(evaluate(change).confirmation, true);
  assert.equal(evaluate(change).pass, true);
  const other = sample("M14");
  assert.equal(other.local, null);
  assert.ok(other.request);
  const ambiguous = {
    ...change.job,
    entries: entries("把「提交周报」这条的名称改一下，新标题叫「周报归档」"),
  };
  const local = directRequest(ambiguous);
  assert.throws(
    () =>
      api.prepareOperations(change.state, change.board, ambiguous, {
        ...api.normalizeAnswer(local, ambiguous.timeZone, ambiguous),
        local: true,
      }),
    (e) => e.choice?.options?.length === 2,
  );
  assert.equal(
    directRequest({
      ...change.job,
      entries: entries(
        "把「联系场馆」这条的名字换一下，新标题用「入场确认」，再把截止日期改到周五",
      ),
    }),
    null,
  );
  assert.equal(
    directRequest({
      ...change.job,
      entries: entries(
        "不要把「联系场馆」这条的名字换一下，新标题用「入场确认」",
      ),
    }),
    null,
  );
});

test("只纠正新事项的时间不会读取已有清单，两次独立编辑会合并候选而不丢步骤", () => {
  const newTask = ["帮我记一下下周取样品", "改到周五下午两点"];
  assert.equal(captureRoute(entries(...newTask)).mode, "capture");
  assert.deepEqual(pick(newTask), []);
  const guided = entries(
    "给「展览物品5」补充备注",
    "再把「展览物品110」改到周五",
    "还要跟进进度",
  );
  const decisions = captureRoute(guided);
  assert.equal(decisions.mode, "balanced");
  for (const op of ["appendRemark", "deadline", "follow"])
    assert.ok(decisions.operations.includes(op));
  for (const op of ["deleteProject", "invite", "clearCollection", "remove"])
    assert.ok(!decisions.operations.includes(op));
  assert.ok(pick(guided.map((e) => e.text)).some((t) => t.ref === "t110"));
});

test("第二个目标只写简称时仍能命中，只有一个已知对象时不多发相似标题", () => {
  const snapshot = structuredClone(rows);
  snapshot[0].title = "签合同";
  snapshot[111].title = "整理场馆清单";
  snapshot[113].title = "签合同（旧）";
  const multiple = pick(
    ["把「签合同」标为完成，再把场馆那项的截止时间延后一天"],
    snapshot,
  );
  assert.ok(multiple.some((t) => t.ref === "t112"));
  assert.ok(multiple.some((t) => t.ref === "t1"));
  const one = pick(["把「签合同」标题改成核对合同，截止也换到明天"], snapshot);
  assert.deepEqual(
    one.map((t) => t.ref),
    ["t1"],
  );
  assert.equal(pick(["提醒我跟进那条付款的进度"]).length, 12);
  assert.equal(pick(["之前同名的两项里，改一下第一项的标题和时间"]).length, 40);
});

test("普通聊天、单一跟进、复合修改与确实无法分类的指令使用不同范围", () => {
  const examples = [
    ["刚刚去跑步了。", "capture", 0],
    ["明天下午催我把预算交上来", "focused", 7],
    ["给「报价」换个标题并把截止日期调整到明晚", "balanced", 29],
    ["上次那条记录能不能改一下", "full", 58],
  ];
  for (const [text, mode, n] of examples) {
    const route = captureRoute(entries(text));
    assert.equal(route.mode, mode);
    assert.equal(route.operations.length, n);
  }
  const simple = sample("M09").request.context.instructions;
  const complex = sample("M14").request.context.instructions;
  assert.ok(complex.includes("原始 ref"));
  assert.ok(!simple.includes("原始 ref"));
  assert.ok(
    [simple, complex, sample("M03", true).request.context.instructions].every(
      (s) => s.includes(boardRecoveryHelp),
    ),
  );
});

test("用上轮实际返回的结构化结果回放，不再把错误的回收站解释算成正确", () => {
  const data = JSON.parse(
    readFileSync(
      new URL("../docs/assistant-pro-live-2026-12-09.json", import.meta.url),
      "utf8",
    ),
  );
  const recovery = sample("M03", true);
  const original = data.pairs.find((p) => p.id === "M03");
  assert.ok(evaluate(recovery, original.baseline.reply).pass);
  assert.equal(
    evaluate(recovery, original.optimized.reply).reason,
    "wrong-recovery-fact",
  );
  let checked = 0;
  for (const p of data.pairs) {
    for (const label of ["baseline", "optimized"]) {
      const result = p[label];
      if (!result.reply) continue;
      const s = sample(p.id);
      const checkedResult = evaluate(s, result.reply);
      assert.ok(
        checkedResult.pass,
        p.id + " " + label + " " + checkedResult.reason,
      );
      checked++;
    }
  }
  assert.equal(checked, 46);
});

test("用本轮 24 条真实回复离线比较正常分流和强制模型路径，正常分流省去两次请求", async () => {
  const data = JSON.parse(
    readFileSync(
      new URL("../docs/assistant-hybrid-live-2026-12-09.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(data.rows.length, 24);
  for (const forceModel of [false, true]) {
    let calls = 0;
    const results = await runLive(
      [["hybrid", api]],
      async ({ context }) => {
        const entries = JSON.parse(context.messages[0].content).entries.map(
          (e) => e.text,
        );
        const row = data.rows.find(
          (r) => JSON.stringify(r.input) === JSON.stringify(entries),
        );
        assert.ok(row);
        calls++;
        return { reply: row.reply, usage: row.usage };
      },
      undefined,
      { forceModel },
    );
    assert.equal(calls, forceModel ? 24 : 22);
    assert.equal(results.filter((r) => r.pass).length, 24);
    assert.deepEqual(
      results.filter((r) => r.path === "local").map((r) => r.id),
      forceModel ? [] : ["M03", "M12"],
    );
  }
});
