import { Temporal } from "temporal-polyfill";
import { workspaceOperations } from "../../shared/agent/todo-operations.js";
import { withoutLayoutMeasurement } from "../../shared/canvas-contract.js";
import {
  appendPageObjects,
  captureNoteId,
  deleteChecklistPage,
  movePageNotes,
  renameChecklistPage,
  takeOutToPage,
  writablePage,
} from "../canvas/arranged-model.js";
import { descendantIds, effectivelyLocked } from "../canvas/layout.js";
import { primaryCollection } from "../canvas/collectionDock.js";
import { noteColors } from "../canvas/context-menu.js";
import {
  blockText,
  collectObjects,
  convertNote,
  createObject,
  deleteCollectedObjects,
  deleteObjects,
  makeBlock,
  movableIds,
  objectLabel,
  patchObjects,
  restoreTrash,
} from "../canvas/model.js";
import { fingerprint, taskStamp } from "./todo-language.js";
import { isTaskField, taskFieldBatch } from "./task-fields.js";
import { projectSearchScope } from "../../shared/agent/task-matching.js";

const check = (ok, message) => {
  if (!ok) throw Error(message);
};
const quote = (s) => "「" + s + "」";
const title = (task) => blockText(task.block).trim() || "空白待办";
const names = (s) => [
  ...new Set(
    s
      .split("、")
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];
const taskOps = new Set([
  "moveSingle",
  "formatTasks",
  "toText",
  "toChecklist",
  "noteColor",
  "insertReference",
  "backlinks",
  "follow",
  "cancelFollow",
  "readReminder",
  "unreadReminder",
]);
export const isWorkspaceOp = (op) => Object.hasOwn(workspaceOperations, op);
function unique(rows, name) {
  check(
    rows.length === 1,
    rows.length
      ? quote(name) + " 有多条同名记录，请先区分名称。"
      : "没找到" + quote(name) + "。",
  );
  return rows[0];
}

// Preserve runs (including live references) and the first line's identity.
// Existing checklist blocks round-trip without discarding their metadata.
function checklistBlocks(note) {
  return note.blocks.flatMap((block) => {
    const lines = [{ ...block, runs: [] }];
    for (const run of block.runs) {
      if (run.type !== "text") {
        lines.at(-1).runs.push(run);
        continue;
      }
      for (const [i, text] of run.text.split(/\r?\n/).entries()) {
        if (i) lines.push({ ...makeBlock(), runs: [] });
        if (text) lines.at(-1).runs.push({ type: "text", text });
      }
    }
    return lines.map((line) =>
      line.runs.length ? line : { ...line, runs: [{ type: "text", text: "" }] },
    );
  });
}

function moveSingle(state, boardId, source, dest, task, job) {
  const { note, key } = task;
  check(
    !task.locked && writablePage(state, boardId, dest.id),
    "来源或目标项目已锁定。",
  );
  check(source.id !== dest.id, "这条待办已在目标项目中。");
  const patches = {};
  // Only the requested row crosses the boundary. Its former immediate
  // children stay in the source and become independent, including done rows.
  for (const o of source.objects) {
    if (
      o.type !== "note" ||
      !o.blocks.some(
        (b) => b.parentTaskId === key || (b.id === key && b.parentTaskId),
      )
    )
      continue;
    check(
      !effectivelyLocked(state.objects, o.id),
      "关联的子待办已锁定，无法移出。",
    );
    patches[o.id] = {
      blocks: o.blocks.map((b) => {
        if (b.parentTaskId !== key && b.id !== key) return b;
        const { parentTaskId, ...rest } = b;
        return rest;
      }),
    };
  }
  const detached = Object.keys(patches).length
    ? patchObjects(state, patches)
    : state;
  if (task.article || note.blocks.length === 1)
    return movePageNotes(detached, boardId, source.id, dest.id, [note.id]);
  const blocks = patches[note.id]?.blocks ?? note.blocks;
  const { arrangedOrder, ...moving } = blocks.find((b) => b.id === key);
  const id = captureNoteId(job.id, 0);
  check(!state.objects.some((o) => o.id === id), "已处理过本轮移动。");
  const remaining = patchObjects(detached, {
    [note.id]: {
      blocks: blocks.filter((b) => b.id !== key),
      ...(note.blockOrder && {
        blockOrder: note.blockOrder.filter((b) => b !== key),
      }),
    },
  });
  const next = appendPageObjects(remaining, boardId, dest.id, [
    {
      ...createObject(boardId, "note"),
      id,
      noteKind: "checklist",
      color: note.color,
      blocks: [moving],
    },
  ]);
  check(next !== remaining, "目标项目无法接收这条待办。");
  return next;
}

function recover(state, boardId, command, guard, lines) {
  const { op, target, value } = command;
  const boardOnly = op === "restoreProject";
  check(
    target &&
      (boardOnly
        ? ["", "collection", "trash"]
        : ["collection", "trash"]
      ).includes(value),
    "请说明从收纳框还是回收站恢复哪些内容。",
  );
  const rows = [];
  if (value !== "trash") {
    for (const o of state.objects) {
      if (o.boardId !== boardId || (boardOnly && o.type !== "frame")) continue;
      const parent = state.objects.find((p) => p.id === o.parentId);
      if (parent?.type !== "collection") continue;
      if (!boardOnly && parent.id !== primaryCollection(state, boardId)?.id)
        continue;
      const ids = descendantIds(state.objects, [o.id]);
      const members = state.objects.filter((x) => ids.has(x.id));
      rows.push({
        box: true,
        id: o.id,
        label: objectLabel(o),
        match: [o.title, objectLabel(o), ...(o.blocks || []).map(blockText)],
        members,
      });
    }
  }
  if (value !== "collection") {
    for (const batch of state.trash) {
      const members = batch.kind === "task" ? [batch.task.note] : batch.objects;
      if (!members.length || members.some((o) => o.boardId !== boardId))
        continue;
      const roots = members.filter(
        (o) => !members.some((p) => p.id === o.parentId),
      );
      if (boardOnly && (roots.length !== 1 || roots[0].type !== "frame"))
        continue;
      const labels =
        batch.kind === "task"
          ? [blockText(batch.task.block)]
          : roots.map(objectLabel);
      const match =
        batch.kind === "task"
          ? labels
          : [
              ...labels,
              ...roots.map((o) => o.title),
              ...roots.flatMap((o) => (o.blocks || []).map(blockText)),
            ];
      rows.push({
        id: batch.id,
        label: labels.join("、"),
        match,
        members,
        batch,
      });
    }
  }
  const requested = boardOnly ? [target] : names(target);
  const selected =
    !boardOnly && target === "*"
      ? rows
      : [
          ...new Set(
            requested.map((name) =>
              unique(
                rows.filter((r) => r.match.includes(name)),
                name,
              ),
            ),
          ),
        ];
  check(
    selected.length && selected.length <= 200,
    "没有符合条件的记录，或一次恢复的批次超过 200。",
  );
  let next = state;
  for (const r of selected) {
    guard.push(r.id, r.batch || r.members.map(withoutLayoutMeasurement));
    const prev = next;
    if (r.box) {
      next = takeOutToPage(next, boardId, "ungrouped", r.id);
    } else {
      const ids = new Set(r.members.map((o) => o.id));
      for (const o of r.members) {
        if (o.parentId && !ids.has(o.parentId))
          check(
            !effectivelyLocked(next.objects, o.parentId),
            "原位置已锁定，无法恢复。",
          );
      }
      next = restoreTrash(next, r.id);
    }
    check(next !== prev, "部分记录已锁定或失效，本次没有恢复。");
    lines.push(
      (r.box ? "从收纳框取出" : "从回收站恢复") +
        quote(r.label) +
        " · " +
        r.members.length +
        " 个对象" +
        (r.box && r.members[0].type !== "frame" ? "，放回未分组" : ""),
    );
  }
  return next;
}

function crossProject(state, pages, command, job, guard, lines) {
  let rule;
  try {
    rule = JSON.parse(command.value);
  } catch {
    throw Error("请说明项目、待办范围和改动内容。");
  }
  check(
    rule &&
      isTaskField(rule.op) &&
      typeof rule.value === "string" &&
      ["pending", "done"].includes(rule.filter) &&
      (rule.keyword === undefined || typeof rule.keyword === "string") &&
      Object.keys(rule).every((k) =>
        ["op", "value", "filter", "keyword"].includes(k),
      ),
    "不支持这种批量操作。",
  );
  const explicit = job.entries.map((e) => e.text).join("\n");
  if (command.target === "*") {
    check(
      projectSearchScope(job.entries) === "all" &&
        /(?:所有|全部|各个?|每个|每一个)(?:的)?(?:项目|灵感板|分组)|整(?:个|张)画布|跨(?:项目|组).{0,8}(?:批量|统一|全部|所有)/u.test(
          explicit,
        ),
      "请明确要批量修改哪些项目。",
    );
  } else {
    check(
      names(command.target).every(
        (n) =>
          n === pages.find((p) => p.id === job.pageId)?.title ||
          (projectSearchScope(job.entries) !== "current" &&
            explicit.includes(n)),
      ),
      "请明确要批量修改哪些项目。",
    );
  }
  const range =
    command.target === "*"
      ? pages
      : names(command.target).map((n) =>
          unique(
            pages.filter((p) => p.title === n),
            n,
          ),
        );
  check(range.length, "请明确指定项目范围。");
  const batch = taskFieldBatch(state, rule, job.timeZone);
  let count = 0,
    undated = 0;
  for (const p of range) {
    const matches = p.tasks.filter((t) => {
      if (
        t.block.done !== (rule.filter === "done") ||
        (rule.keyword &&
          !blockText(t.block).trim().slice(0, 500).includes(rule.keyword))
      )
        return false;
      if (rule.op === "shiftDays" && !t.block.dueAt) {
        undated++;
        return false;
      }
      return true;
    });
    if (!matches.length) continue;
    count += matches.length;
    check(count <= 200, "一次最多修改 200 条待办，请缩小范围。");
    check(
      !matches.some((t) => t.locked),
      quote(p.title) + "中有锁定待办，未修改任何项目。",
    );
    guard.push(
      p.id,
      matches.map((task) => [task.key, taskStamp(task)]),
    );
    lines.push(quote(p.title) + " · " + matches.length + " 项");
    for (const task of matches) lines.push(batch.stage(task));
  }
  check(
    count,
    undated
      ? "匹配的待办都没有设置日期，无法延期或提前。"
      : "没有符合条件的待办。",
  );
  const summary =
    count +
    " 项" +
    (undated ? "，跳过 " + undated + " 项未设置日期的待办" : "") +
    "。";
  lines.unshift("共 " + summary);
  return { next: batch.finish(), summary: "已批量修改 " + summary };
}

function followTime(value, zone) {
  if (/^\d{1,5}$/.test(value)) {
    const minutes = Number(value);
    check(
      minutes >= 1 && minutes <= 1440,
      "间隔应为 1 到 1440 分钟，更远的跟进请写明日期和时间。",
    );
    return { params: { minutes }, label: minutes + " 分钟后" };
  }
  check(
    /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value),
    "请写明跟进时间，例如明天下午三点。",
  );
  const at = Temporal.PlainDateTime.from(value).toZonedDateTime(zone, {
    disambiguation: "reject",
  }).epochMilliseconds;
  check(at > Date.now(), "跟进时间已过，请指定未来的时间。");
  return { params: { at }, label: value.replace("T", " ") };
}

export function prepareWorkspaceChange({
  state,
  boardId,
  page,
  job,
  command,
  local,
  resolveItems,
  pages,
  inbox,
  room,
}) {
  const { op, target, value } = command;
  const label = workspaceOperations[op];
  const guard = [],
    lines = [];
  const project = (name) => {
    const result =
      name === "current"
        ? page
        : unique(
            pages.filter((p) => p.title === name),
            name,
          );
    if (result.id !== page.id)
      check(
        projectSearchScope(job.entries) !== "current" &&
          job.entries.some((e) => e.text.includes(name)),
        "请说明要操作的目标项目。",
      );
    return result;
  };
  const items = taskOps.has(op) ? resolveItems(target, "target0") : [];
  if (taskOps.has(op))
    check(items.length && items.length <= 200, "请指定 1 至 200 条待办。");
  const one = () => {
    check(items.length === 1, "请指定一条明确的待办。");
    return items[0];
  };
  let next = state,
    ui = null,
    approve = true,
    summary;
  const response = (text, formatted = false) => {
    ui = { op: "result", text, formatted };
    approve = false;
  };
  const task = items[0];
  const notes = [...new Map(items.map((t) => [t.note.id, t.note])).values()];
  guard.push(...notes.map(withoutLayoutMeasurement));
  if (op === "listProjects")
    response(
      pages
        .map(
          (p) =>
            p.title +
            " · " +
            p.tasks.filter((t) => !t.block.done).length +
            " 项未完成",
        )
        .join("\n"),
    );
  else if (op === "searchAll" || op === "backlinks") {
    if (op === "searchAll") check(value, "请提供搜索词。");
    const key = op === "backlinks" ? one().note.id : null;
    const hits = [];
    const matches = (s) =>
      s.toLocaleLowerCase().includes(value.toLocaleLowerCase());
    const scope = projectSearchScope(job.entries);
    const localFirst = !key && (scope === "localFirst" || scope === "current");
    const searchPages = localFirst
      ? [
          page,
          ...(job.scopeExplicit || scope === "current"
            ? []
            : pages.filter((p) => p.id !== page.id)),
        ]
      : !key && scope === "others"
        ? pages.filter((p) => p.id !== page.id)
        : pages;
    for (const p of searchPages) {
      if (!key)
        for (const obj of [p.group, ...p.objects]) {
          if (!obj || obj.type === "note") continue;
          const name = obj.title || obj.alt || "";
          if (matches(name))
            hits.push({
              id: obj.id,
              title: name,
              project: obj === p.group ? "项目" : p.title,
            });
        }
      for (const t of p.tasks) {
        const blocks = t.article ? t.note.blocks : [t.block];
        const match = key
          ? blocks.some((b) =>
              b.runs.some((r) => r.type === "ref" && r.targetId === key),
            )
          : blocks.some((b) =>
              [blockText(b), b.remark?.text || ""].some(matches),
            );
        if (match)
          hits.push({
            id: t.note.id,
            title: title(t),
            project: p.title,
            done: t.block.done,
          });
      }
      if (localFirst && p === page && hits.length) break;
    }
    response(
      hits.length
        ? "找到 " +
            hits.length +
            " 条" +
            (hits.length > 100 ? "，显示前 100 条" : "")
        : "没有找到匹配的内容。",
    );
    ui.hits = hits.slice(0, 100);
  } else if (op === "switchProject") {
    const dest = project(target);
    ui = { op, id: dest.id, title: dest.title };
    guard.push(dest.id);
    lines.push("切换到" + quote(dest.title));
    approve = !local;
  } else if (
    [
      "renameProject",
      "deleteProject",
      "dissolveProject",
      "collectProject",
    ].includes(op)
  ) {
    const p = project(target);
    check(p.group, "「未分组」是固定标签，请指定一块灵感板。");
    check(writablePage(state, boardId, p.id), "灵感板已锁定。");
    const ids = descendantIds(state.objects, [p.id]);
    const members = state.objects.filter((o) => ids.has(o.id));
    guard.push(members.map(withoutLayoutMeasurement));
    if (op === "renameProject") {
      check(
        value &&
          value.length <= 80 &&
          !/[\r\n]/.test(value) &&
          !pages.some((p) => p.title === value),
        "名称为空、已被占用或超过 80 字。",
      );
      next = renameChecklistPage(state, boardId, p.id, value);
      lines.push(quote(p.title) + " 改名为 " + quote(value));
    } else {
      check(movableIds(state, [p.id]).has(p.id), "板内有锁定内容，未做修改。");
      if (op === "collectProject") {
        const box = primaryCollection(state, boardId);
        check(
          box && !effectivelyLocked(state.objects, box.id),
          "收纳框不可用。",
        );
        guard.push(box.id);
        next = collectObjects(state, [p.id], box.id);
      } else if (op === "deleteProject")
        next = deleteChecklistPage(state, boardId, p.id);
      else next = deleteObjects(state, [p.id]);
      check(next !== state, "灵感板暂时不可操作。");
      lines.push(
        label +
          quote(p.title) +
          " · " +
          p.tasks.length +
          " 条待办，" +
          (members.length - 1) +
          " 个板内对象",
        op === "dissolveProject"
          ? "保留内容，待办将进入未分组。"
          : op === "deleteProject"
            ? "整板和内容将一起移入本机回收站。"
            : "整板及内容将进入收纳框。",
      );
    }
  } else if (op === "restoreProject" || op === "restoreBatch") {
    next = recover(state, boardId, command, guard, lines);
  } else if (op === "clearCollection") {
    const box = primaryCollection(state, boardId);
    check(box && !effectivelyLocked(state.objects, box.id), "收纳框不可用。");
    const roots = state.objects.filter((o) => o.parentId === box.id);
    const movable = movableIds(
      state,
      roots.map((o) => o.id),
    );
    const affected = roots.filter((o) => movable.has(o.id));
    check(affected.length, "收纳框中没有可移出的内容。");
    guard.push(
      box.id,
      state.objects
        .filter((o) => movable.has(o.id))
        .map(withoutLayoutMeasurement),
    );
    lines.push(
      "将主收纳框中 " + movable.size + " 个对象移入回收站，锁定内容保留。",
      ...affected.map(objectLabel),
    );
    next = deleteCollectedObjects(state, box.id);
  } else if (op === "batchUpdate") {
    ({ next, summary } = crossProject(
      state,
      pages,
      command,
      job,
      guard,
      lines,
    ));
  } else if (op === "moveSingle") {
    const dest = project(value);
    const moving = one();
    guard.push(
      dest.id,
      page.tasks
        .filter((t) => t.block.parentTaskId === moving.key)
        .map((t) => t.block),
    );
    next = moveSingle(state, boardId, page, dest, moving, job);
    check(next !== state, "该待办无法移动。");
    lines.push(
      "只将" + quote(title(moving)) + "移到" + quote(dest.title),
      "其余条目留在原项目。跨项目的父子关系将解除。",
    );
  } else if (op === "formatTasks") {
    check(
      ["plain", "numbered", ""].includes(value),
      "请选择逐行文字或编号文字。",
    );
    response(
      items
        .map(
          (t, i) =>
            (value === "numbered" ? i + 1 + ". " : "") +
            title(t).replace(/\s*[\r\n]+\s*/g, " "),
        )
        .join("\n"),
      true,
    );
  } else if (["toText", "toChecklist", "noteColor"].includes(op)) {
    const palette = {
      白色: "白纸",
      绿色: "鼠尾草",
      黄色: "暖沙",
      粉色: "浅玫瑰",
      蓝色: "雾蓝",
      紫色: "浅紫",
    };
    const color = noteColors.find(
      ([key, name]) => key === value || name === (palette[value] || value),
    );
    const patches = {};
    for (const note of notes) {
      check(!effectivelyLocked(state.objects, note.id), "便签已锁定。");
      if (op === "noteColor") {
        check(color, "未找到这个便签颜色。");
        patches[note.id] = { color: color[0] };
      } else {
        const kind = op === "toText" ? "text" : "checklist";
        if (note.noteKind === kind) continue;
        const changed = convertNote(
          kind === "checklist"
            ? { ...note, blocks: checklistBlocks(note) }
            : note,
          kind,
        );
        patches[note.id] = { noteKind: kind, blocks: changed.blocks };
      }
      lines.push(
        label +
          quote(objectLabel(note)) +
          " · 整张便签" +
          (op === "noteColor" ? " → " + color[1] : "，原内容保留"),
      );
    }
    if (Object.keys(patches).length) next = patchObjects(state, patches);
  } else if (op === "insertReference") {
    const source = one(),
      dest = resolveItems(value, "reference");
    check(
      !source.locked && dest.length === 1 && source.note.id !== dest[0].note.id,
      "请选择可编辑的便签和另一张要引用的便签。",
    );
    const ref = dest[0].note;
    guard.push(withoutLayoutMeasurement(ref));
    const key = source.article ? source.note.blocks.at(-1).id : source.key;
    const blocks = source.note.blocks.map((b) =>
      b.id !== key
        ? b
        : {
            ...b,
            runs: [
              ...b.runs,
              { type: "ref", targetId: ref.id, label: objectLabel(ref) },
            ],
          },
    );
    next = patchObjects(state, { [source.note.id]: { blocks } });
    lines.push(
      "在" + quote(title(source)) + "中引用" + quote(objectLabel(ref)),
    );
  } else if (
    [
      "follow",
      "cancelFollow",
      "readReminder",
      "unreadReminder",
      "readAll",
      "checkInterval",
      "checkNow",
    ].includes(op)
  ) {
    const item =
      task &&
      inbox?.items?.find(
        (i) => i.taskId === task.key && i.noteId === task.note.id,
      );
    check(inbox?.data, "提醒数据暂时不可用，请稍后重试。");
    if (task) one();
    approve = !local;
    if (op === "follow") {
      check(!task.block.done, "已完成的待办无需跟进。");
      const { params, label: time } = followTime(value, job.timeZone);
      ui = {
        op,
        action: "follow",
        params: { ...params, noteId: task.note.id, taskId: task.key },
        text: time + "跟进" + quote(title(task)) + "的进度。",
      };
      if (item?.until) {
        approve = true;
        lines.push("将替换之前约好的跟进时间。");
      }
    } else if (op === "checkInterval") {
      const interval = Number(value);
      check(
        Number.isInteger(interval) && interval >= 1 && interval <= 720,
        "检查间隔应为 1 至 720 分钟。",
      );
      ui = {
        op,
        action: "settings",
        params: { settings: { ...inbox.data.settings, interval } },
        text:
          "检查间隔设为 " +
          interval +
          " 分钟。" +
          (inbox.data.settings.enabled ? "" : "主动检查仍处于关闭状态。"),
      };
      guard.push(inbox.data.settings);
    } else if (op === "checkNow" || op === "readAll") {
      ui = {
        op,
        action: op === "readAll" ? "readAll" : "check",
        params: {},
        text:
          op === "readAll"
            ? "已将当前画布的提醒全部标为已读。"
            : "已检查当前画布的待办。",
      };
    } else {
      const cancel = op === "cancelFollow";
      check(
        item && Boolean(item.until) === cancel,
        cancel
          ? "这条待办没有待执行的跟进。"
          : "这条待办目前没有可标记的提醒。",
      );
      ui = {
        op,
        action: cancel ? "cancel" : "read",
        params: {
          id: item.id,
          ...(!cancel && { read: op === "readReminder" }),
        },
        text: label + " · " + quote(title(task)),
      };
    }
    guard.push(item?.id, item?.until);
    lines.push(ui.text);
  } else if (["createCanvas", "invite", "exportBackup"].includes(op)) {
    if (op === "createCanvas")
      check(
        value && value.length <= 80 && !/[\r\n]/.test(value),
        "请输入 1 至 80 字的画布名称。",
      );
    if (op === "invite")
      check(room?.role === "owner", "只有画布创建者能生成邀请链接。");
    check(room?.id === boardId, "请回到原画布后重试。");
    ui = { op, value };
    guard.push(room.id, room.name);
    lines.push(
      op === "createCanvas"
        ? "新建并打开协作画布" + quote(value)
        : label + quote(room.name),
      op === "invite"
        ? "链接持有人可以查看和编辑画布。本机没有保存链接时会生成新链接，旧链接将失效。请自行分享。"
        : op === "exportBackup"
          ? "将当前画布与图片打包下载到本机。"
          : "当前画布的内容不会复制过去。",
    );
  } else throw Error("不支持该操作。");
  if (next !== state) {
    const old = new Map(state.objects.map((o) => [o.id, o]));
    let changes = 0;
    for (const o of next.objects) {
      if (old.get(o.id) !== o) changes++;
      old.delete(o.id);
    }
    check(
      changes + old.size <= 200,
      "一次最多修改 200 个画布对象，请分批操作。",
    );
  }
  return {
    next,
    ui,
    lines,
    summary,
    scope:
      op === "batchUpdate"
        ? target === "*"
          ? "当前画布的所有项目"
          : target
        : [
              "restoreBatch",
              "clearCollection",
              "restoreProject",
              "invite",
              "exportBackup",
            ].includes(op)
          ? room?.name || "当前画布"
          : op === "createCanvas"
            ? "新建协作画布"
            : op.endsWith("Project") && target !== "current"
              ? target
              : page.title,
    approve,
    signature: fingerprint([boardId, page.id, command, guard, lines]),
    created: [],
    effects: [],
    localOnly: true,
  };
}
