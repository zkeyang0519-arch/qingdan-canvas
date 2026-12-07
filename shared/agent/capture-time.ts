import { Temporal } from "temporal-polyfill";

type Entry = { text: string; at: string };
type Task = {
  title: string;
  dueSource?: string | null;
  dueLocal?: string | null;
};

// Normalize the user's wording and the model's quotation in the same way.
const compact = (value: string) =>
  value
    .normalize("NFKC")
    .replace(/\s+/gu, "")
    .replace(/(?:这|本)个?(?:星期|礼拜|周)/gu, "本周")
    .replace(/下个?(?:星期|礼拜|周)/gu, "下周")
    .replace(/([本下]周)的?(?:最后一个)?工作日/gu, "$1工作日")
    .replace(/([本下]周)的周末/gu, "$1末");

const datePattern =
  /(?:本周|下周)(?:工作日|[一二三四五六](?![共起定直并个条件份版次套张])|[日天末]|[1-7](?![0-9:点时个条件份版次套张]))?|(?<!上|上个|每|每个)(?:周|星期|礼拜)[一二三四五六日天末]|今天|明天|后天|今晚|明早|明晚/gu;
const timePattern =
  /^(上午|早上|下午|晚上|傍晚|中午|凌晨)?([0-9]{1,2}|[零一二两三四五六七八九十]{1,3})(?:[:点时](半|一刻|三刻|[0-9]{1,2}|[零一二三四五六七八九十]{1,3})?分?)/u;
const cancel =
  /(?:不设|不用|无需|不要|取消|清除|去掉|移除|不加|没有)(?:再)?(?:设置|加|设)?(?:截止|时间|日期|ddl)|(?:截止时间|日期|ddl)(?:取消|去掉|清空|不限)/iu;
const otherDate =
  /(?:\d{4}[-/.年])?\d{1,2}[-/月]\d{1,2}|[0-9]+[号日]|(?:本|下)月|大后天|下下周/u;
const background =
  /(?:已经|已完成|做完了|结束了|刚刚|拍的|收到的|发来的|开过的|回顾|总结上周)/u;

function numberOf(value: string): number {
  if (/^\d+$/u.test(value)) return Number(value);
  const digit = (v: string) =>
    "零一二三四五六七八九".indexOf(v.replace("两", "二"));
  if (!value.includes("十")) return digit(value);
  const [tens, ones] = value.split("十");
  return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
}

function clockOf(fragment: string) {
  const match = timePattern.exec(fragment);
  if (!match) return null;
  const [, period, hourPart, minutePart] = match;
  let hour = numberOf(hourPart);
  const fractions: Record<string, number> = { 半: 30, 一刻: 15, 三刻: 45 };
  const minute = minutePart
    ? (fractions[minutePart] ?? numberOf(minutePart))
    : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  if (["下午", "傍晚", "晚上"].includes(period) && hour < 12) hour += 12;
  if (period === "中午" && hour > 0 && hour < 6) hour += 12;
  if (period === "凌晨" && hour === 12) hour = 0;
  return {
    raw: match[0],
    time: String(hour).padStart(2, "0") + ":" + String(minute).padStart(2, "0"),
  };
}

function dateOf(word: string, today: Temporal.PlainDate) {
  if (word === "今天" || word === "今晚") return today;
  if (word.startsWith("明")) return today.add({ days: 1 });
  if (word === "后天") return today.add({ days: 2 });
  const last = word.slice(-1);
  // ISO weekdays run from Monday (1) to Sunday (7). A week mentioned on
  // Saturday or Sunday should not inherit an already-past Friday.
  let weekday = Number(last) || "一二三四五六".indexOf(last) + 1 || 7;
  if (word.endsWith("工作日")) weekday = 5;
  if (word === "本周" || word === "下周")
    weekday = today.dayOfWeek <= 5 ? 5 : 7;
  const delta = weekday - today.dayOfWeek;
  if (word.startsWith("本周")) return today.add({ days: delta });
  if (word.startsWith("下周")) return today.add({ days: delta + 7 });
  return today.add({ days: (delta + 7) % 7 });
}

function captureDay(at: string, timeZone: string) {
  return Temporal.Instant.from(at).toZonedDateTimeISO(timeZone).toPlainDate();
}

export function captureWeekDates(at: string, timeZone: string) {
  const day = captureDay(at, timeZone);
  return {
    weekDeadline: dateOf("本周", day).toString(),
    nextWeekDeadline: dateOf("下周", day).toString(),
    weekendDeadline: dateOf("本周末", day).toString(),
  };
}

function readEntry(entry: Entry, timeZone: string) {
  const today = captureDay(entry.at, timeZone);
  const text = compact(entry.text);
  const clauses = text.split(/[,。;！!]/u);
  const dates = [...text.matchAll(datePattern)].map((match) => {
    const word = match[0];
    const start = match.index;
    const tail = text.slice(start + word.length);
    const period = word.endsWith("晚") ? "晚上" : word === "明早" ? "早上" : "";
    const clock = clockOf(period + tail);
    const source = word + (clock ? clock.raw.slice(period.length) : "");
    const date = dateOf(word, today).toString();
    return { word, source, date, clock: clock?.time, start };
  });
  return { text, clauses, dates };
}

function dateForTask(
  note: ReturnType<typeof readEntry>,
  own: string | undefined,
  quote: string,
  single: boolean,
) {
  const { dates, text, clauses } = note;
  if (!dates.length || otherDate.test(text)) return;
  if (own && !background.test(own)) {
    const linked = dates.filter((d) => own.includes(d.source));
    if (linked.length === 1) return linked[0];
  }
  if (quote) {
    const quoted = dates.filter(
      (d) => quote.includes(d.source) || d.source.includes(quote),
    );
    if (quoted.length === 1) return quoted[0];
  }
  const date = dates[0];
  const clause = clauses.find((c) => c.includes(date.source)) || text;
  if (background.test(clause) || cancel.test(text)) return;
  if (single) return dates.length === 1 ? date : undefined;
  // A week heading can cover a whole list. Don't copy one row's date to others.
  const lead = text.slice(0, date.start);
  if (!/^(?:本周|下周)(?:末|工作日)?$/u.test(date.word)) return;
  const heading =
    /^(?:我(?:们|想)?)?(?:请)?(?:帮我)?(?:安排|记下|提醒我|计划|我说的)?在?$/u;
  const shared =
    /(?:这些|全部|都|统一)(?:的)?(?:截止时间|时间|截止)?(?:定在|改到|改成|在|是)?$/u;
  if (heading.test(lead) || shared.test(lead)) return date;
}

export function resolveCaptureTimes(
  entries: Entry[],
  timeZone: string,
  tasks: Task[],
) {
  const notes = entries.map((entry) => readEntry(entry, timeZone));
  const single = tasks.length === 1;
  return tasks.map((task) => {
    const quote = compact(task.dueSource || "");
    const title = compact(task.title);
    let deadline: string | null = null;
    for (const note of notes) {
      const own = note.clauses.find((c) => title && c.includes(title));
      if (
        cancel.test(own || "") ||
        (cancel.test(note.text) && (single || /全部|都|所有/u.test(note.text)))
      ) {
        deadline = null;
        continue;
      }
      const evidence = quote && note.text.includes(quote) ? quote : "";
      const proposed = evidence ? task.dueLocal : null;
      const selected = dateForTask(note, own, evidence, single);
      if (
        !selected ||
        (proposed &&
          !evidence.includes(selected.word) &&
          !selected.source.includes(evidence))
      ) {
        if (proposed) deadline = proposed;
        continue;
      }
      // A date-only correction keeps an earlier explicit time, including on a retry.
      const explicitTime =
        proposed &&
        /[零一二三四五六七八九十两\d][点时:]|上午|下午|中午|早上|晚上|明早|明晚|今晚/u.test(
          evidence,
        )
          ? proposed.slice(11)
          : "";
      const clock: string | undefined =
        selected.clock || explicitTime || deadline?.slice(11);
      deadline = selected.date + (clock ? "T" + clock : "");
    }
    return deadline;
  });
}
