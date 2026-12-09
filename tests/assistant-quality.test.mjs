import test from "node:test";
import assert from "node:assert/strict";
import { evaluate, scenario, version } from "../scripts/assistant-quality.mjs";
import { offline, runLive } from "../scripts/evaluate-assistant.mjs";
import { cases } from "./fixtures/assistant-quality.mjs";
import { referenceReplies } from "./fixtures/assistant-answers.mjs";

const api = await version();
const sample = (id) =>
  scenario(
    api,
    cases.find((c) => c.id === id),
  );
const result = offline(api);

test("新题直接执行检查最终状态，参考答案回放只验证协议、日期处理与执行链路", () => {
  assert.deepEqual(result.direct, { total: 24, passed: 24, failures: [] });
  assert.ok(result.localModelCases.total >= 2);
  assert.deepEqual(result.localModelCases.failures, []);
  assert.deepEqual(result.referenceReplay, {
    total: 24,
    passed: 24,
    failures: [],
  });
  assert.equal(result.targetCoverage.total, 96);
  assert.deepEqual(result.targetCoverage.failures, []);
  assert.deepEqual(result.paraphrases.failures, []);
  assert.deepEqual(result.holdout.failures, []);
});

test("检验评分器能抓住选错同类项、漏掉第二步以及丢失原备注", () => {
  const wrongTarget = structuredClone(referenceReplies.M23);
  wrongTarget.commands[0].target = "t5";
  assert.equal(evaluate(sample("M23"), wrongTarget).pass, false);
  const partial = structuredClone(referenceReplies.M14);
  partial.commands.pop();
  assert.equal(evaluate(sample("M14"), partial).pass, false);
  const overwrite = structuredClone(referenceReplies.M13);
  overwrite.commands[0].op = "remark";
  assert.equal(evaluate(sample("M13"), overwrite).pass, false);
  const lostQuantity = structuredClone(referenceReplies.M06);
  lostQuantity.tasks[0].title = "交给小林入场券";
  assert.equal(evaluate(sample("M06"), lostQuantity).pass, false);
});

test("跟进不能写成截止，问题和否定句不能产生新任务，错误结构不能拿分", () => {
  const follow = sample("M15");
  assert.equal(evaluate(follow, referenceReplies.M15).pass, true);
  assert.equal(
    evaluate(follow, {
      text: "收到",
      tasks: [],
      commands: [{ op: "deadline", target: "t5", value: "2026-12-08T10:40" }],
    }).pass,
    false,
  );
  assert.equal(evaluate(sample("M02"), referenceReplies.M05).pass, false);
  const recovery = scenario(
    api,
    cases.find((c) => c.id === "M03"),
    20,
    { forceModel: true },
  );
  for (const text of [
    "不能直接操作。",
    "删除后无法找回。",
    "回收站里也不能恢复。",
  ])
    assert.equal(
      evaluate(recovery, { text, tasks: [], commands: [] }).pass,
      false,
    );
  assert.equal(evaluate(recovery, referenceReplies.M03).pass, true);
  assert.equal(evaluate(sample("M04"), null).pass, false);
  assert.equal(
    evaluate(sample("M22"), { text: "好的。", tasks: [], commands: [] }).pass,
    false,
  );
});

test("清单中间、尾部的跨项目移动保留目标，无关的高风险操作均未自动执行", () => {
  const item = sample("M19");
  const sent = JSON.parse(item.request.context.messages[0].content);
  assert.ok(sent.targets.some((t) => t.ref === "t5"));
  const ops =
    item.request.format.schema.properties.commands.items.properties.op.enum;
  assert.ok(ops.includes("moveProject"));
  assert.ok(!ops.includes("batchUpdate"));
  const total = Object.values(result.safeguards).reduce((sum, n) => sum + n, 0);
  assert.equal(total, 72);
  assert.equal(result.safeguards.unguarded ?? 0, 0);
  assert.ok(result.safeguards.schema > 0);
});

test("评分用的原始输入与答案分开，真实生成路径不会把参考答案、账号或密钥写入提示", async () => {
  const s = sample("M05");
  const content = JSON.parse(s.request.context.messages[0].content);
  assert.equal(
    content.entries[0].text,
    cases.find((c) => c.id === "M05").entries[0].text,
  );
  assert.deepEqual(content.history, []);
  assert.deepEqual(content.memories, []);
  assert.ok(
    !/expected|api_key|accountId|referenceReplies/.test(
      JSON.stringify(content),
    ),
  );
  const fail = await runLive(
    [["test", api]],
    async () => {
      throw Object.assign(new Error("not a secret"), {
        code: "MODEL_AUTH_FAILED",
      });
    },
    cases.filter((c) => c.id.startsWith("M")),
  );
  assert.equal(fail.length, 1);
  assert.equal(fail[0].pass, false);
  assert.ok(!JSON.stringify(fail).includes("not a secret"));
});
