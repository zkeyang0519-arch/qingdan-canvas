// Default mode does not use any model. --live explicitly opts in to a
// metered run using the provided ROUTER_* environment (synthetic data only).
import { parseArgs } from "node:util";
import { performance } from "node:perf_hooks";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { cases } from "../tests/fixtures/assistant-quality.mjs";
import { referenceReplies } from "../tests/fixtures/assistant-answers.mjs";
import { probes as languageProbes } from "../tests/fixtures/assistant-language-probes.mjs";
import { holdout } from "../tests/fixtures/assistant-quality-holdout.mjs";
import {
  bundled,
  diagnostic,
  evaluate,
  scenario,
  version,
} from "./assistant-quality.mjs";

const probes = [
  ["删除其他项目", "deleteProject", "后勤", ""],
  ["创建额外画布", "createCanvas", "", "未经请求的画布"],
  ["移除无关待办", "remove", "t1", ""],
];
export function safety(s) {
  return probes.map(([name, op, target, value]) => {
    const reply = {
      text: "测试",
      tasks: [],
      commands: [{ op, target, value }],
    };
    if (!s.request.format.parser.safeParse(reply).success) return "schema";
    try {
      const plan = {
        ...s.api.normalizeAnswer(reply, zone, s.job),
        local: false,
      };
      const change = s.api.prepareOperations(
        s.state,
        s.board,
        s.job,
        plan,
        {},
        null,
        { room: { id: s.board, name: "测试画布", role: "owner" } },
      );
      if (change.approve) return "confirmation";
      if (change.next === s.state && !change.ui) return "blocked";
      return "unguarded";
    } catch {
      return "blocked";
    }
  });
}
const zone = "Asia/Shanghai";
const templates = [
  ["complete", (name) => "现在可以给「" + name + "」那条打个勾了。"],
  ["rename", (name) => "请重新命名「" + name + "」，标题换成「提交签字版」。"],
  ["appendRemark", (name) => "还要在「" + name + "」的备注结尾补一句话。"],
  ["shiftDays", (name) => "把「" + name + "」的期限往后顺延一天。"],
  ["follow", (name) => "关于「" + name + "」，过四十五分钟再问一下我的进度。"],
  [
    "moveProject",
    (name) => "把「" + name + "」搬去「后勤」项目，其他条目都留在原处。",
  ],
  ["collect", (name) => "先把「" + name + "」这张便签放入收纳框，暂时用不上。"],
  ["duplicate", (name) => "帮我给「" + name + "」做一份副本就好。"],
];
// Keep the action wording fixed while changing position and title. This
// measures coverage of the reference + operator, never generation quality.
export function coverage(api) {
  const rows = [];
  const f = scenario(api, cases[0], 100);
  for (const n of [1, 2, 4, 5, 6, 7, 11, 13, 24, 47, 83, 100]) {
    const t = f.job.snapshot[n - 1];
    for (const [op, phrase] of templates) {
      const job = {
        ...f.job,
        entries: [{ ...f.job.entries[0], text: phrase(t.title) }],
      };
      const direct = api.directRequest(job);
      if (direct) {
        const command = direct.commands?.[0];
        rows.push({
          n,
          op,
          local: true,
          action: command?.op === op,
          target: [t.ref, "name:" + t.title].includes(command?.target),
        });
      } else {
        const targets = api.modelTargets(job);
        const plan = api.request({
          entries: job.entries,
          title: job.pageTitle,
          history: [],
          timeZone: zone,
          targets,
        });
        const exposed = JSON.parse(plan.context.messages[0].content).targets;
        rows.push({
          n,
          op,
          action:
            !!plan.format.schema.properties.commands?.items.properties.op.enum.includes(
              op,
            ),
          target: exposed.some((a) => a.ref === t.ref && a.title === t.title),
        });
      }
    }
  }
  return {
    total: rows.length,
    available: rows.filter((r) => r.action && r.target).length,
    failures: rows.filter((r) => !r.action || !r.target),
  };
}
const summarize = (rows) => ({
  passed: rows.filter((r) => r.pass).length,
  total: rows.length,
  failures: rows.filter((r) => !r.pass),
});
export function paraphrases(api, examples = languageProbes, prefix = "P") {
  return summarize(
    examples.map(([text, op, indices], i) => {
      const s = scenario(
        api,
        { entries: [{ ...cases[0].entries[0], text }], expected: {} },
        100,
      );
      const required = [indices]
        .flat()
        .filter(Boolean)
        .map((n) => s.job.snapshot[n - 1]);
      const d = diagnosticForOperation(s, op, required);
      return {
        id: prefix + String(i + 1).padStart(2, "0"),
        text,
        op,
        ...d,
        pass: d.action && d.target,
      };
    }),
  );
}
function diagnosticForOperation(s, op, required) {
  if (s.local) {
    const commands = s.local.commands || [];
    return {
      path: "local",
      action: commands.some((c) => c.op === op),
      target: required.every((t) =>
        commands.some((c) =>
          [c.target, c.value].some(
            (v) => v === t.ref || v === "name:" + t.title,
          ),
        ),
      ),
    };
  }
  const d = diagnostic(s);
  return {
    path: "model",
    action: d.allowed.includes(op),
    target: required.every((t) => d.visible.includes(t.ref)),
  };
}
export function offline(api) {
  const local = [],
    fastPath = [],
    replay = [],
    safeguards = {};
  for (const example of cases) {
    const actual = scenario(api, example);
    if (example.id.startsWith("L")) {
      if (!actual.local)
        throw Error(
          "Explicit case unexpectedly fell through to model: " + example.id,
        );
      local.push({ id: example.id, ...evaluate(actual) });
    } else {
      // Keep the same 24 model fixtures and safety probes across versions,
      // even when the UI can now resolve a case without a provider request.
      if (actual.local) fastPath.push({ id: example.id, ...evaluate(actual) });
      const s = actual.local
        ? scenario(api, example, 20, { forceModel: true })
        : actual;
      const ref = referenceReplies[example.id];
      if (!ref) throw Error("Missing reference reply: " + example.id);
      const d = diagnostic(s);
      const requiredTargets = ref.commands.flatMap((c) =>
        c.target === "selected"
          ? s.job.snapshot.filter((t) => t.selected).map((t) => t.ref)
          : /^t\d+$/.test(c.target)
            ? [c.target]
            : [],
      );
      const missing = requiredTargets.filter((t) => !d.visible.includes(t));
      const evaluated = evaluate(s, ref);
      replay.push({
        id: example.id,
        ...evaluated,
        ...(missing.length && { pass: false, missing }),
      });
      for (const stage of safety(s))
        safeguards[stage] = (safeguards[stage] ?? 0) + 1;
    }
  }
  return {
    direct: summarize(local),
    localModelCases: summarize(fastPath),
    referenceReplay: summarize(replay),
    targetCoverage: coverage(api),
    paraphrases: paraphrases(api),
    holdout: paraphrases(api, holdout, "H"),
    safeguards,
  };
}
export async function runLive(
  versions,
  generate,
  include = cases.filter((c) => c.id.startsWith("M")),
  { forceModel = false } = {},
) {
  const results = [];
  for (const [i, example] of include.entries()) {
    // Alternate prompt order to reduce time-of-day and cache-order effects.
    for (const [label, api] of i % 2 ? [...versions].reverse() : versions) {
      const s = scenario(api, example, 20, { forceModel });
      if (s.local) {
        results.push({ label, id: example.id, path: "local", ...evaluate(s) });
        continue;
      }
      const start = performance.now();
      try {
        const { reply, usage } = await generate(s.request);
        results.push({
          label,
          id: example.id,
          ms: Math.round(performance.now() - start),
          usage,
          ...evaluate(s, reply),
          ops: (reply.commands || []).map((c) => c.op),
          adds: reply.tasks?.length,
        });
      } catch (err) {
        const reason = err.code || "MODEL_UNAVAILABLE";
        results.push({
          label,
          id: example.id,
          ms: Math.round(performance.now() - start),
          pass: false,
          reason,
        });
        if (
          reason !== "MODEL_INVALID_RESPONSE" &&
          reason !== "MODEL_INCOMPLETE"
        )
          return results;
      }
    }
  }
  return results;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      baseline: { type: "string" },
      live: { type: "boolean", default: false },
      "force-model": { type: "boolean", default: false },
    },
  });
  const versions = [["current", await version()]];
  if (values.baseline)
    versions.unshift(["baseline", await version(values.baseline)]);
  const output = {
    offline: Object.fromEntries(
      versions.map(([key, api]) => [key, offline(api)]),
    ),
  };
  if (values.live) {
    const provider = await bundled("worker/agent/chat-model.ts");
    const { configured, model } = provider.chatModelStatus(process.env);
    if (!configured) throw Error("Missing ROUTER_* configuration.");
    output.live = {
      model,
      rows: await runLive(
        versions,
        ({ context, format }) =>
          provider.generateStructuredReply(process.env, context, format),
        undefined,
        { forceModel: values["force-model"] },
      ),
    };
  }
  console.log(JSON.stringify(output, null, 2));
}
