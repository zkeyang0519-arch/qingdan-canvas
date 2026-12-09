import type { CanvasData, Change, Row } from "./types";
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
  dueStartAt?: string;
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

// Only the server's pre-edit row can supply the author and scheduled follow-up.
// Require one unchanged task leaving and entering notes in the same transaction.
export function trackChecklistTransfers(
  sql: SqlStorage,
  current: Map<string, Row>,
  changes: Change[],
) {
  if (changes.length < 2) return;
  type Entry = { noteId: string; block: Block; count: number };
  const before = new Map<string, Entry>(),
    after = new Map<string, Entry>();
  function index(map: Map<string, Entry>, note: CanvasData | null | undefined) {
    if (note?.noteKind !== "checklist") return;
    for (const block of blocks(note))
      map.set(block.id, {
        noteId: note.id,
        block,
        count: (map.get(block.id)?.count ?? 0) + 1,
      });
  }
  for (const change of changes) {
    index(before, current.get(change.id)?.data);
    index(after, change.data);
  }
  const identity = (b: Block) =>
    JSON.stringify([
      b.createdAt,
      b.completedAt,
      b.done,
      b.runs,
      b.dueAt,
      b.dueStartAt,
      b.remark,
    ]);
  const moved = new Map<string, string>();
  for (const [id, source] of before) {
    const dest = after.get(id);
    if (
      !dest ||
      source.count !== 1 ||
      dest.count !== 1 ||
      source.noteId === dest.noteId ||
      identity(source.block) !== identity(dest.block)
    )
      continue;
    // Existing destination history (including undo) remains authoritative.
    sql.exec(
      "INSERT OR IGNORE INTO task_authors(note_id,block_id,value) SELECT ?,block_id,value FROM task_authors WHERE note_id=? AND block_id=?",
      dest.noteId,
      source.noteId,
      id,
    );
    moved.set(taskKey({ noteId: source.noteId, taskId: id }), dest.noteId);
  }
  if (!moved.size) return;
  for (const row of sql
    .exec<{ user_id: string; value: string }>(
      "SELECT user_id,value FROM assistant_reviews",
    )
    .toArray()) {
    const state: ReviewState = JSON.parse(row.value);
    let changed = false;
    for (const item of state.items) {
      const dest = moved.get(taskKey(item));
      if (!dest) continue;
      item.noteId = dest;
      changed = true;
    }
    if (changed) {
      // The regular post-edit alarm will publish the new revision after commit.
      sql.exec(
        "UPDATE assistant_reviews SET value=? WHERE user_id=?",
        JSON.stringify({ ...state, transferred: true }),
        row.user_id,
      );
    }
  }
}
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
  const state: ReviewState & { transferred?: boolean } = row
    ? JSON.parse(row.value)
    : newReview(zone);
  delete state.transferred;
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
    const absolute = input.at !== undefined;
    const until = absolute ? input.at : now + Number(input.minutes) * minute;
    check(
      typeof until === "number" &&
        Number.isSafeInteger(until) &&
        until > now &&
        Number.isFinite(new Date(until).getTime()),
      "请指定有效的未来跟进时间。",
    );
    const minutes = absolute
      ? Math.ceil((until - now) / minute)
      : Number(input.minutes);
    check(
      absolute
        ? input.minutes === undefined
        : Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440,
      "跟进时间应为 1 到 1440 分钟，或指定一个未来时刻。",
    );
    const next = reminder(t, "follow", now, "");
    next.until = until;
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
