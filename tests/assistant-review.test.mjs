import test from "node:test";
import assert from "node:assert/strict";
import {
  newReview,
  minute,
  reviewTasks,
  reviewWindow,
  reminder,
  validSettings,
} from "../shared/agent/review.ts";

const zone = "Asia/Shanghai";
const at = Date.parse("2026-12-07T10:00:00+08:00");
const task = (id, patch = {}) => ({
  noteId: "note" + id,
  taskId: id,
  activity: at,
  author: "me",
  due: null,
  completed: null,
  ...patch,
});
const run = (state, tasks, now = at, mode = "sync") =>
  reviewTasks(state, tasks, "me", now, mode);
test("工作时段跳过周末，按当地时钟计算夏令时后的下一个工作日", () => {
  const { settings } = newReview(zone);
  assert.equal(
    reviewWindow(Date.parse("2026-12-11T18:00:00+08:00"), zone, settings).start,
    Date.parse("2026-12-14T09:00:00+08:00"),
  );
  assert.equal(
    reviewWindow(
      Date.parse("2026-03-06T19:00:00-05:00"),
      "America/New_York",
      settings,
    ).start,
    Date.parse("2026-03-09T09:00:00-04:00"),
  );
  assert.equal(reviewWindow(at, zone, settings).active, true);
});
test("跨过常规检查前单独触发临期、超时，已读不重复，完成和移出立即取消", () => {
  const s = newReview(zone),
    t = task("a", { due: at + 90 * minute });
  run(s, [t]);
  assert.equal(s.next, at + 30 * minute);
  assert.equal(s.items.length, 0);
  run(s, [t], s.next, "alarm");
  const id = s.items[0].id;
  assert.equal(s.items[0].reason, "soon");
  s.items[0].read = true;
  run(s, [t], at + 45 * minute, "check");
  assert.equal(s.items[0].id, id);
  assert(s.items[0].read);
  run(s, [t], at + 90 * minute, "alarm");
  assert.equal(s.items[0].reason, "late");
  assert.notEqual(s.items[0].id, id);
  assert(!s.items[0].read);
  run(s, [{ ...t, completed: at + 91 * minute }], at + 92 * minute);
  assert.deepEqual(s.items, []);
  assert.equal(s.next, null);
  run(s, [t], at + 94 * minute, "check");
  run(s, [], at + 95 * minute);
  assert.deepEqual(s.items, []);
});
test("多次打开空画布不制造同步事件，编辑时间不改变设定的周期", () => {
  const s = newReview(zone);
  run(s, []);
  const initial = JSON.stringify(s);
  run(s, [], at + 7000);
  assert.equal(JSON.stringify(s), initial);
  const t = task("a");
  run(s, [t]);
  const atFirst = s.checked;
  run(s, [t], at + minute, "alarm");
  assert.equal(s.checked, atFirst);
  assert.equal(s.next, at + 120 * minute);
  s.settings.interval = 7;
  run(s, [t], at + minute, "settings");
  assert.equal(s.next, at + 8 * minute);
  assert(!validSettings({ ...s.settings, interval: 0 }));
  assert(!validSettings({ ...s.settings, start: 17, end: 12 }));
});
test("三天无进度只生成一条提醒，实质性进展解除，协作者默认排除", () => {
  const s = newReview(zone);
  const idle = task("a", { activity: at - 4320 * minute });
  const team = task("b", { author: "someone", due: at });
  run(s, [idle, team]);
  assert.deepEqual(
    s.items.map((i) => i.reason),
    ["idle"],
  );
  s.items[0].read = true;
  run(s, [idle, team], at + 120 * minute, "alarm");
  assert(s.items[0].read);
  s.settings.team = true;
  run(s, [{ ...idle, activity: at }, team], at + 121 * minute, "settings");
  assert.deepEqual(
    s.items.map((i) => i.taskId),
    ["b"],
  );
});
test("用户约好的跟进独立于工作时段，关闭定时检查后依旧触发且可提前完成", () => {
  const s = newReview(zone),
    t = task("a");
  s.settings.enabled = false;
  const due = Date.parse("2026-12-12T19:00:00+08:00");
  s.items = [
    {
      ...reminder(t, "follow", due - 15 * minute, ""),
      read: true,
      until: due,
      minutes: 15,
    },
  ];
  run(s, [t], due - 100);
  assert.equal(s.next, due);
  assert(s.items[0].read);
  const other = structuredClone(s);
  run(other, [], due - 10);
  assert.equal(other.next, null);
  run(s, [t], due, "alarm");
  assert.equal(s.items[0].until, null);
  assert(!s.items[0].read);
  assert.equal(s.next, null);
  s.items[0].read = true;
  run(s, [t], due + minute, "alarm");
  assert(s.items[0].read);
});
test("开工与收工窗口分别提示，重复检查不会重复发送", () => {
  const s = newReview(zone),
    t = task("a", { activity: at - 180 * minute });
  const morning = at - 60 * minute,
    evening = at + 450 * minute;
  run(s, [t], morning);
  assert.equal(s.items[0].reason, "morning");
  s.items[0].read = true;
  run(s, [t], morning + minute, "check");
  assert(s.items[0].read);
  run(s, [t], evening, "alarm");
  assert.equal(s.items[0].reason, "evening");
  assert.equal(s.items.length, 1);
  assert.equal(s.next, Date.parse("2026-12-08T09:00:00+08:00"));
});
