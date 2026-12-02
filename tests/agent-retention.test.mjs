import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { completedTaskReport } from "../runner/harness/retention.mjs";
import { TaskStore } from "../runner/harness/task-store.mjs";
const { outputFiles } = await build({
  stdin: {
    contents:
      "export * from './worker/agent/retention-store'; export * from './worker/agent/chat-store'; export * from './shared/agent/retention'; export * from './worker/execution/retention-admission'; export { AgentChatRouter } from './worker/agent/chat-router';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  logLevel: "silent",
  plugins: [
    {
      name: "cloudflare-test-base",
      setup(builder) {
        builder.onResolve({ filter: /^cloudflare:workers$/ }, () => ({
          path: "workers",
          namespace: "test",
        }));
        builder.onLoad({ filter: /.*/, namespace: "test" }, () => ({
          contents: "export class DurableObject {}",
        }));
      },
    },
  ],
});
const api = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);
const report = () => ({
  taskId: "task-1",
  jobId: "job-1",
  finalRevision: 5,
  status: "completed",
  goal: "修复连接",
  summary: "修复并验证",
  messageIds: ["u1"],
  verifiedEvidenceIds: ["ev1"],
  evidence: [
    {
      id: "ev1",
      label: "connection.check",
      kind: "tool",
      ok: true,
      text: "查询接口返回连接已恢复",
    },
  ],
});
const method = (overrides = {}) => ({
  kind: "method",
  scope: "project",
  key: "核验实时连接",
  value: "先查询实时连接与工具注册，再依据回执定位问题。",
  whenApplicable: "历史摘要称工具不可用时",
  basis: "verified_result",
  evidenceRefs: ["ev1"],
  ...overrides,
});
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const sql = {
    exec(query, ...args) {
      if (/^\s*CREATE TABLE/i.test(query)) {
        db.exec(query);
        return { toArray: () => [] };
      }
      const statement = db.prepare(query);
      const rows = /^\s*(SELECT|WITH)\b/i.test(query)
        ? statement.all(...args)
        : (statement.run(...args), []);
      return {
        toArray: () => rows,
        one: () => {
          assert.equal(rows.length, 1);
          return rows[0];
        },
      };
    },
  };
  const store = new api.ChatStore(sql),
    retention = new api.RetentionStore(sql);
  const enqueue = (overrides = {}) =>
    retention.enqueue({
      bindingId: "project-1",
      chatId: "chat-1",
      sourceJobId: "job-1",
      modelProfileId: "existing",
      memoryEpoch: store.getMemoryEpoch(),
      report: report(),
      users: [{ id: "u1", text: "请修复连接" }],
      ...overrides,
    });
  const transaction = (fn) => {
    db.exec("BEGIN");
    try {
      const r = fn();
      db.exec("COMMIT");
      return r;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  return { db, sql, store, retention, enqueue, transaction };
}
test("one completed task produces one durable review across reopening", (t) => {
  const f = fixture(t),
    first = f.enqueue();
  const reopened = new api.RetentionStore(f.sql);
  assert.equal(reopened.enqueue({ ...first, report: report() }).id, first.id);
  assert.equal(reopened.pending().length, 1);
  const other = f.enqueue({ bindingId: "another-project" });
  assert.notEqual(other.id, first.id);
});
test("only actual accepted tool evidence can activate an operation method", (t) => {
  const { store, retention, enqueue, transaction } = fixture(t),
    job = enqueue();
  retention.prepare(
    job,
    [method(), method({ key: "猜测", evidenceRefs: ["made-up"] })],
    store,
  );
  transaction(() => retention.commit(job, store));
  const memories = retention.decorate(store.listMemories("project-1"));
  assert.equal(memories.length, 1);
  assert.equal(memories[0].retention.kind, "method");
  assert.equal(job.candidates[1].status, "suggested");
});
test("global preferences need an explicit cross-project user statement", () => {
  const candidate = method({
    kind: "preference",
    scope: "personal",
    basis: "explicit_user",
    evidenceRefs: [],
    userMessageId: "u1",
    userQuote: "以后所有项目都用中文回复。",
  });
  assert.equal(
    api.retentionCanActivate(candidate, report(), [
      { id: "u1", text: candidate.userQuote },
    ]),
    true,
  );
  assert.equal(
    api.retentionCanActivate(candidate, report(), [
      { id: "u1", text: "> " + candidate.userQuote },
    ]),
    false,
  );
  assert.equal(
    api.retentionCanActivate(
      { ...candidate, userQuote: "以后这个项目用中文回复。" },
      report(),
      [{ id: "u1", text: "以后这个项目用中文回复。" }],
    ),
    false,
  );
});
test("duplicate content is merged; a conflicting rule never overwrites memory", (t) => {
  const { store, retention, enqueue, transaction } = fixture(t),
    job = enqueue();
  const existing = store.saveMemory({
    requestId: "seed",
    scope: "project",
    bindingId: "project-1",
    key: method().key,
    value: method().value,
  });
  retention.prepare(job, [method()], store);
  transaction(() => retention.commit(job, store));
  assert.equal(job.candidates[0].status, "merged");
  const conflict = enqueue({ report: { ...report(), taskId: "task-2" } });
  retention.prepare(conflict, [method({ value: "直接相信旧摘要" })], store);
  transaction(() => retention.commit(conflict, store));
  assert.equal(conflict.candidates[0].status, "conflict");
  assert.equal(store.listMemories("project-1")[0].revision, existing.revision);
});
test("undo suppresses old evidence and request replay does not delete twice", (t) => {
  const { store, retention, enqueue, transaction } = fixture(t),
    job = enqueue();
  retention.prepare(job, [method()], store);
  transaction(() => retention.commit(job, store));
  const undo = () =>
    transaction(() =>
      retention.receipt("undo-1", { job: job.id, index: 0 }, () =>
        retention.dismiss(job, 0, store, true),
      ),
    );
  undo();
  const epoch = store.getMemoryEpoch();
  undo();
  assert.equal(store.getMemoryEpoch(), epoch);
  assert.equal(store.listMemories("project-1").length, 0);
  const replay = enqueue({ report: { ...report(), taskId: "task-2" } });
  retention.prepare(replay, [method()], store);
  assert.equal(replay.status, "skipped");
});
test("suggest-only never activates a method and off cancels queued reviews", (t) => {
  const { store, retention, enqueue, transaction } = fixture(t);
  retention.updateSettings("suggest", 1);
  const job = enqueue();
  retention.prepare(job, [method()], store);
  transaction(() => retention.commit(job, store));
  assert.equal(store.listMemories("project-1").length, 0);
  const pending = enqueue({ report: { ...report(), taskId: "task-2" } });
  retention.updateSettings("off", 2);
  assert.equal(retention.get(pending.id).status, "skipped");
  assert.throws(() => retention.updateSettings("auto", 2), /已变化/);
});

test("editing and deleting retained memory suppresses both original and edited content", (t) => {
  const { store, retention, enqueue, transaction } = fixture(t),
    job = enqueue();
  retention.prepare(job, [method()], store);
  transaction(() => retention.commit(job, store));
  const original = store.listMemories("project-1")[0];
  const edited = store.saveMemory({
    requestId: "edit",
    id: original.id,
    expectedRevision: original.revision,
    scope: "project",
    bindingId: "project-1",
    key: original.key,
    value: "只检查当前项目的连接状态。",
  });
  assert.equal(
    retention.view("project-1", "chat-1").jobs[0].candidates[0].status,
    "changed",
  );
  transaction(() => {
    retention.suppress(edited);
    store.deleteMemory({
      requestId: "delete",
      id: edited.id,
      expectedRevision: edited.revision,
      bindingId: "project-1",
    });
  });
  assert.equal(
    retention.view("project-1", "chat-1").jobs[0].candidates[0].status,
    "deleted",
  );
  const next = enqueue({ report: { ...report(), taskId: "task-2" } });
  retention.prepare(next, [method(), method({ value: edited.value })], store);
  assert.equal(next.candidates.length, 0);
});
test("retention prompt has a bounded input and receipts exclude credentials", () => {
  const r = report();
  r.goal = "目标".repeat(4000);
  r.summary = "结果".repeat(4000);
  r.evidence = Array.from({ length: 32 }, (_, i) => ({
    ...r.evidence[0],
    id: "ev" + i,
    text: "结果".repeat(1500),
  }));
  const context = api.retentionContext(
    r,
    Array.from({ length: 64 }, (_, i) => ({
      id: "u" + i,
      text: "用户".repeat(6000),
    })),
    Array.from({ length: 200 }, (_, i) => ({
      id: "m" + i,
      scope: "project",
      key: "名称".repeat(50),
      value: "内容".repeat(500),
    })),
  );
  assert.ok(JSON.stringify(context).length <= 24000);
  const task = {
    id: "t",
    status: "completed",
    completedRevision: 4,
    revision: 8,
    verification: { accepted: true, checks: [{ evidenceIds: ["ev"] }] },
    goal: "验证连接",
    messageIds: ["u"],
    evidence: [
      {
        id: "ev",
        label: "test",
        kind: "tool",
        ok: true,
        result: { token: "do-not-copy", text: "ready" },
      },
    ],
  };
  const value = completedTaskReport(task, "job");
  assert.equal(value.finalRevision, 4);
  assert.doesNotMatch(JSON.stringify(value), /do-not-copy/);
  assert.equal(
    completedTaskReport({ ...task, status: "interrupted" }, "job"),
    null,
  );
  assert.equal(
    completedTaskReport({ ...task, verification: { accepted: false } }, "job"),
    null,
  );
});
test("JSON and natural-language credentials are excluded while harmless security preferences stay usable", () => {
  for (const text of [
    '{"token":"a-sensitive-value"}',
    "以后密码是secret-value",
    "password is secret-value",
    "https://example.com/file?sig=private-signature",
  ])
    assert.equal(api.retentionHasSecrets(text), true, text);
  assert.equal(
    api.retentionHasSecrets(
      JSON.stringify({ text: '{"api_key":"private-value"}' }),
    ),
    true,
  );
  assert.equal(api.retentionHasSecrets("不要把密码写到日志里。"), false);
});
function scheduler(t, options = {}) {
  const f = fixture(t);
  const native = new DatabaseSync(":memory:");
  t.after(() => native.close());
  native.exec(
    "CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE rooms(id TEXT PRIMARY KEY,owner_id TEXT); INSERT INTO accounts VALUES('account'); INSERT INTO rooms VALUES('room','account');",
  );
  for (const name of [
    "0007_agent_bindings.sql",
    "0010_retention_write_permits.sql",
  ]) {
    native.exec(
      readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"),
    );
  }
  native.exec(`INSERT INTO agent_devices(runner_id,owner_id,device_name,secret_hash,workspaces_json) VALUES('runner','account','test','test','[{"workspaceId":"workspace"}]');
    INSERT INTO agent_bindings VALUES('project-1','account','room','section','runner','workspace',1,1);`);
  const db = {
    prepare(sql) {
      const s = native.prepare(sql);
      return {
        bind(...values) {
          return {
            first: async () => s.get(...values),
            run: async () => ({ meta: { changes: s.run(...values).changes } }),
          };
        },
      };
    },
  };
  const router = Object.create(api.AgentChatRouter.prototype);
  router.ctx = {
    storage: {
      sql: f.sql,
      transactionSync: f.transaction,
      setAlarm: async () => {},
      deleteAlarm: async () => {},
    },
  };
  router.store = f.store;
  router.env = {
    APP_ENV: "test",
    LOCAL_PI_OWNER: "account",
    LOCAL_PI_URL: "http://127.0.0.1:9999",
    LOCAL_PI_SECRET: "test",
    DB: db,
    CHAT_ENABLED: "true",
  };
  router.identity = async () => ({ accountId: "account", sessionHash: "test" });
  router.principal = async () => ({
    bindingId: "project-1",
    bindingRevision: 1,
    ownerId: "account",
    runnerId: "runner",
    authEpoch: 1,
  });
  router.modelConnections = {
    configuration: () => ({ ROUTER_API_KEY: "test", ROUTER_MODEL: "test" }),
  };
  router.retentionSource = async () => {
    if (options.grant === false) throw Error("fixture access revoked");
    return {
      source: { status: "succeeded" },
      auth: { identity: { accountId: "account" } },
    };
  };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (new URL(url).pathname === "/retention-activity")
      return Response.json(
        options.activity?.() ?? { active: false, resumable: null, busy: false },
      );
    if (new URL(url).pathname === "/retention-reserve") {
      const payload = JSON.parse(init.body);
      return Response.json({
        granted: options.reserve ? await options.reserve(payload) : true,
      });
    }
    if (new URL(url).pathname === "/retention-release") {
      options.release?.(JSON.parse(init.body).token);
      return Response.json({ released: true });
    }
    assert.equal(new URL(url).pathname, "/v1/responses");
    calls++;
    await options.onModel?.();
    const candidates = options.output ? options.output(calls) : [method()];
    return Response.json({
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          status: "completed",
          content: [
            {
              type: "output_text",
              text: JSON.stringify({
                text: JSON.stringify({ candidates }),
                tasks: [],
                memories: [],
              }),
            },
          ],
        },
      ],
    });
  });
  return {
    ...f,
    router,
    native,
    db,
    calls: () => calls,
    tick: () => router.processRetention(),
  };
}

test("legacy queued reviews extract independently of a waiting-model checkpoint, then commit without a second model call", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "qingdan-retention-"));
  const tasks = new TaskStore(dir);
  t.after(() => {
    tasks.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const scope = {
    accountId: "account",
    bindingId: "project-1",
    chatId: "chat-1",
    userMessageId: "u1",
    memoryEpoch: 0,
  };
  tasks.claim(scope, "owner");
  const task = tasks.create(scope, "owner", "等待恢复", {});
  task.status = "waiting_model";
  tasks.save(scope, "owner", task, "interrupted");
  assert.equal(tasks.retentionContext(0).active, true);
  tasks.release(scope, "owner");
  const f = scheduler(t, {
    activity: () => tasks.retentionContext(0),
    output: (n) => (n === 1 ? [method()] : []),
  });
  const first = f.enqueue(),
    second = f.enqueue({ report: { ...report(), taskId: "task-2" } });
  for (let i = 0; i < 6; i++) await f.tick();
  const held = f.retention.get(first.id);
  assert.equal(held.status, "awaiting_commit");
  assert.match(held.waitReason, /等待模型/);
  assert.equal(f.retention.get(second.id).status, "skipped");
  assert.equal(f.calls(), 2);
  assert.equal(f.store.getMemoryEpoch(), 0);
  assert.equal(tasks.latest(scope, true).id, task.id);
  tasks.claim(scope, "owner");
  const resumed = tasks.latest(scope, true);
  resumed.status = "completed";
  tasks.save(scope, "owner", resumed, "completed");
  tasks.release(scope, "owner");
  held.nextCheckAt = Date.now() - 1;
  f.retention.save(held);
  await f.tick();
  assert.equal(f.retention.get(first.id).status, "retained");
  assert.equal(f.calls(), 2);
});

test("a restarted review with unknown model outcome is never replayed automatically", async (t) => {
  const f = scheduler(t);
  const job = f.enqueue();
  job.status = "reviewing";
  job.attempts = 1;
  f.retention.save(job);
  await f.tick();
  await f.tick();
  assert.equal(f.retention.get(job.id).status, "failed");
  assert.match(f.retention.get(job.id).error, /手动重试/);
  assert.equal(f.calls(), 0);
});

test("foreground work, changed memory, revoked source and disabling retention do not produce stale writes", async (t) => {
  let active = true,
    hook;
  const options = {
    activity: () => ({ active, resumable: null }),
    onModel: async () => hook?.(),
  };
  const f = scheduler(t, options);
  const job = f.enqueue();
  await f.tick();
  const waiting = f.retention.get(job.id);
  assert.equal(waiting.attempts, 0);
  assert.match(waiting.waitReason, /正在执行/);
  delete waiting.nextCheckAt;
  f.retention.save(waiting);
  active = false;
  hook = () =>
    f.store.saveMemory({
      requestId: "edit",
      scope: "project",
      bindingId: "project-1",
      key: "手动记录",
      value: "新值",
    });
  await f.tick();
  assert.equal(f.retention.get(job.id).status, "failed");
  assert.equal(f.retention.get(job.id).candidates.length, 0);
  const revoked = f.enqueue({
    report: { ...report(), taskId: "task-revoked" },
  });
  hook = () => {
    options.grant = false;
  };
  await f.tick();
  assert.equal(f.retention.get(revoked.id).status, "failed");
  assert.equal(f.retention.get(revoked.id).candidates.length, 0);
  options.grant = true;
  const off = f.enqueue({ report: { ...report(), taskId: "task-disabled" } });
  hook = () => f.retention.updateSettings("off", 1);
  await f.tick();
  assert.equal(f.retention.get(off.id).status, "skipped");
  assert.equal(f.store.listMemories("project-1").length, 1);
});

test("native and Pi admissions exclude retention, including manual adopt, undo and their receipt replays", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "qingdan-write-permit-"));
  const tasks = new TaskStore(dir);
  t.after(() => {
    tasks.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const scope = {
    accountId: "account",
    bindingId: "project-1",
    chatId: "intruder",
    userMessageId: "u",
    memoryEpoch: 0,
  };
  let nextArrival = "native",
    granted = 0;
  const options = {
    activity() {
      if (nextArrival === "native") {
        f.native
          .prepare(
            "INSERT INTO agent_workspace_leases VALUES('runner','workspace','other',1,?)",
          )
          .run(Date.now() + 60000);
        nextArrival = null;
      }
      return { active: false, resumable: null };
    },
    async reserve({ token, memoryEpoch, ttlMs }) {
      assert.equal(
        await api.reserveWorkspace(
          f.db,
          "account",
          "runner",
          "workspace",
          "intruder",
          2,
          Date.now() + 60000,
        ),
        false,
      );
      if (nextArrival === "pi") {
        tasks.claim(scope, "intruder");
        nextArrival = null;
      }
      const ok = tasks.reserveRetention(token, memoryEpoch, Date.now() + ttlMs);
      if (ok) {
        const reopened = new TaskStore(dir);
        try {
          assert(reopened.writingRetention());
          assert.throws(() => reopened.claim(scope, "intruder"));
          reopened.releaseRetention("a different lease");
          assert(reopened.writingRetention());
        } finally {
          reopened.close();
        }
        granted++;
      }
      return ok;
    },
    release: (token) => tasks.releaseRetention(token),
  };
  const f = scheduler(t, options);
  const job = f.enqueue();
  job.mode = "suggest";
  f.retention.prepare(job, [method()], f.store);
  f.retention.commit(job, f.store);
  async function act(action, requestId) {
    const input = {
      action,
      requestId,
      bindingId: "project-1",
      bindingRevision: 1,
      jobId: job.id,
      index: 0,
    };
    if (action === "adopt")
      Object.assign(input, {
        key: method().key,
        scope: "project",
        value: method().value,
      });
    return f.router.fetch(
      new Request("https://fixture/retention", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retention", identity: {}, input }),
      }),
    );
  }
  assert.equal((await act("adopt", "save")).status, 409);
  assert.equal(f.store.getMemoryEpoch(), 0);
  f.native.exec("DELETE FROM agent_workspace_leases");
  nextArrival = "pi";
  assert.equal((await act("adopt", "save")).status, 409);
  assert.equal(f.store.getMemoryEpoch(), 0);
  tasks.release(scope, "intruder");
  assert.equal((await act("adopt", "save")).status, 200);
  assert.equal(granted, 1);
  assert.equal(tasks.writingRetention(), false);
  assert.equal(f.store.getMemoryEpoch(), 1);
  assert.equal((await act("adopt", "save")).status, 200);
  assert.equal(granted, 1);
  nextArrival = "pi";
  assert.equal((await act("undo", "undo")).status, 409);
  assert.equal(f.store.listMemories("project-1").length, 1);
  tasks.release(scope, "intruder");
  assert.equal((await act("undo", "undo")).status, 200);
  assert.equal(granted, 2);
  assert.equal(f.store.getMemoryEpoch(), 2);
  assert.equal((await act("undo", "undo")).status, 200);
  assert.equal(granted, 2);
  assert(
    await api.reserveWorkspace(
      f.db,
      "account",
      "runner",
      "workspace",
      "normal",
      3,
      Date.now() - 1000,
    ),
  );
  assert.equal(
    await api.reserveRetentionWrite(
      f.db,
      "account",
      "token",
      Date.now() + 12000,
    ),
    false,
  );
  f.native.exec(
    "DELETE FROM agent_workspace_leases; DROP TABLE agent_retention_write_permits",
  );
  assert(
    await api.reserveWorkspace(
      f.db,
      "account",
      "runner",
      "workspace",
      "legacy",
      4,
      Date.now() + 60000,
    ),
  );
});

test("an older Pi or absent D1 migration preserves extracted suggestions until a protected write is available", async (t) => {
  const options = { activity: () => ({ busy: false }), reserve: () => false };
  const f = scheduler(t, options);
  const job = f.enqueue();
  await f.tick();
  await f.tick();
  const retained = f.retention.get(job.id);
  assert.equal(retained.status, "awaiting_commit");
  assert.equal(f.store.getMemoryEpoch(), 0);
  assert.equal(f.calls(), 1);
  assert.match(retained.waitReason, /建议已保留/);
  delete retained.nextCheckAt;
  f.retention.save(retained);
  options.reserve = () => true;
  f.native.exec("DROP TABLE agent_retention_write_permits");
  await f.tick();
  assert.match(f.retention.get(job.id).waitReason, /数据库/);
  assert.equal(f.calls(), 1);
});
test("two reviews extracted under the same checkpoint later reconcile against each other without replaying the model", async (t) => {
  let waiting = true;
  const f = scheduler(t, {
    activity: () => ({
      active: false,
      resumable: waiting ? "waiting_model" : null,
    }),
  });
  const a = f.enqueue(),
    b = f.enqueue({ report: { ...report(), taskId: "sibling" } });
  for (let i = 0; i < 5; i++) await f.tick();
  assert.equal(f.calls(), 2);
  assert.equal(f.retention.get(a.id).status, "awaiting_commit");
  assert.equal(f.retention.get(b.id).status, "awaiting_commit");
  waiting = false;
  for (const id of [a.id, b.id]) {
    const j = f.retention.get(id);
    delete j.nextCheckAt;
    f.retention.save(j);
  }
  await f.tick();
  await f.tick();
  const results = [a, b]
    .map((j) => f.retention.get(j.id).candidates[0].status)
    .sort();
  assert.deepEqual(results, ["merged", "saved"]);
  assert.equal(f.calls(), 2);
  assert.equal(f.store.getMemoryEpoch(), 1);
});

test("recent reviews are limited inside the selected chat and still include shared execution results", (t) => {
  const f = fixture(t),
    old = f.enqueue();
  const execution = f.enqueue({
    chatId: "",
    report: { ...report(), taskId: "native" },
  });
  for (let i = 0; i < 32; i++)
    f.enqueue({
      chatId: "other",
      report: { ...report(), taskId: "other-" + i },
    });
  assert.deepEqual(
    f.retention.view("project-1", "chat-1").jobs.map((j) => j.id),
    [execution.id, old.id],
  );
  assert.equal(f.retention.view("project-1").jobs.length, 30);
});
