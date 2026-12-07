import test from "node:test";
import assert from "node:assert/strict";
import {
  createWorkspace,
  createObject,
  makeBlock,
  validateWorkspace,
} from "../src/canvas/model.js";
import { sharedObject } from "../shared/canvas-contract.js";
import { prepareEdit } from "../src/sync/workspace-changes.js";
import { mergeData, undoChanges } from "../src/sync/replica.js";
import * as deadlines from "../shared/deadline.js";
import { resolveCaptureTimes } from "../shared/agent/capture-time.ts";
import * as arranged from "../src/canvas/arranged-model.js";
import { todoPages } from "../src/canvas/todoPages.js";
import * as selection from "../src/canvas/deadlineInput.js";
import { formatTaskDate, formatTaskSchedule } from "../src/canvas/dateFormat.js";

const dueAt = "2026-10-22T02:00:00.000Z";
const dueStartAt = "2026-10-19T16:00:00.000Z";
const zone = "Asia/Shanghai";
const at = "2026-12-06T16:30:00.000Z"; // Monday in Shanghai, Sunday in UTC.

test("工作日说这周按发送时区取周五，模型漏填或换了说法也能落到 23:59", () => {
  for (const text of [
    "这周提交方案",
    "本周内提交方案",
    "这个星期提交方案",
    "这周工作日内提交方案",
    "这周一共要提交方案",
    "这周 3 件事，先提交方案",
  ]) {
    const [local] = resolveCaptureTimes([{ text, at }], zone, [
      { title: "提交方案" },
    ]);
    assert.equal(local, "2026-12-11", text);
    assert.equal(
      deadlines.parseCaptureDeadline(local, zone),
      "2026-12-11T15:59:00.000Z",
    );
  }
  const source = [{ text: "我这周要交设计稿", at }];
  const model = [
    { title: "交设计稿", dueSource: "本周", dueLocal: "2026-12-13" },
  ];
  assert.deepEqual(resolveCaptureTimes(source, zone, model), ["2026-12-11"]);
  assert.deepEqual(resolveCaptureTimes(source, "UTC", model), ["2026-12-06"]);
  assert.deepEqual(
    resolveCaptureTimes(
      [{ text: "这周提交", at: "2026-12-30T11:00:00Z" }],
      zone,
      [{ title: "提交" }],
    ),
    ["2027-01-01"],
  );
});

test("周五当天截止，周末说这周不会回填到周五，明确的周几覆盖默认值", () => {
  const result = (text, date = at) =>
    resolveCaptureTimes([{ text, at: date }], zone, [{ title: "交报告" }])[0];
  for (const day of [7, 8, 9, 10, 11, 12, 13]) {
    const instant = "2026-12-" + String(day).padStart(2, "0") + "T04:00:00Z";
    assert.equal(
      result("这周交报告", instant),
      day <= 11 ? "2026-12-11" : "2026-12-13",
    );
  }
  assert.equal(result("这周末交报告"), "2026-12-13");
  assert.equal(result("这周日交报告"), "2026-12-13");
  assert.equal(result("这周六上午十点交报告"), "2026-12-12T10:00");
  assert.equal(result("本周最后一个工作日交报告"), "2026-12-11");
  assert.equal(result("下周交报告"), "2026-12-18");
  assert.equal(result("下周末交报告"), "2026-12-20");
});

test("明确周几及钟点优先，后续改期沿用钟点，取消则清空", () => {
  const task = [{ title: "发海报" }];
  const initial = { text: "这周四下午三点半发海报", at };
  assert.deepEqual(resolveCaptureTimes([initial], zone, task), [
    "2026-12-10T15:30",
  ]);
  assert.deepEqual(
    resolveCaptureTimes([initial, { text: "改到下周二", at }], zone, task),
    ["2026-12-15T15:30"],
  );
  assert.deepEqual(
    resolveCaptureTimes([initial, { text: "改到明天 18：30", at }], zone, task),
    ["2026-12-08T18:30"],
  );
  assert.deepEqual(
    resolveCaptureTimes([initial, { text: "取消截止时间", at }], zone, task),
    [null],
  );
  assert.deepEqual(
    resolveCaptureTimes([initial, { text: "改到12月21日16点", at }], zone, [
      {
        title: "发海报",
        dueSource: "12月21日16点",
        dueLocal: "2026-12-21T16:00",
      },
    ]),
    ["2026-12-21T16:00"],
  );
});

test("按事项分配本周和下周，忽略其它事项的时间、回顾和无时间的随记", () => {
  const tasks = [{ title: "排版" }, { title: "发链接" }];
  assert.deepEqual(
    resolveCaptureTimes(
      [{ text: "这周要做两件事：排版、发链接", at }],
      zone,
      tasks,
    ),
    ["2026-12-11", "2026-12-11"],
  );
  assert.deepEqual(
    resolveCaptureTimes([{ text: "这周排版，下周发链接", at }], zone, tasks),
    ["2026-12-11", "2026-12-18"],
  );
  assert.deepEqual(
    resolveCaptureTimes(
      [{ text: "排版，这周五下午三点发链接", at }],
      zone,
      tasks,
    ),
    [null, "2026-12-11T15:00"],
  );
  assert.deepEqual(
    resolveCaptureTimes(
      [{ text: "这周的拍摄已经结束了，记得排版", at }],
      zone,
      [tasks[0]],
    ),
    [null],
  );
  assert.deepEqual(
    resolveCaptureTimes([{ text: "尽快排版", at }], zone, [
      { title: "排版", dueSource: "本周", dueLocal: "2026-12-13" },
    ]),
    [null],
  );
});

test("Agent 用原始时区设置 DDL，纯日期沿用手动日末时间", () => {
  assert.equal(deadlines.parseCaptureDeadline(null, "Asia/Shanghai"), null);
  assert.equal(
    deadlines.parseCaptureDeadline("2026-12-10", "Asia/Shanghai"),
    "2026-12-10T15:59:00.000Z",
  );
  assert.equal(
    deadlines.parseCaptureDeadline("2026-12-10T18:00", "Asia/Shanghai"),
    "2026-12-10T10:00:00.000Z",
  );
  assert.equal(
    deadlines.parseCaptureDeadline("2026-11-01T01:30", "America/New_York"),
    "2026-11-01T05:30:00.000Z",
  );
  assert.throws(() =>
    deadlines.parseCaptureDeadline("2026-03-08T02:30", "America/New_York"),
  );
  assert.throws(() =>
    deadlines.parseCaptureDeadline("2026-02-30", "Asia/Shanghai"),
  );
});
function fixture() {
  const state = createWorkspace();
  const note = {
    ...createObject(state.boards[0].id, "note"),
    noteKind: "checklist",
    blocks: [makeBlock("提交设计"), makeBlock("整理资料")],
  };
  state.objects = [note];
  return { state, note };
}

test("每条截止时间经过共享清理和备份读取后仍然保留", () => {
  const { state, note } = fixture();
  note.blocks[0].dueAt = dueAt;
  note.blocks[1].dueAt = null;
  const shared = prepareEdit(state)[0];
  assert.equal(shared.blocks[0].dueAt, dueAt);
  assert.equal(shared.blocks[1].dueAt, null);
  const restored = validateWorkspace(JSON.parse(JSON.stringify(state)));
  assert.equal(restored.objects[0].blocks[0].dueAt, dueAt);
});

test("日期区间的起止时间经过共享同步、备份和撤销后保持完整", () => {
  const { state, note } = fixture();
  const base = prepareEdit(state)[0];
  note.blocks[0].dueAt = dueAt;
  note.blocks[0].dueStartAt = dueStartAt;
  const changed = prepareEdit(state)[0];
  assert.equal(changed.blocks[0].dueStartAt, dueStartAt);
  assert.equal(changed.blocks[0].dueAt, dueAt);
  assert.equal(
    validateWorkspace(JSON.parse(JSON.stringify(state))).objects[0].blocks[0]
      .dueStartAt,
    dueStartAt,
  );
  const remote = structuredClone(base);
  remote.blocks[1].runs[0].text = "协作者修改另一条";
  const merged = mergeData(base, changed, remote);
  assert.equal(merged.blocks[0].dueStartAt, dueStartAt);
  const undone = undoChanges([base], [changed], [merged])[0];
  assert.equal(undone.blocks[0].dueStartAt, undefined);
  assert.equal(undone.blocks[0].dueAt, undefined);
  assert.equal(undone.blocks[1].runs[0].text, "协作者修改另一条");
});

test("服务器和备份拒绝缺少结束时间、颠倒或无效的日期区间", () => {
  for (const range of [
    { dueStartAt, dueAt: null },
    { dueStartAt: dueAt, dueAt: dueStartAt },
    { dueStartAt: "not-a-date", dueAt },
    { dueStartAt: dueAt, dueAt },
  ]) {
    const { state, note } = fixture();
    Object.assign(note.blocks[0], range);
    assert.throws(() => sharedObject(note));
    assert.throws(() => validateWorkspace(state));
  }
});

test("排列设置区间、重选单日和移除时间只修改目标待办", () => {
  const { state, note } = fixture();
  const boardId = state.boards[0].id;
  const pageId = todoPages(state, boardId)[0].id;
  const changed = arranged.setPageDeadline(
    state,
    boardId,
    pageId,
    note.id,
    note.blocks[0].id,
    dueAt,
    null,
    { dueStartAt },
  );
  assert.equal(changed.objects[0].blocks[0].dueStartAt, dueStartAt);
  assert.equal(changed.objects[0].blocks[1], note.blocks[1]);
  const single = arranged.setPageDeadline(
    changed,
    boardId,
    pageId,
    note.id,
    note.blocks[0].id,
    dueAt,
    dueAt,
    { expectedDueStartAt: dueStartAt },
  );
  assert.equal(single.objects[0].blocks[0].dueStartAt, null);
  const removed = arranged.setPageDeadline(
    changed,
    boardId,
    pageId,
    note.id,
    note.blocks[0].id,
    null,
    dueAt,
    { expectedDueStartAt: dueStartAt },
  );
  assert.equal(removed.objects[0].blocks[0].dueStartAt, null);
  assert.equal(removed.objects[0].blocks[0].dueAt, null);
  assert.equal(
    arranged.setPageDeadline(
      changed,
      boardId,
      pageId,
      note.id,
      note.blocks[0].id,
      dueAt,
      dueAt,
      { expectedDueStartAt: null },
    ),
    changed,
  );
});

test("协作者同时修改区间两端时提示冲突，避免合并出错误的区间", () => {
  const { state, note } = fixture();
  Object.assign(note.blocks[0], { dueStartAt, dueAt });
  const base = prepareEdit(state)[0];
  const local = structuredClone(base),
    remote = structuredClone(base);
  local.blocks[0].dueStartAt = "2026-10-21T16:00:00.000Z";
  remote.blocks[0].dueAt = "2026-10-20T16:00:00.000Z";
  assert.throws(() => mergeData(base, local, remote), /冲突/);
});

test("没有截止时间的旧待办仍然有效", () => {
  const { state, note } = fixture();
  assert.equal(sharedObject(note).blocks[0].dueAt, undefined);
  assert.doesNotThrow(() => validateWorkspace(state));
});

test("服务器和备份都拒绝无效日期、含糊的时区和非日期截止时间", () => {
  for (const value of [
    "",
    "tomorrow",
    0,
    {},
    "2026-02-30T02:00:00.000Z",
    "2026-10-22T10:00",
    "2026-10-22",
  ]) {
    const { state, note } = fixture();
    note.blocks[0].dueAt = value;
    assert.throws(() => sharedObject(note), undefined, String(value));
    assert.throws(() => validateWorkspace(state), undefined, String(value));
  }
});

test("设置截止时间与协作者编辑正文和完成事项能够合并，撤销只撤销截止时间", () => {
  const { state } = fixture();
  const base = prepareEdit(state)[0];
  const changed = structuredClone(state);
  changed.objects[0].blocks[0].dueAt = dueAt;
  const local = prepareEdit(changed)[0];
  const remote = structuredClone(base);
  remote.blocks[0].runs[0].text = "协作者补充正文";
  remote.blocks[0].done = true;
  remote.blocks[0].completedAt = "2026-10-21T12:00:00.000Z";
  const merged = mergeData(base, local, remote);
  assert.equal(merged.blocks[0].dueAt, dueAt);
  assert.equal(merged.blocks[0].runs[0].text, "协作者补充正文");
  assert.equal(merged.blocks[0].done, true);
  const undone = undoChanges([base], [local], [merged])[0];
  assert.equal(undone.blocks[0].dueAt, undefined);
  assert.equal(undone.blocks[0].done, true);
  assert.equal(undone.blocks[0].runs[0].text, "协作者补充正文");
});

test("同时修改同一截止时间会提示冲突，不会静默覆盖", () => {
  const { state, note } = fixture();
  note.blocks[0].dueAt = dueAt;
  const base = prepareEdit(state)[0];
  const local = structuredClone(state),
    remote = structuredClone(state);
  local.objects[0].blocks[0].dueAt = "2026-10-23T02:00:00.000Z";
  remote.objects[0].blocks[0].dueAt = null;
  assert.throws(
    () => mergeData(base, prepareEdit(local)[0], prepareEdit(remote)[0]),
    /冲突/,
  );
});

test("截止前24小时开始提醒，到时切换超时，完成后的待办不再提醒", () => {
  const end = Date.parse(dueAt);
  const block = { dueAt, done: false };
  assert.equal(deadlines.deadlineInfo(block, end - 86400001).status, "normal");
  assert.equal(deadlines.deadlineInfo(block, end - 86400000).status, "urgent");
  const twoHours = deadlines.deadlineInfo(block, end - 7200000);
  assert.equal(twoHours.status, "urgent");
  assert.equal(twoHours.ratio, 1 / 12);
  assert.equal(twoHours.compact, "2h");
  assert.equal(deadlines.deadlineInfo(block, end).status, "late");
  assert.equal(
    deadlines.deadlineInfo(block, end + 7200000).relative,
    "已超时 2 小时",
  );
  assert.equal(
    deadlines.deadlineInfo({ ...block, done: true }, end + 7200000).status,
    "done",
  );
  assert.equal(deadlines.deadlineInfo({ done: false }, end).status, "none");
});

test("时间按天小时分钟显示，不会把未到一分钟错误显示为零", () => {
  const end = Date.parse(dueAt);
  const block = { dueAt };
  assert.equal(
    deadlines.deadlineInfo(block, end - 30000).relative,
    "剩余不足 1 分钟",
  );
  assert.equal(
    deadlines.deadlineInfo(block, end + 30000).relative,
    "已超时不足 1 分钟",
  );
  assert.equal(
    deadlines.deadlineInfo(block, end + 90060000).relative,
    "已超时 1 天 1 小时 1 分钟",
  );
  assert.equal(deadlines.deadlineInfo(block, end - 172800000).compact, "2天");
});

test("未完成待办简写倒计时，悬停仍可精确到分钟", () => {
  const end = Date.parse(dueAt);
  const before = deadlines.deadlineInfo({ dueAt }, end - 90_060_000);
  assert.equal(before.shortRelative, "剩余 1天1小时");
  assert.equal(before.relative, "剩余 1 天 1 小时 1 分钟");
  assert.equal(
    deadlines.deadlineInfo({ dueAt }, end + 8_160_000).shortRelative,
    "已超时 2小时16分",
  );
  assert.equal(
    deadlines.deadlineInfo({ dueAt }, end - 1).shortRelative,
    "剩余不足1分钟",
  );
  assert.equal(
    deadlines.deadlineInfo({ dueAt }, end - 360_000).shortRelative,
    "剩余 6分钟",
  );
});

test("未完成待办按本地日历简写日期，同一天的区间仅显示一次日期", () => {
  const now = new Date(2026, 11, 7, 18, 46).getTime();
  const at = (day, hour, minute) =>
    new Date(2026, 11, day, hour, minute).toISOString();
  assert.equal(formatTaskDate(at(7, 9, 5), now), "12/07 09:05");
  assert.equal(formatTaskSchedule(at(7, 20, 0), null, now), "今天 20:00 截止");
  assert.equal(formatTaskSchedule(at(11, 23, 59), null, now), "12/11 23:59 截止");
  assert.equal(
    formatTaskSchedule(at(8, 11, 30), at(8, 10, 0), now),
    "明天 10:00–11:30",
  );
  assert.equal(
    formatTaskSchedule(at(8, 0, 15), at(7, 23, 45), now),
    "今天 23:45 – 明天 00:15",
  );
  assert.equal(
    formatTaskSchedule(at(32, 9, 0), at(31, 17, 0), now),
    "12/31 17:00 – 2027/01/01 09:00",
  );
});

test("日期输入按本机时区转换，重开时还原且拒绝不存在的日期", () => {
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    assert.equal(deadlines.parseDeadlineInput("2026-10-22T10:00"), dueAt);
    assert.equal(deadlines.deadlineInputValue(dueAt), "2026-10-22T10:00");
    assert.equal(deadlines.deadlineInputValue(null), "");
    for (const invalid of [
      "",
      "2026-02-30T10:00",
      "2026-10-22T25:00",
      "invalid",
    ])
      assert.throws(() => deadlines.parseDeadlineInput(invalid));
    process.env.TZ = "America/New_York";
    assert.throws(() => deadlines.parseDeadlineInput("2026-03-08T02:30"));
    assert.equal(
      deadlines.deadlineInputValue(
        deadlines.parseDeadlineInput("2026-10-22T10:00"),
      ),
      "2026-10-22T10:00",
    );
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("提醒时钟会在跨入24小时和刚超时的边界刷新", () => {
  const end = Date.parse(dueAt);
  assert.equal(deadlines.nextDeadlineTick([end], end - 86400100), 100);
  assert.equal(deadlines.nextDeadlineTick([end], end - 500), 500);
  assert.equal(deadlines.nextDeadlineTick([end], end), 30000);
});

test("切换截止月份和年份会限制日期，处理大小月与闰年并保留时间", () => {
  const january = { year: 2028, month: 1, day: 31, hour: 22, minute: 5 };
  const preserved = selection.updateDeadlineSelection(
    { ...january, day: 15 },
    "month",
    2,
  );
  assert.equal(preserved.day, 15);
  const february = selection.updateDeadlineSelection(january, "month", 2);
  assert.deepEqual(february, { ...january, month: 2, day: 29 });
  assert.equal(selection.deadlineMonthDays(february), 29);
  assert.equal(
    selection.updateDeadlineSelection(february, "year", 2027).day,
    28,
  );
  assert.equal(selection.updateDeadlineSelection(january, "month", 4).day, 30);
  assert.equal(selection.deadlineMonthDays({ year: 2100, month: 2 }), 28);
  assert.equal(selection.deadlineMonthDays({ year: 2000, month: 2 }), 29);
  assert.equal(january.day, 31);
});

test("截止选择器按本地时间回显，支持零点和逐分钟选择，新设置默认当天23:59", () => {
  const previous = process.env.TZ;
  process.env.TZ = "Asia/Shanghai";
  try {
    const parts = selection.deadlineSelection("2026-10-21T16:05:00.000Z");
    assert.deepEqual(parts, {
      year: 2026,
      month: 10,
      day: 22,
      hour: 0,
      minute: 5,
    });
    assert.equal(
      deadlines.parseDeadlineInput(selection.deadlineSelectionValue(parts)),
      "2026-10-21T16:05:00.000Z",
    );
    const midnight = selection.updateDeadlineSelection(parts, "minute", 0);
    assert.equal(
      selection.deadlineSelectionValue(midnight),
      "2026-10-22T00:00",
    );
    const fresh = selection.deadlineSelection(
      null,
      Date.parse("2026-12-31T16:01:00.000Z"),
    );
    assert.equal(selection.deadlineSelectionValue(fresh), "2027-01-01T23:59");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("截止时间滚轮只生成小时和分钟两列", () => {
  const fields = selection.deadlineWheelFields();
  assert.deepEqual(
    fields.map(({ key, label }) => ({ key, label })),
    [
      { key: "hour", label: "时" },
      { key: "minute", label: "分" },
    ],
  );
  assert.deepEqual(
    fields[0].options,
    Array.from({ length: 24 }, (_, i) => i),
  );
  assert.deepEqual(
    fields[1].options,
    Array.from({ length: 60 }, (_, i) => i),
  );
  assert.equal(fields[0].format(0), "00");
  assert.equal(fields[1].format(59), "59");
});

test("日历日期与时分独立，选新日期保留时分且早期年份不偏移到1900年", () => {
  const parts = { year: 2028, month: 2, day: 29, hour: 0, minute: 59 };
  const date = selection.deadlineCalendarDate(parts);
  assert.equal(date.getFullYear(), 2028);
  assert.equal(date.getMonth(), 1);
  assert.equal(date.getDate(), 29);
  const selected = new Date(2028, 2, 1);
  assert.deepEqual(selection.selectDeadlineDate(parts, selected), {
    ...parts,
    month: 3,
    day: 1,
  });
  assert.equal(
    selection.deadlineCalendarDate({ ...parts, year: 4 }).getFullYear(),
    4,
  );
});

test("截止日期按单日、向后区间、向前重置和区间后重选处理", () => {
  const first = new Date(2028, 1, 10, 12),
    later = new Date(2028, 1, 14, 12),
    earlier = new Date(2028, 1, 6, 12),
    last = new Date(2028, 1, 20, 12);
  assert.deepEqual(
    selection.selectDeadlineRange(
      { from: first, to: undefined, interacted: false },
      later,
    ),
    { from: later, to: undefined, interacted: true },
    "第一次点击从已有日期开始新的单日选择",
  );
  assert.deepEqual(
    selection.selectDeadlineRange(
      { from: first, to: undefined, interacted: true },
      later,
    ),
    { from: first, to: later, interacted: true },
  );
  assert.deepEqual(
    selection.selectDeadlineRange(
      { from: first, to: undefined, interacted: true },
      earlier,
    ),
    { from: earlier, to: undefined, interacted: true },
  );
  assert.deepEqual(
    selection.selectDeadlineRange(
      { from: first, to: later, interacted: true },
      last,
    ),
    { from: last, to: undefined, interacted: true },
  );
});

test("上下放不下的弹层改从侧面展开，窄屏沿用可滚动的上下布局", () => {
  const panel = { width: 340, height: 650 };
  assert.equal(
    selection.deadlinePopoverSide(
      { left: 490, right: 530, top: 280, bottom: 320 },
      panel,
      { width: 1160, height: 884 },
    ),
    "right",
  );
  assert.equal(
    selection.deadlinePopoverSide(
      { left: 960, right: 1000, top: 280, bottom: 320 },
      panel,
      { width: 1160, height: 884 },
    ),
    "left",
  );
  assert.equal(
    selection.deadlinePopoverSide(
      { left: 300, right: 340, top: 280, bottom: 320 },
      panel,
      { width: 375, height: 667 },
    ),
    "bottom",
  );
  assert.equal(
    selection.deadlinePopoverSide(
      { left: 490, right: 530, top: 100, bottom: 140 },
      panel,
      { width: 1160, height: 884 },
    ),
    "bottom",
  );
});

test("设置和移除截止时间保留其他行、正文、备注和完成状态", () => {
  const { state, note } = fixture();
  const pageId = todoPages(state, state.boards[0].id)[0].id;
  note.blocks[0].remark = { text: "协作者的备注", updatedAt: dueAt };
  const next = arranged.setPageDeadline(
    state,
    state.boards[0].id,
    pageId,
    note.id,
    note.blocks[0].id,
    dueAt,
    null,
  );
  assert.equal(next.objects[0].blocks[0].dueAt, dueAt);
  assert.equal(next.objects[0].blocks[0].remark.text, "协作者的备注");
  assert.strictEqual(next.objects[0].blocks[1], note.blocks[1]);
  const cleared = arranged.setPageDeadline(
    next,
    state.boards[0].id,
    pageId,
    note.id,
    note.blocks[0].id,
    null,
    dueAt,
  );
  assert.equal(cleared.objects[0].blocks[0].dueAt, null);
  assert.equal(cleared.objects[0].blocks[0].done, false);
});

test("截止弹窗打开后协作者修改了时间，旧弹窗不能覆盖它；锁定或移走的事项也不接收修改", () => {
  const { state, note } = fixture();
  const board = state.boards[0].id,
    pageId = todoPages(state, board)[0].id,
    key = note.blocks[0].id;
  note.blocks[0].dueAt = dueAt;
  assert.strictEqual(
    arranged.setPageDeadline(state, board, pageId, note.id, key, null, null),
    state,
  );
  note.locked = true;
  assert.strictEqual(
    arranged.setPageDeadline(state, board, pageId, note.id, key, null, dueAt),
    state,
  );
  note.locked = false;
  assert.strictEqual(
    arranged.setPageDeadline(
      state,
      board,
      "missing",
      note.id,
      key,
      null,
      dueAt,
    ),
    state,
  );
  assert.strictEqual(
    arranged.setPageDeadline(
      state,
      board,
      pageId,
      note.id,
      key,
      "invalid",
      dueAt,
    ),
    state,
  );
});
