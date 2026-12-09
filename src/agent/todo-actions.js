import { Temporal } from "temporal-polyfill";
import { todoOperations } from "../../shared/agent/todo-operations.js";
import { validDeadlineRange } from "../../shared/deadline.js";
import { instant, isTaskField, taskFieldBatch } from "./task-fields.js";
import {
  appendPageObjects,
  arrangedNotes,
  captureNoteId,
  createChecklistPage,
  deletePageTasks,
  editPageBlock,
  liftPageTask,
  moveCompletedChild,
  movePageNotes,
  movePendingPageTask,
  panePages,
  sortPendingPageTasks,
  takeOutToPage,
  writablePage,
} from "../canvas/arranged-model.js";
import {
  blockText,
  collectObjects,
  createObject,
  deleteObjects,
  restoreTrash,
  taskBlockCopier,
} from "../canvas/model.js";
import { primaryCollection } from "../canvas/collectionDock.js";
import { ancestors, effectivelyLocked } from "../canvas/layout.js";
import {
  fingerprint,
  projectCreationInput,
  snapshotTasks,
} from "./todo-language.js";
import { reviewGeneratedChildren, taskEstimate } from "./task-breakdown.js";
import { isWorkspaceOp, prepareWorkspaceChange } from "./workspace-actions.js";

const viewOps = new Set([
  "find",
  "select",
  "deselect",
  "collapse",
  "expand",
  "copyText",
  "paste",
  "undo",
  "redo",
  "review",
  "assessment",
  "edit",
  "editTime",
  "calendar",
  "list",
  "attach",
  "quick",
  "saveQuick",
  "useQuick",
  "removeQuick",
]);
const simple = new Set([
  "find",
  "select",
  "deselect",
  "expand",
  "collapse",
  "list",
  "calendar",
  "quick",
  "review",
  "assessment",
  "edit",
  "editTime",
]);
const independent = new Set([
  "deselect",
  "paste",
  "undo",
  "redo",
  "calendar",
  "list",
  "attach",
  "quick",
  "sortDue",
  "clearDone",
]);
const external = new Set(["takeOut", "restore", "useQuick", "removeQuick"]);
const protectedOps = new Set([
  "remove",
  "removeList",
  "clearDone",
  "collect",
  "moveProject",
  "restore",
  "takeOut",
  "clearRemark",
  "clearDeadline",
]);
const refs = new Set(["before", "after", "nest"]);
const stale = "目标在整理期间发生变化，请按最新清单重新发送。";
const requireValue = (v, msg) => {
  if (!v) throw Error(msg);
  return v;
};
const titleOf = (t) => blockText(t.block).trim() || "空白待办";
const quote = (s) => "「" + s + "」";
export function normalizeAnswer(answer, zone, job) {
  requireValue(
    Array.isArray(answer.tasks) &&
      answer.tasks.length <= 50 &&
      Array.isArray(answer.commands ?? []) &&
      (answer.commands ?? []).length <= 50,
    "助手回复不完整，请重试。",
  );
  const tasks = answer.tasks.map(
    ({ title, detail, dueLocal, startLocal, parent }) => {
      requireValue(
        typeof title === "string" &&
          title.trim() &&
          title.length <= 500 &&
          typeof detail === "string" &&
          detail.length <= 4000 &&
          (parent == null || typeof parent === "string"),
        "助手返回的待办信息不完整。",
      );
      const dueAt = instant(dueLocal, zone),
        dueStartAt = instant(startLocal, zone);
      requireValue(
        validDeadlineRange(dueStartAt, dueAt),
        "开始时间必须早于截止时间。",
      );
      return {
        title: title.trim(),
        detail,
        dueAt,
        ...(dueStartAt && { dueStartAt }),
        ...(parent && { parent: parent.trim() }),
      };
    },
  );
  const commands = (answer.commands ?? []).map((c) => {
    requireValue(
      c &&
        Object.hasOwn(todoOperations, c.op) &&
        typeof c.target === "string" &&
        typeof c.value === "string" &&
        c.target.length <= 520 &&
        c.value.length <= 4000,
      "助手返回了未支持的操作。",
    );
    return { op: c.op, target: c.target.trim(), value: c.value.trim() };
  });
  if (
    job &&
    (tasks.length || commands.length) &&
    projectCreationInput(job) !== null
  )
    requireValue(
      commands.some((c) => c.op === "createProject"),
      "没有识别到新建灵感板的操作，未修改当前项目。请重试或单独发送建板指令。",
    );
  if (commands.some((c) => viewOps.has(c.op) || isWorkspaceOp(c.op)))
    requireValue(
      tasks.length === 0 && commands.length === 1,
      "项目、界面或常用清单操作请单独发送，其他内容未改动。",
    );
  return {
    text: answer.text || "",
    tasks,
    commands,
    ...(answer.confirm === true && { confirm: true }),
  };
}

function locateOutside(state, boardId, pageId, op, name) {
  const match = (block) => blockText(block).trim() === name;
  const entries =
    op === "takeOut"
      ? state.objects
          .filter(
            (o) =>
              o.boardId === boardId &&
              o.type === "note" &&
              ancestors(state.objects, o.id).some(
                (p) => p.type === "collection",
              ) &&
              o.blocks.some(match),
          )
          .map((o) => ({ id: o.id, note: o }))
      : state.trash.flatMap((batch) => {
          const note =
            batch.kind === "task"
              ? batch.task.note
              : batch.objects.length === 1 && batch.objects[0].type === "note"
                ? batch.objects[0]
                : null;
          if (
            !note ||
            note.boardId !== boardId ||
            (note.parentId || "ungrouped") !== pageId
          )
            return [];
          return (
            batch.kind === "task"
              ? match(batch.task.block)
              : note.blocks.some(match)
          )
            ? [{ id: batch.id, note }]
            : [];
        });
  requireValue(
    entries.length === 1,
    entries.length
      ? "存在同名记录，请在收纳框或回收站里选择。"
      : "没有找到匹配的可恢复记录。",
  );
  return entries[0];
}

function copyTasks(state, boardId, pageId, tasks, jobId, offset) {
  const copy = taskBlockCopier(
    tasks.flatMap((t) => (t.article ? t.note.blocks : [t.block])),
  );
  const notes = tasks.map((t, i) => ({
    ...createObject(boardId, "note"),
    id: captureNoteId(jobId, offset + i),
    noteKind: t.note.noteKind,
    color: t.note.color,
    blocks: (t.article ? t.note.blocks : [t.block]).map(copy),
  }));
  requireValue(
    !notes.some((n) => state.objects.some((o) => n.id === o.id)),
    stale,
  );
  return { state: appendPageObjects(state, boardId, pageId, notes), notes };
}

// Build the whole change against an immutable snapshot. No workspace side
// effects happen while resolving ambiguous references or validating a batch.
export function prepareOperations(
  state,
  boardId,
  job,
  plan,
  answers = {},
  ratings,
  context = {},
) {
  const { pageId, timeZone, snapshot = [] } = job;
  const pages = panePages(state, boardId).pages;
  const project = (s) =>
    (s === state ? pages : panePages(s, boardId).pages).find(
      (p) => p.id === pageId,
    );
  const page = requireValue(project(state), "原项目已不在清单中。");
  const fresh = snapshotTasks(page);
  const latest = new Map(fresh.map((t) => [t.id, t]));
  const existing = new Map(snapshot.map((t) => [t.ref, t]));
  const refsById = new Map(snapshot.map((t) => [t.id, t]));
  const newRefs = plan.tasks.map((item, i) => ({
    ref: "n" + (i + 1),
    title: item.title,
    id: "b-" + captureNoteId(job.id, i),
  }));
  const touched = new Map(),
    lines = [],
    created = [],
    effects = [],
    guards = [];
  const checkList = () => {
    requireValue(
      fingerprint(fresh.map((t) => t.stamp)) ===
        fingerprint(snapshot.map((t) => t.stamp)),
      stale,
    );
  };
  function check(item) {
    if (!item.ref.startsWith("n")) {
      requireValue(latest.get(item.id)?.stamp === item.stamp, stale);
      touched.set(item.id, item.stamp);
    }
    return item;
  }
  function resolve(token, slot) {
    requireValue(token.trim(), "未指定目标，请右键待办选择「交给助手」。");
    if (token === "selected") {
      const rows = snapshot.filter((t) => t.selected);
      return check(
        requireValue(
          rows.length === 1 && rows[0],
          "请指定一条明确的目标待办。",
        ),
      );
    }
    if (/^n\d+$/.test(token))
      return requireValue(
        newRefs.find((t) => t.ref === token),
        "新待办的引用无效。",
      );
    const ref = existing.get(token);
    const name = ref?.title ?? token.replace(/^name:/, "");
    const matches = snapshot.filter((t) => t.title === name);
    if (!matches.length)
      throw Error("没找到" + quote(name) + "，请使用当前项目的完整待办名称。");
    if (matches.length === 1) return check(matches[0]);
    const chosen = matches.find((t) => t.id === answers[slot]);
    if (chosen) return check(chosen);
    const selected = matches.filter((t) => t.selected);
    if (selected.length === 1 && selected[0].id === ref?.id)
      return check(selected[0]);
    const choice = {
      slot,
      name,
      options: matches.map((t) => ({
        id: t.id,
        label:
          (t.done ? "已完成" : "未完成") +
          "第 " +
          (snapshot.filter((r) => r.done === t.done).indexOf(t) + 1) +
          " 条 · " +
          (existing.get(t.parent)?.title || "独立待办") +
          (t.due
            ? " · " +
              Temporal.Instant.from(t.due)
                .toZonedDateTimeISO(timeZone)
                .toPlainDate()
                .toString()
            : "") +
          (t.locked ? " · 已锁定" : ""),
      })),
    };
    throw Object.assign(Error("请选择同名待办"), { choice });
  }
  function targets(token, slot) {
    if (["pending", "done", "selected"].includes(token)) {
      if (token !== "selected") checkList();
      return snapshot
        .filter((t) =>
          token === "selected" ? t.selected : t.done === (token === "done"),
        )
        .map(check);
    }
    const match = token.match(/^(children|openChildren|tree):(.+)$/);
    if (!match) return [resolve(token, slot)];
    checkList();
    const root = resolve(match[2], slot);
    if (match[1] !== "tree")
      return snapshot
        .filter(
          (t) =>
            t.parent === root.ref && (match[1] !== "openChildren" || !t.done),
        )
        .map(check);
    const branch = new Set([root.ref]);
    for (let n = 0; n < branch.size; n++) {
      const before = branch.size;
      for (const t of snapshot) if (branch.has(t.parent)) branch.add(t.ref);
      if (before === branch.size) break;
    }
    return snapshot.filter((t) => branch.has(t.ref)).map(check);
  }
  if (plan.commands.some((c) => isWorkspaceOp(c.op))) {
    requireValue(
      plan.commands.length === 1 && !plan.tasks.length,
      "请单独发送此操作。",
    );
    const command = plan.commands[0];
    const resolveItems = (token, slot) => {
      if (command.op === "formatTasks" && token === "all") {
        checkList();
        return page.tasks;
      }
      const keys = new Set(targets(token, slot).map((t) => t.id));
      const items = page.tasks.filter((t) => keys.has(t.key));
      requireValue(
        items.length === keys.size && items.length,
        "没有符合条件的待办。",
      );
      return items;
    };
    return prepareWorkspaceChange({
      state,
      boardId,
      page,
      job,
      command,
      local: plan.local,
      resolveItems,
      pages,
      inbox: context.inbox,
      room: context.room,
    });
  }
  let next = state,
    ui = null,
    steps = 0,
    approve = plan.confirm === true || Object.keys(answers).length > 0;
  let createdProject = null;
  const creation = plan.commands.find((c) => c.op === "createProject");
  const commands = creation ? plan.commands.slice(1) : plan.commands;
  if (creation) {
    const name = creation.value.trim();
    requireValue(
      name && name.length <= 80 && !/[\r\n]/.test(name) && !creation.target,
      "请给出一个 1 至 80 字的灵感板名称。",
    );
    requireValue(name !== "未分组", "「未分组」用于收录散落待办，请换个名称。");
    requireValue(
      plan.commands[0] === creation &&
        commands.every((c) => c.op === "moveProject" && c.value === name) &&
        plan.tasks.every((t) => !t.parent || /^n\d+$/.test(t.parent)),
      "一次只建一块灵感板，可同时添加新待办或移入当前项目的待办。",
    );
    requireValue(
      !panePages(state, boardId).pages.some((p) => p.title.trim() === name),
      "已有同名灵感板" + quote(name) + "，请换个名称。",
    );
    // Use the same ID on preview, approval and recovery of a pending round.
    const id = "capture-board-" + job.id;
    next = createChecklistPage(state, boardId, name, id);
    requireValue(next !== state, "本轮无法重复建板，请检查画布。");
    createdProject = { id, title: name };
    lines.push("新建灵感板" + quote(name));
    guards.push(id);
    if (!plan.local) approve = true;
    steps++;
  }
  const current = (id) =>
    requireValue(
      project(next)?.tasks.find((t) => t.key === id),
      stale,
    );
  function writable(task) {
    requireValue(!task.locked, quote(titleOf(task)) + "已锁定，未做修改。");
    return task;
  }
  function ensureWrite() {
    requireValue(writablePage(next, boardId, pageId), "当前项目不可编辑。");
  }
  const entries = plan.tasks.map((item, i) => {
    const parent = item.parent ? resolve(item.parent, "parent" + i) : null;
    if (parent) {
      requireValue(!parent.locked, "父待办已锁定。");
      if (parent.ref.startsWith("n"))
        requireValue(
          Number(parent.ref.slice(1)) <= i,
          "请先创建父项，再添加子项。",
        );
      if (
        !parent.ref.startsWith("n") &&
        parent.ref !== job.focus &&
        !job.entries.some((e) => e.text.includes(parent.title))
      )
        approve = true;
    }
    const display =
      item.title +
      (item.dueAt
        ? " · " +
          Temporal.Instant.from(item.dueAt)
            .toZonedDateTimeISO(timeZone)
            .toPlainDateTime()
            .toString({ smallestUnit: "minute" })
            .replace("T", " ")
        : "");
    lines.push(
      parent
        ? "在" + quote(parent.title) + "下添加 " + display
        : "新建 " + display,
    );
    return { ...item, parentTaskId: parent?.id };
  });
  if (plan.local === false && entries.some((t) => t.parentTaskId)) {
    const check = reviewGeneratedChildren({
      job,
      entries,
      newRefs,
      page,
      estimateFor: (task) =>
        taskEstimate(task, pageId, ratings?.library, ratings?.taskAPI),
    });
    if (check?.reason) return { next: state, skipped: check };
    if (check?.confirm) approve = true;
  }
  if (entries.length) {
    const destination = createdProject?.id ?? pageId;
    if (!createdProject) ensureWrite();
    const notes = arrangedNotes(boardId, entries, job.id);
    requireValue(
      !notes.some((n) => state.objects.some((o) => o.id === n.id)),
      "本轮已写入，请查看清单。",
    );
    next = appendPageObjects(next, boardId, destination, notes);
    created.push(...notes.map((n) => n.id));
    steps += notes.length;
  }
  for (const [index, c] of commands.entries()) {
    const { op, value, target } = c;
    const label = todoOperations[op];
    requireValue(
      typeof label === "string" && Object.hasOwn(todoOperations, op),
      "未知的清单操作。",
    );
    const noTarget =
      independent.has(op) ||
      external.has(op) ||
      (op === "saveQuick" && !target);
    const items = noTarget ? [] : targets(target, "target" + index);
    requireValue(
      noTarget || items.length,
      "没有符合条件的待办，清单保持原样。",
    );
    steps += Math.max(1, items.length);
    requireValue(steps <= 200, "一次最多操作 200 项，请分批处理。");
    if (protectedOps.has(op) || (!simple.has(op) && (!plan.local || steps > 1)))
      approve = true;
    if (viewOps.has(op)) {
      requireValue(
        plan.commands.length === 1 && !entries.length,
        "请将界面操作单独发送。",
      );
      if (
        ["assessment", "review", "edit", "editTime", "saveQuick"].includes(op)
      )
        requireValue(items.length <= 1, "请一次指定一条待办。");
      ui = {
        op,
        items: items.map((r) => current(r.id)),
        value: external.has(op) ? target : value,
      };
      if (!simple.has(op)) approve = true;
      if (["undo", "redo"].includes(op)) {
        guards.push(fingerprint(state.objects));
        lines.push("作用于本画布最近一步编辑，可能包含其他项目里的手动修改。");
      }
      lines.push(
        label +
          (items.length
            ? " · " + items.map((t) => quote(t.title)).join("、")
            : ui.value
              ? " · " + ui.value
              : ""),
      );
      continue;
    }
    ensureWrite();
    if (op === "sortDue" || op === "clearDone") {
      checkList();
      const affected = page.tasks.filter(
        (t) => t.block.done === (op === "clearDone") && !t.locked,
      );
      requireValue(affected.length > 0, "没有可操作的待办。");
      if (op === "sortDue") {
        requireValue(
          !page.tasks.some((t) => !t.block.done && t.locked),
          "有未完成待办被锁定，暂时不能排序。",
        );
        next = sortPendingPageTasks(next, boardId, pageId);
        lines.push("按截止时间排列 " + affected.length + " 项未完成待办");
      } else {
        requireValue(affected.length <= 200, "已完成的待办太多，请分批清理。");
        next = deletePageTasks(
          next,
          boardId,
          pageId,
          affected.map((t) => t.key),
        );
        lines.push(
          "移入回收站 · " + affected.length + " 项已完成待办",
          ...affected.map((t) => titleOf(t)),
        );
      }
      continue;
    }
    if (op === "restore" || op === "takeOut") {
      const entry = locateOutside(state, boardId, pageId, op, target);
      guards.push(entry.id, fingerprint(entry.note));
      const restored =
        op === "restore"
          ? restoreTrash(next, entry.id)
          : takeOutToPage(next, boardId, pageId, entry.id);
      requireValue(restored !== next, "这条记录已变化或被锁定，无法恢复。");
      next = restored;
      lines.push(
        label +
          " " +
          quote(target) +
          (entry.note.blocks.length > 1 ? "（整张便签）" : ""),
      );
      continue;
    }
    if (op === "duplicate") {
      const result = copyTasks(
        next,
        boardId,
        pageId,
        items.map((t) => current(t.id)),
        job.id,
        created.length,
      );
      next = result.state;
      created.push(...result.notes.map((n) => n.id));
      lines.push(...items.map((t) => "创建副本 " + quote(t.title)));
      continue;
    }
    if (["collect", "removeList", "moveProject"].includes(op)) {
      const noteIds = [
        ...new Set(items.map((r) => writable(current(r.id)).note.id)),
      ];
      const all = project(next).tasks.filter((t) =>
        noteIds.includes(t.note.id),
      );
      for (const task of all) {
        writable(task);
        if (refsById.has(task.key)) check(refsById.get(task.key));
      }
      guards.push(fingerprint(all.map((t) => t.block)));
      lines.push(
        label +
          (op === "moveProject" ? quote(value) : "") +
          " · " +
          all.length +
          " 项",
        ...all.map((t) => titleOf(t)),
      );
      if (op === "removeList") next = deleteObjects(next, noteIds);
      if (op === "collect") {
        const box = primaryCollection(next, boardId);
        requireValue(
          box && !effectivelyLocked(next.objects, box.id),
          "收纳框不可用。",
        );
        next = collectObjects(next, noteIds, box.id);
        requireValue(
          noteIds.every(
            (id) => next.objects.find((o) => o.id === id)?.parentId === box.id,
          ),
          "有便签无法收纳。",
        );
      }
      if (op === "moveProject") {
        const matches = panePages(next, boardId).pages.filter(
          (p) => p.title === value,
        );
        requireValue(
          matches.length === 1 && matches[0].id !== pageId,
          "请指定另一个名称唯一的项目。",
        );
        const dest = matches[0];
        requireValue(
          writablePage(next, boardId, dest.id),
          "目标项目不可编辑。",
        );
        guards.push(dest.id);
        next = movePageNotes(next, boardId, pageId, dest.id, noteIds);
        const moved = panePages(next, boardId).pages.find(
          (p) => p.id === dest.id,
        );
        requireValue(
          noteIds.every((id) => moved?.objects.some((o) => o.id === id)),
          "有便签无法转移。",
        );
      }
      continue;
    }
    if (isTaskField(op)) {
      const live = new Map(
        project(next)?.tasks.map((task) => [task.key, task]),
      );
      const batch = taskFieldBatch(next, c, timeZone);
      for (const ref of items) {
        const task = requireValue(live.get(ref.id), stale);
        lines.push(batch.stage(task));
        effects.push({ id: task.key, noteId: task.note.id });
      }
      next = batch.finish();
      continue;
    }
    const anchor = refs.has(op) ? resolve(value, "anchor" + index) : null;
    if (["before", "after", "first", "last", "nest"].includes(op)) checkList();
    for (const ref of items) {
      const task = writable(current(ref.id));
      const { note, key, block } = task;
      const name = quote(titleOf(task));
      let summary = label + " " + name;
      if (op === "rename") {
        requireValue(value && value.length <= 4000, "请输入有效的待办正文。");
        if (block.runs.some((r) => r.type === "ref") || task.article)
          approve = true;
        next = editPageBlock(next, boardId, pageId, note.id, key, [
          { type: "text", text: value },
        ]);
        summary =
          name +
          (task.article ? " 首段改为 " : " 改为 ") +
          quote(value) +
          (block.runs.some((r) => r.type === "ref") ? "（替换原引用）" : "");
      } else if (op === "remove") {
        next = deletePageTasks(next, boardId, pageId, [key]);
      } else if (op === "detach") {
        requireValue(block.parentTaskId, "这条已经是独立待办。");
        next = liftPageTask(next, boardId, pageId, key);
      } else if (anchor || op === "first" || op === "last") {
        const all = project(next).tasks;
        const siblings = all.filter(
          (t) => !t.block.done && t.rowParent === task.rowParent,
        );
        const dest = anchor
          ? writable(current(anchor.id))
          : op === "first"
            ? siblings[0]
            : siblings.at(-1);
        requireValue(
          dest && dest.key !== key,
          "位置没有变化，或目标与来源相同。",
        );
        const position =
          op === "nest"
            ? "inside"
            : op === "first"
              ? "before"
              : op === "last"
                ? "after"
                : op;
        let placement = position,
          join;
        if (position !== "inside" && task.rowParent !== dest.rowParent) {
          if (!dest.rowParent) placement = "lift-" + position;
          else join = dest.rowParent;
        }
        const changed =
          block.done && position === "inside"
            ? moveCompletedChild(next, boardId, pageId, key, dest.key)
            : movePendingPageTask(
                next,
                boardId,
                pageId,
                key,
                dest.key,
                placement,
                join,
              );
        requireValue(
          changed !== next,
          "无法这样移动，请检查完成状态、层级、锁定或当前位置。",
        );
        next = changed;
        summary =
          name +
          " → " +
          quote(titleOf(dest)) +
          (position === "inside"
            ? " 下方"
            : position === "before"
              ? " 之前"
              : " 之后");
      } else throw Error("不支持此待办操作。");
      effects.push({ id: key, noteId: note.id });
      lines.push(summary);
    }
  }
  if (next !== state) {
    const original = new Map(state.objects.map((o) => [o.id, o]));
    let modified = 0;
    for (const obj of next.objects) {
      if (original.get(obj.id) !== obj) modified++;
      original.delete(obj.id);
    }
    requireValue(
      modified + original.size <= 200,
      "这次会改动超过 200 个对象，请分批处理。",
    );
  }
  const signature = fingerprint([lines, [...touched], guards, page.title]);
  return {
    next,
    lines,
    ui,
    approve,
    created,
    createdProject,
    effects,
    signature,
  };
}
