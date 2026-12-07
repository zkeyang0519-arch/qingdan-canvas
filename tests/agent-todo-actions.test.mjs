import test from "node:test";
import assert from "node:assert/strict";
import { runTodoUI } from "../src/agent/todo-ui.js";

test("首次用助手保存、调用和移除常用模板，不会把服务端缓存错当成未导入的旧模板", async (t) => {
  const old = globalThis.localStorage;
  const store = new Map();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k) => store.get(k) || null,
      setItem: (k, v) => store.set(k, v),
    },
  });
  t.after(() => {
    if (old === undefined) delete globalThis.localStorage;
    else
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: old,
      });
  });
  const current = { current: {} };
  let items = [];
  const api = {
    canApplyAssistant: () => true,
    runTaskUI: ({ value }) => {
      current.current = { value };
    },
  };
  const context = {
    account: "user",
    pageId: "p",
    latest: () => true,
    live: {
      current: {
        page: { id: "p" },
        taskAPI: { current: api },
        workspace: { current },
      },
    },
    request: async (url, params) => {
      assert.equal(params.accountId, "user");
      if (params.method === "POST")
        items = [
          {
            id: "1",
            text: params.body.text,
            createdAt: new Date().toISOString(),
          },
        ];
      if (params.method === "DELETE") items = [];
      return { items };
    },
  };
  for (const op of ["saveQuick", "useQuick", "removeQuick"])
    await runTodoUI({ op, items: [], value: "收集验收截图" }, context);
  assert.equal(current.current.value, "收集验收截图");
  assert.equal(store.size, 0);
  assert.equal(items.length, 0);
});
import {
  createWorkspace,
  createObject,
  makeBlock,
  blockText,
} from "../src/canvas/model.js";
import { panePages } from "../src/canvas/arranged-model.js";
import {
  directRequest,
  snapshotTasks,
  modelTargets,
} from "../src/agent/todo-language.js";
import {
  prepareOperations,
  normalizeAnswer,
} from "../src/agent/todo-actions.js";

function sample(names = ["主任务", "草稿", "发邮件"]) {
  const state = createWorkspace(),
    board = state.boards[0].id;
  const page = { ...createObject(board, "frame"), id: "page", title: "工作" };
  state.objects = [
    page,
    { ...createObject(board, "frame"), id: "second", title: "下一期" },
    createObject(board, "collection"),
    ...names.map((text, i) => ({
      ...createObject(board, "note"),
      parentId: page.id,
      id: "note-" + i,
      noteKind: "checklist",
      blocks: [{ ...makeBlock(text), id: "k" + i }],
    })),
  ];
  const read = (s) => panePages(s, board).pages.find((p) => p.id === page.id);
  const job = (s = state, text = "", selected = []) => ({
    id: crypto.randomUUID(),
    pageId: page.id,
    timeZone: "Asia/Shanghai",
    snapshot: snapshotTasks(read(s), selected),
    entries: [{ text, at: "2026-12-07T00:00:00.000Z" }],
  });
  const run = (s, ops, add = [], round = job(s), choices) =>
    prepareOperations(
      s,
      board,
      round,
      normalizeAnswer({ tasks: add, commands: ops }, round.timeZone),
      choices,
    );
  const task = (s, id) => read(s).tasks.find((t) => t.key === id);
  return { state, board, job, run, task, rows: (s) => read(s).tasks };
}
const op = (op, target = "", value = "") => ({ op, target, value });
const item = (title, parent = null) => ({
  title,
  parent,
  detail: "保留细节",
  dueLocal: "2026-12-11T15:30",
});

test("已有父待办可直接拆分多级子项，同轮也能先创建父项；新项时间备注均保留", () => {
  const { state, run, rows, job } = sample();
  const round = job(state, "请给主任务新增子待办");
  const output = run(
    state,
    [],
    [item("准备", "t1"), item("核对", "n1"), item("独立"), item("终审", "n3")],
    round,
  );
  assert.equal(output.approve, false);
  const byTitle = (name) =>
    rows(output.next).find((t) => blockText(t.block) === name);
  assert.equal(byTitle("准备").parentKey, "k0");
  assert.equal(byTitle("核对").parentKey, byTitle("准备").key);
  assert.equal(byTitle("终审").parentKey, byTitle("独立").key);
  assert.equal(byTitle("核对").depth, 2);
  assert.equal(byTitle("核对").block.dueAt, "2026-12-11T07:30:00.000Z");
  assert.equal(byTitle("核对").block.remark.text, "保留细节");
  assert.throws(
    () => run(output.next, [], [item("准备", "t1")], round),
    /已写入/,
  );
  assert.throws(() => run(state, [], [item("循环", "n1")]), /父项/);
  assert.equal(rows(state).length, 3);
});
test("标题、备注、起止时间、延期、清除和勾选在同一批原子完成", () => {
  const { state, run, task } = sample();
  const result = run(state, [
    op("rename", "t2", "重写草稿"),
    op("remark", "t2", "封面"),
    op("appendRemark", "t2", "彩色"),
    op("deadline", "t2", "2026-12-12T11:00~2026-12-12T12:30"),
    op("shiftDays", "t2", "2"),
    op("complete", "t2"),
  ]);
  assert.ok(result.approve);
  const b = task(result.next, "k1").block;
  assert.equal(blockText(b), "重写草稿");
  assert.equal(b.remark.text, "封面\n彩色");
  assert.equal(b.dueStartAt, "2026-12-14T03:00:00.000Z");
  assert.equal(b.dueAt, "2026-12-14T04:30:00.000Z");
  assert.ok(b.done && b.completedAt);
  const back = run(result.next, [
    op("reopen", "重写草稿"),
    op("clearRemark", "重写草稿"),
    op("clearDeadline", "重写草稿"),
  ]);
  const live = task(back.next, "k1").block;
  assert.equal(live.done, false);
  assert.equal(live.remark, undefined);
  assert.equal(live.dueAt, null);
  assert.equal(live.dueStartAt, null);
  assert.throws(() =>
    run(state, [op("complete", "t1"), op("deadline", "t2", "2026-02-31")]),
  );
  assert.equal(task(state, "k0").block.done, false);
});
test("已有子项换组、拖出、同级前后移动、排序和复制整组", () => {
  const { state, run, task, rows } = sample();
  const a = run(state, [op("nest", "草稿", "主任务")]).next;
  assert.equal(task(a, "k1").parentKey, "k0");
  assert.throws(() => run(a, [op("nest", "主任务", "草稿")]), /移动/);
  const b = run(a, [op("nest", "草稿", "发邮件")]).next;
  assert.equal(task(b, "k1").parentKey, "k2");
  const branch = run(b, [op("duplicate", "tree:发邮件")]).next;
  const copied = rows(branch).filter((t) => !t.key.startsWith("k"));
  assert.equal(copied.length, 2);
  assert.equal(copied[1].parentKey, copied[0].key);
  const c = run(b, [op("detach", "草稿"), op("last", "草稿")]).next;
  assert.equal(task(c, "k1").parentKey, undefined);
  assert.equal(rows(c).at(-1).key, "k1");
  const d = run(c, [op("before", "草稿", "主任务")]).next;
  assert.equal(rows(d)[0].key, "k1");
  const e = run(d, [
    op("deadline", "发邮件", "2026-12-26"),
    op("sortDue"),
  ]).next;
  assert.equal(rows(e)[0].key, "k2");
});
test("误删可从回收站恢复，收纳取出、整张清单和跨项目移动都需要核对", () => {
  const { state, run, rows, task } = sample();
  for (const [action, recover] of [
    ["remove", "restore"],
    ["removeList", "restore"],
    ["collect", "takeOut"],
  ]) {
    const result = run(state, [op(action, "草稿")]);
    assert.ok(result.approve);
    assert.equal(rows(result.next).length, 2);
    const restored = run(result.next, [op(recover, "草稿")]);
    assert.ok(restored.approve);
    assert.ok(task(restored.next, "k1"));
  }
  const moved = run(state, [op("moveProject", "草稿", "下一期")]);
  assert.equal(
    moved.next.objects.find((o) => o.id === "note-1").parentId,
    "second",
  );
  assert.ok(moved.approve);
  const done = run(state, [op("complete", "主任务")]).next;
  const cleared = run(done, [op("clearDone")]);
  assert.ok(cleared.approve);
  assert.equal(rows(cleared.next).length, 2);
});
test("同名父项让用户选，已锁定、失效或未确认的目标不能误写", () => {
  const { state, run, job, task } = sample(["发布", "发布", "验收"]);
  let choice;
  try {
    run(state, [], [item("新子项", "t1")]);
  } catch (e) {
    choice = e.choice;
  }
  assert.equal(choice.options.length, 2);
  const chosen = run(state, [], [item("新子项", "t1")], job(), {
    [choice.slot]: "k1",
  });
  assert.ok(chosen.approve);
  assert.equal(task(chosen.next, "b-" + chosen.created[0]).parentKey, "k1");
  const old = job();
  const newer = run(state, [op("rename", "t3", "内容更新")]).next;
  assert.throws(() => run(newer, [op("remove", "t3")], [], old), /变化/);
  const locked = structuredClone(state);
  locked.objects.at(-1).locked = true;
  assert.throws(() => run(locked, [op("complete", "验收")]), /锁定/);
  assert.throws(() => run(state, [op("complete", "不存在")]), /没找到/);
  assert.throws(() => run(state, [op("raw_sql", "验收")]), /未支持/);
});
test("直接命令精确定位，提问不执行，发给模型的索引不含内部标识和备注", () => {
  const { state, job } = sample();
  const parse = (s) => directRequest(job(state, s));
  assert.equal(parse("把「草稿」移到「主任务」下面").commands[0].op, "nest");
  assert.equal(parse("给「主任务」添加子待办：排期、开会").tasks.length, 2);
  assert.equal(parse("把主任务的所有子待办都延期两天").commands[0].value, "2");
  assert.equal(parse("帮我把草稿改名为定稿").commands[0].op, "rename");
  assert.equal(parse("把草稿改为已完成").commands[0].op, "complete");
  assert.equal(parse("把草稿改成未完成").commands[0].op, "reopen");
  assert.equal(
    parse("给「草稿」追加备注：周报").commands[0].op,
    "appendRemark",
  );
  assert.equal(parse("把草稿移动到项目「下一期」").commands[0].value, "下一期");
  assert.equal(parse("把草稿的备注清空").commands[0].op, "clearRemark");
  assert.equal(parse("删除草稿吗？"), null);
  assert.equal(parse("不要删除草稿"), null);
  const focus = { ...job(state, "添加子待办：准备预算"), focus: "t1" };
  assert.equal(directRequest(focus).tasks[0].parent, "t1");
  state.objects.at(-1).blocks[0].remark = { text: "用户备注不发给模型" };
  const exposed = JSON.stringify(modelTargets(job(state, "有什么待办？")));
  assert.doesNotMatch(exposed, /用户备注|note-2|stamp|k2/);
});

test("常见日期和父子清单句式直接解析，不需要调用模型", () => {
  const { state, job } = sample();
  const parse = (text) => directRequest(job(state, text));
  assert.equal(
    parse("给「主任务」的截止时间改到周五下午三点").commands[0].value,
    "2026-12-11T15:00",
  );
  assert.equal(
    parse("把主任务的截止时间设为这周").commands[0].value,
    "2026-12-11",
  );
  assert.equal(
    parse("主任务时间改为2026-12-19 10:00至2026-12-19 12:00").commands[0].value,
    "2026-12-19T10:00~2026-12-19T12:00",
  );
  const family = parse("新建待办「准备拍摄」，子待办：选场地、写脚本");
  assert.deepEqual(
    family.tasks.map((t) => t.parent),
    [undefined, "n1", "n1"],
  );
  assert.equal(
    parse("帮我把主任务的未完成子待办都延期两天").commands[0].target,
    "openChildren:name:主任务",
  );
});
test("同组的子项批量调整，时段保留，清单变化时不会扩大执行范围", () => {
  const { state, run, rows, job } = sample();
  const one = run(state, [], [item("场地", "t1"), item("服装", "t1")]).next;
  const next = run(one, [op("complete", "服装")]).next;
  const round = job(next);
  const changed = run(
    next,
    [op("shiftDays", "openChildren:主任务", "2")],
    [],
    round,
  );
  assert.equal(
    rows(changed.next).find((t) => blockText(t.block) === "场地").block.dueAt,
    "2026-12-13T07:30:00.000Z",
  );
  assert.equal(
    rows(changed.next).find((t) => blockText(t.block) === "服装").block.dueAt,
    "2026-12-11T07:30:00.000Z",
  );
  const newer = run(next, [], [item("道具", "t1")]).next;
  assert.throws(
    () => run(newer, [op("shiftDays", "openChildren:主任务", "2")], [], round),
    /变化/,
  );
  assert.throws(
    () => run(next, [op("remove", "主任务"), op("copyText", "草稿")]),
    /单独/,
  );
});
test("选中范围只能引用本轮的任务。只读操作与剪贴板都不直接修改清单", () => {
  const { state, run, job } = sample();
  const round = job(state, "复制选中待办", ["k0", "k2"]);
  const preview = run(state, [op("copyText", "selected")], [], round);
  assert.ok(preview.approve);
  assert.equal(preview.next, state);
  assert.deepEqual(
    preview.ui.items.map((t) => t.key),
    ["k0", "k2"],
  );
  assert.equal(run(state, [op("find", "pending")]).ui.items.length, 3);
  assert.equal(run(state, [op("paste")]).approve, true);
  assert.equal(run(state, [op("undo")]).approve, true);
});
