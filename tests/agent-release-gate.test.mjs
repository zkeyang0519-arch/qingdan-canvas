import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { build } from "esbuild";
const { Miniflare, Log, LogLevel, convertV4MiniflareOptions } = createRequire(
  new URL("../node_modules/wrangler/package.json", import.meta.url),
)("miniflare");

async function fixture(t, environment, { webAgent = false, remote } = {}) {
  await mkdir(".tmp", { recursive: true });
  const directory = await mkdtemp(path.resolve(".tmp/agent-release-gate-"));
  const probes = `
    import app, {RunnerHub, AgentChatRouter} from './worker/index';
    const probe = Base => class extends Base {
      async fetch(request) {
        const action = new URL(request.url).pathname;
        if (action === '/alarm') { await this.alarm(); return Response.json({ok:true}); }
        if (action === '/tables') return Response.json([...this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'agent_%'")]);
        if (action === '/socket') {
          const closed = [], socket = {close: code => closed.push(code)};
          await this.webSocketMessage(socket, '{}'); await this.webSocketError(socket); await this.webSocketClose(socket);
          return Response.json(closed);
        }
        return super.fetch(request);
      }
    };
    export { CanvasRoom } from './worker/index';
    export class ProbeRunner extends probe(RunnerHub) {}
    export class ProbeChat extends probe(AgentChatRouter) {}
    export default {fetch(request, env, ctx) {
      // dispatchFetch uses a fetch client; emulate a real top-level OAuth return.
      if(request.headers.get('x-fixture-navigation')==='1'){
        const headers=new Headers(request.headers);headers.delete('x-fixture-navigation');headers.set('sec-fetch-mode','navigate');headers.set('sec-fetch-dest','document');headers.set('sec-fetch-site','cross-site');
        request=new Request(request,{headers});
      }
      const match = new URL(request.url).pathname.match(/^\\/__probe\\/(hub|chat)\\/(.+)$/);
      if (match) { const ns=match[1]==='hub'?env.RUNNER_HUBS:env.AGENT_CHATS;return ns.get(ns.idFromName('probe')).fetch('https://actor/'+match[2]); }
      return app.fetch(request,env,ctx);
    }};
  `;
  await build({
    stdin: { contents: probes, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    platform: "neutral",
    mainFields: ["module", "main"],
    conditions: ["workerd", "browser"],
    format: "esm",
    external: ["node:*", "cloudflare:*"],
    outfile: path.join(directory, "worker.mjs"),
    logLevel: "silent",
  });
  const options = convertV4MiniflareOptions({
    name: "agent-release-gate",
    port: 0,
    inspectorPort: 0,
    scriptPath: path.join(directory, "worker.mjs"),
    modules: true,
    compatibilityDate: "2026-10-19",
    compatibilityFlags: ["nodejs_compat"],
    cf: false,
    log: new Log(LogLevel.ERROR),
    d1Databases: ["DB"],
    durableObjects: {
      ROOMS: { className: "CanvasRoom", useSQLite: true },
      RUNNER_HUBS: { className: "ProbeRunner", useSQLite: true },
      AGENT_CHATS: { className: "ProbeChat", useSQLite: true },
    },
    bindings: {
      APP_ENV: environment,
      WEB_AGENT_ENABLED: String(webAgent),
      WEB_MCP_CREDENTIAL_KEY: Buffer.alloc(32, 0x19).toString("base64"),
      RUNNER_ENABLED: "true",
      CHAT_ENABLED: "true",
      EXECUTION_ENABLED: "true",
      PROJECT_SUMMARY_ENABLED: "true",
      BATCH_QUEUE_ENABLED: "true",
    },
    outboundService: async (req) => {
      if (remote) {
        const response = await remote(req);
        if (response) return response;
      }
      if (
        webAgent &&
        req.url === "https://model.example/v1/chat/completions" &&
        req.headers.get("Authorization") === "Bearer fixture-key"
      )
        return Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  text: "已整理待办",
                  tasks: [
                    {
                      text: "测试网页项目",
                      instruction: "检查回复",
                      acceptance: "看到真实待办",
                    },
                  ],
                  memories: [],
                }),
              },
              finish_reason: "stop",
            },
          ],
        });
      return new Response("External network disabled", { status: 503 });
    },
  });
  Object.assign(options, {
    isolatedResourcePersistencePath: path.join(directory, "isolated"),
    resourcePersistencePath: path.join(directory, "state"),
    unsafeEnableSharedStorage: true,
    unsafeDevRegistryPath: path.join(directory, "registry"),
  });
  const mf = new Miniflare(options);
  t.after(async () => {
    await mf.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const request = (pathname, init) =>
    mf.dispatchFetch("https://release.invalid" + pathname, init);
  if (webAgent) {
    const db = await mf.getD1Database("DB");
    for (const file of (await readdir("migrations"))
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      const sql = (
        await readFile(path.join("migrations", file), "utf8")
      ).replace(/^--.*$/gm, "");
      await db.batch(
        sql
          .split(";")
          .filter((part) => part.trim())
          .map((part) => db.prepare(part)),
      );
    }
    for (const [id, raw] of [
      ["alice", "a"],
      ["bob", "b"],
      ["editor", "e"],
    ]) {
      await db.batch([
        db
          .prepare(
            "INSERT INTO accounts(id,username,name,password_hash,created_at) VALUES(?,?,?,'fixture','2026')",
          )
          .bind(id, id, id),
        db
          .prepare("INSERT INTO account_sessions VALUES(?,?,?)")
          .bind(
            createHash("sha256").update(raw.repeat(64)).digest("hex"),
            id,
            Date.now() + 600000,
          ),
      ]);
    }
    await db.batch([
      db.prepare(
        "INSERT INTO rooms VALUES('canvas','Canvas','alice','invite','2026')",
      ),
      db.prepare(
        "INSERT INTO members VALUES('canvas','alice','owner','2026'),('canvas','editor','editor','2026')",
      ),
    ]);
  }
  return request;
}

test("官网登录后免设备完成对话并保存待办，执行授权仍需绑定设备", async (t) => {
  const request = await fixture(t, "production", { webAgent: true });
  const call = (path, input, user = "alice") =>
    request(path, {
      method: input ? "POST" : "GET",
      headers: {
        Cookie: "qd_session=" + user[0].repeat(64),
        "X-QD-Account": user,
        ...(input
          ? {
              Origin: "https://release.invalid",
              "Content-Type": "application/json",
            }
          : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
  assert.deepEqual((await (await request("/api/session")).json()).features, {
    agent: false,
  });
  assert.deepEqual((await (await call("/api/session")).json()).features, {
    agent: true,
    webAgent: true,
  });
  assert.equal((await request("/api/agent/chat/state")).status, 401);
  assert.equal((await call("/api/agent/devices")).status, 200);
  const paired = await call("/api/agent/devices/pairings", {});
  assert.equal(paired.status, 200);
  const { pairingCode } = await paired.json();
  const runnerId = crypto.randomUUID();
  const device = await request("/api/runner/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      pairingCode,
      runnerId,
      expectedOwnerId: "alice",
      deviceName: "测试执行电脑",
      secretHash: createHash("sha256")
        .update("test-device-secret")
        .digest("hex"),
    }),
  });
  assert.equal(device.status, 200, await device.clone().text());
  const ticketRoute = "/api/agent/devices/workspace-picker-ticket";
  const opHash = createHash("sha256")
    .update('{"kind":"open","mode":"projects"}')
    .digest("hex");
  const issue = () => call(ticketRoute, { runnerId, digest: opHash });
  const redeem = (ticket, changes = {}) =>
    request("/api/runner/workspace-picker/redeem", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ownerId: "alice",
        runnerId,
        ticket,
        digest: opHash,
        ...changes,
      }),
    });
  assert.equal(
    (await call(ticketRoute, { runnerId, digest: opHash }, "bob")).status,
    403,
  );
  const issued = await issue();
  assert.equal(issued.status, 200, await issued.clone().text());
  const { ticket } = await issued.json();
  assert.equal((await redeem(ticket, { digest: "f".repeat(64) })).status, 403);
  assert.equal((await redeem(ticket, { ownerId: "bob" })).status, 403);
  assert.deepEqual(
    (await Promise.all([redeem(ticket), redeem(ticket)]))
      .map((r) => r.status)
      .sort(),
    [200, 403],
  );
  const revokeTicket = (await (await issue()).json()).ticket;
  assert.deepEqual(
    (await (await call("/api/agent/devices", undefined, "bob")).json()).devices,
    [],
  );
  assert.equal(
    (await call("/api/agent/devices/" + runnerId + "/revoke", {}, "bob"))
      .status,
    404,
  );
  assert.equal(
    (await call("/api/agent/devices/" + runnerId + "/revoke", {})).status,
    200,
  );
  assert.equal((await redeem(revokeTicket)).status, 403);
  const scope = { bindingId: "web:canvas:ungrouped", bindingRevision: 1 };
  const statePath =
    "/api/agent/chat/state?bindingId=" + encodeURIComponent(scope.bindingId);
  assert.equal((await call(statePath, undefined, "bob")).status, 403);
  assert.equal(
    (
      await call(
        "/api/agent/execution/runs?bindingId=" +
          encodeURIComponent(scope.bindingId),
      )
    ).status,
    403,
  );
  const models = await call("/api/agent/chat/models", {
    action: "add",
    service: "测试模型",
    model: "fixture",
    baseUrl: "https://model.example/v1",
    apiKey: "fixture-key",
    apiFormat: "chat_completions",
  });
  assert.equal(models.status, 200, await models.clone().text());
  const { profiles } = await models.json();
  const modelProfileId = profiles.find((p) => p.service === "测试模型").id;
  const input = {
    ...scope,
    requestId: "website-send",
    modelProfileId,
    text: "请整理待办",
  };
  const sent = await call("/api/agent/chat/send", input);
  assert.equal(sent.status, 202, await sent.clone().text());
  const { thread, job } = await sent.json();
  const state = async () => {
    const response = await call(
      statePath +
        "&bindingRevision=1&chatId=" +
        thread.id +
        "&waitForJobId=" +
        job.id,
    );
    assert.equal(response.status, 200, await response.clone().text());
    return response.json();
  };
  let snapshot = await state();
  for (
    let n = 0;
    n < 30 && ["running", "queued"].includes(snapshot.job?.status);
    n++
  ) {
    await new Promise((r) => setTimeout(r, 50));
    snapshot = await state();
  }
  assert.equal(snapshot.job?.status, "succeeded", JSON.stringify(snapshot.job));
  const reply = snapshot.messages.find((m) => m.role === "assistant");
  assert.equal(reply.text, "已整理待办");
  const editorState = await call(statePath, undefined, "editor");
  assert.equal(editorState.status, 200);
  assert.deepEqual((await editorState.json()).threads, []);
  const bindingsPath =
    "/api/agent/bindings?canvasId=canvas&sectionId=ungrouped";
  assert.deepEqual(
    await (await call(bindingsPath, undefined, "editor")).json(),
    { binding: null },
  );
  assert.equal((await call(bindingsPath, undefined, "bob")).status, 403);
  const editorModels = await call(
    "/api/agent/chat/models",
    undefined,
    "editor",
  );
  assert.ok(
    !(await editorModels.json()).profiles.some(
      (profile) => profile.id === modelProfileId,
    ),
  );
  const save = {
    ...scope,
    requestId: "website-save",
    chatId: thread.id,
    messageId: reply.id,
    tasks: reply.tasks,
  };
  const saved = await call("/api/agent/chat/save-tasks", save);
  assert.equal(saved.status, 200, await saved.clone().text());
  const receipt = await saved.json();
  assert.equal(receipt.taskIds.length, 1);
  assert.equal(
    (await (await call("/api/agent/chat/save-tasks", save)).json()).operationId,
    receipt.operationId,
  );
  assert.equal(
    (await (await call("/api/agent/chat/send", input)).json()).job.id,
    job.id,
  );
  assert.equal((await call("/api/agent/chat/send", input, "bob")).status, 403);
});

for (const environment of ["production", "preview"])
  test(
    `${environment} with the web release disabled rejects Agent routes even when individual flags are enabled`,
    { timeout: 45000 },
    async (t) => {
      const request = await fixture(t, environment);
      for (const pathname of [
        "/api/agent",
        "/api/agent/devices",
        "/api/agent/chat/send",
        "/api/agent/project/summary",
        "/api/agent/execution/tools",
        "/api/runner/connect",
        "/api/runner/execution/complete",
        "/executor-mcp",
      ]) {
        for (const method of ["GET", "POST"]) {
          const response = await request(pathname + "?agent=enabled", {
            method,
          });
          assert.equal(response.status, 503, `${method} ${pathname}`);
          assert.match((await response.json()).error, /正在开发中/);
        }
      }
      const session = await (await request("/api/session")).json();
      assert.equal(session.features.agent, false);
    },
  );

test(
  "disabled production Agent namespaces remain inert for requests, alarms and old sockets",
  { timeout: 45000 },
  async (t) => {
    const request = await fixture(t, "production");
    for (const actor of ["hub", "chat"]) {
      assert.equal((await request(`/__probe/${actor}/request`)).status, 503);
      assert.equal((await request(`/__probe/${actor}/alarm`)).status, 200);
      assert.deepEqual(
        await (await request(`/__probe/${actor}/tables`)).json(),
        [],
      );
    }
    assert.deepEqual(
      await (await request("/__probe/hub/socket")).json(),
      [1001, 1001],
    );
  },
);

test(
  "local development advertises Agent and retains authenticated routes and active namespace implementations",
  { timeout: 45000 },
  async (t) => {
    const request = await fixture(t, "local");
    const session = await (await request("/api/session")).json();
    assert.equal(session.features.agent, true);
    assert.equal((await request("/api/agent/devices")).status, 401);
    assert.ok(
      (await (await request("/__probe/chat/tables")).json()).length > 0,
    );
  },
);
test("官网 MCP 按账号授权 WAAO、隔离项目选择并由聊天实际调用远程工具", async (t) => {
  const issuer = "https://account.poppin.cn",
    waao = "https://www.waao.studio/api/mcp",
    tools = "https://tools.example/mcp";
  let actual = 0,
    verified = 0,
    challenge = "",
    planCalls = 0;
  const request = await fixture(t, "production", {
    webAgent: true,
    remote: async (req) => {
      const u = new URL(req.url);
      if (
        u.origin === "https://www.waao.studio" &&
        u.pathname.startsWith("/.well-known/")
      )
        return Response.json({
          resource: waao,
          authorization_servers: [issuer],
          scopes_supported: ["read", "canvas:write", "generate"],
        });
      if (u.origin === issuer) {
        if (u.pathname.startsWith("/.well-known/"))
          return Response.json({
            issuer,
            authorization_endpoint: issuer + "/authorize",
            token_endpoint: issuer + "/token",
            registration_endpoint: issuer + "/register",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
            token_endpoint_auth_methods_supported: ["none"],
            authorization_response_iss_parameter_supported: true,
          });
        if (u.pathname === "/register") {
          const meta = await req.json();
          assert.deepEqual(meta.redirect_uris, [
            "https://release.invalid/local/waao/callback",
          ]);
          return Response.json(
            { ...meta, client_id: "web-client" },
            { status: 201 },
          );
        }
        if (u.pathname === "/token") {
          const form = await req.formData();
          assert.equal(form.get("code"), "qa-code");
          assert.equal(
            createHash("sha256")
              .update(form.get("code_verifier"))
              .digest("base64url"),
            challenge,
          );
          return Response.json({
            access_token: "private-oauth-qa",
            token_type: "Bearer",
            expires_in: 3600,
            refresh_token: "private-refresh-qa",
          });
        }
      }
      if (req.url === "https://login-tools.example/mcp")
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate":
              'Bearer resource_metadata="https://login-tools.example/.well-known/oauth-protected-resource/mcp"',
          },
        });
      if (req.url === waao || req.url === tools) {
        if (
          req.headers.get("Authorization") !==
          "Bearer " +
            (req.url === waao ? "private-oauth-qa" : "private-tools-qa")
        )
          return new Response("auth", { status: 401 });
        if (req.method !== "POST") return new Response(null, { status: 405 });
        const m = await req.json();
        const result = (v) =>
          Response.json({ jsonrpc: "2.0", id: m.id, result: v });
        if (m.method === "initialize")
          return result({
            protocolVersion: m.params.protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "mock", version: "1" },
          });
        if (m.method.startsWith("notifications/"))
          return new Response(null, { status: 202 });
        if (m.method === "tools/list")
          return result({
            tools: (req.url === waao
              ? ["account_get", "project_list"]
              : ["read_note"]
            ).map((name) => ({
              name,
              inputSchema: { type: "object", properties: {} },
              annotations: { readOnlyHint: true },
            })),
          });
        assert.equal(m.method, "tools/call");
        if (m.params.name === "account_get") {
          verified++;
          return result({
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  user_id: "waao-alice",
                  client_id: "web-client",
                  display_name: "验收账号",
                }),
              },
            ],
          });
        }
        if (req.url === tools) {
          assert.equal(m.params.name, "read_note");
          return result({ content: [{ type: "text", text: "网页笔记-25" }] });
        }
        assert.equal(m.params.name, "project_list");
        actual++;
        return result({ content: [{ type: "text", text: "项目 莲花-819" }] });
      }
      if (req.url === "https://model.example/v1/responses") {
        const p = await req.json();
        const result = (output) =>
          Response.json({
            status: "completed",
            output,
            usage: { input_tokens: 10, output_tokens: 3 },
          });
        if (p.tools) {
          const tool = p.tools.find((t) =>
            t.description.includes(" / read_note"),
          );
          assert.ok(tool);
          if (!p.input.some((m) => m.type === "function_call_output"))
            return result([
              {
                type: "function_call",
                call_id: "qa-responses-id",
                name: tool.name,
                arguments: "{}",
              },
            ]);
          return result([]);
        }
        assert.ok(
          p.input.some(
            (m) =>
              typeof m.content === "string" &&
              m.content.includes("网页笔记-25"),
          ),
        );
        return result([
          {
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: JSON.stringify({
                  text: "网页笔记-25",
                  tasks: [],
                  memories: [],
                }),
              },
            ],
          },
        ]);
      }
      if (req.url === "https://model.example/v1/chat/completions") {
        const p = await req.json();
        if (p.tools) {
          planCalls++;
          const found = p.messages.some((m) => m.role === "tool");
          const tool = p.tools.find((t) =>
            t.function.description.includes(" / project_list"),
          );
          assert.ok(tool);
          return Response.json({
            choices: [
              found
                ? {
                    message: { role: "assistant", content: "完成" },
                    finish_reason: "stop",
                  }
                : {
                    message: {
                      role: "assistant",
                      content: null,
                      tool_calls: [
                        {
                          id: "call-ui",
                          type: "function",
                          function: {
                            name: tool.function.name,
                            arguments: "{}",
                          },
                        },
                      ],
                    },
                    finish_reason: "tool_calls",
                  },
            ],
          });
        }
        const received = p.messages.some((m) => m.content.includes("莲花-819"));
        return Response.json({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({
                  text: received ? "莲花-819" : "未调用",
                  tasks: [],
                  memories: [],
                }),
              },
              finish_reason: "stop",
            },
          ],
        });
      }
    },
  });
  const bindingId = "web:canvas:ungrouped",
    base = "/api/agent/mcp?bindingId=" + encodeURIComponent(bindingId);
  async function call(url, input, user = "alice") {
    const r = await request(url, {
      method: input ? "POST" : "GET",
      headers: {
        Cookie: "qd_session=" + user[0].repeat(64),
        "X-QD-Account": user,
        ...(input
          ? {
              Origin: "https://release.invalid",
              "Content-Type": "application/json",
            }
          : {}),
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
    });
    const v = await r.json();
    assert.ok(r.ok, JSON.stringify(v));
    return v;
  }
  assert.equal((await request(base)).status, 401);
  const built = (await call(base)).servers.find((s) => s.id === "builtin-waao");
  const needsLogin = await call(base, {
    action: "add",
    name: "登录服务",
    url: "https://login-tools.example/mcp",
    authMode: "auto",
  });
  assert.equal(
    needsLogin.servers.find((s) => s.id === needsLogin.id)?.status,
    "authorization",
  );
  await call(base, { action: "remove", id: needsLogin.id });
  assert.equal(built.status, "authorization");
  const login = await call(base, {
    action: "login",
    id: built.id,
    returnTo: "/app?room=canvas",
  });
  const authUrl = new URL(login.url);
  assert.equal(authUrl.origin, issuer);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
  challenge = authUrl.searchParams.get("code_challenge");
  const cb = new URL(authUrl.searchParams.get("redirect_uri"));
  cb.searchParams.set("state", authUrl.searchParams.get("state"));
  cb.searchParams.set("code", "qa-code");
  cb.searchParams.set("iss", issuer);
  const finish = (raw, user) =>
    request(raw, {
      headers: {
        Cookie: "qd_session=" + user[0].repeat(64),
        "x-fixture-navigation": "1",
      },
    });
  const wrong = await finish(cb.pathname + cb.search, "editor");
  assert.equal(wrong.status, 409, await wrong.clone().text());
  let completed = await finish(cb.pathname + cb.search, "alice");
  assert.equal(completed.status, 200, await completed.clone().text());
  assert.equal(verified, 1);
  assert.equal((await finish(cb.pathname + cb.search, "alice")).status, 409);
  const on = await call(base, {
    action: "service",
    id: built.id,
    enabled: true,
  });
  assert.equal(on.servers[0].authorization.accountLabel, "验收账号");
  const add = await call(base, {
    action: "add",
    name: "知识库",
    url: tools,
    authMode: "token",
    token: "private-tools-qa",
    integrationKind: "tool",
  });
  assert.ok(!add.error, add.error);
  const generic = add.servers.find((s) => s.name === "知识库");
  assert.equal(generic.status, "ready");
  assert.equal(generic.tools[0].name, "read_note");
  assert.ok(!JSON.stringify(add).includes("private-"));
  await call(base, { action: "select", id: generic.id, tools: ["read_note"] });
  assert.equal(
    (await call(base + "&unused=1", undefined, "editor")).servers.length,
    1,
  );
  assert.equal(
    (await call("/api/agent/mcp?bindingId=web:canvas:other")).servers[0]
      .enabled,
    false,
  );
  const model = await call("/api/agent/chat/models", {
    action: "add",
    service: "模型",
    model: "qa",
    baseUrl: "https://model.example/v1",
    apiKey: "private-model-qa",
    apiFormat: "chat_completions",
  });
  const profile = model.profiles.find((p) => p.service === "模型").id;
  const input = {
    bindingId,
    bindingRevision: 1,
    text: "用 WAAO 查看我的项目",
    modelProfileId: profile,
    requestId: "mcp-send",
  };
  const sent = await call("/api/agent/chat/send", input);
  let state;
  for (let n = 0; n < 50; n++) {
    state = await call(
      "/api/agent/chat/state?" +
        new URLSearchParams({
          bindingId,
          bindingRevision: "1",
          chatId: sent.thread.id,
          waitForJobId: sent.job.id,
        }),
    );
    if (!["running", "queued"].includes(state.job?.status)) break;
  }
  assert.equal(state.job?.status, "succeeded", JSON.stringify(state.job));
  assert.equal(state.messages.at(-1).text, "莲花-819");
  assert.equal(
    state.messages.find((m) => m.role === "user").mcpCalls[0].status,
    "done",
  );
  assert.equal(actual, 1);
  assert.equal(planCalls, 2);
  assert.equal((await call("/api/agent/chat/send", input)).job.id, sent.job.id);
  assert.equal(actual, 1);
  await call(base, { action: "service", id: built.id, enabled: false });
  const responsesProfile = await call("/api/agent/chat/models", {
    action: "add",
    service: "Responses 模型",
    model: "qa-responses",
    baseUrl: "https://model.example/v1",
    apiKey: "qa-r",
    apiFormat: "responses",
  });
  const second = await call("/api/agent/chat/send", {
    bindingId,
    bindingRevision: 1,
    text: "使用知识库读取笔记",
    modelProfileId: responsesProfile.profiles.find(
      (p) => p.service === "Responses 模型",
    ).id,
    requestId: "responses-mcp-send",
  });
  let responseState;
  for (let n = 0; n < 50; n++) {
    responseState = await call(
      "/api/agent/chat/state?" +
        new URLSearchParams({
          bindingId,
          bindingRevision: "1",
          chatId: second.thread.id,
          waitForJobId: second.job.id,
        }),
    );
    if (!["queued", "running"].includes(responseState.job?.status)) break;
  }
  assert.equal(
    responseState.job?.status,
    "succeeded",
    JSON.stringify(responseState.job),
  );
  assert.equal(responseState.messages.at(-1).text, "网页笔记-25");
  await call(base, { action: "remove", id: generic.id });
  assert.equal((await call(base)).servers.length, 1);
});
