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

async function fixture(t, environment, { webAgent = false } = {}) {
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
      RUNNER_ENABLED: "true",
      CHAT_ENABLED: "true",
      EXECUTION_ENABLED: "true",
      PROJECT_SUMMARY_ENABLED: "true",
      BATCH_QUEUE_ENABLED: "true",
    },
    outboundService: (req) => {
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
