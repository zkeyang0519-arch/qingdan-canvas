import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorkspace,
  createObject,
  createInspirationBoard,
  makeBlock,
  blockText,
  objectText,
  collectObjects,
  deleteObjects,
} from "../src/canvas/model.js";
import { panePages } from "../src/canvas/arranged-model.js";
import { directRequest, snapshotTasks } from "../src/agent/todo-language.js";
import {
  normalizeAnswer,
  prepareOperations,
} from "../src/agent/todo-actions.js";
import { runTodoUI } from "../src/agent/todo-ui.js";
import { newReview } from "../shared/agent/review.ts";
import { prepareEdit } from "../src/sync/workspace-changes.js";

function fixture() {
  const state = createWorkspace(),
    board = state.boards[0].id;
  const dock = { ...createObject(board, "collection"), id: board + "-root" };
  const a = {
    ...createInspirationBoard(board, { x: 0, y: 0 }, "一组"),
    id: "a",
  };
  const b = {
    ...createInspirationBoard(board, { x: 800, y: 0 }, "二组"),
    id: "b",
  };
  const block = (name) => ({
    ...makeBlock(name),
    dueAt: "2026-12-10T10:00:00.000Z",
  });
  const note = (id, parentId, ...titles) => ({
    ...createObject(board, "note"),
    id,
    parentId,
    noteKind: "checklist",
    blocks: titles.map(block),
  });
  const source = note("first", "a", "写脚本", "签合同");
  source.blocks[1].remark = { text: "发送给小张", updatedAt: source.createdAt };
  const other = note("second", "b", "审核合同");
  const intro = note("intro", "a", "草稿");
  const loose = note("loose", null, "买牛奶");
  state.objects = [dock, a, b, source, other, intro, loose];
  const read = (s) => panePages(s, board).pages;
  const inbox = { data: newReview("Asia/Shanghai"), items: [] };
  const room = { id: board, name: "工作", role: "owner" };
  const run = (text, s = state, pageId = "a", opts = {}) => {
    const page = read(s).find((p) => p.id === pageId);
    const job = {
      id: "round",
      pageId,
      entries: [{ text, at: "2026-12-08T02:00:00.000Z" }],
      timeZone: "Asia/Shanghai",
      snapshot: snapshotTasks(page, opts.selected || []),
      focus: opts.focus,
    };
    const answer = opts.model || directRequest(job);
    assert.ok(answer, "没有识别 " + text);
    const plan = {
      ...normalizeAnswer(answer, job.timeZone, job),
      local: !opts.model,
    };
    const result = prepareOperations(s, board, job, plan, {}, null, {
      inbox,
      room,
    });
    prepareEdit(result.next);
    return result;
  };
  return {
    state,
    board,
    dock,
    a,
    b,
    source,
    other,
    intro,
    loose,
    read,
    inbox,
    room,
    run,
  };
}

test("列出、切换、重命名和解散灵感板，未分组始终存在", () => {
  const { state, run, read, source } = fixture();
  assert.match(run("列出所有项目").ui.text, /一组.*3.*\n二组.*1.*\n未分组/s);
  assert.equal(run("切换到项目「二组」").ui.id, "b");
  assert.equal(run("切换到未分组").ui.id, "ungrouped");
  const renamed = run("把灵感板「二组」改名为「交付」");
  assert.ok(renamed.approve);
  assert.equal(read(renamed.next).find((p) => p.id === "b").title, "交付");
  assert.throws(() => run("把灵感板「一组」重命名为「二组」"), /占用/);
  assert.throws(() => run("删除项目「未分组」"), /固定/);
  const next = run("解散当前项目").next;
  assert.equal(read(next).at(-1).tasks.length, 4);
  assert.deepEqual(
    next.objects.find((o) => o.id === source.id).blocks,
    source.blocks,
  );
  assert.equal(state.trash.length, 0);
  source.locked = true;
  assert.throws(() => run("删除灵感板「一组」"), /锁定/);
  assert.throws(() => run("收纳项目「一组」"), /锁定/);
});

test("项目收纳、删除均能整板恢复，重名拒绝，确认签名覆盖内容", () => {
  const { run, state, read, source } = fixture();
  for (const op of ["收纳", "删除"]) {
    const preview = run(op + "项目「二组」");
    assert.ok(preview.approve);
    assert.equal(read(preview.next).length, 2);
    const recovered = run("恢复灵感板「二组」", preview.next);
    assert.equal(
      read(recovered.next).find((p) => p.id === "b").tasks[0].key,
      read(state).find((p) => p.id === "b").tasks[0].key,
    );
  }
  const before = run("收纳灵感板「一组」");
  source.blocks[0].runs[0].text = "已改";
  assert.notEqual(run("收纳灵感板「一组」").signature, before.signature);
  state.objects.push({ ...state.objects[2], id: "another" });
  assert.throws(() => run("删除项目「二组」"), /同名/);
});

test("清空收纳框进回收站，命名批量取出、恢复及失效目标均不部分写入", () => {
  const { run, state, read, dock } = fixture();
  const stored = collectObjects(state, ["loose", "intro"], dock.id);
  const back = run("从收纳框批量取出「买牛奶」、「草稿」", stored);
  assert.equal(read(back.next).at(-1).tasks.length, 2);
  assert.throws(
    () => run("从收纳框批量取出「买牛奶」、「不存在」", stored),
    /没找到/,
  );
  const emptied = run("清空收纳框", stored);
  assert.ok(emptied.approve);
  assert.equal(emptied.next.trash[0].objects.length, 2);
  const again = run("从回收站批量恢复全部", emptied.next);
  assert.equal(again.next.trash.length, 0);
  const deleted = deleteObjects(deleteObjects(state, ["intro"]), ["loose"]);
  const restored = run("从回收站批量恢复「草稿」、「买牛奶」", deleted);
  assert.equal(restored.next.trash.length, 0);
  assert.equal(restored.next.objects.length, state.objects.length);
});

test("全局搜索和跨项目批量修改只覆盖明确的匹配范围并整批确认", () => {
  const { run, state, other } = fixture();
  const results = run("全局搜索「合同」");
  assert.equal(run("全局搜索「二组」").ui.hits[0].id, "b");
  assert.deepEqual(
    results.ui.hits.map((h) => h.project),
    ["一组", "二组"],
  );
  assert.ok(results.localOnly);
  assert.equal(run("全局搜索小张").ui.hits.length, 1);
  const all = run("所有项目的未完成待办都延期两天");
  assert.ok(all.approve);
  assert.match(all.lines.join("\n"), /共 5 项/);
  assert.equal(
    all.next.objects.find((o) => o.id === "loose").blocks[0].dueAt,
    "2026-12-12T10:00:00.000Z",
  );
  const changed = run("把「一组」和「二组」的未完成待办全部标为已完成");
  assert.equal(
    changed.next.objects.find((o) => o.id === "loose").blocks[0].done,
    false,
  );
  assert.ok(
    changed.next.objects
      .find((o) => o.id === "first")
      .blocks.every((b) => b.done),
  );
  const subset = run("所有项目中标题包含「合同」的待办追加备注：等回信");
  assert.equal(
    subset.next.objects.find((o) => o.id === "first").blocks[1].remark.text,
    "发送给小张\n等回信",
  );
  assert.equal(
    subset.next.objects.find((o) => o.id === "first").blocks[0].remark,
    undefined,
  );
  delete state.objects.find((o) => o.id === "loose").blocks[0].dueAt;
  assert.match(run("所有项目的未完成待办都延期两天").summary, /跳过 1 项/);
  other.locked = true;
  assert.throws(() => run("所有项目的未完成待办都延期两天"), /锁定/);
  assert.equal(
    state.objects.find((o) => o.id === "first").blocks[0].done,
    false,
  );
});

test("普通搜索先返回本项目结果，本地缺失才扩大；限定当前项目时停止", () => {
  const { run, state } = fixture();
  const search = (keyword) => ({
    text: "搜索",
    tasks: [],
    commands: [{ op: "searchAll", target: "", value: keyword }],
  });
  assert.deepEqual(
    run("查一下合同", state, "a", { model: search("合同") }).ui.hits.map(
      (h) => h.project,
    ),
    ["一组"],
  );
  assert.deepEqual(
    run("查一下审核", state, "a", { model: search("审核") }).ui.hits.map(
      (h) => h.project,
    ),
    ["二组"],
  );
  assert.deepEqual(
    run("只在本项目查审核", state, "a", { model: search("审核") }).ui.hits,
    [],
  );
  const batch = {
    text: "批量",
    tasks: [],
    commands: [
      {
        op: "batchUpdate",
        target: "*",
        value: JSON.stringify({ op: "complete", value: "", filter: "pending" }),
      },
    ],
  };
  assert.throws(
    () => run("把这个项目的待办都完成", state, "a", { model: batch }),
    /哪些项目/,
  );
});

test("只抽出清单一项，原备注、截止和任务 ID 不丢，兄弟项不移动", () => {
  const { run, source, intro, read } = fixture();
  const key = source.blocks[1].id;
  source.blocks[1].parentTaskId = source.blocks[0].id;
  intro.blocks[0].parentTaskId = key;
  const change = run("只把「签合同」移到项目「二组」");
  assert.equal(
    run("只把「签合同」移动到「二组」项目").signature,
    change.signature,
  );
  assert.ok(change.approve);
  const pages = read(change.next);
  const moved = pages
    .find((p) => p.id === "b")
    .tasks.find((t) => t.key === key);
  assert.equal(moved.block.remark.text, "发送给小张");
  assert.equal(moved.block.dueAt, source.blocks[1].dueAt);
  assert.equal(moved.block.parentTaskId, undefined);
  assert.equal(
    change.next.objects.find((o) => o.id === "intro").blocks[0].parentTaskId,
    undefined,
  );
  assert.deepEqual(change.next.objects.find((o) => o.id === "first").blocks, [
    source.blocks[0],
  ]);
  assert.equal(
    pages.flatMap((p) => p.tasks).filter((t) => t.key === key).length,
    1,
  );
  assert.equal(change.next.trash.length, 0);
});

test("模型计划也须核对范围，拒绝未支持的批量命令、目标变化和混合写入", () => {
  const { state, run, source } = fixture();
  const model = {
    text: "待确认",
    tasks: [],
    commands: [
      {
        op: "batchUpdate",
        target: "一组、二组",
        value: JSON.stringify({
          op: "complete",
          value: "",
          filter: "pending",
          keyword: "合同",
        }),
      },
    ],
  };
  assert.throws(() => run("核对两组合同", state, "a", { model }), /哪些项目/);
  const instruction = "把「一组」和「二组」里标题包含合同的待办标为完成";
  const change = run(instruction, state, "a", { model });
  assert.ok(change.approve);
  assert.equal(change.scope, "一组、二组");
  assert.equal(source.blocks[1].done, false);
  source.blocks[1].remark.text = "协作者刚刚改过";
  assert.notEqual(
    run(instruction, state, "a", { model }).signature,
    change.signature,
  );
  model.commands[0].value = JSON.stringify({
    op: "deleteProject",
    value: "",
    filter: "pending",
  });
  assert.throws(() => run("核对两组合同", state, "a", { model }), /不支持/);
  model.commands.push({ op: "clearCollection", target: "", value: "" });
  assert.throws(() => run("组合命令", state, "a", { model }), /单独/);
  assert.equal(state.trash.length, 0);
});

test("可复制编号文字不改清单，切换便签类型来回保留整张清单的内容", () => {
  const { run, state, source } = fixture();
  const numbered = run("把未完成待办整理成编号文字");
  assert.equal(numbered.ui.text, "1. 写脚本\n2. 签合同\n3. 草稿");
  assert.equal(numbered.next, state);
  assert.equal(numbered.approve, false);
  assert.equal(
    run("选中的待办转为文字", state, "a", {
      selected: source.blocks.map((b) => b.id),
    }).ui.text,
    "写脚本\n签合同",
  );
  const asText = run("把「写脚本」转成文字便签");
  assert.ok(asText.approve);
  const article = asText.next.objects.find((o) => o.id === "first");
  assert.equal(article.noteKind, "text");
  assert.equal(
    run("把「写脚本」转回清单", asText.next).next.objects.find(
      (o) => o.id === "first",
    ).noteKind,
    "checklist",
  );
  assert.equal(objectText(article), "写脚本\n签合同");
  const checklist = run("这个便签转成清单", asText.next, "a", {
    selected: [source.blocks[0].id],
  });
  assert.deepEqual(
    checklist.next.objects.find((o) => o.id === "first").blocks,
    source.blocks,
  );
});

test("修改颜色、插入真引用、反查与按行拆分文字", () => {
  const { run, source, read } = fixture();
  const colored = run("把「草稿」的便签改成雾蓝");
  assert.equal(
    colored.next.objects.find((o) => o.id === "intro").color,
    "blue",
  );
  const added = run("在「草稿」里引用「写脚本」");
  assert.equal(
    added.next.objects.find((o) => o.id === "intro").blocks[0].runs.at(-1)
      .targetId,
    "first",
  );
  assert.equal(
    run("查看「写脚本」的反向引用", added.next).ui.hits[0].id,
    "intro",
  );
  source.noteKind = "text";
  source.blocks[0].runs[0].text = "第一行\n第二行";
  const changed = run("这个便签转为清单", undefined, "a", {
    selected: [source.blocks[0].id],
  });
  assert.deepEqual(
    read(changed.next)
      .find((p) => p.id === "a")
      .tasks.slice(0, 3)
      .map((t) => blockText(t.block)),
    ["第一行", "第二行", "签合同"],
  );
});

test("按选中任务自然语言跟进、改频率和读状态均走原服务，跟进不改 DDL", async () => {
  const { run, inbox, source, state } = fixture();
  const key = source.blocks[0].id;
  const change = run("这个任务半小时后问我一次进度", state, "a", {
    selected: [key],
  });
  assert.deepEqual(
    run("给我在半小时后问我一次进度", state, "a", { selected: [key] }).ui
      .params,
    change.ui.params,
  );
  assert.equal(change.next, state);
  assert.deepEqual(change.ui.params, {
    minutes: 30,
    noteId: "first",
    taskId: key,
  });
  const calls = [];
  const live = {
    current: {
      inbox: {
        request: async (...args) => {
          calls.push(args);
          return true;
        },
      },
    },
  };
  await runTodoUI(change.ui, { live, latest: () => true });
  assert.deepEqual(calls[0], ["follow", change.ui.params]);
  const date = run("「写脚本」2099-01-02 15:30问我一次进度").ui;
  assert.equal(date.params.at, Date.parse("2099-01-02T15:30:00+08:00"));
  inbox.items.push({
    id: "r",
    taskId: key,
    noteId: "first",
    until: Date.now() + 123000,
    read: true,
  });
  assert.ok(run("「写脚本」半小时后问我进度").approve);
  assert.equal(run("取消「写脚本」的跟进").ui.action, "cancel");
  inbox.items[0].until = null;
  assert.equal(run("把「写脚本」的提醒标为已读").ui.params.read, true);
  assert.equal(run("把「写脚本」的提醒标为未读").ui.params.read, false);
  assert.equal(run("提醒全部已读").ui.action, "readAll");
  assert.equal(run("立即检查待办").ui.action, "check");
  const prefs = run("每半小时检查一次待办").ui.params.settings;
  assert.deepEqual(prefs, { ...inbox.data.settings, interval: 30 });
  assert.throws(() => run("检查间隔改成800分钟"), /720/);
});

test("协作入口只在用户确认后执行，邀请校验创建者并不返回链接", async () => {
  const { run, room } = fixture();
  const calls = [];
  const live = {
    current: {
      page: { id: "a" },
      workspaceActions: {
        invite: async () => {
          calls.push("invite");
          return true;
        },
        createCanvas: async (name) => {
          calls.push(name);
          return true;
        },
        exportBackup: async () => {
          calls.push("backup");
          return true;
        },
      },
    },
  };
  for (const text of ["邀请成员", "新建协作画布「封面」", "导出画布备份"]) {
    const change = run(text);
    assert.ok(change.approve);
    const result = await runTodoUI(change.ui, {
      live,
      pageId: "a",
      latest: () => true,
    });
    assert.doesNotMatch(result, /https?:/);
  }
  assert.deepEqual(calls, ["invite", "封面", "backup"]);
  room.role = "editor";
  assert.throws(() => run("生成邀请链接"), /创建者/);
});
