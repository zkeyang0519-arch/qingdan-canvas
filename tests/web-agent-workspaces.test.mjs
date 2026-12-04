import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  pickerPort,
  pickerPath,
  webPickerPath,
} from "../shared/agent/workspace-picker.mjs";
import { createHash } from "node:crypto";

test("workspace authorization accepts only native choices for the paired account and device", async (t) => {
  await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(path.resolve(".tmp/web-picker-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = path.join(dir, "test.mjs");
  await build({
    stdin: {
      contents:
        'export * from "./scripts/web-agent/workspace-picker.mjs";export * from "./scripts/web-agent/codex.mjs";export * from "./scripts/web-agent/workspace-browser.mjs";',
      resolveDir: process.cwd(),
    },
    format: "esm",
    platform: "node",
    bundle: true,
    loader: { ".ps1": "text" },
    outfile: bundle,
  });
  const {
    openPickerBridge,
    listDesktopProjects,
    selectableRoots,
    directoryForGrant,
    createWorkspaceFolder,
    createWorkspaceBrowser,
  } = await import(pathToFileURL(bundle));
  const a = path.join(dir, "我的项目"),
    b = path.join(dir, "other");
  await mkdir(a);
  await mkdir(b);
  const created = await createWorkspaceFolder(a, "新工作区 & 资料");
  assert.equal(path.basename(created), "新工作区 & 资料");
  assert.ok((await stat(created)).isDirectory());
  await writeFile(path.join(created, "原文件.txt"), "保持原样");
  await assert.rejects(createWorkspaceFolder(a, "新工作区 & 资料"), /同名/);
  assert.equal(
    await readFile(path.join(created, "原文件.txt"), "utf8"),
    "保持原样",
  );
  for (const invalid of [
    "",
    "..",
    "../outside",
    "D:\\another",
    "child/sub",
    "CON.txt",
    "末尾.",
    " x",
    "x ",
  ])
    await assert.rejects(createWorkspaceFolder(a, invalid), /有效/);
  const fake = path.join(dir, "codex.mjs");
  // A project without sessions and a multi-root project are both valid.
  await writeFile(
    fake,
    `
    import {createInterface} from "node:readline";
    if(process.argv.includes("--version")){console.log("codex-cli 1.0.0");process.exit(0);}
    const pipe=createInterface({input:process.stdin});
    pipe.on("line",line=>{
      const m=JSON.parse(line);if(!m.id)return;
      const result=m.method==="initialize"?{userAgent:"fixture"}:
        m.method==="account/read"?{account:{type:"chatgpt"}}:
        m.method==="project/list"?(m.params.cursor?{data:[{name:"其他项目",roots:[{path:${JSON.stringify(b)}}]}],nextCursor:null}:
          {data:[{name:"Codex 里的名字",roots:[{path:${JSON.stringify(a)}},{path:${JSON.stringify(b)}}]}],nextCursor:"2"}):null;
      console.log(JSON.stringify({id:m.id,result}));});
  `,
  );
  assert.deepEqual(
    await listDesktopProjects({ command: process.execPath, args: [fake] }),
    [
      { name: "Codex 里的名字", path: a },
      { name: "Codex 里的名字", path: b },
    ],
  );
  assert.deepEqual(
    selectableRoots([
      { path: path.parse(a).root },
      { path: "relative" },
      { path: a },
    ]),
    [{ path: a, name: path.basename(a) }],
  );
  await assert.rejects(directoryForGrant(path.parse(a).root));
  assert.equal(await directoryForGrant(a), a);
  const runnerId = randomUUID(),
    ownerId = "alice",
    calls = [];
  let clock = 0;
  const authorized = [];
  const browser = createWorkspaceBrowser({
    now: () => clock,
    checkDevice() {},
    listProjects: async () => [{ name: "项目名称", path: b }],
    listRoots: async () => [{ name: "测试电脑", path: a }],
    authorize: async (root, name) => {
      authorized.push({ root, name });
      return true;
    },
  });
  let expectedDigest = "";
  const server = await openPickerBridge({
    ownerId,
    runnerId,
    browse: browser.handle,
    redeem: async (site, proof) =>
      site === "https://todo.zky.lol" &&
      proof.ownerId === ownerId &&
      proof.runnerId === runnerId &&
      proof.ticket === "1".repeat(64) &&
      proof.digest === expectedDigest,
    choose: async (mode) => {
      calls.push(mode);
      return { granted: 0, message: "已取消选择。" };
    },
  });
  try {
    const url = "http://127.0.0.1:" + pickerPort(runnerId) + pickerPath;
    const headers = {
      Origin: "https://todo.zky.lol",
      "Content-Type": "application/json",
      "X-Qingdan-Local": "1",
    };
    const post = (data, h = {}) =>
      fetch(url, {
        method: "POST",
        headers: { ...headers, ...h },
        body: JSON.stringify(data),
      });
    const input = { ownerId, runnerId, mode: "projects" };
    assert.equal((await fetch(url)).status, 403);
    assert.equal(
      (await post(input, { Origin: "https://elsewhere.invalid" })).status,
      403,
    );
    assert.equal((await post(input, { "X-Qingdan-Local": "" })).status, 403);
    assert.equal((await post({ ...input, ownerId: "bob" })).status, 403);
    assert.equal(
      (await post({ ...input, runnerId: randomUUID() })).status,
      403,
    );
    assert.equal((await post({ ...input, path: a })).status, 403);
    assert.deepEqual(calls, []);
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: {
        Origin: headers.Origin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type,x-qingdan-local",
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(
      preflight.headers.get("access-control-allow-origin"),
      headers.Origin,
    );
    assert.equal(
      (await post({ ...input, mode: "create", name: "would-write", parent: a }))
        .status,
      403,
    );
    for (const mode of ["projects", "folder", "create"])
      assert.equal((await (await post({ ...input, mode })).json()).granted, 0);
    assert.deepEqual(calls, ["projects", "folder", "create"]);
    const web = async (op, ticket = "1".repeat(64)) => {
      const operation = JSON.stringify(op);
      expectedDigest = createHash("sha256").update(operation).digest("hex");
      const response = await fetch(
        "http://127.0.0.1:" + pickerPort(runnerId) + webPickerPath,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ ownerId, runnerId, operation, ticket }),
        },
      );
      return { status: response.status, ...(await response.json()) };
    };
    assert.equal(
      (await web({ kind: "open", mode: "projects" }, "f".repeat(64))).status,
      403,
    );
    const projects = await web({ kind: "open", mode: "projects" });
    assert.equal(projects.entries[0].name, "项目名称");
    assert.equal(authorized.length, 0);
    assert.equal(
      (await web({ kind: "grant", session: projects.session, ids: [b] }))
        .status,
      409,
    );
    const projectGrant = {
      kind: "grant",
      session: projects.session,
      ids: [projects.entries[0].id],
    };
    assert.equal((await web(projectGrant)).granted, 1);
    assert.equal((await web(projectGrant)).granted, 1);
    assert.equal(authorized.length, 1);
    const rootPage = await web({ kind: "open", mode: "create" });
    const parent = rootPage.entries[0].id;
    const folders = await web({
      kind: "list",
      session: rootPage.session,
      id: parent,
      offset: 0,
    });
    assert.equal(folders.location.path, a);
    assert.equal(
      (
        await web({
          kind: "grant",
          session: rootPage.session,
          ids: [parent],
          name: "..",
        })
      ).status,
      409,
    );
    const create = {
      kind: "grant",
      session: rootPage.session,
      ids: [parent],
      name: "网页新建",
    };
    assert.equal((await web(create)).granted, 1);
    assert.equal((await web(create)).granted, 1);
    assert.deepEqual(
      authorized.map((v) => v.root),
      [b, path.join(a, "网页新建")],
    );
    const other = await web({ kind: "open", mode: "folder" });
    assert.equal(
      (await web({ kind: "grant", session: other.session, ids: [parent] }))
        .status,
      409,
    );
    const browsed = await web({
      kind: "list",
      session: other.session,
      id: other.entries[0].id,
      offset: 0,
    });
    assert.ok(!browsed.entries.some((e) => e.name.includes("原文件.txt")));
    assert.equal(
      (
        await web({
          kind: "grant",
          session: other.session,
          ids: [other.entries[0].id],
        })
      ).granted,
      1,
    );
    clock = 600000;
    assert.equal((await web(create)).status, 409);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
