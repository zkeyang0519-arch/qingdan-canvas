import {
  describeTask,
  evaluateTask,
  splitDecision,
} from "../assessment/rules.js";
import { blockText } from "../canvas/model.js";

// Reuse the same revision as the task badge. Nothing from the local rating
// or the private experience library is attached to the model request.
export function taskEstimate(task, pageId, library, taskAPI) {
  const subject = describeTask(task);
  const session = taskAPI?.current?.sessionAssessment?.(pageId, task.key);
  if (!library?.enabled && session?.subject.revision === subject.revision)
    return session.estimate;
  const record =
    library?.enabled &&
    library.records.find(
      (r) =>
        r.project === pageId &&
        r.id === task.key &&
        r.revision === subject.revision &&
        (!r.completedAt || r.completedAt === subject.completedAt),
    );
  return evaluateTask(subject.text, record?.correction);
}

export function splitExplanation(estimate) {
  switch (splitDecision(estimate)) {
    case "eligible":
      return "";
    case "uncertain":
      return "个人难度还不确定，保留为一条待办。";
    default:
      return "个人难度为" + estimate.difficulty.label + "，保留为一条待办。";
  }
}

const normalize = (text) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, "");
export function stepKey(title) {
  return normalize(title).replace(/^(先|然后|再|最后|接着|下一步)/, "");
}

export function splitRequest(job) {
  const text = job.entries.map((entry) => entry.text).join("\n");
  const instruction = text.replace(/[「“『"][^」”』"]*[」”』"]/gu, "");
  const specified =
    /子(?:待办|任务)\s*[：:]\s*\S|(?:拆成|分成|拆为)\s*[^，、；\n]+[、；\n]\s*\S/.test(
      text,
    );
  const requested =
    !specified &&
    /(?:拆分|拆解|分解|拆成|拆为|拆一下|拆出|拆开|细分|分成.{0,8}(?:步骤|子任务|子待办|步)|(?:规划|生成|推荐|建议|补充|想几个|加几个|添加几个).{0,8}子(?:任务|待办))/.test(
      instruction,
    );
  if (!requested) return null;
  const rows = job.snapshot || [];
  const focused = rows.find((row) => row.ref === job.focus);
  const named = rows.filter((row) => row.title && text.includes(row.title));
  const selected = rows.filter((row) => row.selected);
  const target =
    focused ||
    (named.length === 1
      ? named[0]
      : !named.length && selected.length === 1
        ? selected[0]
        : null);
  return { target };
}

function namedByUser(job, title) {
  const text = job.entries.map((e) => e.text).join("\n");
  return (
    /子任务|子待办|下设|拆成|分成/.test(text) &&
    normalize(text).includes(normalize(title))
  );
}

// Validate resolved parent IDs, including ambiguous names after the user
// disambiguates them. Reject the entire proposal before mutating the board.
export function reviewGeneratedChildren({
  job,
  entries,
  newRefs,
  page,
  estimateFor,
}) {
  const groups = new Map();
  for (const item of entries) {
    if (!item.parentTaskId || namedByUser(job, item.title)) continue;
    const group = groups.get(item.parentTaskId) || [];
    group.push(item);
    groups.set(item.parentTaskId, group);
  }
  if (!groups.size) return null;
  for (const [id, steps] of groups) {
    const parent = page.tasks.find((task) => task.key === id);
    const index = newRefs.findIndex((n) => n.id === id);
    const created = entries[index];
    if (parent?.block.done)
      return { reason: "这项待办已经完成，无需继续拆解。" };
    const title = parent ? blockText(parent.block) : created?.title;
    if (!title) return { reason: "请先指定需要拆解的父待办。" };
    const estimate = parent
      ? estimateFor(parent)
      : evaluateTask(
          job.entries.some((e) => e.text.includes(title)) ? title : "",
        );
    const reason = splitExplanation(estimate);
    if (reason) {
      const keepParent =
        created &&
        !created.parentTaskId &&
        entries.length === steps.length + 1 &&
        !splitRequest(job)?.target &&
        !page.tasks.some((t) => stepKey(blockText(t.block)) === stepKey(title));
      return { reason, keepParent: keepParent ? created : null };
    }
    const due = parent?.block.dueAt || created?.dueAt;
    const seen = new Set([
      stepKey(title),
      ...page.tasks
        .filter((t) => t.block.parentTaskId === id)
        .map((t) => stepKey(blockText(t.block))),
    ]);
    for (const step of steps) {
      const key = stepKey(step.title);
      if (!key || seen.has(key))
        return {
          reason: "建议里有重复的步骤，已保留原清单。请告诉我还缺哪一部分。",
          question: "这些步骤里有重复项。还需要补上哪一部分？",
        };
      if (
        /^(?:准备工作|准备阶段|开始执行|执行任务|完成任务|明确目标|检查结果|验收结果|后续跟进|最终确认)$/.test(
          key,
        )
      )
        return { reason: "还没有足够具体的执行步骤，先保留原任务。" };
      if (due && step.dueAt && Date.parse(step.dueAt) > Date.parse(due))
        return { reason: "建议的子待办晚于父项截止时间，请先核对安排。" };
      seen.add(key);
    }
    if (
      steps.length === 1 &&
      !page.tasks.some((t) => t.block.parentTaskId === id)
    )
      return { reason: "当前只有一个可执行的步骤，保留在原待办里就可以。" };
  }
  return { confirm: true };
}
