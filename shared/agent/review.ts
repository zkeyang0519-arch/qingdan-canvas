import { Temporal } from "temporal-polyfill";

export const minute = 60000;
const day = 1440 * minute;
export const reviewDefaults = {
  enabled: true,
  interval: 120,
  weekdays: true,
  start: 9,
  end: 18,
  deadlines: true,
  stalled: true,
  daily: true,
  team: false,
};
export type ReviewSettings = typeof reviewDefaults;
export type ReviewTask = {
  noteId: string;
  taskId: string;
  author: string;
  due: number | null;
  activity: number;
  completed: number | null;
};
type Reason = "soon" | "late" | "idle" | "morning" | "evening" | "follow";
export type Reminder = {
  id: string;
  noteId: string;
  taskId: string;
  reason: Reason;
  at: number;
  read: boolean;
  until: number | null;
  due: number | null;
  activity: number;
  day: string;
  minutes?: number;
};
export type ReviewState = {
  settings: ReviewSettings;
  zone: string;
  items: Reminder[];
  checked: number;
  count: number;
  completed: number;
  next: number | null;
  regular: number | null;
  revision: number;
  lastDigest: string;
};
export function newReview(zone: string): ReviewState {
  return {
    settings: { ...reviewDefaults },
    zone,
    items: [],
    checked: 0,
    count: 0,
    completed: 0,
    next: null,
    regular: null,
    revision: 0,
    lastDigest: "",
  };
}
export function validSettings(value: unknown): value is ReviewSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const o = value as ReviewSettings;
  return (
    Object.keys(o).length === Object.keys(reviewDefaults).length &&
    Object.entries(reviewDefaults).every(
      ([key, d]) => typeof o[key as keyof ReviewSettings] === typeof d,
    ) &&
    Number.isInteger(o.interval) &&
    o.interval >= 1 &&
    o.interval <= 720 &&
    Number.isInteger(o.start) &&
    Number.isInteger(o.end) &&
    o.start >= 0 &&
    o.start < o.end &&
    o.end <= 24
  );
}
const zoned = (ms: number, zone: string) =>
  Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone);
export function validZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 90) return false;
  try {
    zoned(0, zone);
    return true;
  } catch {
    return false;
  }
}

// Use local wall time for working hours, including days with a DST change.
export function reviewWindow(ms: number, zone: string, prefs: ReviewSettings) {
  const d = zoned(ms, zone);
  let date = d.toPlainDate();
  const boundary = (hour: number) =>
    date
      .toZonedDateTime({ timeZone: zone, plainTime: { hour: hour % 24 } })
      .add({ days: hour === 24 ? 1 : 0 }).epochMilliseconds;
  if (ms >= boundary(prefs.end)) date = date.add({ days: 1 });
  while (prefs.weekdays && date.dayOfWeek > 5) date = date.add({ days: 1 });
  const start = boundary(prefs.start),
    end = boundary(prefs.end);
  return {
    start,
    end,
    active: ms >= start && ms < end,
    localDay: d.toPlainDate().toString(),
  };
}
export const taskKey = (item: Pick<ReviewTask, "noteId" | "taskId">) =>
  JSON.stringify([item.noteId, item.taskId]);
export function reasonFor(
  task: ReviewTask,
  p: ReviewSettings,
  now: number,
): Reason | null {
  if (p.deadlines && task.due !== null && task.due <= now + 60 * minute)
    return task.due <= now ? "late" : "soon";
  return p.stalled && now - task.activity >= 3 * day ? "idle" : null;
}
export function reminder(
  t: ReviewTask,
  reason: Reason,
  now: number,
  date: string,
): Reminder {
  return {
    id: crypto.randomUUID(),
    noteId: t.noteId,
    taskId: t.taskId,
    reason,
    at: now,
    read: false,
    until: null,
    due: t.due,
    activity: t.activity,
    day: date,
  };
}
export function reviewTasks(
  state: ReviewState,
  all: ReviewTask[],
  user: string,
  now: number,
  mode: "sync" | "check" | "settings" | "alarm" | "action",
) {
  const p = state.settings;
  const window = reviewWindow(now, state.zone, p);
  const tasks = all.filter((t) => p.team || !t.author || t.author === user);
  const pending = tasks.filter((t) => t.completed === null);
  const byId = new Map(pending.map((t) => [taskKey(t), t]));
  const date = window.localDay;
  const regular =
    state.regular === null || state.regular <= now || mode === "settings";
  const running = p.enabled && window.active;
  const manual = mode === "check";
  const scan =
    manual ||
    (running &&
      pending.length > 0 &&
      (regular || (state.next !== null && state.next <= now)));
  const items = new Map<string, Reminder>();
  for (const old of state.items) {
    const key = taskKey(old),
      t = byId.get(key);
    if (!t) continue;
    // A follow-up explicitly requested by the user survives quiet hours.
    if (old.until !== null) {
      if (old.until <= now) {
        old.until = null;
        old.at = now;
        old.read = false;
        old.reason = "follow";
        old.day = date;
        old.activity = t.activity;
      }
    } else if (old.reason === "morning" || old.reason === "evening") {
      if (!p.daily || old.day !== date) continue;
    } else if (old.reason === "idle") {
      if (!p.stalled || t.activity !== old.activity) continue;
    } else if (old.reason !== "follow" && (!p.deadlines || t.due !== old.due))
      continue;
    items.set(key, old);
  }
  if (scan || (running && mode === "alarm" && p.deadlines)) {
    if (scan) state.checked = now;
    state.count = pending.length;
    const midnight = zoned(now, state.zone).startOfDay().epochMilliseconds;
    state.completed = tasks.filter(
      (t) => t.completed !== null && t.completed >= midnight,
    ).length;
    for (const t of pending) {
      const key = taskKey(t),
        old = items.get(key);
      if (old?.until || (old?.reason === "follow" && !old.read)) continue;
      const reason = reasonFor(t, p, now);
      if (!scan && reason === "idle") continue;
      if (!reason || old?.reason === reason) continue;
      if (
        old?.reason === "follow" &&
        old.activity === t.activity &&
        (reason === "idle" ||
          reason === "soon" ||
          (t.due !== null && old.at >= t.due))
      )
        continue;
      items.set(key, reminder(t, reason, now, date));
    }
    const digest =
      now < window.start + 30 * minute
        ? "morning"
        : now >= window.end - 30 * minute
          ? "evening"
          : null;
    if (
      scan &&
      p.daily &&
      running &&
      digest &&
      state.lastDigest !== date + digest
    ) {
      state.lastDigest = date + digest;
      const first = pending
        .filter((t) => {
          const item = items.get(taskKey(t));
          return !item || item.reason === "morning";
        })
        .sort(
          (a, b) =>
            (a.due ?? Infinity) - (b.due ?? Infinity) ||
            a.activity - b.activity,
        )[0];
      if (first) items.set(taskKey(first), reminder(first, digest, now, date));
    }
  }
  state.items = [...items.values()].sort(
    (a, b) => b.at - a.at || (a.due ?? Infinity) - (b.due ?? Infinity),
  );
  let next = Infinity;
  if (p.enabled && pending.length) {
    if (!window.active) state.regular = window.start;
    else if (regular || manual) {
      const raw = now + p.interval * minute;
      state.regular =
        raw < window.end ? raw : reviewWindow(window.end, state.zone, p).start;
    }
    next = state.regular!;
    if (window.active) {
      const evening = window.end - 30 * minute;
      if (p.daily && evening > now) next = Math.min(next, evening);
      if (p.deadlines)
        for (const t of pending) {
          if (t.due === null) continue;
          for (const when of [t.due - 60 * minute, t.due])
            if (when > now && when < window.end) next = Math.min(next, when);
        }
    }
  } else state.regular = null;
  for (const item of state.items)
    if (item.until !== null) next = Math.min(next, item.until);
  state.next = Number.isFinite(next) ? next : null;
  return state;
}
