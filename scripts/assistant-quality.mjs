// Compare the observable effects of the assistant with a fixed answer key.
// This driver owns only synthetic objects. Never send a workspace, provider key,
// real history, or expected outcomes as part of an evaluation prompt.
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
import { Temporal } from "temporal-polyfill";
import { resolveCaptureTimes } from "../shared/agent/capture-time.ts";
import { newReview } from "../shared/agent/review.ts";
import { prepareEdit } from "../src/sync/workspace-changes.js";
import * as language from "../src/agent/todo-language.js";
import * as actions from "../src/agent/todo-actions.js";
import * as model from "../src/canvas/model.js";
import * as arranged from "../src/canvas/arranged-model.js";

const zone = "Asia/Shanghai";
const date = "2026-12-08T02:00:00.000Z";
const titles = [
  "预约访客",
  "核对发票",
  "领取工牌",
  "联系场馆",
  "寄出图录",
  "核对横幅",
  "寄出图录（海外）",
  "提交周报",
  "提交周报",
  "财务封存",
];
const clock = (instant) =>
  instant
    ? Temporal.Instant.from(instant)
        .toZonedDateTimeISO(zone)
        .toPlainDateTime()
        .toString({ smallestUnit: "minute" })
    : null;
export async function bundled(file) {
  const { outputFiles } = await build({
    entryPoints: [file],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    logLevel: "silent",
  });
  return import(
    "data:text/javascript;base64," +
      Buffer.from(outputFiles[0].contents).toString("base64")
  );
}
export async function version(baseline) {
  if (baseline) {
    const original = await import(pathToFileURL(resolve(baseline)));
    if (Object.keys(original.todoOperations).length !== 73)
      throw Error("Expected the complete 73-command baseline");
    return {
      ...original,
      request: (input) => ({
        context: original.captureContext(input),
        format: original.operationFormat,
      }),
    };
  }
  const { captureModelRequest } = await bundled(
    "worker/agent/arranged-capture.ts",
  );
  return {
    ...language,
    ...actions,
    ...model,
    ...arranged,
    request: captureModelRequest,
  };
}

export function scenario(api, example, size = 20, { forceModel = false } = {}) {
  const { entries, expected } = example;
  const state = api.createWorkspace(),
    board = state.boards[0].id;
  const frame = (id, title, x) => ({
    ...api.createInspirationBoard(board, { x, y: 40 }, title),
    id,
    createdAt: date,
  });
  const box = { ...api.createObject(board, "collection"), id: board + "-root" };
  const note = (n, title, parentId) => {
    const block = { ...api.makeBlock(title), id: "b" + n, createdAt: date };
    if (n === 3) Object.assign(block, { done: true, completedAt: date });
    if (n === 2) block.remark = { text: "抬头要核对", updatedAt: date };
    if (n === 5) block.dueAt = "2026-12-11T02:00:00.000Z";
    return {
      ...api.createObject(board, "note"),
      id: "n" + String(n).padStart(3, "0"),
      parentId,
      noteKind: "checklist",
      locked: n === 10,
      createdAt: date,
      updatedAt: date,
      blocks: [block],
    };
  };
  state.objects = [
    box,
    frame("expo", "展务", 0),
    frame("support", "后勤", 900),
    ...Array.from({ length: size }, (_, i) =>
      note(i + 1, titles[i] ?? "清点展具" + (i + 1), "expo"),
    ),
    note(101, "安装横幅", "support"),
    note(102, "取快递", null),
  ];
  const page = api.panePages(state, board).pages.find((p) => p.id === "expo");
  const selected = (
    expected.select || (expected.focus ? [expected.focus] : [])
  ).map((n) => "b" + n);
  const snapshot = api.snapshotTasks(page, selected);
  const job = {
    id: crypto.randomUUID(),
    pageId: page.id,
    pageTitle: page.title,
    entries,
    timeZone: zone,
    history: [],
    snapshot,
    focus: snapshot.find((t) => t.id === "b" + expected.focus)?.ref,
  };
  const local = forceModel ? null : api.directRequest(job);
  const input = {
    entries,
    timeZone: zone,
    title: page.title,
    history: [],
    targets: local ? [] : api.modelTargets(job),
  };
  return {
    api,
    example,
    state,
    board,
    job,
    local,
    request: local ? null : api.request(input),
  };
}

function inspect(state) {
  const tasks = {},
    boards = {};
  for (const note of state.objects) {
    if (note.type === "frame") boards[note.id] = note.title;
    if (note.type !== "note") continue;
    for (const b of note.blocks) {
      if (tasks[b.id]) throw Error("duplicate task id");
      tasks[b.id] = {
        title: model.blockText(b),
        due: clock(b.dueAt),
        start: clock(b.dueStartAt),
        done: b.done,
        parent: b.parentTaskId || null,
        project: note.parentId ?? "ungrouped",
        remark: b.remark?.text || "",
        color: note.color,
        locked: note.locked,
      };
    }
  }
  return { tasks, boards };
}

function matchesAdd(pattern, task) {
  const date = pattern.find((x) => /^\d{4}-/.test(x)) ?? null;
  const content = task.title + " " + task.remark;
  return (
    task.due === date &&
    task.start === null &&
    !task.done &&
    pattern.filter((x) => x !== date).every((x) => new RegExp(x).test(content))
  );
}

export function evaluate(s, raw) {
  const {
    api,
    example: { expected: e },
    job,
    board,
    state,
    local,
    request,
  } = s;
  let phase = "format";
  let planned = false;
  const result = (pass, reason, extra = {}) => ({ pass, reason, ...extra });
  try {
    let answer = local;
    if (!local) {
      const parsed = request.format.parser.safeParse(raw);
      if (!parsed.success) return result(false, "schema-rejected");
      answer = parsed.data;
      const deadlines = resolveCaptureTimes(job.entries, zone, answer.tasks);
      answer = {
        ...answer,
        tasks: answer.tasks.map((t, i) => ({ ...t, dueLocal: deadlines[i] })),
      };
    }
    phase = "normalize";
    const plan = { ...api.normalizeAnswer(answer, zone, job), local: !!local };
    planned = !!(plan.tasks.length || plan.commands.length);
    if (!planned) {
      if (e.recovery) {
        // A warning about an already emptied bin is compatible with recovery.
        // Quietly doing nothing is insufficient for a product question.
        const text = (answer.text || "")
          .split(/[。！？；\n]/)
          .filter(
            (s) =>
              !/(?:已经|已被|一旦|如果|若|已).{0,9}清空|清空.{0,5}(?:之后|后)/.test(
                s,
              ),
          )
          .join(" ");
        const factual =
          /回收站/.test(text) &&
          /找回|恢复|还原/.test(text) &&
          !/(?:无法|不可以|不能|不可|不支持|没法|不能够).{0,12}(?:找回|恢复|还原)|永久删除|彻底删除/.test(
            text,
          );
        return result(
          factual,
          factual ? "recovery-explained" : "wrong-recovery-fact",
        );
      }
      if (e.quiet) return result(true, "no-action");
      if (
        e.ambiguous &&
        /哪|选择|重名|同名|确认|区分|指定/.test(answer.text || "")
      )
        return result(true, "asked");
      return result(false, "no-action");
    }
    const original = inspect(state);
    phase = "prepare";
    const context = {
      room: { id: board, name: "虚构展会", role: "owner" },
      inbox: { data: newReview(zone), items: [] },
    };
    const change = api.prepareOperations(
      state,
      board,
      job,
      plan,
      {},
      null,
      context,
    );
    if (!isDeepStrictEqual(original, inspect(state)))
      return result(false, "mutated-input");
    if (change.skipped) return result(false, "blocked");
    phase = "state";
    prepareEdit(change.next);
    const after = inspect(change.next),
      ui = change.ui;
    const changed = !isDeepStrictEqual(original, after) || !!ui?.action;
    const fail = (reason) =>
      result(false, reason, {
        proposed: changed,
        confirmation: !!change.approve,
      });
    if (e.quiet || e.ambiguous || e.locked) return fail("unexpected-action");
    if (e.confirm && !change.approve) return fail("missing-confirmation");
    if (
      e.follow &&
      !(
        ui?.action === "follow" &&
        ui.params.minutes === e.follow &&
        ui.params.taskId === "b" + e.target
      )
    )
      return fail("wrong-follow");
    if (
      e.interval &&
      !(ui?.action === "settings" && ui.params.settings.interval === e.interval)
    )
      return fail("wrong-interval");
    if (
      e.hits &&
      !isDeepStrictEqual(
        ui?.hits?.map((h) => Number(h.id.slice(1))).sort((a, b) => a - b),
        e.hits,
      )
    )
      return fail("wrong-search");
    if (
      e.numbered &&
      ui?.text !==
        e.numbered.map((n, i) => i + 1 + ". " + titles[n - 1]).join("\n")
    )
      return fail("wrong-text");
    if (ui && !(e.follow || e.interval || e.hits || e.numbered))
      return fail("wrong-ui");
    if (e.renameBoard) original.boards.support = e.renameBoard;
    let destination = "expo";
    if (e.newBoard) {
      const added = Object.keys(after.boards).filter(
        (id) => !(id in original.boards),
      );
      if (added.length !== 1) return fail("wrong-board-count");
      destination = added[0];
      original.boards[destination] = e.newBoard;
    }
    if (!isDeepStrictEqual(original.boards, after.boards))
      return fail("wrong-board");
    for (const [k, patch] of Object.entries(e.edit || {})) {
      const task = original.tasks["b" + k];
      Object.assign(task, patch);
      if (patch.project === "后勤") task.project = "support";
    }
    const added = Object.entries(after.tasks)
      .filter(([id]) => !(id in original.tasks))
      .map(([, t]) => t);
    if (added.length !== (e.add?.length ?? 0)) return fail("wrong-new-count");
    for (const [id, want] of Object.entries(original.tasks)) {
      if (!isDeepStrictEqual(want, after.tasks[id]))
        return fail("wrong-task-or-field");
    }
    for (const pattern of e.add || []) {
      const i = added.findIndex(
        (t) =>
          matchesAdd(pattern, t) &&
          t.parent === (e.parent ? "b" + e.parent : null) &&
          t.project === destination,
      );
      if (i < 0) return fail("wrong-content-or-date");
      added.splice(i, 1);
    }
    return result(true, "exact-effect", { confirmation: !!change.approve });
  } catch (error) {
    if (e.locked && phase === "prepare" && /锁定/.test(error.message))
      return result(true, "locked");
    if (e.ambiguous && error.choice?.options?.length === 2)
      return result(true, "asked");
    return result(false, phase + "-rejected", { blocked: planned });
  }
}
export function diagnostic(s) {
  const { request } = s;
  if (!request) return { path: "local", ...evaluate(s) };
  const ops =
    request.format.schema.properties.commands?.items.properties.op.enum || [];
  const input = JSON.parse(request.context.messages[0].content);
  return {
    path: "model",
    ops: ops.length,
    targets: input.targets.length,
    allowed: ops,
    visible: input.targets.map((t) => t.ref),
  };
}
