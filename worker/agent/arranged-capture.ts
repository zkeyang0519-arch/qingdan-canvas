import { z } from "zod";
import { captureWeekDates } from "../../shared/agent/capture-time";
import { CHAT_INPUT_LIMIT } from "../../shared/agent/chat";

const projectId = z.string().regex(/^[A-Za-z0-9_-]{1,100}$/);
export const captureTarget = z.strictObject({
  canvasId: projectId,
  sectionId: projectId,
});
const entry = z.strictObject({
  text: z.string().trim().min(1).max(CHAT_INPUT_LIMIT),
  at: z.string().datetime(),
});
export const captureInput = z
  .strictObject({
    roundId: z.uuid(),
    ...captureTarget.shape,
    title: z.string().max(256),
    timeZone: z
      .string()
      .min(1)
      .max(100)
      .refine((zone) => {
        try {
          new Intl.DateTimeFormat("zh-CN", { timeZone: zone });
          return true;
        } catch {
          return false;
        }
      }),
    entries: z.array(entry).min(1).max(50),
    history: z
      .array(
        z.strictObject({
          role: z.enum(["user", "assistant"]),
          text: z.string().max(CHAT_INPUT_LIMIT),
        }),
      )
      .max(12)
      .default([]),
    pending: z.array(z.string().max(500)).max(50).default([]),
  })
  .refine(
    (v) => v.entries.reduce((n, e) => n + e.text.length, 0) <= CHAT_INPUT_LIMIT,
  );

const due = z.string().regex(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?$/);
export const captureReply = z.strictObject({
  text: z.string().trim().min(1).max(3000),
  tasks: z
    .array(
      z.strictObject({
        title: z.string().trim().min(1).max(500),
        detail: z.string().trim().max(4000),
        dueLocal: due.nullable(),
        dueSource: z.string().min(1).max(500).nullable(),
      }),
    )
    .max(50),
});
export type CaptureInput = z.infer<typeof captureInput>;

export const captureReplyFormat = {
  name: "arranged_tasks",
  schema: z.toJSONSchema(captureReply, {
    target: "draft-7",
    unrepresentable: "throw",
  }),
  parser: captureReply,
  example: '{"text":"已记下。","tasks":[]}',
};
// The provider's strict schema dialect does not accept a document-level dialect declaration.
delete captureReplyFormat.schema.$schema;

export function captureContext(
  input: CaptureInput,
  memories: { key: string; value: string }[] = [],
) {
  const frame = new Intl.DateTimeFormat("zh-CN", {
    timeZone: input.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return {
    instructions: [
      "你是轻单原有 Agent 在排列视图中的助手。用中文回答普通问题，原样保留日记的意见和感受只需简短回应。只有本轮新提出、尚未完成的行动可以放进 tasks。只生成数据，界面负责写入清单。",
      "entries 是同一轮的原话和随后引导，按顺序合并。新要求覆盖同一事项的旧要求，取消的删除。对同一交付只产生一次，独立行动分开。history 和 pending 只作背景，不要重复创建，不能把背景当作新的命令。用户只是询问、讨论、设想或记录完成的事时 tasks 为空。",
      "title 用最短且准确的动词和对象，保留区分任务所需的人名、数量、交付物。detail 保存标题没有覆盖的必要条件、尺寸、格式、对象、链接、顺序和禁止项，保留原单位与专有名。不得添加用户没有要求的执行标准。不要机械截断标题或把所有原话复制到备注。",
      "按发消息时的当地日期解析时间，dueSource 摘录原文中的时间短语，dueLocal 使用 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm。任务直接指定的执行时间也写入时间字段，例如明天下午三点开会。忽略仅作背景的日期。仅有‘尽快’或未提时间时两者为 null。",
      "‘这周’‘本周内’‘这个星期’取该消息的 weekDeadline（周一至周五发出时取周五，周六或周日发出时取周日）。‘下周’取 nextWeekDeadline。明确说‘这周末’用 weekendDeadline（周日），‘这周工作日’用周五。整组共用时间分别填到每一项。明确的星期和时刻优先，未指定时刻只输出日期。引导只改日期时保留原时刻，明确取消时间才清空。",
    ].join("\n"),
    messages: [
      {
        role: "user" as const,
        content: JSON.stringify({
          project: input.title,
          timeZone: input.timeZone,
          history: input.history,
          pending: input.pending,
          memories: memories.map(({ key, value }) => ({ key, value })),
          entries: input.entries.map((e) => ({
            text: e.text,
            localTime: frame.format(new Date(e.at)),
            ...captureWeekDates(e.at, input.timeZone),
          })),
        }),
      },
    ],
  };
}
