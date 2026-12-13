import { mcpRoute } from "./mcp/router";
import { runnerRoute } from "./execution/router";
import { executionRoute } from "./execution/execution-router";
import { chatRoute } from "./agent/chat-route";
import { piRoute } from "./agent/pi-route";
import { webMcpRoute } from "./agent/web-mcp-route";
import { runtimeMaintenanceRoute } from "./runtime-maintenance";
import { filmRoute } from "./agent/film-route";
import { projectSummaryRoute } from "./execution/project-summary-route";
import type { Env, Room } from "./types";
import { body, check, failure, json, sameOrigin, validId } from "./http";
import {
  digest,
  membership,
  publicRoom,
  requireSession,
  sessionEndpoint,
  token,
} from "./auth";
import { assetEndpoint } from "./assets";
import { accountEndpoint } from "./accounts";
import { readAvatar, updateAvatar } from "./avatars";
import { emailProfileEndpoint, passwordResetEndpoint } from "./email-recovery";
import { registrationRequest } from "./registration";
import { quickTasksEndpoint } from "./quick-tasks";
import { webUpdatesEndpoint } from "./web-updates";
import { desktopHandoffRoute } from "./desktop-handoff";
import {
  agentEnabled,
  agentUnavailable,
  isAgentRoute,
} from "./agent-availability";
export { CanvasRoom } from "./room";
export { RunnerHub, AgentChatRouter } from "./agent-runtime";

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    try {
      const maintenance = await runtimeMaintenanceRoute(request, env);
      if (maintenance) return maintenance;
      const desktop = await desktopHandoffRoute(request, env);
      if (desktop) return desktop;
      if (!agentEnabled(env) && isAgentRoute(new URL(request.url).pathname))
        return agentUnavailable();
      const webMcp = await webMcpRoute(request, env);
      if (webMcp) return webMcp;
      const pi = await piRoute(request, env);
      if (pi) return pi;
      const film = await filmRoute(request, env);
      if (film) return film;
      const project = await projectSummaryRoute(request, env);
      if (project) return project;
      const chat = await chatRoute(request, env);
      if (chat) return chat;
      const execution = await executionRoute(request, env, ctx);
      if (execution) return execution;
      const runner = await runnerRoute(request, env);
      if (runner) return runner;
      const mcp = await mcpRoute(request, env, ctx);
      if (mcp) return mcp;
      const url = new URL(request.url),
        path = url.pathname;
      if (!path.startsWith("/api/")) return env.ASSETS.fetch(request);
      sameOrigin(request);
      if (path === "/api/health")
        return json({
          ok: true,
          environment: env.APP_ENV,
          services: ["Workers", "Durable Objects", "D1", "R2"],
        });
      if (path === "/api/session") return await sessionEndpoint(request, env);
      if (path === "/api/auth/register/request")
        return await registrationRequest(request, env, ctx);
      if (path.startsWith("/api/auth/password-reset/"))
        return await passwordResetEndpoint(
          request,
          env,
          path.slice("/api/auth/password-reset/".length),
          ctx,
        );
      if (path.startsWith("/api/auth/"))
        return await accountEndpoint(
          request,
          env,
          path.slice("/api/auth/".length),
        );
      const user = await requireSession(request, env);
      const expectedUser =
        request.headers.get("X-QD-Account") || url.searchParams.get("account");
      check(
        !expectedUser || expectedUser === user.id,
        "账号已切换，请重新打开画布。",
        401,
      );
      if (path === "/api/profile/avatar")
        return await updateAvatar(request, env, user, ctx);
      if (path === "/api/profile/web-updates")
        return await webUpdatesEndpoint(request, env, user.id);
      const quickTasks = path.match(
        /^\/api\/profile\/quick-tasks(?:\/([a-zA-Z0-9_-]{1,100}))?$/,
      );
      if (quickTasks)
        return await quickTasksEndpoint(request, env, user.id, quickTasks[1]);
      if (
        path === "/api/profile/email" ||
        path.startsWith("/api/profile/email/")
      )
        return await emailProfileEndpoint(
          request,
          env,
          user,
          path.slice("/api/profile/email".length).replace(/^\//, ""),
        );
      const avatar = path.match(/^\/api\/avatars\/([a-zA-Z0-9_-]{1,100})$/);
      if (avatar) return await readAvatar(request, env, user, avatar[1]);
      if (path === "/api/rooms") {
        if (request.method === "GET") {
          const { results } = await env.DB.prepare(
            "SELECT r.*,m.role FROM rooms r JOIN members m ON r.id=m.room_id WHERE m.user_id=? ORDER BY r.created_at DESC",
          )
            .bind(user.id)
            .all<Room>();
          return json({ rooms: results.map(publicRoom) });
        }
        check(request.method === "POST", "方法不支持。", 405);
        const input = await body(request);
        check(
          typeof input.name === "string" &&
            input.name.trim().length > 0 &&
            input.name.trim().length <= 80,
          "画布名称需要 1–80 个字。",
        );
        const id = crypto.randomUUID(),
          invite = token(),
          date = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO rooms(id,name,owner_id,invite_hash,created_at) VALUES(?,?,?,?,?)",
          ).bind(id, input.name.trim(), user.id, await digest(invite), date),
          env.DB.prepare(
            "INSERT INTO members(room_id,user_id,role,joined_at) VALUES(?,?,?,?)",
          ).bind(id, user.id, "owner", date),
        ]);
        return json(
          {
            room: {
              id,
              name: input.name.trim(),
              createdAt: date,
              role: "owner",
            },
            invite,
          },
          201,
        );
      }
      const match = path.match(
        /^\/api\/rooms\/([a-zA-Z0-9_-]+)(?:\/(join|invite|socket|snapshot|assets|assistant-review)(?:\/([a-zA-Z0-9_-]+))?)?$/,
      );
      check(match, "接口不存在。", 404);
      const [, roomId, action, assetId] = match;
      check(validId(roomId), "画布编号无效。");
      if (!action && request.method === "DELETE") {
        const role = await env.DB.prepare(
          `SELECT role FROM members WHERE room_id=?1 AND user_id=?2
           UNION ALL SELECT 'deleted' FROM deleted_rooms WHERE room_id=?1 AND owner_id=?2`,
        )
          .bind(roomId, user.id)
          .first<string>("role");
        if (role === "deleted") return json({ deleted: true });
        check(role === "owner", "只有创建者可以删除整个项目。", 403);
        return await env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch(
          "https://room/internal/delete",
          {
            method: "DELETE",
            headers: { "X-QD-Room": roomId, "X-QD-User": user.id },
          },
        );
      }
      if (action === "join") {
        check(request.method === "POST", "方法不支持。", 405);
        const input = await body(request);
        check(
          typeof input.invite === "string" && input.invite.length <= 128,
          "邀请链接无效。",
          403,
        );
        const room = await env.DB.prepare(
          "SELECT * FROM rooms WHERE id=? AND invite_hash=?",
        )
          .bind(roomId, await digest(input.invite))
          .first<Room>();
        check(room, "邀请链接无效或已被重置。", 403);
        await env.DB.prepare(
          "INSERT OR IGNORE INTO members(room_id,user_id,role,joined_at) VALUES(?,?,?,?)",
        )
          .bind(roomId, user.id, "editor", new Date().toISOString())
          .run();
        return json({
          room: publicRoom(await membership(env, roomId, user.id)),
        });
      }
      const room = await membership(env, roomId, user.id);
      if (action === "assistant-review") {
        if (!agentEnabled(env)) return agentUnavailable();
        check(!assetId && request.method === "POST", "方法不支持。", 405);
        const input = await body(request, 4096);
        check(input.action !== "alarm", "无效操作。");
        return await env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch(
          "https://room/internal/assistant-review",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-QD-Room": roomId,
              "X-QD-User": user.id,
            },
            body: JSON.stringify(input),
          },
        );
      }
      if (action === "invite") {
        check(request.method === "POST", "方法不支持。", 405);
        check(room.role === "owner", "只有创建者可以生成或重置邀请。", 403);
        const invite = token();
        await env.DB.prepare("UPDATE rooms SET invite_hash=? WHERE id=?")
          .bind(await digest(invite), roomId)
          .run();
        return json({ invite });
      }
      if (action === "assets") {
        check(validId(assetId), "图片编号无效。");
        return await assetEndpoint(request, env, roomId, assetId);
      }
      if (action === "socket" || action === "snapshot") {
        check(request.method === "GET", "方法不支持。", 405);
        if (action === "socket")
          check(
            request.headers.get("Upgrade")?.toLowerCase() === "websocket",
            "需要 WebSocket 连接。",
            426,
          );
        const forwarded = new Request(request);
        forwarded.headers.set("X-QD-Room", roomId);
        forwarded.headers.set("X-QD-User", user.id);
        forwarded.headers.set("X-QD-Name", encodeURIComponent(user.name));
        forwarded.headers.set("X-QD-Expires", String(user.expires_at));
        forwarded.headers.set("X-QD-Session", user.token_hash);
        forwarded.headers.set(
          "X-QD-Task-Authors",
          url.searchParams.get("authors") === "1" ? "1" : "0",
        );
        return await env.ROOMS.get(env.ROOMS.idFromName(roomId)).fetch(
          forwarded,
        );
      }
      if (!action && request.method === "PATCH") {
        check(room.role === "owner", "只有创建者可以修改项目名称。", 403);
        const input = await body(request);
        check(
          typeof input.name === "string" &&
            input.name.trim().length > 0 &&
            input.name.trim().length <= 80,
          "项目名称需要 1–80 个字。",
        );
        const name = input.name.trim();
        await env.DB.prepare("UPDATE rooms SET name=? WHERE id=?")
          .bind(name, roomId)
          .run();
        return json({ room: publicRoom({ ...room, name }) });
      }
      check(request.method === "GET", "方法不支持。", 405);
      return json({ room: publicRoom(room) });
    } catch (error) {
      return failure(error);
    }
  },
} satisfies ExportedHandler<Env>;
