import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorkspace,
  createObject,
  makeBlock,
  collectObjects,
} from "../src/canvas/model.js";
import { todoPages } from "../src/canvas/todoPages.js";
import * as arranged from "../src/canvas/arranged-model.js";
import { prepareEdit } from "../src/sync/workspace-changes.js";
import { undoChanges } from "../src/sync/replica.js";
import {
  panePages,
  choosePanePage,
  setSurface,
  createChecklistPage,
  appendPageObjects,
  editPageBlock,
  insertPageBlocks,
  deletePageTasks,
  clearCompletedPageTasks,
  takeOutToPage,
  writablePage,
} from "../src/canvas/arranged-model.js";

function fixture() {
  const state = createWorkspace(),
    boardId = state.boards[0].id;
  const left = {
    ...createObject(boardId, "frame", { x: 100, y: 80 }),
    id: "left",
    title: "产品想法",
    fixedBounds: true,
    width: 600,
    height: 400,
  };
  const right = {
    ...createObject(boardId, "frame", { x: 900, y: 80 }),
    id: "right",
    title: "周末计划",
    fixedBounds: true,
    width: 600,
    height: 400,
  };
  const note = {
    ...createObject(boardId, "note", { x: 124, y: 128 }),
    id: "note",
    parentId: "left",
    noteKind: "checklist",
    blocks: [makeBlock("原待办"), makeBlock("另一条")],
    fixedHeight: true,
    height: 210,
  };
  note.blocks[0].remark = {
    text: "保留备注",
    updatedAt: new Date().toISOString(),
  };
  const dock = {
    ...createObject(boardId, "collection"),
    id: `${boardId}-root`,
  };
  return {
    state: { ...state, objects: [...state.objects, dock, left, right, note] },
    boardId,
    left,
    right,
    note,
  };
}
const pages = (f) => panePages(f.state, f.boardId);

test("reopenPageTask only clears completion on the exact unlocked project task", () => {
  const f = fixture();
  f.note.blocks[0].done = true;
  f.note.blocks[0].completedAt = "2026-11-13T01:00:00Z";
  const ref = { noteId: f.note.id, taskId: f.note.blocks[0].id };
  const next = arranged.reopenPageTask(f.state, f.boardId, "left", ref);
  const block = next.objects.find((o) => o.id === f.note.id).blocks[0];
  assert.deepEqual(block, {
    ...f.note.blocks[0],
    done: false,
    completedAt: null,
  });
  assert.equal(
    arranged.reopenPageTask(next, f.boardId, "left", ref),
    next,
    "repeated clicks cannot mark pending work done",
  );
  assert.equal(
    arranged.reopenPageTask(f.state, f.boardId, "right", ref),
    f.state,
  );
  assert.equal(
    arranged.reopenPageTask(f.state, f.boardId, "left", {
      ...ref,
      noteId: "wrong",
    }),
    f.state,
  );
  assert.equal(
    f.note.blocks[0].done,
    true,
    "original snapshot stays completed",
  );
  assert.deepEqual(
    next.objects.find((o) => o.id === f.note.id).blocks[1],
    f.note.blocks[1],
  );
  f.note.locked = true;
  assert.equal(
    arranged.reopenPageTask(f.state, f.boardId, "left", ref),
    f.state,
  );
  f.note.locked = false;
  f.left.locked = true;
  assert.equal(
    arranged.reopenPageTask(f.state, f.boardId, "left", ref),
    f.state,
    "inherited locks remain authoritative",
  );
  f.left.locked = false;
  f.note.noteKind = "text";
  assert.equal(
    arranged.reopenPageTask(f.state, f.boardId, "left", ref),
    f.state,
    "prose is not a checklist task",
  );
});

test("删除未分组保留其他项目、画布和默认收纳框，完整收纳额外箱子", () => {
  const f = fixture();
  const dock = f.state.objects.find((o) => o.type === "collection");
  const loose = { ...createObject(f.boardId, "note"), id: "loose" };
  const box = { ...createObject(f.boardId, "collection"), id: "loose-box" };
  const stored = {
    ...createObject(f.boardId, "note"),
    id: "stored",
    parentId: box.id,
  };
  const other = { ...createObject("other-board", "note"), id: "other" };
  f.state.boards.push({ ...f.state.boards[0], id: "other-board" });
  f.state.objects.push(loose, box, stored, other);
  assert.equal(
    arranged.canDeleteChecklistPage(f.state, f.boardId, "ungrouped"),
    true,
  );
  const next = arranged.deleteChecklistPage(f.state, f.boardId, "ungrouped");
  assert.deepEqual(
    next.trash[0].objects.map((o) => o.id),
    ["loose", "loose-box", "stored"],
  );
  for (const object of [f.left, f.right, f.note, dock, other])
    assert.ok(next.objects.some((o) => o.id === object.id));
  assert.equal(next.objects.find((o) => o.id === f.note.id).parentId, "left");
});

test("未分组箱子内锁定的后代阻止整批删除和重命名", () => {
  const f = fixture();
  const box = { ...createObject(f.boardId, "collection"), id: "loose-box" };
  const stored = {
    ...createObject(f.boardId, "note"),
    id: "stored",
    parentId: box.id,
    locked: true,
  };
  f.state.objects.push(box, stored, {
    ...createObject(f.boardId, "image"),
    id: "loose-image",
  });
  assert.equal(
    arranged.canDeleteChecklistPage(f.state, f.boardId, "ungrouped"),
    false,
  );
  assert.strictEqual(
    arranged.deleteChecklistPage(f.state, f.boardId, "ungrouped"),
    f.state,
  );
  assert.strictEqual(
    arranged.renameChecklistPage(f.state, f.boardId, "ungrouped", "旧内容"),
    f.state,
  );
});

test("未分组重命名保持箱子子层级和共享对象身份，拒绝空名和失效目标", () => {
  const f = fixture();
  const box = { ...createObject(f.boardId, "collection"), id: "loose-box" };
  const stored = {
    ...createObject(f.boardId, "note"),
    id: "stored",
    parentId: box.id,
  };
  f.state.objects.push(box, stored);
  assert.strictEqual(
    arranged.renameChecklistPage(f.state, f.boardId, "ungrouped", "  "),
    f.state,
  );
  assert.strictEqual(
    arranged.renameChecklistPage(f.state, f.boardId, "missing", "旧内容"),
    f.state,
  );
  const next = arranged.renameChecklistPage(
    f.state,
    f.boardId,
    "ungrouped",
    "  旧内容  ",
  );
  const group = next.objects.find(
    (o) => o.type === "frame" && o.title === "旧内容",
  );
  assert.ok(group);
  assert.equal(next.objects.find((o) => o.id === box.id).parentId, group.id);
  assert.equal(next.objects.find((o) => o.id === stored.id).parentId, box.id);
  assert.deepEqual(
    next.objects.find((o) => o.id === stored.id).blocks,
    stored.blocks,
  );
  const shared = prepareEdit(next);
  assert.equal(shared.find((o) => o.id === group.id).title, "旧内容");
  assert.equal(shared.find((o) => o.id === box.id).parentId, group.id);
  assert.equal(shared.find((o) => o.id === stored.id).parentId, box.id);
  assert.equal(panePages(next, f.boardId).page.id, "left");
});

test("未分组整理为灵感板时整板避让，其他项目和收纳内容不变", () => {
  const f = fixture();
  const cards = [40, 750].map((x) =>
    createObject(f.boardId, "note", { x, y: 100 }),
  );
  f.state.objects.push(...cards);
  const next = arranged.renameChecklistPage(
    f.state,
    f.boardId,
    "ungrouped",
    "素材",
  );
  const { pages } = panePages(next, f.boardId);
  const { group, objects } = pages.find((p) => p.title === "素材");
  assert.equal(group.fixedBounds, true);
  assert.ok(group.x >= f.right.x + f.right.width + 24);
  assert.equal(
    objects.find((o) => o.id === cards[1].id).x -
      objects.find((o) => o.id === cards[0].id).x,
    710,
  );
  assert.equal(pages.at(-1).id, "ungrouped");
  assert.equal(pages.at(-1).tasks.length, 0);
  assert.deepEqual(
    next.objects.find((o) => o.id === f.left.id),
    f.left,
  );
  assert.deepEqual(
    next.objects.find((o) => o.id === f.right.id),
    f.right,
  );
});

test("两栏始终显示同一项目，切换标签只修改本机偏好", () => {
  const f = fixture();
  assert.equal(pages(f).left.id, "left");
  assert.equal(pages(f).right.id, "left");
  const next = choosePanePage(f.state, f.boardId, "left", "right");
  const selected = panePages(next, f.boardId);
  assert.equal(selected.left.id, "right");
  assert.equal(selected.right.id, "right");
  assert.strictEqual(next.objects, f.state.objects);
  assert.deepEqual(prepareEdit(next), prepareEdit(f.state));
});

test("服务器返回对象顺序变化时，标签顺序和当前项目保持稳定", () => {
  const f = fixture();
  f.left.createdAt = "2026-10-20T00:00:00.000Z";
  f.right.createdAt = "2026-10-21T00:00:00.000Z";
  const next = { ...f.state, objects: [...f.state.objects].reverse() };
  assert.equal(panePages(next, f.boardId).left.id, "left");
  assert.deepEqual(
    panePages(next, f.boardId).pages.map((p) => p.id),
    ["left", "right", "ungrouped"],
  );
  const saved = setSurface(f.state, f.boardId, "arranged");
  assert.equal(saved.preferences.views[f.boardId].arranged.pageId, "left");
  assert.equal(panePages(saved, f.boardId).right.id, "left");
});

test("项目删除或收纳后两栏一起回退，只有一页仍有完成栏", () => {
  const f = fixture();
  let next = choosePanePage(f.state, f.boardId, "right", "right");
  next = collectObjects(
    next,
    ["right"],
    next.objects.find((o) => o.type === "collection").id,
  );
  assert.equal(panePages(next, f.boardId).left.id, "left");
  assert.equal(panePages(next, f.boardId).right.id, "left");
  assert.strictEqual(choosePanePage(next, f.boardId, "right", "missing"), next);
});

test("旧双栏偏好沿用当前操作项目，迁移和刷新不改变共享内容", () => {
  const f = fixture();
  f.state.preferences.views[f.boardId] = {
    arranged: { left: "left", right: "right", active: "right" },
  };
  assert.equal(panePages(f.state, f.boardId).left.id, "right");
  const migrated = setSurface(f.state, f.boardId, "arranged");
  assert.deepEqual(migrated.preferences.views[f.boardId].arranged, {
    pageId: "right",
    active: "right",
  });
  const restored = JSON.parse(JSON.stringify(migrated));
  assert.equal(panePages(restored, f.boardId).left.id, "right");
  assert.equal(panePages(restored, f.boardId).right.id, "right");
  assert.deepEqual(prepareEdit(migrated), prepareEdit(f.state));
});

test("切换排列模式不改变共享内容、画布位置、缩放或对象尺寸", () => {
  const f = fixture();
  f.state.preferences.views[f.boardId] = { x: 421, y: -39, scale: 1.25 };
  const next = setSurface(f.state, f.boardId, "arranged");
  assert.strictEqual(next.objects, f.state.objects);
  assert.equal(next.preferences.views[f.boardId].surface, "arranged");
  assert.equal(next.preferences.views[f.boardId].x, 421);
  assert.equal(next.preferences.views[f.boardId].scale, 1.25);
  assert.deepEqual(prepareEdit(next), prepareEdit(f.state));
  const restored = setSurface(next, f.boardId, "canvas");
  assert.equal(restored.preferences.views[f.boardId].y, -39);
  assert.equal(restored.objects.find((o) => o.id === "note").height, 210);
});

test("排列新建灵感板可以立即用作独立页面且不移动原内容", () => {
  const f = fixture();
  const next = createChecklistPage(f.state, f.boardId, "新的灵感");
  const created = next.objects.at(-1);
  assert.equal(created.title, "新的灵感");
  assert.equal(created.fixedBounds, true);
  assert.ok(created.x >= f.right.x + f.right.width);
  assert.ok(todoPages(next, f.boardId).some((p) => p.id === created.id));
  assert.strictEqual(
    next.objects.find((o) => o.id === f.note.id),
    f.note,
  );
});

test("Agent 视图只保存个人导航，返回排列保留项目和画布坐标", () => {
  const f = fixture();
  const before = setSurface(f.state, f.boardId, "arranged");
  const selected = choosePanePage(before, f.boardId, "left", "right");
  const next = setSurface(selected, f.boardId, "agent");
  assert.equal(next.preferences.views[f.boardId].surface, "agent");
  assert.strictEqual(next.objects, selected.objects);
  assert.deepEqual(prepareEdit(next), prepareEdit(selected));
  const restored = setSurface(
    JSON.parse(JSON.stringify(next)),
    f.boardId,
    "arranged",
  );
  assert.equal(panePages(restored, f.boardId).page.id, "right");
  assert.equal(
    restored.preferences.views[f.boardId].scale,
    selected.preferences.views[f.boardId].scale,
  );
});

test("添加到右栏只写入右灵感板，保留左栏和引用块的身份", () => {
  const f = fixture();
  const incoming = {
    ...createObject(f.boardId, "note"),
    blocks: [makeBlock("右栏新事项")],
  };
  const next = appendPageObjects(f.state, f.boardId, "right", [incoming]);
  const added = next.objects.find((o) => o.id === incoming.id);
  assert.equal(added.parentId, "right");
  assert.equal(added.blocks[0].id, incoming.blocks[0].id);
  assert.ok(added.x > f.right.x);
  assert.strictEqual(
    next.objects.find((o) => o.id === f.note.id),
    f.note,
  );
});

test("排列新增内容扩展固定灵感板边界而不移动原成员", () => {
  const f = fixture();
  const incoming = {
    ...createObject(f.boardId, "note"),
    blocks: [makeBlock("底部新事项")],
  };
  const next = appendPageObjects(f.state, f.boardId, "left", [incoming]);
  const frame = next.objects.find((o) => o.id === "left"),
    added = next.objects.find((o) => o.id === incoming.id);
  assert.ok(frame.y + frame.height >= added.y + added.height + 20);
  assert.equal(frame.x, f.left.x);
  assert.equal(frame.y, f.left.y);
  assert.strictEqual(
    next.objects.find((o) => o.id === f.note.id),
    f.note,
  );
});

test("已删除、已锁定和已收纳的页面不会接收延迟导入或编辑", () => {
  const f = fixture();
  const incoming = createObject(f.boardId, "image");
  assert.strictEqual(
    appendPageObjects(f.state, f.boardId, "missing", [incoming]),
    f.state,
  );
  const locked = {
    ...f.state,
    objects: f.state.objects.map((o) =>
      o.id === "left" ? { ...o, locked: true } : o,
    ),
  };
  assert.equal(writablePage(locked, f.boardId, "left"), null);
  assert.strictEqual(
    appendPageObjects(locked, f.boardId, "left", [incoming]),
    locked,
  );
  assert.strictEqual(
    editPageBlock(locked, f.boardId, "left", "note", f.note.blocks[0].id, [
      { type: "text", text: "错写" },
    ]),
    locked,
  );
  const archived = collectObjects(
    f.state,
    ["left"],
    f.state.objects.find((o) => o.type === "collection").id,
  );
  assert.strictEqual(
    appendPageObjects(archived, f.boardId, "left", [incoming]),
    archived,
  );
});

test("编辑行保留最新备注、完成状态和其他协作者新增的行", () => {
  const f = fixture(),
    key = f.note.blocks[0].id;
  const remote = makeBlock("协作者新行");
  const live = {
    ...f.state,
    objects: f.state.objects.map((o) =>
      o.id === "note"
        ? {
            ...o,
            blocks: o.blocks
              .map((b) =>
                b.id === key
                  ? {
                      ...b,
                      done: true,
                      remark: { text: "新的备注", updatedAt: 2 },
                    }
                  : b,
              )
              .concat(remote),
          }
        : o,
    ),
  };
  const next = editPageBlock(live, f.boardId, "left", "note", key, [
    { type: "text", text: "编辑正文" },
  ]);
  const blocks = next.objects.find((o) => o.id === "note").blocks;
  assert.equal(blocks[0].runs[0].text, "编辑正文");
  assert.equal(blocks[0].done, true);
  assert.equal(blocks[0].remark.text, "新的备注");
  assert.deepEqual(blocks.at(-1), remote);
  assert.strictEqual(
    editPageBlock(live, f.boardId, "right", "note", key, []),
    live,
  );
});

test("编辑器换行和多行粘贴保持原行 ID、备注及未编辑的行", () => {
  const f = fixture(),
    block = f.note.blocks[0],
    extra = [makeBlock("新一行"), makeBlock("新二行")];
  const next = insertPageBlocks(
    f.state,
    f.boardId,
    "left",
    "note",
    block.id,
    { ...block, runs: [{ type: "text", text: "首行" }] },
    extra,
  );
  const blocks = next.objects.find((o) => o.id === "note").blocks;
  assert.deepEqual(
    blocks.map((b) => b.id),
    [block.id, ...extra.map((b) => b.id), f.note.blocks[1].id],
  );
  assert.equal(blocks[0].remark.text, "保留备注");
});

test("删除排列选中行不会删除整张便签或另一栏，备注进入回收站", () => {
  const f = fixture();
  const next = deletePageTasks(f.state, f.boardId, "left", [
    f.note.blocks[0].id,
  ]);
  const note = next.objects.find((o) => o.id === "note");
  assert.deepEqual(note.blocks, [f.note.blocks[1]]);
  assert.equal(next.trash[0].task.block.remark.text, "保留备注");
  assert.strictEqual(
    deletePageTasks(f.state, f.boardId, "right", [f.note.blocks[0].id]),
    f.state,
  );
});

test("结束填写丢弃空白待办，不新增回收站记录且保留其他行", () => {
  const f = fixture(),
    blank = makeBlock(" \n\t ");
  f.note.blocks.push(blank);
  f.note.blockOrder = f.note.blocks.map((block) => block.id);
  const next = arranged.discardEmptyPageBlock(
    f.state,
    f.boardId,
    "left",
    "note",
    blank.id,
  );
  const note = next.objects.find((object) => object.id === "note");
  assert.deepEqual(note.blocks, f.note.blocks.slice(0, -1));
  assert.deepEqual(note.blockOrder, f.note.blockOrder.slice(0, -1));
  assert.deepEqual(next.trash, f.state.trash);
  assert.equal(f.note.blocks.length, 3, "不修改原快照");
});

test("空行清理保留文字、引用、备注、截止时间、完成记录和锁定内容", () => {
  for (const protect of [
    (f, b) => {
      b.runs = [{ type: "text", text: "协作者填入的内容" }];
    },
    (f, b) => {
      b.runs = [{ type: "ref", targetId: "right", label: "引用" }];
    },
    (f, b) => {
      b.remark = { text: "已有备注", updatedAt: new Date().toISOString() };
    },
    (f, b) => {
      b.dueAt = "2026-11-18T08:00:00.000Z";
    },
    (f, b) => {
      b.done = true;
      b.completedAt = new Date().toISOString();
    },
    (f) => {
      f.note.locked = true;
    },
    (f) => {
      f.left.locked = true;
    },
    (f) => {
      f.note.noteKind = "text";
    },
  ]) {
    const f = fixture(),
      blank = makeBlock();
    f.note.blocks = [blank];
    protect(f, blank);
    assert.equal(
      arranged.discardEmptyPageBlock(
        f.state,
        f.boardId,
        "left",
        "note",
        blank.id,
      ),
      f.state,
    );
  }
  const f = fixture(),
    blank = makeBlock();
  f.note.blocks = [blank];
  assert.equal(
    arranged.discardEmptyPageBlock(
      f.state,
      f.boardId,
      "right",
      "note",
      blank.id,
    ),
    f.state,
    "不会清理其他项目",
  );
});

test("清空仅删除当前项目未锁定的已完成事项，保留未完成、其他项目和备注备份", () => {
  const f = fixture();
  f.note.blocks[0].done = true;
  const completed = {
    ...createObject(f.boardId, "note"),
    noteKind: "checklist",
    parentId: "left",
    blocks: [{ ...makeBlock("另一个已完成事项"), done: true }],
  };
  const other = {
    ...createObject(f.boardId, "note"),
    noteKind: "checklist",
    parentId: "right",
    blocks: [{ ...makeBlock("其他项目已完成"), done: true }],
  };
  const locked = {
    ...createObject(f.boardId, "note"),
    noteKind: "checklist",
    parentId: "left",
    locked: true,
    blocks: [{ ...makeBlock("锁定事项"), done: true }],
  };
  f.state.objects.push(completed, other, locked);
  const next = clearCompletedPageTasks(f.state, f.boardId, "left");
  assert.deepEqual(next.objects.find((o) => o.id === "note").blocks, [
    f.note.blocks[1],
  ]);
  assert.deepEqual(next.objects.find((o) => o.id === completed.id).blocks, []);
  assert.strictEqual(
    next.objects.find((o) => o.id === other.id),
    other,
  );
  assert.strictEqual(
    next.objects.find((o) => o.id === locked.id),
    locked,
  );
  assert.equal(next.trash.length, 2);
  assert.equal(
    next.trash.find((entry) => entry.task.block.id === f.note.blocks[0].id).task
      .block.remark.text,
    "保留备注",
  );
  assert.strictEqual(clearCompletedPageTasks(next, f.boardId, "left"), next);
});

test("清空在项目为空、已锁定、已收纳或已删除时不修改内容", () => {
  const f = fixture();
  assert.strictEqual(
    clearCompletedPageTasks(f.state, f.boardId, "left"),
    f.state,
  );
  assert.strictEqual(
    clearCompletedPageTasks(f.state, f.boardId, "right"),
    f.state,
  );
  assert.strictEqual(
    clearCompletedPageTasks(f.state, f.boardId, "missing"),
    f.state,
  );
  f.note.blocks[0].done = true;
  const locked = {
    ...f.state,
    objects: f.state.objects.map((o) =>
      o.id === "left" ? { ...o, locked: true } : o,
    ),
  };
  assert.strictEqual(
    clearCompletedPageTasks(locked, f.boardId, "left"),
    locked,
  );
  const archived = collectObjects(
    f.state,
    ["left"],
    f.state.objects.find((o) => o.type === "collection").id,
  );
  assert.strictEqual(
    clearCompletedPageTasks(archived, f.boardId, "left"),
    archived,
  );
});

test("批量清空可以一次撤销并保留协作者对未完成事项的后续修改", () => {
  const f = fixture();
  f.note.blocks[0].done = true;
  f.note.blocks.push({ ...makeBlock("另一个已完成事项"), done: true });
  const next = clearCompletedPageTasks(f.state, f.boardId, "left");
  assert.deepEqual(
    undoChanges(f.state.objects, next.objects, next.objects).find(
      (o) => o.id === "note",
    ).blocks,
    f.note.blocks,
  );
  const live = next.objects.map((o) =>
    o.id === "note"
      ? {
          ...o,
          blocks: o.blocks.map((b) => ({
            ...b,
            runs: [{ type: "text", text: "协作者更新" }],
          })),
        }
      : o,
  );
  const undone = undoChanges(f.state.objects, next.objects, live);
  const blocks = undone.find((o) => o.id === "note").blocks;
  assert.equal(blocks.length, 3);
  assert.deepEqual(
    blocks.find((b) => b.id === f.note.blocks[0].id),
    f.note.blocks[0],
  );
  assert.equal(
    blocks.find((b) => b.id === f.note.blocks[1].id).runs[0].text,
    "协作者更新",
  );
  assert.deepEqual(
    blocks.find((b) => b.id === f.note.blocks[2].id),
    f.note.blocks[2],
  );
});

test("收纳后可以取出到指定栏，重新检查目的页面和来源锁", () => {
  const f = fixture(),
    dock = f.state.objects.find((o) => o.type === "collection");
  const archived = collectObjects(f.state, ["note"], dock.id);
  const next = takeOutToPage(archived, f.boardId, "right", "note");
  assert.equal(next.objects.find((o) => o.id === "note").parentId, "right");
  assert.equal(
    todoPages(next, f.boardId).find((p) => p.id === "right").tasks.length,
    2,
  );
  const locked = {
    ...archived,
    objects: archived.objects.map((o) =>
      o.id === dock.id ? { ...o, locked: true } : o,
    ),
  };
  assert.strictEqual(takeOutToPage(locked, f.boardId, "right", "note"), locked);
  assert.strictEqual(
    takeOutToPage(archived, f.boardId, "missing", "note"),
    archived,
  );
});
