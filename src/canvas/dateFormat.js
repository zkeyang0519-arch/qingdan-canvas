const creationFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function validCreatedAt(value) {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value))
  );
}

export function formatCreatedAt(value) {
  return validCreatedAt(value) ? creationFormat.format(new Date(value)) : "";
}

const twoDigits = (n) => String(n).padStart(2, "0");
const localTime = (date) =>
  `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;

// Keep the year on older and future tasks, using the same local clock as the picker.
export function formatTaskDate(value, now) {
  const date = new Date(value);
  const year = date.getFullYear();
  const prefix = year === new Date(now).getFullYear() ? "" : `${year}/`;
  return `${prefix}${twoDigits(date.getMonth() + 1)}/${twoDigits(date.getDate())} ${localTime(date)}`;
}

export function formatTaskSchedule(dueAt, dueStartAt, now) {
  const end = new Date(dueAt);
  const start = dueStartAt ? new Date(dueStartAt) : end;
  const today = new Date(now);
  const tomorrow = new Date(now);
  tomorrow.setDate(today.getDate() + 1);
  const sameDay = (a, b) => a.toDateString() === b.toDateString();
  const label = (date) => {
    if (sameDay(date, today)) return `今天 ${localTime(date)}`;
    if (sameDay(date, tomorrow)) return `明天 ${localTime(date)}`;
    return formatTaskDate(date, now);
  };
  if (!dueStartAt) return `${label(end)} 截止`;
  if (sameDay(start, end)) return `${label(start)}–${localTime(end)}`;
  return `${label(start)} – ${label(end)}`;
}
