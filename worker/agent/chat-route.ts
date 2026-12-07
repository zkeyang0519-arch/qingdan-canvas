import type { Env } from "../types";
import { body, check, json } from "../http";
import { requireSession } from "../auth";
import { sameOrigin } from "../http";
import { chatPrincipal } from "./chat-principal";

export async function chatRoute(
  request: Request,
  env: Env,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/agent/chat/")) return null;
  check(env.CHAT_ENABLED === "true", "聊天与记忆功能尚未启用。", 404);
  sameOrigin(request);
  const user = await requireSession(request, env);
  check(
    request.headers.get("X-QD-Account") === user.id,
    "账号已切换，请重新打开。",
    401,
  );
  const action = url.pathname.slice("/api/agent/chat/".length);
  if (action === "history-projects") {
    check(request.method === "GET", "方法不支持。", 405);
    const rows = await env.DB.prepare(
      `SELECT DISTINCT b.binding_id AS bindingId, b.revision AS bindingRevision,
        coalesce(nullif(json_extract(w.value,'$.name'),''), b.section_id) AS projectTitle,
        r.name AS canvasTitle FROM agent_bindings b
        JOIN rooms r ON r.id=b.canvas_id AND r.owner_id=b.owner_id
        JOIN agent_devices d ON d.runner_id=b.runner_id AND d.owner_id=b.owner_id
        JOIN json_each(d.workspaces_json) w ON json_extract(w.value,'$.workspaceId')=b.workspace_id
        WHERE b.owner_id=? AND b.enabled=1 AND d.revoked_at IS NULL
        ORDER BY canvasTitle,projectTitle,bindingId`,
    )
      .bind(user.id)
      .all();
    return json({ projects: rows.results });
  }
  check(
    [
      "state",
      "history-window",
      "annotation-source",
      "request",
      "new",
      "send",
      "select-model",
      "models",
      "cancel",
      "memory",
      "retention",
      "remember",
      "save-tasks",
      "arranged-capture",
      "arranged-connection",
    ].includes(action),
    "聊天接口不存在。",
    404,
  );
  const readOnly =
    action === "state" ||
    action === "history-window" ||
    action === "request" ||
    (action === "models" && request.method === "GET");
  check(
    (readOnly && request.method === "GET") ||
      (!readOnly && request.method === "POST"),
    "方法不支持。",
    405,
  );
  const input: Record<string, unknown> = readOnly
    ? {
        ...(action === "models" ? { action: "list" } : {}),
        ...(url.searchParams.get("requestId")
          ? { requestId: url.searchParams.get("requestId") }
          : {}),
        ...(url.searchParams.get("bindingId")
          ? { bindingId: url.searchParams.get("bindingId") }
          : {}),
        ...(url.searchParams.get("chatId")
          ? { chatId: url.searchParams.get("chatId") }
          : {}),
        ...(action === "state" && url.searchParams.has("waitForJobId")
          ? { waitForJobId: url.searchParams.get("waitForJobId") }
          : {}),
        ...(action === "history-window" && {
          messageId: url.searchParams.get("messageId"),
        }),
        ...(url.searchParams.get("bindingRevision")
          ? {
              bindingRevision: Number(url.searchParams.get("bindingRevision")),
            }
          : {}),
        ...(url.searchParams.get("beforeSequence")
          ? { beforeSequence: Number(url.searchParams.get("beforeSequence")) }
          : {}),
      }
    : await body(request, 200000);
  const principal =
    typeof input.bindingId === "string"
      ? await chatPrincipal(env, user.id, input.bindingId)
      : undefined;
  check(
    !input.bindingId ||
      (action === "state" && input.bindingRevision === undefined) ||
      input.bindingRevision === principal?.bindingRevision,
    "项目绑定已变化，请刷新后重试。",
    409,
  );
  const response = await env.AGENT_CHATS.get(
    env.AGENT_CHATS.idFromName(user.id),
  ).fetch("https://agent.internal/chat", {
    method: "POST",
    ...(action === "arranged-capture" || action === "arranged-connection"
      ? { signal: request.signal }
      : {}),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action,
      input,
      identity: { accountId: user.id, sessionHash: user.token_hash },
      principal,
    }),
  });
  const result = await response.json();
  return json(result, response.status);
}
