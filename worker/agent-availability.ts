import type { Env } from "./types";
import { json } from "./http";

type AgentEnvironment = Pick<Env, "APP_ENV" | "WEB_AGENT_ENABLED">;

export function webAgentEnabled(env: AgentEnvironment) {
  return env.APP_ENV === "production" && env.WEB_AGENT_ENABLED === "true";
}

export function agentEnabled(env: AgentEnvironment) {
  return (
    env.APP_ENV === "local" || env.APP_ENV === "test" || webAgentEnabled(env)
  );
}

export function sessionFeatures(env: AgentEnvironment, signedIn = true) {
  if (webAgentEnabled(env))
    return signedIn ? { agent: true, webAgent: true } : { agent: false };
  return { agent: agentEnabled(env) };
}

export function isAgentRoute(path: string) {
  return (
    /^\/api\/(agent|runner)(\/|$)/.test(path) ||
    /^\/executor-mcp(\/|$)/.test(path)
  );
}

export function agentUnavailable() {
  return json(
    {
      error: "Agent 正在开发中，暂时无法使用。",
      code: "AGENT_UNDER_DEVELOPMENT",
    },
    503,
  );
}
