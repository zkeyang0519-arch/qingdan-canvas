import { DurableObject } from "cloudflare:workers";
import type { Env } from "./types";
import { RunnerHub as ActiveRunnerHub } from "./execution/hub";
import { AgentChatRouter as ActiveAgentChatRouter } from "./agent/chat-router";
import { agentEnabled, agentUnavailable } from "./agent-availability";

interface AgentRuntime {
  fetch(request: Request): Response | Promise<Response>;
  alarm?(): void | Promise<void>;
  webSocketMessage?(
    socket: WebSocket,
    message: string | ArrayBuffer,
  ): void | Promise<void>;
  webSocketClose?(
    socket: WebSocket,
    code: number,
    reason: string,
    wasClean: boolean,
  ): void | Promise<void>;
  webSocketError?(socket: WebSocket, error: unknown): void | Promise<void>;
}

function guardedAgent(
  Implementation: new (ctx: DurableObjectState, env: Env) => AgentRuntime,
) {
  return class extends DurableObject<Env> {
    protected active?: AgentRuntime;
    constructor(ctx: DurableObjectState, env: Env) {
      super(ctx, env);
      // Disabled deployments must leave storage, alarms and old sockets idle.
      if (agentEnabled(env)) this.active = new Implementation(ctx, env);
    }
    fetch(request: Request) {
      return this.active ? this.active.fetch(request) : agentUnavailable();
    }
    alarm() {
      return this.active?.alarm?.();
    }
    webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
      return this.active
        ? this.active.webSocketMessage?.(socket, message)
        : this.closeRetiredSocket(socket);
    }
    webSocketError(socket: WebSocket, error: unknown) {
      return this.active
        ? this.active.webSocketError?.(socket, error)
        : this.closeRetiredSocket(socket);
    }
    webSocketClose(
      socket: WebSocket,
      code: number,
      reason: string,
      wasClean: boolean,
    ) {
      return this.active?.webSocketClose?.(socket, code, reason, wasClean);
    }
    private closeRetiredSocket(socket: WebSocket) {
      try {
        socket.close(1001, "Agent is under development");
      } catch {
        /* Already closed. */
      }
    }
  };
}

// Keep deployed namespace class names and migration history unchanged.
export class RunnerHub extends guardedAgent(ActiveRunnerHub) {}
export class AgentChatRouter extends guardedAgent(ActiveAgentChatRouter) {
  piHistoryResult(
    ...args: Parameters<ActiveAgentChatRouter["piHistoryResult"]>
  ) {
    return this.active
      ? (this.active as ActiveAgentChatRouter).piHistoryResult(...args)
      : { error: "Agent 尚未在此环境开放。", status: 404 };
  }
  piHistoryCheckResult(jobId: string) {
    return this.active
      ? (this.active as ActiveAgentChatRouter).piHistoryCheckResult(jobId)
      : { error: "Agent 尚未在此环境开放。", status: 404 };
  }
  piRetentionResult(
    ...args: Parameters<ActiveAgentChatRouter["piRetentionResult"]>
  ) {
    return this.active
      ? (this.active as ActiveAgentChatRouter).piRetentionResult(...args)
      : { error: "Agent 尚未在此环境开放。", status: 404 };
  }
  executionRetentionResult(
    ...args: Parameters<ActiveAgentChatRouter["executionRetentionResult"]>
  ) {
    return this.active
      ? (this.active as ActiveAgentChatRouter).executionRetentionResult(...args)
      : { error: "Agent 尚未在此环境开放。", status: 404 };
  }
  runtimeActivityResult(
    ...args: Parameters<ActiveAgentChatRouter["runtimeActivityResult"]>
  ) {
    if (!this.active)
      return { tasks: [], unknown: ["Agent 尚未在此环境开放。"] };
    return (this.active as ActiveAgentChatRouter).runtimeActivityResult(
      ...args,
    );
  }
  piScopeResult(...args: Parameters<ActiveAgentChatRouter["piScopeResult"]>) {
    return this.active
      ? (this.active as ActiveAgentChatRouter).piScopeResult(...args)
      : { error: "Agent 尚未在此环境开放。", status: 404 };
  }
  piContextResult(jobId: string) {
    return this.active
      ? (this.active as ActiveAgentChatRouter).piContextResult(jobId)
      : { error: "Agent 尚未在此环境开放。", status: 404 };
  }
}
