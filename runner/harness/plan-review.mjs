import { randomUUID } from "node:crypto";
import { digest } from "./task-store.mjs";
import { MAX_TASK_PLAN_ITEMS } from "./contracts.mjs";

export function updatePlanSteps(task, changes, replace) {
  const prior = new Map(task.steps.map((step) => [step.id, step]));
  const merge = task.schemaVersion >= 3 && !replace;
  const next = merge ? new Map(prior) : new Map();
  if (new Set(changes.map((step) => step.id)).size !== changes.length)
    throw Error("每个子任务必须有独立的步骤标识。");
  for (const change of changes) {
    const old = prior.get(change.id);
    const step = { status: "pending", ...(replace ? {} : old), ...change };
    if (!step.description) throw Error("新建或重写的步骤需要 description。");
    if (old?.executionAttempt) {
      if (
        step.execution &&
        old.execution &&
        digest(old.execution) === digest(step.execution)
      )
        step.executionAttempt = old.executionAttempt;
      else delete step.executionAttempt;
    }
    next.set(step.id, step);
  }
  if (next.size > MAX_TASK_PLAN_ITEMS) throw Error("任务步骤过多。");
  task.steps = [...next.values()];
  if (task.schemaVersion >= 3)
    task.steps.forEach((step, i) => {
      step.dependsOn ??= i ? [task.steps[i - 1].id] : [];
    });
  if (!next.has(task.activeStepId)) delete task.activeStepId;
}

// Runtime statuses, discovered resource IDs and receipts do not change the
// work the user approved. Goal, deliverables and named steps do.
export function planDigest(task) {
  return digest({
    goal: task.goal,
    requirements: task.requirements.map(
      ({ id, description, check, operation }) => ({
        id,
        description,
        check,
        operation,
      }),
    ),
    steps: task.steps.map(
      ({
        id,
        title,
        description,
        requirementIds,
        dependsOn,
        tools,
        execution,
        operation,
      }) => ({
        id,
        title: title || description,
        description,
        requirementIds,
        dependsOn,
        tools,
        execution,
        operation,
      }),
    ),
  });
}

export function needsTaskPlan(text = "") {
  return /^(?:新任务[：:]\s*)?(?:请|请你|帮我|帮忙|麻烦你|你)?\s*(?:执行|完成|制作|生成|新建|创建|修改|修复|开发|实现|写一|整理并|处理(?:这|以下|这批)|去\s*(?:codex|waao))|(?:一批|以下|这些|所选).{0,8}待办/i.test(
    text.trim(),
  );
}

// Opt in only for self-contained questions. Project lookups, actions and
// ambiguous follow-ups keep the full task path.
export function isStandaloneQuestion(text) {
  const query = text
    .trim()
    .replace(/[。！？?!.\s]+$/u, "")
    .replace(
      /[，,。！？?!]\s*(?:请)?(?:只|仅)(?:需)?(?:回答|给出)(?:时间|结果|数字|答案|结论)(?:即可)?$/u,
      "",
    )
    .trim();
  if (/^(?:你好|您好|早上好|晚上好|谢谢|hello|hi|thanks)$/iu.test(query))
    return true;
  if (query.length > 100) return false;
  const arithmetic =
    /^[\d.(][\d.()\s]*[+*/×÷−-][\d.()\s+*/×÷−-]+(?:等于多少|是多少|=)?$/u;
  const clock =
    /^(?:[01]?\d|2[0-3])[:：][0-5]\d\s*(?:是|相当于)?(?:凌晨|上午|下午|晚上)?几点(?:钟)?$/u;
  const conversion =
    /^\d+(?:\.\d+)?\s*(?:秒|分钟|小时|天|米|厘米|千米|公里|克|千克|公斤|升|毫升)\s*(?:等于|是|有|换算成)\s*(?:多少|几)\s*(?:秒|分钟|小时|天|米|厘米|千米|公里|克|千克|公斤|升|毫升)$/u;
  if (arithmetic.test(query) || clock.test(query) || conversion.test(query))
    return true;
  // A bare concept can be defined directly. Questions about a particular
  // user's resources or live data require discovery, even if phrased "what is".
  const definition =
    /^(?:什么是|何为|(?:请)?解释一下)\s*[\p{L}\d -]+$|^[\p{L}\d -]+(?:是什么意思|指的是什么)$|^(?:what is|define)\s+[\w -]+$/iu;
  return (
    definition.test(query) &&
    !/当前|现在|最新|今天|项目|任务|画布|文件|上次|上面|刚才|这个|我的|我们|查[询看找]|搜索|联网|调用|执行|然后|保存|价格|余额|\b(?:my|our|this|latest|current|today|project|file|balance|price|weather)\b/iu.test(
      query,
    )
  );
}

export function planApproved(task) {
  return (
    task.plan?.status === "approved" && task.plan.digest === planDigest(task)
  );
}

export function reviewPlan(task) {
  if (!task.requirePlanConfirmation) return;
  if (!task.steps.length || !task.requirements.length) return;
  const signature = planDigest(task);
  if (task.plan?.digest !== signature) {
    const questionId = randomUUID();
    task.plan = {
      revision: (task.plan?.revision || 0) + 1,
      digest: signature,
      questionId,
      status: "pending",
      createdAt: Date.now(),
    };
    task.questions = task.questions.filter(
      (q) => q.kind !== "plan_confirmation",
    );
    task.questions.push({
      id: questionId,
      kind: "plan_confirmation",
      question: "确认这份任务计划后开始执行",
      reason: "确认后按卡片中的步骤连续推进。",
      options: [],
      createdAt: Date.now(),
    });
  }
  if (!planApproved(task)) {
    const completed = new Set(
      (task.activities || [])
        .filter((a) => a.kind === "tool" && a.status === "done" && a.evidenceId)
        .map((a) => a.id),
    );
    task.steps = task.steps.map((s) => ({
      ...s,
      title: s.title || s.description,
      status:
        completed.has("step:" + s.id) && s.status === "done"
          ? "done"
          : "pending",
    }));
    task.status = "waiting_plan";
    task.progress = `已拆分 ${task.steps.length} 个子任务，确认后开始执行。`;
  }
  if (task.feasibility) {
    task.plan.canConfirm = task.feasibility.ready;
    if (!task.feasibility.ready) {
      task.status = "blocked";
      task.progress = task.feasibility.issues.map((i) => i.message).join("\n");
    }
  }
}

export function acceptPlan(task, input, messageId) {
  const question = task.questions.find(
    (q) =>
      q.id === input.taskReply?.questionId && q.kind === "plan_confirmation",
  );
  if (!question) return false;
  if (task.plan?.canConfirm === false)
    throw Error("这份计划还有未解决的能力或依赖问题，请先调整计划。");
  if (
    task.plan?.questionId !== question.id ||
    task.plan.digest !== planDigest(task) ||
    (task.plan.status === "approved" && task.plan.approvedBy !== messageId)
  )
    throw Error("任务计划已经变化，请查看最新卡片后确认。");
  task.plan.status = "approved";
  task.plan.approvedBy = messageId;
  task.plan.approvedAt ||= Date.now();
  question.answer = "已确认计划并开始执行";
  question.answerMessageId = messageId;
  return true;
}
