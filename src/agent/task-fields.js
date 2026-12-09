import { Temporal } from "temporal-polyfill";
import { todoOperations } from "../../shared/agent/todo-operations.js";
import {
  parseCaptureDeadline,
  validDeadline,
  validDeadlineRange,
} from "../../shared/deadline.js";
import { blockText, now, patchObjects } from "../canvas/model.js";

const fields = new Set([
  "complete",
  "reopen",
  "shiftDays",
  "deadline",
  "clearDeadline",
  "remark",
  "appendRemark",
  "clearRemark",
]);
export const isTaskField = (op) => fields.has(op);

export function instant(value, zone) {
  if (!value) return null;
  if (!/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d)?$/.test(value))
    throw Error("时间格式不明确，请指定日期和时刻。");
  const result = parseCaptureDeadline(value, zone);
  if (!result) throw Error("日期无效，请重新指定。");
  return result;
}

function dateEditor(op, value, zone) {
  const days = op === "shiftDays" ? Number(value) : 0;
  if (op === "shiftDays" && (!/^[+-]?\d{1,4}$/.test(value) || !days))
    throw Error("请指定调整的天数。");
  const dates = value.split("~");
  if (op === "deadline" && (dates.length > 2 || !dates.every(Boolean)))
    throw Error("请给出明确的截止时间或起止时间。");
  // Cache only within this command. Local calendar days can span 23 or 25 hours.
  const memo = new Map();
  const convert = (input) => {
    if (!input) return null;
    if (!memo.has(input)) {
      const utc = days
        ? Temporal.Instant.from(input)
            .toZonedDateTimeISO(zone)
            .add({ days })
            .toInstant()
            .toString({ smallestUnit: "millisecond" })
        : instant(input, zone);
      if (!validDeadline(utc)) throw Error("日期无效，请重新指定。");
      const local = Temporal.Instant.from(utc)
        .toZonedDateTimeISO(zone)
        .toPlainDateTime()
        .toString({ smallestUnit: "minute" })
        .replace("T", " ");
      memo.set(input, { utc, local });
    }
    return memo.get(input);
  };
  return (block) => {
    if (days && !block.dueAt)
      throw Error("有待办未设置日期，请先设置截止时间。");
    const start = convert(
      days
        ? block.dueStartAt
        : op === "deadline" && dates.length === 2
          ? dates[0]
          : null,
    );
    const end = convert(
      days ? block.dueAt : op === "deadline" ? dates.at(-1) : null,
    );
    const dueStartAt = start?.utc ?? null,
      dueAt = end?.utc ?? null;
    if (!validDeadlineRange(dueStartAt, dueAt))
      throw Error("开始时间必须早于截止时间。");
    const display = !end
      ? ""
      : !start
        ? end.local
        : start.local +
          " 至 " +
          (start.local.slice(0, 10) === end.local.slice(0, 10)
            ? end.local.slice(11)
            : end.local);
    return {
      block:
        (block.dueAt ?? null) === dueAt &&
        (block.dueStartAt ?? null) === dueStartAt
          ? block
          : { ...block, dueAt, dueStartAt },
      display,
    };
  };
}

// A command can affect several projects and several rows in the same note.
// Stage against immutable, live pane tasks and normalize the canvas just once.
// Confirmation builds a new batch from the latest state, never reuses this one.
export function taskFieldBatch(state, { op, value }, zone) {
  if (!isTaskField(op)) throw Error("不支持这种批量操作。");
  const patches = Object.create(null);
  const timestamp = now();
  const editDate = ["deadline", "clearDeadline", "shiftDays"].includes(op)
    ? dateEditor(op, value, zone)
    : null;
  function edit(block) {
    if (editDate) return editDate(block);
    if (op === "complete" || op === "reopen") {
      const done = op === "complete";
      return {
        block:
          block.done === done
            ? block
            : { ...block, done, completedAt: done ? timestamp : null },
      };
    }
    if (!value && op !== "clearRemark") throw Error("请给出备注内容。");
    const text =
      op === "clearRemark"
        ? ""
        : op === "appendRemark"
          ? [block.remark?.text, value].filter(Boolean).join("\n")
          : value;
    if (text.length > 4000) throw Error("备注太长，请缩短后再试。");
    const { remark, ...rest } = block;
    return {
      block:
        (remark?.text || "") === text
          ? block
          : text
            ? { ...rest, remark: { text, updatedAt: timestamp } }
            : rest,
      display: text && value,
    };
  }
  return {
    stage(task) {
      const { note, index, key } = task;
      const name = "「" + (blockText(task.block).trim() || "空白待办") + "」";
      if (task.locked) throw Error(name + "已锁定，未做修改。");
      // Article rows concatenate paragraphs for display. Edit the original first
      // block, keeping the other paragraphs, inline references and authors.
      const block = note.blocks[index];
      if (block?.id !== key) throw Error("待办位置已经变化，请重新核对。");
      const change = edit(block);
      if (change.block !== block) {
        const patch = (patches[note.id] ??= { blocks: note.blocks.slice() });
        patch.blocks[index] = change.block;
      }
      return (
        todoOperations[op] +
        " " +
        name +
        (change.display ? " → " + change.display : "")
      );
    },
    finish() {
      return Object.keys(patches).length ? patchObjects(state, patches) : state;
    },
  };
}
