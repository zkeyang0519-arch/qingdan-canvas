import { z } from "zod";
import { replyChartPlainText } from "../reply-chart.mjs";

export const annotationLimit = 6;
export const annotationBudget = 12000;
const refId = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\s\x00-\x1f]+$/u);
export const annotationSchema = z
  .strictObject({
    kind: z.enum(["message", "execution", "film"]),
    sourceId: refId,
    anchorId: z.string().uuid().optional(),
    version: z.string().regex(/^[a-z0-9]+-[a-z0-9]+$/),
    start: z.number().int().min(0),
    end: z.number().int().positive(),
    note: z.string().max(1000),
  })
  .refine((r) => r.end > r.start);
export type ReplyAnnotation = z.infer<typeof annotationSchema>;
export type ResolvedAnnotation = { source: string; note: string };
export function annotationText(text: string): string {
  return replyChartPlainText(text).replace(/\r\n?/g, "\n");
}
// The digest detects stale offsets. Server authorization always uses the actual source record.
export function annotationVersion(text: string) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++)
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  return text.length.toString(36) + "-" + (hash >>> 0).toString(36);
}
export function resolveAnnotation(
  ref: ReplyAnnotation,
  content: string,
): ResolvedAnnotation {
  const text = annotationText(content);
  if (
    annotationVersion(text) !== ref.version ||
    ref.start < 0 ||
    ref.end <= ref.start ||
    ref.end > text.length
  )
    throw Error("来源已变化，请移除引用并重新选择。");
  return { source: text.slice(ref.start, ref.end), note: ref.note };
}
export function annotationsFit(
  text: string,
  refs: Pick<ReplyAnnotation, "start" | "end" | "note">[],
) {
  return (
    refs.length <= annotationLimit &&
    refs.reduce(
      (sum, r) => sum + r.end - r.start + r.note.length,
      text.length,
    ) <= annotationBudget
  );
}
export function annotationPrompt(
  text: string,
  annotations: Pick<ResolvedAnnotation, "note">[],
) {
  const notes = annotations.flatMap((r, i) =>
    r.note.trim() ? ["[" + (i + 1) + "] " + r.note.trim()] : [],
  );
  return [
    text,
    ...(notes.length ? ["我对引用内容的批注：\n" + notes.join("\n")] : []),
  ]
    .filter(Boolean)
    .join("\n\n");
}
export function filmAnnotationText(
  job: {
    input: { title: string; goal: string };
    edit: number;
    message?: string;
  },
  artifact?: { title: string; text: string } | null,
) {
  const goals: Record<string, string> = {
    draft: "初稿",
    prompt: "提示词",
    image: "图片",
    video: "视频",
  };
  return [
    job.input.title +
      " · " +
      (goals[job.input.goal] || job.input.goal) +
      " · 版本 " +
      job.edit,
    artifact?.title,
    artifact?.text || job.message,
  ]
    .filter(Boolean)
    .join("\n");
}
