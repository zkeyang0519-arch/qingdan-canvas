import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import manager from "../desktop/agent-connection.cjs";
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("embedded host keeps an active task on account switch and exits once it is safe", async (t) => {
  await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(path.resolve(".tmp/agent-ipc-"));
  const busyFile = path.join(dir, "busy"),
    entry = path.join(dir, "host.mjs");
  await writeFile(busyFile, "1");
  await writeFile(
    entry,
    `import {runDesktopHost} from ${JSON.stringify(new URL("../scripts/web-agent/desktop-host.mjs", import.meta.url).href)};
    import {existsSync} from "node:fs";
    await runDesktopHost(async host=>{
      const code=await host.pairing(); if(code!=="a".repeat(32))throw Error("missing fixture pairing");
      await host.serve({choose:async()=>({granted:1}),device:()=>({connectionStatus:"online"}),pause:async()=>{},resume:()=>{},
        activity:()=>({tasks:existsSync(${JSON.stringify(busyFile)})?[{id:"active"}]:[],unknown:[]})});
    });`,
  );
  const service = manager.createAgentConnection({
    runtimeRoot: dir,
    connector: entry,
    spawnImpl: (_bin, _args, opts) => spawn(process.execPath, [entry], opts),
  });
  t.after(async () => {
    await rm(busyFile, { force: true });
    await service.stop().catch(() => {});
    await rm(dir, { recursive: true, force: true });
  });
  async function wait(status) {
    const end = Date.now() + 8000;
    while (service.view("alice").status !== status && Date.now() < end)
      await delay(25);
    assert.equal(service.view("alice").status, status);
  }
  service.start("alice", async () => "a".repeat(32));
  await wait("online");
  await assert.rejects(service.stop(), /任务/);
  assert.equal((await service.activity()).tasks.length, 1);
  service.retireUnless("bob");
  await wait("draining");
  await assert.rejects(service.pick("alice", "create"));
  await rm(busyFile);
  await wait("idle");
});

function fixture() {
  const children = [],
    calls = [],
    changes = [];
  let busy = false;
  const service = manager.createAgentConnection({
    runtimeRoot: path.resolve("installed-service"),
    connector: path.resolve("web/download/connect-agent.mjs"),
    changed: (s) => changes.push(s),
    spawnImpl(file, args, options) {
      assert.equal(path.basename(file), "node.exe");
      assert.deepEqual(args, [
        path.resolve("web/download/connect-agent.mjs"),
        "--desktop",
      ]);
      assert.equal(options.windowsHide, true);
      const child = new EventEmitter();
      child.connected = true;
      children.push(child);
      child.send = (msg, callback) => {
        calls.push(msg);
        callback?.(null);
        if (msg.type !== "command") return;
        queueMicrotask(() => {
          if (msg.action === "stop" && busy)
            child.emit("message", {
              type: "reply",
              id: msg.id,
              error: "正在执行任务",
            });
          else {
            child.emit("message", {
              type: "reply",
              id: msg.id,
              value:
                msg.action === "activity"
                  ? { tasks: busy ? [{ id: "task" }] : [], unknown: [] }
                  : msg.action === "stop"
                    ? { stopped: true }
                    : { granted: 1 },
            });
            if (msg.action === "stop") {
              child.connected = false;
              child.emit("exit", 0, null);
            }
          }
        });
      };
      return child;
    },
  });
  return { service, calls, changes, children, setBusy: (v) => (busy = v) };
}
test("desktop starts one bundled connector, scopes pairing and workspace actions, and waits for idle shutdown", async () => {
  const f = fixture();
  let pairs = 0;
  const pair = async () => {
    pairs++;
    return "a".repeat(32);
  };
  f.service.start("alice", pair);
  f.service.start("alice", pair);
  const [child] = f.children;
  assert.equal(f.children.length, 1);
  assert.equal(f.service.view("bob").status, "other");
  child.emit("message", { type: "need-pairing" });
  child.emit("message", { type: "need-pairing" });
  await tick();
  assert.equal(pairs, 1);
  assert.equal(f.calls.at(-1).code, "a".repeat(32));
  child.emit("message", { type: "state", status: "online", message: "" });
  assert.equal(f.service.view("alice").status, "online");
  await assert.rejects(f.service.pick("bob", "folder"));
  await assert.rejects(f.service.pick("alice", "arbitrary"));
  assert.equal((await f.service.pick("alice", "create")).granted, 1);
  f.setBusy(true);
  await assert.rejects(f.service.stop(), /正在执行/);
  assert.equal(f.service.view("alice").running, true);
  await f.service.pause();
  await assert.rejects(f.service.pick("alice", "folder"));
  await f.service.resume();
  f.setBusy(false);
  await f.service.stop();
  assert.deepEqual(f.service.view("alice"), {
    status: "idle",
    message: "",
    running: false,
  });
});
test("account changes discard late pairing responses and unexpected exits remain visible", async () => {
  const f = fixture();
  let release;
  f.service.start(
    "alice",
    () =>
      new Promise((r) => {
        release = r;
      }),
  );
  const [child] = f.children;
  child.emit("message", { type: "need-pairing" });
  f.service.retireUnless("bob");
  release("b".repeat(32));
  await tick();
  assert.equal(
    f.calls.some((c) => c.code === "b".repeat(32)),
    false,
  );
  assert.throws(() => f.service.start("bob", async () => ""), /断开/);
  child.emit("exit", 0, null);
  f.service.start("bob", async () => "");
  f.children[1].emit("message", { type: "state", status: "online" });
  f.children[1].emit("exit", 1, null);
  assert.equal(f.service.view("bob").status, "error");
  assert.equal((await f.service.activity()).unknown.length, 1);
});
