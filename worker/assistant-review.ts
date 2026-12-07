import type { CanvasData, Row } from "./types";
import { check } from "./http";
import {
  minute,
  newReview,
  reminder,
  reviewTasks,
  taskKey,
  validSettings,
  validZone,
  type ReviewState,
  type ReviewTask,
} from "../shared/agent/review";

type Block = {
  id: string;
  createdByUserId?: string;
  createdAt: string;
  done: boolean;
  completedAt: string | null;
  parentTaskId?: string;
  dueAt?: string;
  remark?: { updatedAt: string };
  runs: { text?: string; label?: string }[];
};
const blocks = (note: CanvasData | null): Block[] =>
  note?.type === "note" ? (note.blocks as Block[]) : [];
export function initReviews(sql: SqlStorage) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS assistant_reviews(user_id TEXT PRIMARY KEY,room_id TEXT NOT NULL, wake INTEGER, value TEXT NOT NULL);CREATE INDEX IF NOT EXISTS assistant_wake ON assistant_reviews(wake);CREATE TABLE IF NOT EXISTS assistant_activity(note_id TEXT, task_id TEXT, changed INTEGER NOT NULL, PRIMARY KEY(note_id,task_id));",
  );
}
const stamp = (b: Block) =>
  JSON.stringify([b.runs, b.done, b.dueAt, b.remark, b.parentTaskId]);
// Moving a note on the canvas or sorting a list isn't progress on the work.
export function trackReviewEdits(
  sql: SqlStorage,
  before: CanvasData | null,
  after: CanvasData | null,
  now: number,
) {
  const old = new Map(blocks(before).map((b) => [b.id, b]));
  let changed =
    (before?.type === "note" ||
      after?.type === "note" ||
      before?.type === "frame" ||
      after?.type === "frame") &&
    before?.parentId !== after?.parentId;
  for (const b of blocks(after)) {
    const prev = old.get(b.id);
    old.delete(b.id);
    if (prev && stamp(prev) === stamp(b)) continue;
    changed = true;
    sql.exec(
      "INSERT OR REPLACE INTO assistant_activity VALUES(?,?,?)",
      after!.id,
      b.id,
      prev ? now : Math.min(now, Date.parse(b.createdAt)),
    );
  }
  for (const b of old.values()) {
    changed = true;
    sql.exec(
      "DELETE FROM assistant_activity WHERE note_id=? AND task_id=?",
      before!.id,
      b.id,
    );
  }
  if (changed)
    sql.exec(
      "UPDATE assistant_reviews SET wake=? WHERE wake IS NULL OR wake>?",
      now + 1000,
      now + 1000,
    );
}
export function reviewSource(sql: SqlStorage, rows: Row[]) {
  const changed = new Map(
    sql
      .exec<{ note_id: string; task_id: string; changed: number }>(
        "SELECT * FROM assistant_activity",
      )
      .toArray()
      .map((r) => [JSON.stringify([r.note_id, r.task_id]), r.changed]),
  );
  const objects = new Map(
    rows.flatMap((r) =>
      r.data && !r.deleted ? [[r.id, r.data] as const] : [],
    ),
  );
  const tasks: ReviewTask[] = [];
  const parents = new Map<string, number>();
  for (const note of objects.values()) {
    if (note.type !== "note") continue;
    let parent = note.parentId;
    const visited = new Set<string>();
    while (
      parent &&
      !visited.has(parent) &&
      objects.get(parent)?.type === "frame"
    ) {
      visited.add(parent);
      parent = objects.get(parent)?.parentId ?? null;
    }
    if (parent) continue;
    const all = blocks(note);
    for (const b of note.noteKind === "text" ? all.slice(0, 1) : all) {
      const relevant = note.noteKind === "text" ? all : [b];
      if (
        !relevant.some((item) =>
          item.runs.some((r) => (r.text || r.label || "").trim()),
        )
      )
        continue;
      let activity = Date.parse(b.createdAt);
      for (const item of relevant)
        activity = Math.max(
          activity,
          changed.get(JSON.stringify([note.id, item.id])) ??
            Date.parse(String(note.updatedAt)),
          item.remark ? Date.parse(item.remark.updatedAt) : 0,
        );
      tasks.push({
        noteId: note.id,
        taskId: b.id,
        author: b.createdByUserId || "",
        activity,
        due: b.dueAt ? Date.parse(b.dueAt) : null,
        completed: b.done ? Date.parse(b.completedAt!) : null,
      });
      if (b.parentTaskId)
        parents.set(
          b.parentTaskId,
          Math.max(activity, parents.get(b.parentTaskId) ?? 0),
        );
    }
  }
  for (const t of tasks)
    t.activity = Math.max(t.activity, parents.get(t.taskId) ?? 0);
  return tasks;
}
export function userReview(
  sql: SqlStorage,
  room: string,
  user: string,
  tasks: ReviewTask[],
  input: Record<string, unknown>,
  now: number,
) {
  const row = sql
    .exec<{ value: string; wake: number | null }>(
      "SELECT value,wake FROM assistant_reviews WHERE user_id=?",
      user,
    )
    .toArray()[0];
  const zone = input.zone ?? "Asia/Shanghai";
  check(validZone(zone), "检查时区无效。");
  const state: ReviewState = row ? JSON.parse(row.value) : newReview(zone);
  const action = input.action;
  if (action === "settings") {
    check(validSettings(input.settings), "检查时段或频率无效。");
    state.settings = input.settings;
    state.zone = zone;
  } else if (action === "follow") {
    const t = tasks.find(
      (t) =>
        t.noteId === input.noteId &&
        t.taskId === input.taskId &&
        t.completed === null,
    );
    check(
      t && (state.settings.team || !t.author || t.author === user),
      "待办已完成、已移出或不在检查范围。",
      409,
    );
    const minutes = Number(input.minutes);
    check(
      Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440,
      "跟进时间应为 1 到 1440 分钟。",
    );
    const next = reminder(t, "follow", now, "");
    next.until = now + minutes * minute;
    next.read = true;
    next.minutes = minutes;
    state.items = [
      next,
      ...state.items.filter((i) => taskKey(i) !== taskKey(t)),
    ];
  } else if (action === "readAll") {
    for (const item of state.items) if (item.until === null) item.read = true;
  } else if (action === "read" || action === "wake" || action === "cancel") {
    const item = state.items.find((i) => i.id === input.id);
    check(item, "提醒已更新，请刷新后重试。", 409);
    if (action === "read") {
      check(
        typeof input.read === "boolean" && item.until === null,
        "请选择一条当前提醒。",
      );
      item.read = input.read;
    } else if (action === "wake") {
      item.until = now;
      item.read = false;
    } else state.items = state.items.filter((i) => i !== item);
  } else
    check(
      action === "sync" || action === "check" || action === "alarm",
      "未知提醒操作。",
    );
  const due = row?.wake != null && row.wake <= now;
  reviewTasks(
    state,
    tasks,
    user,
    now,
    action === "settings"
      ? "settings"
      : action === "check"
        ? "check"
        : due || action === "alarm"
          ? "alarm"
          : "sync",
  );
  const changed = !row || JSON.stringify(state) !== row.value;
  if (changed) state.revision++;
  if (changed || due) {
    // Preserve a pending post-edit scan if the user syncs during its debounce.
    const wake =
      !due && row?.wake != null && row.wake <= now + 1000
        ? Math.min(row.wake, state.next ?? Infinity)
        : state.next;
    sql.exec(
      "INSERT OR REPLACE INTO assistant_reviews VALUES(?,?,?,?)",
      user,
      room,
      wake,
      JSON.stringify(state),
    );
  }
  return { state, changed };
}
