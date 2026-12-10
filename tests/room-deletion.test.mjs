import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "esbuild";

const { Miniflare, convertV4MiniflareOptions } = createRequire(
  new URL("../node_modules/wrangler/package.json", import.meta.url),
)("miniflare");

test(
  "整项目删除撤销成员、邀请和设备访问，清理画布和附件，并可安全重试",
  { timeout: 45_000 },
  async (t) => {
    await mkdir(".tmp", { recursive: true });
    const dir = await mkdtemp(path.resolve(".tmp/room-deletion-"));
    const scriptPath = path.join(dir, "worker.mjs");
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `export { default } from "./worker/index";
          import { CanvasRoom } from "./worker/room";
          export class InspectableRoom extends CanvasRoom {
            async fetch(request) {
              if (new URL(request.url).pathname !== "/count-objects") return super.fetch(request);
              const sql = this.ctx.storage.sql;
              const table = sql.exec("SELECT name FROM sqlite_master WHERE name='objects'").toArray();
              return Response.json(table.length ? sql.exec("SELECT COUNT(*) AS n FROM objects").one().n : 0);
            }
          }`,
      },
      bundle: true,
      format: "esm",
      platform: "neutral",
      conditions: ["workerd", "browser"],
      mainFields: ["module", "main"],
      external: ["node:*", "cloudflare:*"],
      outfile: scriptPath,
      logLevel: "silent",
    });
    const options = convertV4MiniflareOptions({
      name: "room-deletion-test",
      scriptPath,
      modules: true,
      cf: false,
      port: 0,
      inspectorPort: 0,
      compatibilityDate: "2026-10-19",
      compatibilityFlags: ["nodejs_compat"],
      d1Databases: ["DB"],
      r2Buckets: ["FILES"],
      durableObjects: {
        ROOMS: { className: "InspectableRoom", useSQLite: true },
      },
      bindings: { APP_ENV: "test" },
    });
    const mf = new Miniflare({
      ...options,
      isolatedResourcePersistencePath: dir,
      unsafeDevRegistryPath: path.join(dir, "registry"),
    });
    t.after(async () => {
      await mf.dispose();
      await rm(dir, { recursive: true, force: true, maxRetries: 3 });
    });
    const db = await mf.getD1Database("DB"),
      files = await mf.getR2Bucket("FILES");
    const namespace = await mf.getDurableObjectNamespace("ROOMS");
    const countObjects = async (id) =>
      (
        await namespace
          .get(namespace.idFromName(id))
          .fetch("https://room/count-objects")
      ).json();
    for (const migration of (await readdir("migrations"))
      .filter((name) => name.endsWith(".sql"))
      .sort()) {
      const sql = (
        await readFile(path.join("migrations", migration), "utf8")
      ).replace(/^--.*$/gm, "");
      await db.batch(
        sql
          .split(";")
          .filter((s) => s.trim())
          .map((s) => db.prepare(s)),
      );
    }
    const tokens = {
      owner: "a".repeat(64),
      member: "b".repeat(64),
      other: "c".repeat(64),
    };
    for (const [id, token] of Object.entries(tokens))
      await db.batch([
        db
          .prepare(
            "INSERT INTO accounts(id,username,name,password_hash,created_at) VALUES(?1,?1,?1,'unused','2026')",
          )
          .bind(id),
        db
          .prepare("INSERT INTO account_sessions VALUES(?,?,?)")
          .bind(
            createHash("sha256").update(token).digest("hex"),
            id,
            Date.now() + 60_000,
          ),
      ]);
    const request = (route, user = "owner", method = "GET", body) =>
      mf.dispatchFetch("https://app.test" + route, {
        method,
        headers: {
          Cookie: "qd_session=" + tokens[user],
          "X-QD-Account": user,
          Origin: "https://app.test",
          "Content-Type": "application/json",
        },
        ...(body && { body: JSON.stringify(body) }),
      });
    const create = async (name) =>
      (await request("/api/rooms", "owner", "POST", { name })).json();
    const deleted = await create("待删除"),
      kept = await create("保留项目");
    const id = deleted.room.id,
      otherId = kept.room.id,
      route = "/api/rooms/" + id;
    assert.equal(
      (
        await request(route + "/join", "member", "POST", {
          invite: deleted.invite,
        })
      ).status,
      200,
    );
    assert.equal((await request(route + "/snapshot", "member")).status, 200);
    assert.ok(await countObjects(id));
    for (const user of ["member", "other"])
      assert.equal((await request(route, user, "DELETE")).status, 403);

    await db.batch([
      db
        .prepare(
          "INSERT INTO mcp_consent_selections(handle,account_id,session_hash,client_id,resource,scopes,canvas_ids,state,created_at,expires_at) VALUES('consent','owner','session','client','resource','[]',?,'active',0,1)",
        )
        .bind(JSON.stringify([id, otherId])),
      db.prepare(
        "INSERT INTO mcp_grants(id,account_id,client_id,resource,scopes,state,consent_handle,created_at,expires_at) VALUES('grant','owner','client','resource','[]','active','consent',0,1)",
      ),
      db
        .prepare("INSERT INTO mcp_grant_rooms VALUES('grant',?),('grant',?)")
        .bind(id, otherId),
      db
        .prepare(
          "INSERT INTO mcp_request_bindings VALUES('grant','request','owner','client','resource',?,'update','digest',0)",
        )
        .bind(id),
      db.prepare(
        "INSERT INTO agent_devices(runner_id,owner_id,device_name,secret_hash) VALUES('runner','owner','Device','unused')",
      ),
      db
        .prepare(
          "INSERT INTO agent_bindings VALUES('binding','owner',?,'ungrouped','runner','workspace',1,1)",
        )
        .bind(id),
      db
        .prepare(
          "INSERT INTO agent_bindings VALUES('other-binding','owner',?,'ungrouped','runner','other-workspace',1,1)",
        )
        .bind(otherId),
      db.prepare(
        "INSERT INTO agent_workspace_leases VALUES('runner','workspace','run',1,0)",
      ),
      db.prepare(
        "INSERT INTO agent_execution_requests VALUES('owner','request','digest','runner','binding')",
      ),
      db.prepare(
        "INSERT INTO agent_execution_tokens VALUES('token','owner','runner','binding',1,1,'test','test',1)",
      ),
      db
        .prepare(
          "INSERT INTO assets VALUES(?,'image','image/png',3,'图','2026')",
        )
        .bind(id),
    ]);
    await files.put(id + "/image", "tmp");
    await files.put(otherId + "/image", "keep");
    assert.equal((await request(route, "owner", "DELETE")).status, 409);
    assert.equal((await request(route, "member")).status, 200);
    await db
      .prepare("DELETE FROM agent_workspace_leases WHERE run_id='run'")
      .run();

    const upgraded = await mf.dispatchFetch(
      "https://app.test" + route + "/socket",
      {
        headers: {
          Cookie: "qd_session=" + tokens.member,
          Upgrade: "websocket",
        },
      },
    );
    const ws = upgraded.webSocket;
    assert.ok(ws);
    ws.accept();
    const closed = new Promise((resolve) =>
      ws.addEventListener("close", (event) => resolve(event.code), {
        once: true,
      }),
    );
    for (const result of await Promise.all([
      request(route, "owner", "DELETE"),
      request(route, "owner", "DELETE"),
    ])) {
      assert.equal(result.status, 200, await result.clone().text());
      assert.deepEqual(await result.json(), { deleted: true });
    }
    assert.equal(await closed, 4004);
    for (const user of ["owner", "member"]) {
      const list = (await (await request("/api/rooms", user)).json()).rooms;
      assert.ok(!list.some((r) => r.id === id));
      assert.equal((await request(route + "/snapshot", user)).status, 403);
      assert.equal((await request(route + "/assets/image", user)).status, 403);
    }
    assert.equal(
      (
        await request(route + "/join", "other", "POST", {
          invite: deleted.invite,
        })
      ).status,
      403,
    );
    assert.equal((await request(route, "member", "DELETE")).status, 403);
    assert.equal((await request("/api/rooms/" + otherId)).status, 200);
    assert.equal((await request(route, "owner", "DELETE")).status, 200);
    assert.deepEqual(
      (await db.prepare("SELECT binding_id FROM agent_bindings").all()).results,
      [{ binding_id: "other-binding" }],
    );
    assert.deepEqual(
      (await db.prepare("SELECT room_id FROM mcp_grant_rooms").all()).results,
      [{ room_id: otherId }],
    );
    for (const table of [
      "mcp_request_bindings",
      "agent_execution_tokens",
      "agent_execution_requests",
      "assets",
    ])
      assert.equal(
        await db.prepare("SELECT COUNT(*) AS n FROM " + table).first("n"),
        0,
      );
    for (let i = 0; i < 100 && (await files.head(id + "/image")); i++)
      await delay(100);
    assert.equal(await files.head(id + "/image"), null);
    assert.ok(await files.head(otherId + "/image"));
    for (let i = 0; i < 50 && (await countObjects(id)); i++) await delay(100);
    assert.equal(await countObjects(id), 0);
  },
);
