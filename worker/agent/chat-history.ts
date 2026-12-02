import { z } from "zod";
import { check } from "../http";
import {
  visibleMessagesCte,
  type ChatMessage,
  type ChatProvenance,
} from "./chat-store";
import type { ExecutionPrincipal } from "../execution/execution-auth";
import { canonicalJson } from "../mcp/room-storage";

const id = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x20\x7f]+$/);
export const historyScopeSchema = z
  .strictObject({
    bindings: z
      .array(
        z.strictObject({
          bindingId: id,
          bindingRevision: z.number().int().positive().safe(),
        }),
      )
      .min(1)
      .max(12),
  })
  .refine(
    (s) =>
      new Set(s.bindings.map((b) => b.bindingId)).size === s.bindings.length,
  );
export type HistoryScope = z.infer<typeof historyScopeSchema>;
const day = /^\d{4}-\d{2}-\d{2}$/;
const date = z
  .string()
  .refine((s) =>
    day.test(s)
      ? !isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
      : /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(s) &&
        !isNaN(Date.parse(s)),
  );
export const historyRequest = z.discriminatedUnion("action", [
  z.strictObject({
    jobId: id,
    action: z.literal("search"),
    query: z.string().trim().min(1).max(160),
    bindingId: id.optional(),
    chatId: id.optional(),
    dateFrom: date.optional(),
    dateTo: date.optional(),
    cursor: id.optional(),
    limit: z.number().int().min(1).max(12).optional(),
  }),
  z.strictObject({
    jobId: id,
    action: z.literal("read"),
    bindingId: id,
    chatId: id,
    messageId: id,
    offset: z.number().int().min(0).max(64000).optional(),
  }),
]);
export type HistoryRequest = z.infer<typeof historyRequest>;
export type HistorySource = {
  bindingId: string;
  bindingRevision: number;
  chatId: string;
  messageId: string;
  sequence: number;
  role: "user" | "assistant";
  createdAt: string;
  threadTitle: string;
  projectTitle: string;
};
export type HistoryDisclosure = {
  source: HistorySource;
  principal: ExecutionPrincipal;
  titleMessageId?: string;
  project?: ChatProvenance["project"];
};
type SearchRequest = Extract<HistoryRequest, { action: "search" }>;
function instant(s: string | undefined, to: boolean) {
  if (!s) return undefined;
  if (!day.test(s)) return new Date(s).toISOString();
  return new Date(
    Date.parse(s + "T00:00:00+08:00") + (to ? 86400000 : 0),
  ).toISOString();
}
export class HistoryLedger {
  constructor(private sql: SqlStorage) {}
  refs(subject: string): HistoryDisclosure[] {
    return this.sql
      .exec<{ value: string }>(
        "SELECT value FROM agent_chat_history_refs WHERE subject=? ORDER BY rowid",
        subject,
      )
      .toArray()
      .map((r) => JSON.parse(r.value));
  }
  citations(jobId: string): HistorySource[] {
    return this.sql
      .exec<{ value: string }>(
        "SELECT value FROM agent_chat_history_refs WHERE citation_job=? ORDER BY rowid",
        jobId,
      )
      .toArray()
      .map((r) => (JSON.parse(r.value) as HistoryDisclosure).source);
  }
  record(
    subject: string,
    jobId: string,
    refs: HistoryDisclosure[],
    citedIds: string[] = [],
  ) {
    for (const ref of refs)
      this.sql.exec(
        "INSERT INTO agent_chat_history_refs(subject,source,value,citation_job) VALUES(?,?,?,?) ON CONFLICT(subject,source) DO UPDATE SET citation_job=COALESCE(excluded.citation_job,agent_chat_history_refs.citation_job)",
        subject,
        ref.source.messageId,
        JSON.stringify(ref),
        citedIds.includes(ref.source.messageId) ? jobId : null,
      );
  }
  window(bindingId: string, chatId: string, sequence: number) {
    return this.sql
      .exec<{ id: string }>(
        "SELECT id FROM agent_chat_messages WHERE binding_id=? AND chat_id=? AND sequence BETWEEN ? AND ? ORDER BY sequence",
        bindingId,
        chatId,
        sequence - 1,
        sequence + 1,
      )
      .toArray()
      .map((r) => r.id);
  }
  title(message: ChatMessage) {
    return this.sql
      .exec<{ title: string; firstId: string | null }>(
        "SELECT title,(SELECT id FROM agent_chat_messages WHERE chat_id=t.id ORDER BY sequence LIMIT 1) AS firstId FROM agent_chat_threads t WHERE t.id=? AND t.binding_id=?",
        message.chatId,
        message.bindingId,
      )
      .toArray()[0];
  }
  async search(
    q: SearchRequest,
    bindings: string[],
    currentMessageId: string,
    allow: (
      b: string,
      c: string,
      id: string,
    ) => Promise<{
      m: ChatMessage;
      ref: HistoryDisclosure;
      parents?: HistoryDisclosure[];
    } | null>,
  ) {
    const from = instant(q.dateFrom, false),
      to = instant(q.dateTo, true);
    check(!from || !to || from < to, "日期区间无效。");
    const fingerprint = canonicalJson([
      q.jobId,
      q.query,
      bindings,
      q.chatId ?? null,
      from ?? null,
      to ?? null,
    ]);
    let boundary = Number.MAX_SAFE_INTEGER;
    if (q.cursor) {
      const prev = this.sql
        .exec<{ fingerprint: string; boundary: number }>(
          "SELECT fingerprint,boundary FROM agent_chat_history_cursors WHERE id=?",
          q.cursor,
        )
        .toArray()[0];
      check(prev?.fingerprint === fingerprint, "历史搜索游标已失效。", 409);
      boundary = prev.boundary;
    }
    const filters = [
      "binding_id IN (SELECT value FROM json_each(?))",
      "id!=?",
      "rowid<?",
      "id NOT IN (SELECT id FROM hidden)",
      "COALESCE(json_extract(provenance,'$.kind'),'') != 'cancelled_reply'",
    ];
    const values: (string | number)[] = [
      JSON.stringify(bindings),
      currentMessageId,
      boundary,
    ];
    if (q.chatId) {
      filters.push("chat_id=?");
      values.push(q.chatId);
    }
    if (from) {
      filters.push("created_at>=?");
      values.push(from);
    }
    if (to) {
      filters.push("created_at<?");
      values.push(to);
    }
    const terms = q.query.toLowerCase().split(/\s+/u);
    for (const term of terms) {
      filters.push("instr(lower(text),?)>0");
      values.push(term);
    }
    const query =
      visibleMessagesCte +
      " SELECT rowid AS n,binding_id,chat_id,id FROM agent_chat_messages WHERE " +
      filters.join(" AND ") +
      " ORDER BY rowid DESC LIMIT 48";
    const items: (HistorySource & { snippet: string })[] = [],
      shortOriginals: { source: HistorySource; text: string }[] = [],
      refs: HistoryDisclosure[] = [];
    let lastVisible = boundary,
      more = false;
    const limit = q.limit ?? 6;
    while (!more) {
      values[2] = boundary;
      const rows = this.sql
        .exec<{ n: number; binding_id: string; chat_id: string; id: string }>(
          query,
          ...values,
        )
        .toArray();
      for (const row of rows) {
        boundary = row.n;
        const hit = await allow(row.binding_id, row.chat_id, row.id);
        if (!hit) continue;
        if (items.length === limit) {
          more = true;
          break;
        }
        const pos = Math.max(
          0,
          hit.m.text.toLowerCase().indexOf(terms[0]) - 48,
        );
        items.push({
          ...hit.ref.source,
          snippet: hit.m.text.slice(pos, pos + 220),
        });
        if (
          !q.cursor &&
          items.length <= 3 &&
          hit.m.text.trim() &&
          hit.m.text.length <= 600
        )
          shortOriginals.push({ source: hit.ref.source, text: hit.m.text });
        refs.push(hit.ref, ...(hit.parents ?? []));
        lastVisible = row.n;
      }
      if (rows.length < 48) break;
    }
    let nextCursor: string | null = null;
    if (more) {
      nextCursor = crypto.randomUUID();
      this.sql.exec(
        "INSERT INTO agent_chat_history_cursors(id,job_id,fingerprint,boundary) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM agent_chat_jobs WHERE id=? AND status IN ('queued','running'))",
        nextCursor,
        q.jobId,
        fingerprint,
        lastVisible,
        q.jobId,
      );
    }
    // Only attach the complete small result set. A large or paginated search
    // keeps its original snippet/read workflow and never cites unread rows.
    const verifiedOriginals =
      !more &&
      shortOriginals.length === items.length &&
      shortOriginals.reduce((n, o) => n + o.text.length, 0) <= 1200
        ? shortOriginals
        : [];
    return { items, refs, nextCursor, verifiedOriginals };
  }
}
