import type { Env } from "../types";
import { requireSession } from "../auth";
import { sameOrigin, body, check, json } from "../http";
import { webAgentEnabled } from "../agent-availability";
import { chatPrincipal } from "./chat-principal";
import {
  isMcpOAuthNavigation,
  mcpCallbackPage,
} from "../../shared/agent/oauth-callback.mjs";
import { waaoMcpId } from "../../shared/agent/waao-endpoint.mjs";

export async function webMcpRoute(request: Request, env: Env) {
  const url = new URL(request.url);
  if (!webAgentEnabled(env)) return null;
  const callback =
    url.pathname === "/local/waao/callback"
      ? waaoMcpId
      : url.pathname.match(
          /^\/local\/mcp\/callback\/([a-zA-Z0-9_-]{1,100})$/,
        )?.[1];
  if (!callback && url.pathname !== "/api/agent/mcp") return null;
  if (callback)
    check(isMcpOAuthNavigation(request), "请从服务授权页返回。", 403);
  else sameOrigin(request);
  const user = await requireSession(request, env);
  const identity = { accountId: user.id, sessionHash: user.token_hash };
  const actor = env.AGENT_CHATS.get(env.AGENT_CHATS.idFromName(user.id));
  let envelope;
  if (callback)
    envelope = {
      identity,
      origin: url.origin,
      callback,
      query: Object.fromEntries(url.searchParams),
    };
  else {
    check(
      request.headers.get("X-QD-Account") === user.id,
      "登录账号已变化。",
      401,
    );
    check(["GET", "POST"].includes(request.method), "方法不支持。", 405);
    const bindingId = url.searchParams.get("bindingId");
    check(bindingId && bindingId.length <= 256, "请选择当前项目。");
    const principal = await chatPrincipal(env, user.id, bindingId);
    envelope = {
      identity,
      origin: url.origin,
      bindingId,
      principal,
      input: request.method === "POST" ? await body(request, 32000) : null,
    };
  }
  const res = await actor.fetch("https://agent.internal/web-mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(envelope),
  });
  const data = (await res.json()) as Record<string, any>;
  if (callback && res.ok)
    return mcpCallbackPage(
      data.returnTo,
      data.ready,
      callback === waaoMcpId,
      callback,
    );
  if (callback)
    return new Response("本次 MCP 授权未完成，请返回轻单的工具设置重新连接。", {
      status: res.status,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  return json(data, res.status);
}
