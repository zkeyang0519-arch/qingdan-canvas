import test from "node:test";
import assert from "node:assert/strict";
import {
  makeBlock,
  createObject,
  createWorkspace,
  blockText,
} from "../src/canvas/model.js";
import { panePages } from "../src/canvas/arranged-model.js";
import { snapshotTasks } from "../src/agent/todo-language.js";
import { prepareOperations } from "../src/agent/todo-actions.js";
import { prepareEdit } from "../src/sync/workspace-changes.js";

function setup(count = 3) {
  const state = createWorkspace();
  const board = state.boards[0].id;
  const note = {
    ...createObject(board, "note"),
    noteKind: "checklist",
    blocks: Array.from({ length: count }, (_, i) => ({
      ...makeBlock("待办" + i),
      dueAt: "2026-03-07T19:00:00.000Z",
      dueStartAt: "2026-03-07T17:00:00.000Z",
    })),
  };
  state.objects = [note];
  const run = (op, value = "", s = state, filter = "pending") => {
    const page = panePages(s, board).page;
    const job = {
      pageId: page.id,
      id: "unit",
      timeZone: "America/New_York",
      snapshot: snapshotTasks(page),
      entries: [{ text: "跨项目批量修改" }],
    };
    const command = {
      op: "batchUpdate",
      target: "*",
      value: JSON.stringify({ op, value, filter }),
    };
    const result = prepareOperations(s, board, job, {
      tasks: [],
      commands: [command],
      local: true,
    });
    prepareEdit(result.next);
    return result;
  };
  return { run, state, note, board };
}

test("一张清单的 200 个条目共享一次提交，201 个条目整批拒绝", () => {
  const { run, note } = setup(200);
  note.blocks[9].remark = { text: "已有记录", updatedAt: note.createdAt };
  const result = run("appendRemark", "待核对");
  assert.equal(result.approve, true);
  const changed = result.next.objects[0].blocks;
  assert.equal(changed.length, 200);
  assert.equal(changed[9].remark.text, "已有记录\n待核对");
  assert.ok(
    changed.every(
      (b, i) => b.id === note.blocks[i].id && b.remark.text.endsWith("待核对"),
    ),
  );
  assert.equal(note.blocks[0].remark, undefined);
  assert.throws(() => setup(201).run("complete"), /200/);
  const cleared = run("clearRemark", "", result.next);
  assert.ok(cleared.next.objects[0].blocks.every((b) => !("remark" in b)));
});

test("跨夏令时按当地日期移动，区间、父子项、备注和预览签名保持一致", () => {
  const { run, state, note } = setup();
  note.blocks[1].parentTaskId = note.blocks[0].id;
  note.blocks[1].remark = { text: "保留备注", updatedAt: note.createdAt };
  note.blocks[2].dueAt = null;
  note.blocks[2].dueStartAt = null;
  const result = run("shiftDays", "1");
  assert.equal(result.signature, run("shiftDays", "1").signature);
  const [a, b, c] = result.next.objects[0].blocks;
  assert.equal(a.dueAt, "2026-03-08T18:00:00.000Z");
  assert.equal(a.dueStartAt, "2026-03-08T16:00:00.000Z");
  assert.equal(b.parentTaskId, a.id);
  assert.deepEqual(b.remark, note.blocks[1].remark);
  assert.equal(c.dueAt, null);
  assert.equal(
    run("clearDeadline", "", result.next).next.objects[0].blocks[0].dueAt,
    null,
  );
  assert.throws(() => run("deadline", "2026-02-31"), /日期或时间无效/);
  assert.throws(
    () => run("deadline", "2026-03-09T15:30~2026-03-09T13:00"),
    /早于/,
  );
  assert.equal(state.objects[0].blocks[0].dueAt, "2026-03-07T19:00:00.000Z");
});

test("文章只更新首段元数据，保留所有段落和引用；空修改不写入", () => {
  const { run, state, note } = setup();
  note.noteKind = "text";
  note.blocks[1].runs.push({ type: "ref", targetId: "other", label: "引用" });
  const before = structuredClone(note);
  const result = run("complete");
  const article = result.next.objects[0];
  assert.equal(article.blocks[0].done, true);
  assert.deepEqual(article.blocks.slice(1), before.blocks.slice(1));
  assert.deepEqual(article.blocks.map(blockText), before.blocks.map(blockText));
  assert.equal(
    run("reopen", "", result.next, "done").next.objects[0].blocks[0].done,
    false,
  );
  assert.equal(run("clearRemark").next, state);
  assert.deepEqual(note, before);
});

test("跨项目确认前重新检查协作者修改和锁定，最后一项无效时原数据全部保留", () => {
  const { run, state, note } = setup();
  const preview = run("appendRemark", "确认");
  note.blocks[2].remark = { text: "刚改过", updatedAt: note.createdAt };
  assert.notEqual(preview.signature, run("appendRemark", "确认").signature);
  note.blocks[2].remark.text = "x".repeat(4000);
  assert.throws(() => run("appendRemark", "确认"), /太长/);
  assert.equal(note.blocks[0].remark, undefined);
  note.locked = true;
  assert.throws(() => run("complete"), /锁定/);
  assert.ok(state.objects[0].blocks.every((b) => !b.done));
});

test("同项目多选写入不遗漏同一便签的其他任务，重复命令按用户顺序生效", () => {
  const { state, board, note } = setup();
  const page = panePages(state, board).page;
  const job = {
    pageId: page.id,
    id: "unit",
    timeZone: "Asia/Shanghai",
    snapshot: snapshotTasks(page, [note.blocks[0].id, note.blocks[2].id]),
  };
  const result = prepareOperations(state, board, job, {
    tasks: [],
    commands: [
      { op: "remark", target: "selected", value: "初稿" },
      { op: "appendRemark", target: "selected", value: "终稿" },
      { op: "complete", target: "selected", value: "" },
    ],
  });
  assert.ok(result.approve);
  const rows = result.next.objects[0].blocks;
  assert.equal(rows[0].remark.text, "初稿\n终稿");
  assert.equal(rows[2].remark.text, "初稿\n终稿");
  assert.deepEqual(rows[1], note.blocks[1]);
  assert.equal(rows[2].done, true);
});
