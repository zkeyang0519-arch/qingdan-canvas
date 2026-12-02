import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { createManagedLocalService } from "../desktop/local-service.cjs";
import { createExperienceServer } from "../scripts/lib/agent-experience-server.mjs";
import { createDesktopOnlineApi } from "../desktop/online-api.cjs";

async function onLoopback(t, server) {
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  const close = async () => {
    if (!server.listening) return;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  };
  t.after(close);
  return { port, close };
}

async function fixture(t, options = {}) {
  const directory = await mkdtemp(path.resolve(".tmp/local-service-test-"));
  const root = path.join(directory, "bundle"),
    dataDir = path.join(directory, "profile");
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await writeFile(
    path.join(root, "runtime.json"),
    JSON.stringify({ version: "1.1.0", protocol: 1, dataSchema: 1 }),
  );
  const commands = [],
    children = [];
  const flags = { tasks: [], stopConfirmed: true };
  const spawnProcess = (command, args, config) => {
    assert.equal(command, path.join(root, "node.exe"));
    assert.deepEqual(args, [path.join(root, "service.mjs")]);
    assert.equal(config.windowsHide, true);
    const child = new EventEmitter();
    Object.assign(child, { pid: 999998, connected: true, exitCode: null });
    child.kill = () => assert.fail("managed updates never force-kill a child");
    child.send = (message, callback) => {
      commands.push(message.action);
      callback?.();
      setImmediate(() => {
        const result =
          message.action === "activity"
            ? { tasks: flags.tasks, unknown: [] }
            : message.action === "pause"
              ? { paused: true }
              : message.action === "checkpoint"
                ? { ok: true }
                : message.action === "stop"
                  ? { stopped: flags.stopConfirmed }
                  : { resumed: true };
        child.emit("message", { id: message.id, result });
        if (message.action === "stop" && flags.stopConfirmed) {
          child.connected = false;
          child.exitCode = 0;
          child.emit("exit", 0, null);
        }
      });
    };
    children.push(child);
    setImmediate(() =>
      child.emit("message", { type: "ready", protocol: 1, version: "1.1.0" }),
    );
    return child;
  };
  const service = createManagedLocalService({
    root,
    dataDir,
    version: "1.1.0",
    spawnProcess,
    isPortInUse: async () => false,
    environment: {},
    ...options,
  });
  t.after(async () => {
    flags.tasks = [];
    flags.stopConfirmed = true;
    if (children.some((child) => child.connected)) {
      await service.pause();
      await service.stop();
    }
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(".tmp"));
    await rm(directory, { recursive: true, force: true });
  });
  return { root, dataDir, service, flags, commands, children };
}
test("managed service coalesces starts, persists outside the bundle and confirms its own process exit", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.service.initialize()).status, "stopped");
  assert.equal(f.children.length, 0);
  await Promise.all([f.service.start(), f.service.start()]);
  assert.equal(f.children.length, 1);
  assert.equal(f.service.state().status, "online");
  const retained = path.join(f.dataDir, "data", "config.json");
  const config = {
    model: "existing-model",
    mcp: ["existing"],
    receipt: "original-remote-receipt",
  };
  await writeFile(retained, JSON.stringify(config));
  await f.service.pause();
  assert.equal((await f.service.checkpoint()).ok, true);
  await f.service.stop();
  assert.equal(f.service.state().status, "stopped");
  assert.deepEqual(JSON.parse(await readFile(retained, "utf8")), config);
  assert.deepEqual(f.commands.slice(-3), ["pause", "checkpoint", "stop"]);
  assert.equal((await f.service.initialize()).status, "online");
  assert.equal(f.children.length, 2);
});
for (const publicHost of ["127.0.0.1", "localhost"])
  test(`first launch discovers the experience server on ${publicHost} without enabling a managed child`, async (t) => {
    const web = await onLoopback(t, createServer());
    const app = await onLoopback(
      t,
      createExperienceServer({
        upstream: `http://127.0.0.1:${web.port}`,
        publicHost,
      }),
    );
    const address = `http://${publicHost}:${app.port}`;
    const identity = await fetch(address + "/api/local-service/version");
    assert.equal((await identity.json()).service, "qingdan-agent");
    const f = await fixture(t, {
      publicHost,
      ports: { app: app.port, web: web.port },
      isPortInUse: undefined,
    });
    const found = await f.service.initialize();
    assert.equal(found.status, "external");
    assert.equal(found.enabled, false);
    assert.equal(found.managed, false);
    assert.equal((await f.service.start()).status, "external");
    assert.deepEqual(await f.service.openWorkspace(), {
      url: address + "/app",
    });
    await f.service.pause();
    await f.service.stop();
    assert.equal(f.children.length, 0);
    assert.deepEqual(f.commands, []);
    assert.equal(
      (await fetch(address + "/api/local-service/version")).status,
      200,
    );
  });
test("a new installation passively discovers compatible legacy servers and rechecks before opening", async (t) => {
  let body = { protocol: 1, managed: false };
  const requests = [];
  const app = await onLoopback(
    t,
    createServer((req, res) => {
      requests.push({
        method: req.method,
        path: req.url,
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    }),
  );
  const web = await onLoopback(t, createServer());
  await web.close();
  const f = await fixture(t, {
    ports: { app: app.port, web: web.port },
    isPortInUse: undefined,
  });
  assert.equal((await f.service.initialize()).status, "external");
  body = { managed: true, protocol: 1, version: "0.3.12-beta.12" };
  assert.equal((await f.service.refreshDiscovery()).status, "external");
  body = { service: "different-product", managed: false, protocol: 1 };
  await assert.rejects(f.service.openWorkspace({ accountId: "test-account" }));
  assert.equal(f.service.state().status, "conflict");
  assert.equal((await f.service.start()).status, "conflict");
  body = { managed: false, protocol: 1 };
  assert.equal((await f.service.refreshDiscovery()).status, "external");
  await app.close();
  await assert.rejects(f.service.openWorkspace());
  assert.equal(f.service.state().status, "stopped");
  assert.equal(f.children.length, 0);
  assert.ok(requests.length >= 4);
  for (const req of requests) {
    assert.deepEqual(req, {
      method: "GET",
      path: "/api/local-service/version",
      cookie: undefined,
      authorization: undefined,
    });
  }
});
test("a foreign app listener or a web port on its own is a conflict, not a workspace", async (t) => {
  let reply = [200, "text/html", "<html>Other app</html>"];
  const app = await onLoopback(
    t,
    createServer((_req, res) => {
      res.writeHead(reply[0], { "content-type": reply[1] });
      res.end(reply[2]);
    }),
  );
  const web = await onLoopback(t, createServer());
  const f = await fixture(t, {
    ports: { app: app.port, web: web.port },
    isPortInUse: undefined,
  });
  assert.equal((await f.service.initialize()).status, "conflict");
  for (const other of [
    [200, "application/json", '{"version":"1.0"}'],
    [
      200,
      "application/json",
      '{"service":"qingdan-agent","protocol":99,"managed":false}',
    ],
    [404, "application/json", '{"protocol":1,"managed":false}'],
  ]) {
    reply = other;
    assert.equal((await f.service.start()).status, "conflict");
  }
  await app.close();
  assert.equal((await f.service.start()).status, "conflict");
  await assert.rejects(f.service.openWorkspace());
  await web.close();
  assert.equal((await f.service.refreshDiscovery()).status, "stopped");
  assert.equal(f.children.length, 0);
  assert.deepEqual(f.commands, []);
  assert.equal((await f.service.start()).status, "online");
  assert.equal(f.children.length, 1);
});
test("pre-version services need both local Worker health and the independent Agent bridge", async (t) => {
  const agentBridge = createDesktopOnlineApi({});
  const desktopBridge = createDesktopOnlineApi({
    instanceId: "existing-desktop",
  });
  t.after(() => {
    agentBridge.close();
    desktopBridge.close();
  });
  const health = {
    ok: true,
    environment: "local",
    services: ["Workers", "Durable Objects", "D1", "R2"],
  };
  let healthBody = health;
  let bridge = agentBridge;
  let versionStatus = 401;
  let versionBody = { error: "请先登录" };
  const requests = [];
  const app = await onLoopback(
    t,
    createServer((req, res) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      requests.push([req.method, url.pathname]);
      assert.equal(req.headers.cookie, undefined);
      assert.equal(req.headers.authorization, undefined);
      if (url.pathname === "/api/local-desktop/online/probe" && bridge) {
        return void bridge(req, res, url);
      }
      const version = url.pathname === "/api/local-service/version";
      res.writeHead(version ? versionStatus : 200, {
        "content-type": "application/json",
      });
      res.end(
        JSON.stringify(
          version
            ? versionBody
            : url.pathname === "/api/health"
              ? healthBody
              : { ok: true },
        ),
      );
    }),
  );
  const web = await onLoopback(t, createServer());
  const f = await fixture(t, {
    ports: { app: app.port, web: web.port },
    isPortInUse: undefined,
  });
  assert.equal((await f.service.initialize()).status, "external");
  assert.deepEqual(requests, [
    ["GET", "/api/local-service/version"],
    ["GET", "/api/health"],
    ["POST", "/api/local-desktop/online/probe"],
  ]);
  versionStatus = 404;
  assert.equal((await f.service.refreshDiscovery()).status, "external");
  bridge = desktopBridge;
  assert.equal((await f.service.refreshDiscovery()).status, "conflict");
  bridge = null;
  assert.equal((await f.service.refreshDiscovery()).status, "conflict");
  bridge = agentBridge;
  healthBody = { ok: true };
  assert.equal((await f.service.refreshDiscovery()).status, "conflict");
  healthBody = { ...health, environment: "production" };
  assert.equal((await f.service.refreshDiscovery()).status, "conflict");
  healthBody = health;
  versionStatus = 200;
  versionBody = { protocol: 1, managed: false, service: "other" };
  requests.length = 0;
  assert.equal((await f.service.refreshDiscovery()).status, "conflict");
  assert.deepEqual(requests, [["GET", "/api/local-service/version"]]);
  assert.equal(f.children.length, 0);
});
test(
  "a listener that accepts HTTP and never replies becomes a port conflict",
  { timeout: 10000 },
  async (t) => {
    const app = await onLoopback(
      t,
      createServer(() => {}),
    );
    const web = await onLoopback(t, createServer());
    await web.close();
    const f = await fixture(t, {
      ports: { app: app.port, web: web.port },
      isPortInUse: undefined,
    });
    assert.equal((await f.service.initialize()).status, "conflict");
    assert.equal(f.children.length, 0);
  },
);
test("discovery never follows redirects into another channel", async (t) => {
  let redirectedRequests = 0;
  const other = await onLoopback(
    t,
    createServer((_req, res) => {
      redirectedRequests++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          service: "qingdan-agent",
          protocol: 1,
          managed: false,
        }),
      );
    }),
  );
  const app = await onLoopback(
    t,
    createServer((_req, res) => {
      res.writeHead(302, {
        location: `http://127.0.0.1:${other.port}/api/local-service/version`,
      });
      res.end();
    }),
  );
  const web = await onLoopback(t, createServer());
  await web.close();
  const f = await fixture(t, {
    publicHost: "localhost",
    ports: { app: app.port, web: web.port },
    isPortInUse: undefined,
  });
  assert.equal((await f.service.initialize()).status, "conflict");
  await assert.rejects(f.service.openWorkspace());
  assert.equal(redirectedRequests, 0);
  assert.equal(f.children.length, 0);
});
test("incompatible data and bundle versions stop startup without deleting user data", async (t) => {
  const f = await fixture(t);
  await mkdir(f.dataDir, { recursive: true });
  await writeFile(
    path.join(f.dataDir, "storage.json"),
    JSON.stringify({ schema: 2, version: "1.2.0", attempts: 0 }),
  );
  await assert.rejects(f.service.start(), /较新版本|兼容/);
  assert.equal(f.children.length, 0);
  assert.equal(
    JSON.parse(await readFile(path.join(f.dataDir, "storage.json"), "utf8"))
      .schema,
    2,
  );
});
test("a failed process-stop acknowledgment never becomes a successful shutdown", async (t) => {
  const f = await fixture(t);
  await f.service.start();
  f.flags.stopConfirmed = false;
  await f.service.pause();
  await assert.rejects(f.service.stop(), /未确认安全退出/);
  assert.equal(f.children[0].connected, true);
  await f.service.resume();
  assert.equal(f.commands.at(-1), "resume");
});
test("stop from settings refuses running tasks and a stale live owner blocks competing launches", async (t) => {
  const f = await fixture(t);
  await f.service.start();
  f.flags.tasks = [{ id: "run-1", label: "文件修改" }];
  await assert.rejects(f.service.disable(), /运行中/);
  assert.ok(!f.commands.includes("stop"));
  const duplicate = createManagedLocalService({
    root: f.root,
    dataDir: f.dataDir,
    version: "1.1.0",
    isPortInUse: async () => false,
    spawnProcess: () => assert.fail("must not start competing runtime"),
  });
  await assert.rejects(duplicate.start(), /另一项本地服务/);
});
