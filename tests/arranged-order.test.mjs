import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorkspace,
  createObject,
  duplicateObjects,
  makeBlock,
} from "../src/canvas/model.js";
import * as arranged from "../src/canvas/arranged-model.js";
import { sharedObject } from "../shared/canvas-contract.js";
import { mergeData, undoChanges } from "../src/sync/replica.js";

function fixture() {
  const state = createWorkspace(),
    boardId = state.boards[0].id;
  const frame = { ...createObject(boardId, "frame"), id: "page" };
  const block = (id, dueAt) => ({
    ...makeBlock(id),
    id,
    ...(dueAt ? { dueAt } : {}),
  });
  const first = {
    ...createObject(boardId, "note"),
    noteKind: "checklist",
    id: "first",
    parentId: frame.id,
    createdAt: "2026-10-20T00:00:00.000Z",
    blocks: [
      block("no-date-a"),
      block("late", "2026-10-26T08:00:00.000Z"),
      {
        ...block("done", "2026-10-20T08:00:00.000Z"),
        done: true,
        completedAt: "2026-10-21T08:00:00.000Z",
      },
    ],
  };
  const second = {
    ...createObject(boardId, "note"),
    noteKind: "checklist",
    id: "second",
    parentId: frame.id,
    createdAt: "2026-10-21T00:00:00.000Z",
    blocks: [
      block("early-a", "2026-10-24T08:00:00.000Z"),
      block("no-date-b"),
      block("early-b", "2026-10-24T08:00:00.000Z"),
    ],
  };
  const other = {
    ...createObject(boardId, "note"),
    noteKind: "checklist",
    id: "other",
    blocks: [block("other-task")],
  };
  state.objects = [frame, first, second, other];
  return { state, boardId, frame, first, second, other };
}
const pending = (state, boardId) =>
  arranged
    .panePages(state, boardId)
    .pages.find((p) => p.id === "page")
    .tasks.filter((t) => !t.block.done)
    .map((t) => t.key);

test("跨便签子待办随父项移动，保留截止和备注，拒绝循环、跨项目及锁定目标", () => {
  const { state, boardId, second } = fixture();
  second.blocks[0].remark = { text: "留好原文", updatedAt: second.createdAt };
  const move = (s, source, target, placement = "inside") =>
    arranged.movePendingPageTask(s, boardId, "page", source, target, placement);
  const tree = (s) =>
    arranged.panePages(s, boardId).pages.find((p) => p.id === "page").tasks;
  const parent = move(state, "early-a", "no-date-a");
  const nested = move(parent, "late", "early-a");
  assert.deepEqual(pending(nested, boardId), [
    "no-date-a",
    "early-a",
    "late",
    "no-date-b",
    "early-b",
  ]);
  assert.equal(tree(nested).find((t) => t.key === "late").depth, 2);
  assert.strictEqual(move(nested, "no-date-a", "late"), nested);
  assert.strictEqual(move(nested, "late", "other-task"), nested);
  assert.strictEqual(move(nested, "late", "done"), nested);
  const locked = {
    ...nested,
    objects: nested.objects.map((o) =>
      o.id === second.id ? { ...o, locked: true } : o,
    ),
  };
  assert.strictEqual(move(locked, "late", "early-b"), locked);
  const moved = move(nested, "no-date-a", "early-b", "after");
  assert.deepEqual(pending(moved, boardId).slice(-3), [
    "no-date-a",
    "early-a",
    "late",
  ]);
  const restored = {
    ...moved,
    objects: moved.objects.map(sharedObject).reverse(),
  };
  assert.deepEqual(pending(restored, boardId), pending(moved, boardId));
  const child = tree(restored).find((t) => t.key === "early-a");
  assert.equal(child.block.remark.text, "留好原文");
  assert.equal(child.block.dueAt, second.blocks[0].dueAt);
  const copy = duplicateObjects(nested, ["page"]);
  const copied = arranged
    .panePages(copy, boardId)
    .pages.find((p) => p.id !== "page" && p.group);
  const copyParent = copied.tasks.find(
    (t) => t.block.runs[0].text === "no-date-a",
  );
  assert.equal(
    copied.tasks.find((t) => t.block.runs[0].text === "early-a").parentKey,
    copyParent.key,
  );
  const removed = arranged.deletePageTasks(nested, boardId, "page", [
    "no-date-a",
  ]);
  assert.equal(tree(removed).find((t) => t.key === "early-a").depth, 0);
  assert.equal(tree(removed).find((t) => t.key === "late").depth, 1);
  const undone = {
    ...nested,
    objects: undoChanges(parent.objects, nested.objects, nested.objects),
  };
  assert.equal(tree(undone).find((t) => t.key === "late").depth, 0);
});

test("拖出子待办时整支移到插入线位置，保留备注和截止时间，一次撤销恢复原组", () => {
  const { state, boardId, first, second } = fixture();
  const move = (s, id, target, placement = "inside") =>
    arranged.movePendingPageTask(s, boardId, "page", id, target, placement);
  first.blocks[1].remark = { text: "保留资料", updatedAt: first.createdAt };
  const branch = move(move(state, "late", "no-date-a"), "early-a", "late");
  const nested = move(branch, "no-date-b", "no-date-a");
  const lifted = move(nested, "late", "no-date-a", "lift-after");
  assert.deepEqual(pending(lifted, boardId), [
    "no-date-a",
    "no-date-b",
    "late",
    "early-a",
    "early-b",
  ]);
  const block = (s, id) =>
    s.objects.flatMap((o) => o.blocks || []).find((b) => b.id === id);
  assert.ok(!Object.hasOwn(block(lifted, "late"), "parentTaskId"));
  assert.equal(block(lifted, "late").remark.text, "保留资料");
  assert.equal(block(lifted, "late").dueAt, first.blocks[1].dueAt);
  assert.equal(block(lifted, "early-a").parentTaskId, "late");
  const reloaded = {
    ...lifted,
    objects: lifted.objects.map(sharedObject).reverse(),
  };
  assert.deepEqual(pending(reloaded, boardId), pending(lifted, boardId));
  const undone = {
    ...lifted,
    objects: undoChanges(nested.objects, lifted.objects, lifted.objects),
  };
  assert.deepEqual(pending(undone, boardId), pending(nested, boardId));
  assert.equal(block(undone, "late").parentTaskId, "no-date-a");
  assert.deepEqual(
    pending(move(nested, "late", "no-date-a", "lift-before"), boardId),
    ["late", "early-a", "no-date-a", "no-date-b", "early-b"],
  );
  for (const invalid of ["early-a", "no-date-b", "done", "other-task"])
    assert.strictEqual(move(nested, "late", invalid, "lift-after"), nested);
  assert.strictEqual(move(lifted, "late", "early-b", "lift-after"), lifted);
  const locked = {
    ...nested,
    objects: nested.objects.map((o) =>
      o.id === second.id ? { ...o, locked: true } : o,
    ),
  };
  assert.strictEqual(move(locked, "late", "no-date-a", "lift-after"), locked);
});

test("跨组插入只需一次提交，保留下级、截止时间和目标位置并拒绝过期组或循环", () => {
  const { state, boardId, first, second } = fixture();
  first.blocks[1].parentTaskId = "no-date-a";
  second.blocks[0].parentTaskId = "late";
  second.blocks[2].parentTaskId = "no-date-b";
  const move = (s, id, target, placement, parent) =>
    arranged.movePendingPageTask(
      s,
      boardId,
      "page",
      id,
      target,
      placement,
      parent,
    );
  const block = (s, id) =>
    s.objects.flatMap((o) => o.blocks || []).find((b) => b.id === id);
  const before = move(state, "late", "early-b", "before", "no-date-b");
  assert.deepEqual(pending(before, boardId), [
    "no-date-a",
    "no-date-b",
    "late",
    "early-a",
    "early-b",
  ]);
  assert.equal(block(before, "late").parentTaskId, "no-date-b");
  assert.equal(block(before, "late").dueAt, first.blocks[1].dueAt);
  assert.equal(block(before, "early-a").parentTaskId, "late");
  const appended = move(state, "late", "no-date-b", "inside");
  assert.deepEqual(pending(appended, boardId), [
    "no-date-a",
    "no-date-b",
    "early-b",
    "late",
    "early-a",
  ]);
  assert.deepEqual(
    pending(move(state, "late", "early-b", "after", "no-date-b"), boardId),
    pending(appended, boardId),
  );
  const undone = {
    ...before,
    objects: undoChanges(state.objects, before.objects, before.objects),
  };
  assert.equal(block(undone, "late").parentTaskId, "no-date-a");
  assert.deepEqual(pending(undone, boardId), pending(state, boardId));
  assert.strictEqual(
    move(state, "late", "early-b", "before", "no-date-a"),
    state,
  );
  assert.strictEqual(move(state, "late", "early-a", "before", "late"), state);
  assert.strictEqual(move(state, "late", "early-b", "before"), state);
  assert.strictEqual(
    move(state, "no-date-a", "early-b", "before", "no-date-b"),
    state,
  );
});

test("已完成的子待办可在完成栏直接换父项或独立，不改变勾选状态", () => {
  const { state, boardId, first, second } = fixture();
  first.blocks[2].parentTaskId = "late";
  first.blocks[1].done = true;
  second.blocks[0].done = true;
  const move = (s, id, parent) =>
    arranged.moveCompletedChild(s, boardId, "page", id, parent);
  const done = (s) => s.objects.find((o) => o.id === first.id).blocks[2];
  const moved = move(state, "done", "early-a");
  assert.equal(done(moved).parentTaskId, "early-a");
  assert.equal(done(moved).completedAt, done(state).completedAt);
  assert.strictEqual(move(moved, "done", "no-date-b"), moved);
  assert.strictEqual(move(moved, "done", "done"), moved);
  assert.strictEqual(move(moved, "early-a", "done"), moved);
  const detached = move(moved, "done", null);
  assert.equal(done(detached).parentTaskId, undefined);
  assert.equal(done(detached).done, true);
});

test("远端合并形成循环或引用缺失时，每个事项仍可见且只出现一次", () => {
  const { state, boardId, first, second } = fixture();
  first.blocks[0].parentTaskId = "early-a";
  second.blocks[0].parentTaskId = "no-date-a";
  first.blocks[1].parentTaskId = "missing";
  const ids = pending(state, boardId);
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, 5);
});

test("DDL 排序跨便签按时间升序，无日期置底，同时间与无日期保留相对顺序", () => {
  assert.equal(typeof arranged.sortPendingPageTasks, "function");
  const f = fixture(),
    original = structuredClone(f.state);
  const next = arranged.sortPendingPageTasks(f.state, f.boardId, "page");
  assert.deepEqual(pending(next, f.boardId), [
    "early-a",
    "early-b",
    "late",
    "no-date-a",
    "no-date-b",
  ]);
  assert.deepEqual(f.state, original, "不直接修改原状态");
  assert.deepEqual(
    next.objects.find((o) => o.id === "first").blocks[2],
    f.first.blocks[2],
  );
  assert.strictEqual(
    next.objects.find((o) => o.id === "other"),
    f.other,
  );
  for (const before of f.state.objects) {
    const after = next.objects.find((o) => o.id === before.id);
    for (const field of ["x", "y", "width", "height", "parentId"])
      assert.equal(after[field], before[field], "只改排列顺序，不改画布布局");
    assert.deepEqual(
      after.blocks?.map((b) => b.id),
      before.blocks?.map((b) => b.id),
    );
  }
  assert.strictEqual(
    arranged.sortPendingPageTasks(next, f.boardId, "page"),
    next,
  );
  const restored = {
    ...next,
    objects: next.objects.map(sharedObject).reverse(),
  };
  assert.deepEqual(pending(restored, f.boardId), [
    "early-a",
    "early-b",
    "late",
    "no-date-a",
    "no-date-b",
  ]);
  const undone = {
    ...next,
    objects: undoChanges(f.state.objects, next.objects, next.objects),
  };
  assert.deepEqual(pending(undone, f.boardId), [
    "no-date-a",
    "late",
    "early-a",
    "no-date-b",
    "early-b",
  ]);
});

test("自动排序后能上下手动移动，修改 DDL 不自动重排，再次点击才排序", () => {
  assert.equal(typeof arranged.movePendingPageTask, "function");
  const f = fixture();
  const sorted = arranged.sortPendingPageTasks(f.state, f.boardId, "page");
  const movedUp = arranged.movePendingPageTask(
    sorted,
    f.boardId,
    "page",
    "no-date-b",
    "early-a",
    "before",
  );
  assert.deepEqual(pending(movedUp, f.boardId), [
    "no-date-b",
    "early-a",
    "early-b",
    "late",
    "no-date-a",
  ]);
  const movedDown = arranged.movePendingPageTask(
    movedUp,
    f.boardId,
    "page",
    "early-a",
    "late",
    "after",
  );
  assert.deepEqual(pending(movedDown, f.boardId), [
    "no-date-b",
    "early-b",
    "late",
    "early-a",
    "no-date-a",
  ]);
  const edited = arranged.setPageDeadline(
    movedDown,
    f.boardId,
    "page",
    "first",
    "late",
    "2026-10-23T08:00:00.000Z",
    "2026-10-26T08:00:00.000Z",
  );
  assert.deepEqual(pending(edited, f.boardId), pending(movedDown, f.boardId));
  assert.deepEqual(
    pending(
      arranged.sortPendingPageTasks(edited, f.boardId, "page"),
      f.boardId,
    ),
    ["late", "early-b", "early-a", "no-date-b", "no-date-a"],
  );
});

test("排序会重新检查页面、锁定与完成状态，拒绝过期拖动目标", () => {
  assert.equal(typeof arranged.movePendingPageTask, "function");
  const f = fixture();
  for (const state of [
    {
      ...f.state,
      objects: f.state.objects.map((o) =>
        o.id === "page" ? { ...o, locked: true } : o,
      ),
    },
    {
      ...f.state,
      objects: f.state.objects.map((o) =>
        o.id === "first" ? { ...o, locked: true } : o,
      ),
    },
  ]) {
    assert.strictEqual(
      arranged.sortPendingPageTasks(state, f.boardId, "page"),
      state,
    );
    assert.strictEqual(
      arranged.movePendingPageTask(
        state,
        f.boardId,
        "page",
        "early-a",
        "late",
        "before",
      ),
      state,
    );
  }
  for (const [source, target] of [
    ["done", "late"],
    ["early-a", "done"],
    ["gone", "late"],
    ["early-a", "other-task"],
    ["late", "late"],
  ])
    assert.strictEqual(
      arranged.movePendingPageTask(
        f.state,
        f.boardId,
        "page",
        source,
        target,
        "before",
      ),
      f.state,
    );
  assert.strictEqual(
    arranged.sortPendingPageTasks(f.state, f.boardId, "missing"),
    f.state,
  );
});

test("共享排序字段保留并校验，与协作者的备注变更独立合并", () => {
  const f = fixture(),
    local = structuredClone(f.first),
    remote = structuredClone(f.first);
  local.blocks[0].arrangedOrder = 4;
  const clean = sharedObject(local);
  assert.equal(clean.blocks[0].arrangedOrder, 4);
  remote.blocks[0].remark = {
    text: "协作者备注",
    updatedAt: "2026-10-23T08:00:00.000Z",
  };
  const merged = mergeData(f.first, clean, remote);
  assert.equal(merged.blocks[0].arrangedOrder, 4);
  assert.equal(merged.blocks[0].remark.text, "协作者备注");
  for (const invalid of [NaN, Infinity, -1, "1", null]) {
    local.blocks[0].arrangedOrder = invalid;
    assert.throws(() => sharedObject(local));
  }
});

test("排序后回车拆分待办仍紧跟原事项，不会跳到无日期待办之后", () => {
  const f = fixture();
  const sorted = arranged.sortPendingPageTasks(f.state, f.boardId, "page");
  const next = arranged.insertPageBlocks(
    sorted,
    f.boardId,
    "page",
    "second",
    "early-a",
    f.second.blocks[0],
    [{ ...makeBlock("插入项"), id: "inserted" }],
  );
  assert.deepEqual(pending(next, f.boardId), [
    "early-a",
    "inserted",
    "early-b",
    "late",
    "no-date-a",
    "no-date-b",
  ]);
});

test("手动排序只更新顺序实际变化的便签", () => {
  const f = fixture();
  const sorted = arranged.sortPendingPageTasks(f.state, f.boardId, "page");
  const next = arranged.movePendingPageTask(
    sorted,
    f.boardId,
    "page",
    "early-b",
    "early-a",
    "before",
  );
  assert.strictEqual(
    next.objects.find((o) => o.id === "first"),
    sorted.objects.find((o) => o.id === "first"),
  );
  assert.deepEqual(pending(next, f.boardId), [
    "early-b",
    "early-a",
    "late",
    "no-date-a",
    "no-date-b",
  ]);
});

test("其他待办被锁定时，仍能紧跟当前未锁定事项插入，且不改锁定便签", () => {
  const f = fixture();
  const sorted = arranged.sortPendingPageTasks(f.state, f.boardId, "page");
  const locked = {
    ...sorted,
    objects: sorted.objects.map((o) =>
      o.id === "first" ? { ...o, locked: true } : o,
    ),
  };
  const next = arranged.insertPageBlocks(
    locked,
    f.boardId,
    "page",
    "second",
    "early-a",
    f.second.blocks[0],
    [{ ...makeBlock("插入"), id: "inserted" }],
  );
  assert.deepEqual(pending(next, f.boardId), [
    "early-a",
    "inserted",
    "early-b",
    "late",
    "no-date-a",
    "no-date-b",
  ]);
  assert.strictEqual(
    next.objects.find((o) => o.id === "first"),
    locked.objects.find((o) => o.id === "first"),
  );
});

test("超过同步上限的排序在应用前明确拒绝，不留下无法同步的顺序", () => {
  const f = fixture();
  f.state.objects = [
    f.frame,
    ...Array.from({ length: 201 }, (_, i) => ({
      ...createObject(f.boardId, "note"),
      noteKind: "checklist",
      id: `note-${String(i).padStart(3, "0")}`,
      createdAt: "2026-10-20T00:00:00.000Z",
      parentId: "page",
      blocks: [
        {
          ...makeBlock(String(i)),
          id: `task-${i}`,
          dueAt: new Date(Date.UTC(2026, 10, 1, 0, 201 - i)).toISOString(),
        },
      ],
    })),
  ];
  const before = structuredClone(f.state);
  assert.throws(
    () => arranged.sortPendingPageTasks(f.state, f.boardId, "page"),
    /200/,
  );
  assert.deepEqual(f.state, before);
});
