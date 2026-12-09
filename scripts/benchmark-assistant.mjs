// Run from the project root with Node 24. Synthetic tasks only, no network,
// account, browser, persistent storage or model credentials are used.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { build } from "esbuild";
import {
  createWorkspace,
  createInspirationBoard,
  createObject,
  makeBlock,
} from "../src/canvas/model.js";
import { panePages } from "../src/canvas/arranged-model.js";
import {
  directRequest,
  modelTargets,
  snapshotTasks,
} from "../src/agent/todo-language.js";
import {
  normalizeAnswer,
  prepareOperations,
} from "../src/agent/todo-actions.js";
import { todoOperations } from "../shared/agent/todo-operations.js";

const { outputFiles } = await build({
  entryPoints: ["worker/agent/arranged-capture.ts"],
  bundle: true,
  write: false,
  platform: "node",
  format: "esm",
  logLevel: "silent",
});
const worker = await import(
  "data:text/javascript;base64," +
    Buffer.from(outputFiles[0].contents).toString("base64")
);
const at = "2026-12-08T02:00:00.000Z";
function fixture(size, projects, varied = false) {
  const state = createWorkspace();
  const board = state.boards[0].id;
  const frames = Array.from({ length: projects }, (_, i) => ({
    ...createInspirationBoard(board, { x: i * 900, y: 0 }, "项目" + i),
    id: "project-" + i,
    createdAt: at,
  }));
  const notes = Array.from({ length: size }, (_, i) => ({
    ...createObject(board, "note"),
    id: "note-" + String(i).padStart(4, "0"),
    createdAt: at,
    noteKind: "checklist",
    parentId: frames[i % projects].id,
    blocks: [
      {
        ...makeBlock(i === 0 ? "签合同" : (i < 100 ? "合同" : "回访") + i),
        id: "b-" + i,
        createdAt: at,
        dueAt: new Date(
          Date.parse("2026-12-11T10:00:00.000Z") + (varied ? i * 60000 : 0),
        ).toISOString(),
      },
    ],
  }));
  state.objects = [...frames, ...notes];
  const page = panePages(state, board).pages[0];
  function job(text, focus = false) {
    return {
      id: "round",
      pageId: page.id,
      title: page.title,
      timeZone: "Asia/Shanghai",
      history: [],
      entries: [{ text, at }],
      snapshot: snapshotTasks(page, focus ? ["b-0"] : []),
      ...(focus && { focus: "t1" }),
    };
  }
  function preview(text) {
    const request = job(text);
    const answer = directRequest(request);
    assert.ok(answer?.commands?.length, text);
    return prepareOperations(state, board, request, {
      ...normalizeAnswer(answer, request.timeZone, request),
      local: true,
    });
  }
  return { job, preview };
}
function measure(run, samples, repeats = 1) {
  for (let n = 0; n < 3; n++) run();
  const timings = [];
  for (let n = 0; n < samples; n++) {
    const start = performance.now();
    for (let i = 0; i < repeats; i++) run();
    timings.push((performance.now() - start) / repeats);
  }
  timings.sort((a, b) => a - b);
  return Number(timings[Math.floor(samples / 2)].toFixed(4));
}
const user = fixture(100, 1);
const prompts = [
  ["journal", "刚刚散步回来，今天心情还不错。"],
  ["newTask", "帮我记一下，明天下午三点给小林发合同初稿。"],
  ["follow", "这件事请过一阵再追问进度，半个小时左右就好。", true],
  ["edit", "把「签合同」的标题换成核对合同原件，截止日期也改到周五。"],
  ["review", "帮我看看今天的任务里有哪些需要优先安排？"],
  ["project", "帮我给项目「项目0」换个名字，就叫春季交付吧。"],
];
const payloads = prompts.map(([name, text, focus]) => {
  const round = user.job(text, focus);
  assert.equal(
    directRequest(round),
    null,
    "This scenario must take the model path: " + name,
  );
  const input = { ...round, targets: modelTargets(round) };
  const { context, format } = worker.captureModelRequest(input);
  const fixed =
    context.instructions.length + JSON.stringify(format.schema).length;
  const content = context.messages[0].content;
  return {
    name,
    commands:
      format.schema.properties.commands?.items.properties.op.enum.length ?? 0,
    targets: JSON.parse(content).targets?.length ?? 0,
    fixed,
    total: fixed + content.length,
  };
});
const local = user.job("完成「签合同」");
const result = {
  node: process.version,
  operations: Object.keys(todoOperations).length,
  payloads,
  localRecognitionMs: measure(() => directRequest(local), 31, 400),
  workloads: [],
};
for (const size of [500, 1000]) {
  const { preview } = fixture(size, 10);
  const workloads = {
    complete: "完成「签合同」",
    search: "全局搜索「合同」",
    remark100: "所有项目中标题包含「合同」的待办追加备注：带附件",
    shift100: "所有项目中标题包含「合同」的待办都延期两天",
  };
  const timings = {};
  for (const [name, text] of Object.entries(workloads)) {
    const check = preview(text);
    if (name === "search") assert.equal(check.ui.hits.length, 100);
    else {
      const blocks = check.next.objects.flatMap((o) => o.blocks || []);
      if (name === "complete")
        assert.equal(blocks.filter((b) => b.done).length, 1);
      else {
        assert.equal(check.approve, true);
        const changed = blocks.filter((b) =>
          name === "remark100"
            ? b.remark?.text === "带附件"
            : b.dueAt === "2026-12-13T10:00:00.000Z",
        );
        assert.equal(changed.length, 100);
        assert.ok(changed.every((b) => Number(b.id.slice(2)) < 100));
      }
    }
    timings[name] = measure(() => preview(text), name.endsWith("100") ? 9 : 21);
  }
  const varied = fixture(size, 10, true);
  const vary = () => varied.preview(workloads.shift100);
  const changed = vary().next.objects.flatMap((o) => o.blocks || []);
  for (const b of changed) {
    const i = Number(b.id.slice(2));
    const base = Date.parse(
      i < 100 ? "2026-12-13T10:00:00.000Z" : "2026-12-11T10:00:00.000Z",
    );
    assert.equal(Date.parse(b.dueAt), base + i * 60000);
  }
  timings.distinctDates100 = measure(vary, 9);
  result.workloads.push({ size, medianMs: timings });
}
console.log(JSON.stringify(result, null, 2));
