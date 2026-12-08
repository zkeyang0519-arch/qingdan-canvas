import { blockText } from "../canvas/model.js";

export const version = 1;
export const factors = [
  ["方法", "有现成步骤", "调整旧方案", "探索新方案"],
  ["判断", "按规则执行", "局部取舍", "目标冲突"],
  ["经验", "经常做", "做过类似的", "第一次做"],
  ["工作类型", "一种", "两到三种", "四种及以上"],
  ["前置依赖", "各自独立", "有先后顺序", "分支或汇合"],
  ["改动联动", "仅本项", "牵动另一处", "多处联动"],
];

// Templates supply provisional evidence, never the executor's experience.
// A template is only used for personal comparisons after explicit confirmation.
export const templates = [
  ["web", "只发布网页", [0, 0, null, 1, 1, 0]],
  ["desktop", "发布 Windows 安装包", [0, 0, null, 1, 1, 1]],
  ["joint", "网页与桌面联合发布", [0, 0, null, 2, 2, 2]],
  ["gesture", "设计拖动手势", [2, 2, null, 0, 0, 0]],
  ["subtask", "开发子待办跨组拖动", [1, 2, null, 2, 2, 2]],
  ["canvas", "修改画布鼠标操作", [1, 1, null, 1, 1, 1]],
  ["rename", "按模板批量改名", [0, 0, null, 0, 0, 0]],
  ["connection", "排查助手连接", [1, 1, null, 1, 1, 0]],
  ["shoot", "协调拍摄档期", [0, 1, null, 1, 2, 1]],
  ["date", "开发截止日期识别", [1, 1, null, 1, 1, 1]],
];

export function suggestTemplate(text) {
  // Explicit negative scope wins over a matching noun. Ambiguity stays blank.
  const parts = text
    .trim()
    .split(/[，。；！？,;!？\n]/)
    .filter(Boolean);
  const negative =
    /不用|不要|不需|取消|不再|暂不|无需|不改|不发|不更新|不涉及|排除|不是|不做|别发|别改|不出/;
  const positive = parts.filter((p) => !negative.test(p)).join(" ");
  const excluded = parts.filter((p) => negative.test(p)).join(" ");
  const web = /网页|官网|网站|web\b/i;
  const desktop = /windows|桌面端|客户端|安装包|轻岛/i;
  if (
    /发布|上线|更新|构建|部署|出新包|发版|发新版|打包|只发|仅发/.test(positive)
  ) {
    const a = web.test(positive) && !web.test(excluded);
    const b = desktop.test(positive) && !desktop.test(excluded);
    if (a && b) return "joint";
    if (
      a &&
      (/只|仅/.test(positive) ||
        desktop.test(excluded) ||
        /发布|部署|上线/.test(positive))
    )
      return "web";
    if (b && (/只|仅|安装包|发布|打包/.test(positive) || web.test(excluded)))
      return "desktop";
  }
  if (
    /改名|重命名/.test(positive) &&
    /批量|统一|模板|按编号|按规则/.test(positive)
  )
    return "rename";
  if (/拖动|拖放|拖拽/.test(positive) && /设计|手势方案/.test(positive))
    return "gesture";
  if (/子任务|子待办|父待办/.test(positive) && /拖|换组|跨组/.test(positive))
    return "subtask";
  if (/画布/.test(positive) && /鼠标|中键|右键|框选|左键/.test(positive))
    return "canvas";
  if (
    /模型|助手|BYOK/i.test(positive) &&
    /排查|凭据|连不上|连接失败/.test(positive)
  )
    return "connection";
  if (/拍摄|影棚|摄影/.test(positive) && /档期|协调|时段/.test(positive))
    return "shoot";
  if (/截止|日期|时间/.test(positive) && /解析|识别/.test(positive))
    return "date";
  return "";
}

const highScore = 4;

export function rate(values) {
  const missing = values.filter((v) => v == null).length;
  if (missing >= 2) return { label: "待评估", missing };
  const min = values.reduce((a, v) => a + (v ?? 0), 0);
  const max = min + 2 * missing;
  const band = (n) => (n < 2 ? "低" : n < highScore ? "中" : "高");
  const label =
    band(min) === band(max) ? band(min) : band(min) + "至" + band(max);
  return { label, min, max, missing };
}

// An unknown factor can widen a range, but cannot qualify a task by itself.
// Complexity describes dependencies. Only personal difficulty opens the gate.
export function splitDecision({ difficulty }) {
  if (difficulty.min >= highScore) return "eligible";
  if (difficulty.min == null || difficulty.max >= highScore) return "uncertain";
  return "keep";
}

export function describeTask(task) {
  const title = blockText(task.block).trim();
  const detail = task.article ? "" : task.block.remark?.text || "";
  const text = title + "。" + detail;
  // Local change detector only. No titles, notes or conversation fragments in IndexedDB.
  const input = JSON.stringify([
    task.note.id,
    task.block.createdAt,
    text,
    task.parentKey,
  ]);
  let h1 = 2166136261,
    h2 = 5381;
  for (let i = 0; i < input.length; i++) {
    h1 = Math.imul(h1 ^ input.charCodeAt(i), 16777619);
    h2 = Math.imul(h2, 33) ^ input.charCodeAt(i);
  }
  const revision = [version, h1 >>> 0, h2 >>> 0].join(".");
  return {
    id: task.key,
    revision,
    title: title || "空白待办",
    text,
    completedAt: task.block.done ? task.block.completedAt : null,
  };
}

export function evaluateTask(text, correction) {
  const template = correction?.template ?? suggestTemplate(text);
  const base = templates.find(([key]) => key === template);
  const facts = base ? [...base[2]] : Array(6).fill(null);
  const hints = [
    [
      /按(?:照)?(?:现有|原有|既定|固定|上次的?)流程|按模板/,
      /改造现有|基于.+调整/,
      /探索新方案|从零(?:探索|设计|搭建|开发)|从头探索|没有现成(?:方案|流程|做法)/,
    ],
    [
      /完全按规则|按标准执行/,
      /局部取舍/,
      /目标冲突|相互冲突|两者取舍|需要在.{1,24}(?:和|与).{1,24}(?:权衡|取舍)/,
    ],
    [
      /我经常做|我很熟悉/,
      /我做过类似/,
      /我(?:是)?第一次(?:做|尝试|接触|负责|开发|设计|搭建)|我(?:以前|之前)?从没做过/,
    ],
    [/只做一项|只需一种/, /两种工作|三种工作/, /四种以上工作/],
    [
      /没有先后要求|各自独立|互不依赖/,
      /先.+再|等.+才(?:能|可)/,
      /都.+后才|同时满足.+才/,
    ],
    [/不影响其他|仅本项|不涉及别处/, /牵动另一处/, /多处联动|同步修改多处/],
  ];
  for (const [i, patterns] of hints.entries()) {
    const matches = patterns.flatMap((pattern, value) =>
      pattern.test(text) ? [value] : [],
    );
    if (matches.length === 1) facts[i] = matches[0];
  }
  const values = correction?.values ?? facts;
  return {
    template,
    name: base?.[1],
    values,
    confirmed: !!correction,
    difficulty: rate(values.slice(0, 3)),
    complexity: rate(values.slice(3)),
  };
}

export function personalSummary(records, template, currentId) {
  if (!template) return null;
  const similar = records
    .filter(
      (r) =>
        r.id !== currentId &&
        r.review &&
        r.correction?.template === template &&
        r.review.cause !== "scope",
    )
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  const minutes = similar
    .map((r) => r.review.active)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const m = Math.floor(minutes.length / 2);
  const median =
    minutes.length >= 5
      ? (minutes[m] + minutes[minutes.length - 1 - m]) / 2
      : null;
  const rated = similar.filter((r) => r.review.relative).slice(0, 5);
  const reconsider =
    rated.length === 5 &&
    rated.filter(
      (r) => r.review.relative === "harder" && r.review.cause === "experience",
    ).length >= 3;
  return { count: minutes.length, median, reconsider };
}
