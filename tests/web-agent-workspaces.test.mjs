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
import { pickerPort, pickerPath } from "../shared/agent/workspace-picker.mjs";

test("workspace authorization accepts only native choices for the paired account and device", async (t) => {
  await mkdir(".tmp", { recursive: true });
  const dir = await mkdtemp(path.resolve(".tmp/web-picker-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bundle = path.join(dir, "test.mjs");
  await build({
    stdin: {
      contents:
        'export * from "./scripts/web-agent/workspace-picker.mjs";export * from "./scripts/web-agent/codex.mjs";',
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
  const server = await openPickerBridge({
    ownerId,
    runnerId,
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
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
