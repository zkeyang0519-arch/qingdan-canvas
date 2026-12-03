import { membership } from "../auth";
import { webAgentEnabled } from "../agent-availability";
import {
  authorizeExecution,
  bindingPrincipal,
  type ExecutionPrincipal,
} from "../execution/execution-auth";
import { check, validId } from "../http";
import type { Env } from "../types";

type CanvasChatPrincipal = {
  kind: "canvas";
  ownerId: string;
  bindingId: string;
  bindingRevision: 1;
};
export type ChatPrincipal = ExecutionPrincipal | CanvasChatPrincipal;
export function isCanvasChat(p: ChatPrincipal): p is CanvasChatPrincipal {
  return "kind" in p && p.kind === "canvas";
}

// Canvas conversations belong to one signed-in member's chat namespace.
// Only device bindings can grant an execution principal.
export async function authorizeChat(env: Env, p: ChatPrincipal) {
  if (!isCanvasChat(p)) return authorizeExecution(env, p);
  const [prefix, canvasId, sectionId, ...extra] = p.bindingId.split(":");
  check(
    webAgentEnabled(env) &&
      prefix === "web" &&
      !extra.length &&
      validId(canvasId) &&
      validId(sectionId) &&
      validId(p.ownerId) &&
      p.bindingRevision === 1,
    "网页项目无效。",
    403,
  );
  await membership(env, canvasId, p.ownerId);
  return {
    binding: {
      canvas_id: canvasId,
      section_id: sectionId,
      binding_id: p.bindingId,
    },
  };
}

export async function chatPrincipal(
  env: Env,
  ownerId: string,
  bindingId: string,
): Promise<ChatPrincipal> {
  if (!bindingId.startsWith("web:"))
    return bindingPrincipal(env, ownerId, bindingId);
  const principal: CanvasChatPrincipal = {
    kind: "canvas",
    ownerId,
    bindingId,
    bindingRevision: 1,
  };
  await authorizeChat(env, principal);
  return principal;
}
