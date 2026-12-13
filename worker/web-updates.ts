import { agentEnabled } from "./agent-availability";
import { body, check, json } from "./http";
import type { Env } from "./types";
import { webUpdatePosts } from "./web-update-posts";

interface Status {
  created_at: string;
  update_id: string | null;
  read_at: number | null;
  shown_at: number | null;
}

export async function webUpdatesEndpoint(
  request: Request,
  env: Env,
  account: string,
) {
  const now = Date.now();
  const assistant = agentEnabled(env);
  const posts = webUpdatePosts
    .filter(
      (item) =>
        Date.parse(item.publishedAt) <= now && (!item.agent || assistant),
    )
    .map(({ withAssistant, ...item }) =>
      assistant && withAssistant ? { ...item, ...withAssistant } : item,
    );
  if (request.method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT a.created_at, u.update_id, u.read_at, u.shown_at FROM accounts a
       LEFT JOIN account_web_updates u ON u.account_id = a.id WHERE a.id = ?`,
    )
      .bind(account)
      .all<Status>();
    const joined = Date.parse(results[0].created_at);
    const status = new Map(results.map((row) => [row.update_id, row]));
    return json({
      items: posts.map((post) => {
        const saved = status.get(post.id);
        return {
          ...post,
          shown: saved?.shown_at != null,
          unread:
            post.level !== "history" &&
            joined < Date.parse(post.publishedAt) &&
            saved?.read_at == null,
        };
      }),
    });
  }
  check(request.method === "POST", "方法不支持。", 405);
  const { action, ids } = await body(request);
  check(action === "read" || action === "show", "不支持的更新操作。");
  // Never turn 'read all' into an unbounded watermark. A newer post may have
  // shipped while this tab was open.
  const valid = new Set(
    posts.filter((p) => p.level !== "history").map((p) => p.id),
  );
  check(
    Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= valid.size &&
      ids.every((id) => typeof id === "string" && valid.has(id)) &&
      new Set(ids).size === ids.length,
    "请刷新页面后再查看更新。",
  );
  // The unique account/post key arbitrates concurrent tabs. Claiming a reminder
  // cannot overwrite a read receipt. A digest covers all its constituent posts.
  const query =
    action === "show"
      ? "INSERT OR IGNORE INTO account_web_updates(account_id,update_id,shown_at) VALUES (?,?,?)"
      : `INSERT INTO account_web_updates(account_id,update_id,read_at) VALUES (?,?,?)
       ON CONFLICT(account_id,update_id) DO UPDATE SET read_at=excluded.read_at
       WHERE account_web_updates.read_at IS NULL`;
  const result = await env.DB.batch(
    ids.map((id) => env.DB.prepare(query).bind(account, id, now)),
  );
  return json({
    ok: true,
    claimed: action === "show" && result[0].meta.changes === 1,
  });
}
