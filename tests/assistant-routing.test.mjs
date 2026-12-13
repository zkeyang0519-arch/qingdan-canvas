import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import {
  operationGroups,
  captureRoute,
} from "../shared/agent/capture-routing.js";
import { todoOperations } from "../shared/agent/todo-operations.js";
import { modelTargets, directRequest } from "../src/agent/todo-language.js";
import { intentCases } from "./fixtures/assistant-routing.mjs";

const result = await build({
  entryPoints: ["worker/agent/arranged-capture.ts"],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});
const { captureModelRequest, captureInput } = await import(
  "data:text/javascript;base64," +
    Buffer.from(result.outputFiles[0].contents).toString("base64")
);
const entries = (...texts) =>
  texts.map((text) => ({ text, at: "2026-12-08T02:00:00.000Z" }));
const request = (texts, targets = [], extra = {}) =>
  captureModelRequest({
    title: "产品",
    timeZone: "Asia/Shanghai",
    entries: entries(...texts),
    history: [],
    targets,
    ...extra,
  });
const allowed = (res) =>
  res.format.schema.properties.commands?.items.properties.op.enum ?? [];
const command = (op) => ({
  text: "收到",
  tasks: [],
  commands: [{ op, target: "t1", value: "" }],
});

test("独立的问候和进度用纯对话回复；澄清及附带的待办指令仍走操作流程", () => {
  for (const text of [
    "你好",
    "我已经修改过轻单的bug了",
    "我刚修好了",
    "我们已经提交报告了。",
  ]) {
    const plan = request([text]);
    assert.equal(plan.format.textOnly, true, text);
    assert.deepEqual(plan.format.parser.parse("收到，修复完成了。"), {
      text: "收到，修复完成了。",
      tasks: [],
    });
    assert.deepEqual(plan.format.parser.parse('{"text":"收到。"}'), {
      text: "收到。",
      tasks: [],
    });
    assert.deepEqual(
      plan.format.parser.parse('```json\n{"text":"收到。"}\n```'),
      { text: "收到。", tasks: [] },
    );
    for (const invalid of [" ", "{", "[]", JSON.stringify(command("complete"))])
      assert.equal(plan.format.parser.safeParse(invalid).success, false);
  }
  for (const entries of [
    ["我已经修改过轻单的bug了，请帮我标记完成"],
    ["我已经想好明天要做什么了"],
    ["把修改轻单的bug标记为完成"],
    ["把修复的那条标为完成", "我已经修改过轻单的bug了"],
  ])
    assert.ok(!request(entries).format.textOnly, entries.join(" / "));
  const { format } = request(["把报价标记为完成"]);
  const document = "```json\n" + JSON.stringify(command("complete")) + "\n```";
  assert.equal(
    format.parser.safeParse(format.decodeContent(document)).success,
    true,
  );
  for (const invalid of [
    document + "\n附加文字",
    document.replace("complete", "deleteProject"),
    "收到",
  ])
    assert.equal(
      format.parser.safeParse(format.decodeContent(invalid)).success,
      false,
    );
});
const rows = (n) =>
  Array.from({ length: n }, (_, i) => ({
    ref: "t" + (i + 1),
    id: "local-" + i,
    noteId: "private-" + i,
    title: "卡片" + i,
    done: false,
    start: null,
    due: null,
    locked: false,
    selected: false,
    parent: null,
    stamp: "hidden",
  }));
const targets = (text, snapshot, extra) =>
  modelTargets({
    entries: entries(text),
    snapshot,
    timeZone: "Asia/Shanghai",
    ...extra,
  });

test("交给助手的多选范围保留全部短引用，不传其他项目行或本地标识", () => {
  const snapshot = rows(120);
  for (const i of [2, 51, 119]) snapshot[i].selected = true;
  const text = "帮我梳理这些事情的先后顺序";
  const selected = targets(text, snapshot, { handoff: true });
  assert.deepEqual(selected.map(t => t.ref), ["t3", "t52", "t120"]);
  assert.doesNotMatch(JSON.stringify(selected), /local-|private-|hidden/);
  const input = {
    canvasId: "canvas",
    sectionId: "board",
    title: "后期交付",
    timeZone: "Asia/Shanghai",
    entries: entries(text),
    roundId: crypto.randomUUID(),
    handoff: true,
    targets: selected,
  };
  const prompt = captureModelRequest(captureInput.parse(input));
  const data = JSON.parse(prompt.context.messages[0].content);
  assert.equal(data.project, "后期交付");
  assert.deepEqual(data.targets, selected);
  for (const bad of [
    [selected[0], selected[0]],
    [selected[0], { ...selected[1], locked: true }],
    [selected[0], { ...selected[1], selected: false }],
  ]) {
    assert.equal(captureInput.safeParse({ ...input, targets: bad }).success, false);
  }
});

test("所有 73 个操作都有唯一分组，指令、输出约束和实际解析白名单一致", () => {
  const all = Object.values(operationGroups).flat();
  assert.deepEqual(all.sort(), Object.keys(todoOperations).sort());
  for (const [name, ...ops] of intentCases) {
    const plan = request([name]);
    const keys = allowed(plan);
    const dictionary = JSON.parse(
      plan.context.instructions.split("本轮可用操作：").at(-1),
    );
    assert.deepEqual(Object.keys(dictionary).sort(), [...keys].sort(), name);
    for (const op of Object.keys(todoOperations)) {
      assert.equal(
        plan.format.parser.safeParse(command(op)).success,
        keys.includes(op),
        name + " " + op,
      );
    }
    assert.ok(
      ops.every((op) => keys.includes(op)),
      name,
    );
  }
});

test("单意图、组合指令和含糊指代可用，无关高风险操作不随普通消息发送", () => {
  const lengths = [];
  for (const [text, ...expected] of intentCases) {
    const route = captureRoute(entries(text));
    for (const op of expected)
      assert.ok(route.operations.includes(op), text + " / " + op);
    lengths.push(route.operations.length);
  }
  assert.ok(lengths.filter((n) => n === 73).length <= 1);
  assert.ok(
    lengths.sort((a, b) => a - b)[Math.floor(lengths.length / 2)] <= 10,
  );
  assert.deepEqual(
    captureRoute(entries("「明天提醒我」的截止日挪到周五")).groups,
    ["time"],
  );
  assert.deepEqual(captureRoute(entries("提醒我半小时后检查进度")).groups, [
    "reminders",
  ]);
  const mixed = request([
    "给「合同」追加备注",
    "再把截止时间改到周五",
    "还有下午三点问进度",
  ]);
  assert.ok(
    ["appendRemark", "deadline", "follow"].every((op) =>
      allowed(mixed).includes(op),
    ),
  );
  assert.ok(!allowed(mixed).includes("deleteProject"));
  const localEdit = allowed(request(["上次那条记录能不能改一下"]));
  assert.ok(localEdit.includes("rename") && localEdit.includes("find"));
  for (const op of ["searchAll", "batchUpdate", "moveProject", "deleteProject"])
    assert.ok(!localEdit.includes(op));
});

test("随记、新增和老版本请求不附带操作清单；历史、待办标题、记忆不参与意图判断", () => {
  for (const text of [
    "刚散完步，天气很舒服。",
    "帮我记一下明天下午三点给客户发样片",
    "今天的复习很顺利。",
    "有什么好看的电影？",
    "帮我记一下这周要完成客户交付",
  ]) {
    const plan = request([text], rows(40), {
      history: [{ role: "assistant", text: "删除项目和备份" }],
      title: "邀请协作",
    });
    assert.deepEqual(allowed(plan), []);
    assert.equal(
      plan.format.parser.safeParse(command("deleteProject")).success,
      false,
    );
    assert.equal(
      plan.format.parser.safeParse({ text: "好", tasks: [], commands: [] })
        .success,
      true,
    );
    assert.equal(
      plan.format.parser.safeParse({
        text: "好",
        tasks: [
          { title: "发样片", detail: "", dueLocal: null, dueSource: null },
        ],
      }).success,
      true,
    );
    assert.deepEqual(JSON.parse(plan.context.messages[0].content).targets, []);
    assert.doesNotMatch(
      plan.context.instructions,
      /deleteProject|exportBackup|batchUpdate/,
    );
  }
  const legacy = request(["帮我加上这周的事项"], undefined, {
    targets: undefined,
    pending: ["旧待办"],
  });
  assert.deepEqual(JSON.parse(legacy.context.messages[0].content).pending, [
    "旧待办",
  ]);
  assert.equal(
    legacy.format.parser.safeParse(command("complete")).success,
    false,
  );
});

test("只向模型提供相关项，保留晚出现的同名项、已选项、上级和已完成子项", () => {
  const snapshot = rows(140);
  snapshot[120].title = "核对场地";
  snapshot[121].title = "核对场地";
  snapshot[120].parent = "t119";
  snapshot[130].title = "通知参与者";
  snapshot[130].parent = "t121";
  snapshot[130].done = true;
  assert.equal(targets("今天的心情有些复杂", snapshot).length, 0);
  assert.equal(targets("给项目「交付」换个名字", snapshot).length, 0);
  assert.equal(
    targets("所有项目中标题包含「合同」的待办统一延期两天", snapshot).length,
    0,
  );
  assert.deepEqual(
    targets("把「核对场地」改名", snapshot).map((t) => t.ref),
    ["t119", "t121", "t122"],
  );
  assert.deepEqual(
    targets("把「卡片110」的备注换一下", snapshot).map((t) => t.ref),
    ["t111"],
  );
  assert.ok(
    targets("请细化场地的标题", snapshot).some(
      (t) => t.ref === "t121" && t.parent === "t119",
    ),
  );
  snapshot[120].selected = true;
  const split = targets("这个任务请拆解一下", snapshot, { focus: "t121" });
  assert.deepEqual(
    split.map((t) => t.ref),
    ["t119", "t121", "t131"],
  );
  assert.doesNotMatch(JSON.stringify(split), /private-|local-|hidden/);
  assert.equal(targets("帮我看看今天有哪些待办", snapshot).length, 100);
  assert.ok(
    targets("帮我看看今天有哪些待办", snapshot).some((t) => t.ref === "t121"),
  );
});

test("本地规则优先，明确指令不需要额外的模型分类请求", () => {
  const snapshot = rows(2);
  snapshot[0].selected = true;
  for (const [text, op] of [
    ["这个任务半小时后问我一次进度", "follow"],
    ["全局搜索「合同」", "searchAll"],
    ["完成「卡片0」", "complete"],
    ["新建灵感板「项目甲」", "createProject"],
    ["把未完成待办整理成编号文字", "formatTasks"],
    ["所有项目的未完成待办都延期两天", "batchUpdate"],
  ]) {
    const r = directRequest({
      entries: entries(text),
      snapshot,
      timeZone: "Asia/Shanghai",
    });
    assert.equal(r?.commands?.[0]?.op, op, text);
  }
});

test("补充接在对应的追问后面；追问与搜索词不授予操作权限，澄清不能夹带写入", () => {
  const question = "哪条合同？";
  const next = request(["请帮我把签约那件事划掉", "海外那份"], [], {
    questions: [{ after: 1, text: question }],
  });
  const messages = JSON.parse(next.context.messages[0].content).entries;
  assert.equal(messages[0].assistantQuestion, question);
  assert.equal(messages[1].assistantQuestion, undefined);
  assert.ok(allowed(next).includes("complete"));
  assert.ok(!allowed(next).includes("batchUpdate"));
  const q = {
    text: question,
    needsClarification: true,
    lookupTerms: ["签约"],
    tasks: [],
    commands: [],
  };
  assert.ok(next.format.parser.safeParse(q).success);
  const searching = next.format.parser.parse({
    ...q,
    needsClarification: false,
    commands: command("complete").commands,
  });
  assert.deepEqual(searching.lookupTerms, ["签约"]);
  assert.deepEqual(searching.commands, []);
  assert.ok(
    !next.format.parser.safeParse({
      ...q,
      commands: command("complete").commands,
    }).success,
  );
  const quiet = request(["今天下雨了", "是的"], [], {
    questions: [{ after: 1, text: "是否删除其他项目？" }],
  });
  assert.deepEqual(allowed(quiet), []);
  for (const text of [
    "只在本项目找，帮我看看有没有核销凭单，其他项目不用查。",
    "这次只查当前项目，找找跟押金有关的事。",
  ]) {
    assert.deepEqual(captureRoute(entries(text)).groups, ["search"]);
    assert.ok(targets(text, rows(2)).length > 0);
    assert.deepEqual(allowed(request([text])), ["find"]);
  }
  assert.ok(
    allowed(request(["只在本项目查找合同", "也查一下其他项目"])).includes(
      "searchAll",
    ),
  );
  assert.ok(
    !allowed(request(["全局查找合同", "只在本项目查"])).includes("searchAll"),
  );
});
