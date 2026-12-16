import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import {
  createObject,
  createInspirationBoard,
  makeBlock,
} from "../src/canvas/model.js";
import { newReview } from "../shared/agent/review.ts";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "CustomEvent",
  "Element",
  "Node",
  "NodeFilter",
  "MutationObserver",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "getComputedStyle",
  "localStorage",
  "sessionStorage",
  "location",
  "history",
])
  globalThis[name] = dom.window[name];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
globalThis.innerWidth = 1280;
globalThis.innerHeight = 800;
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.requestAnimationFrame = (callback) =>
  setTimeout(() => callback(performance.now()), 10);
globalThis.cancelAnimationFrame = clearTimeout;
const sockets = [];
globalThis.WebSocket = class {
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 1;
  sent = [];
  constructor() {
    sockets.push(this);
    queueMicrotask(() => {
      this.onopen?.();
      this.onmessage?.({
        data: JSON.stringify({ type: "snapshot", rows: [] }),
      });
    });
  }
  send(value) {
    this.sent.push(value);
  }
  close() {
    this.readyState = 3;
  }
};
const { createRoot } = await import("react-dom/client");
await mkdir(new URL("../.tmp", import.meta.url), { recursive: true });
const output = await mkdtemp(
  new URL("../.tmp/project-rename-ui-", import.meta.url),
);
await build({
  stdin: {
    contents:
      'export { default as App } from "./src/App.jsx"; export { useRoomWorkspace } from "./src/sync/useRoomWorkspace.js"; export { setActiveAccount } from "./src/api.js";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    loader: "jsx",
  },
  bundle: true,
  jsx: "automatic",
  packages: "external",
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "browser-boundaries",
      setup(build) {
        build.onResolve({ filter: /\.css$/ }, (args) => ({
          path: args.path,
          namespace: "test-css",
        }));
        build.onLoad({ filter: /.*/, namespace: "test-css" }, () => ({
          contents: "",
          loader: "js",
        }));
        build.onResolve({ filter: /\/drafts\.js$/ }, (args) => ({
          path: args.path,
          namespace: "test-drafts",
        }));
        build.onLoad({ filter: /.*/, namespace: "test-drafts" }, () => ({
          contents: `export const claimDraftIdentity = async (_scope, id) => ({id, release() {}});
          export const openDrafts = async () => ({ async get() { return globalThis.projectRenameDraftRead?.(); }, async put() {}, close() {} });`,
          loader: "js",
        }));
      },
    },
  ],
  outfile: path.join(output, "ui.mjs"),
});
const { App, useRoomWorkspace, setActiveAccount } = await import(
  pathToFileURL(path.join(output, "ui.mjs"))
);
after(async () => {
  dom.window.close();
  await rm(output, { recursive: true, force: true });
});
const user = { id: "owner-a", name: "小张", username: "owner" };
const original = {
  id: "project-a",
  name: "原项目",
  role: "owner",
  createdAt: "2026-10-24T00:00:00.000Z",
};
const response = (body, status = 200) => Response.json(body, { status });
function apiFixture(t, patch, read) {
  let room = { ...original };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    requests.push({ url, ...options });
    if (options.method === "PATCH") {
      const result = patch
        ? await patch(JSON.parse(options.body))
        : response({ room: { ...room, ...JSON.parse(options.body) } });
      if (result.ok) room = (await result.clone().json()).room;
      return result;
    }
    const delayedRead = read?.(url, options);
    if (delayedRead) return delayedRead;
    if (url === "/api/agent/chat/models" && !options.method)
      return response({
        assistantId: null, defaultId: "unselected", profiles: [],
        apiFormats: ["responses", "chat_completions"], modelsEndpoint: url,
      });
    if (url === "/api/session")
      return response({ user, features: { agent: true } });
    if (url === "/api/rooms")
      return response({
        rooms: [
          room,
          { ...room, id: "joined", name: "成员项目", role: "editor" },
        ],
      });
    if (url === "/api/rooms/project-a") return response({ room });
    if (url === "/api/rooms/joined")
      return response({ room: { ...room, id: "joined", role: "editor" } });
    throw new Error(`Unexpected request: ${url}`);
  });
  return requests;
}
async function mount(t, Component = App, props = {}) {
  history.replaceState(null, "", "/");
  const host = document.createElement("main");
  document.body.append(host);
  const root = createRoot(host);
  const render = async (next = props) => {
    await act(async () => root.render(React.createElement(Component, next)));
  };
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
    setActiveAccount(null);
  });
  await render();
  return { host, render };
}
function button(host, text) {
  const found = [...host.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === text ||
      item.textContent.trim() === text,
  );
  assert.ok(found, `找不到按钮：${text}`);
  return found;
}
const click = async (element) => {
  await act(async () => element.click());
};
const submit = async (host) => {
  await act(async () =>
    host
      .querySelector('[role="dialog"] form')
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
};
async function fill(host, value) {
  const input = host.querySelector('[role="dialog"] input');
  assert.ok(input);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    ).set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const openRename = (host) => click(button(host, "修改项目名称：原项目"));

test("首页按首张可见画布恢复位置，重新排序后仍使用同一张卡片", async (t) => {
  sessionStorage.clear();
  let visits = 0;
  apiFixture(t, undefined, (url) => {
    if (url !== "/api/rooms") return;
    const rooms = [original, { ...original, id: "joined" }];
    if (visits++) rooms.unshift({ ...original, id: "new" });
    return response({ rooms });
  });
  const bounds = HTMLElement.prototype.getBoundingClientRect;
  t.mock.method(HTMLElement.prototype, "getBoundingClientRect", function () {
    if (!this.matches(".room-card-item")) return bounds.call(this);
    const index = [...this.parentElement.children].indexOf(this);
    const top = 100 + index * 200 - this.closest(".home").scrollTop;
    return { top, bottom: top + 180 };
  });
  const { host } = await mount(t);
  host.querySelector(".home").scrollTop = 205;
  await click(host.querySelector(".room-card"));
  await click(button(host, "返回画布列表"));
  assert.equal(host.querySelector(".home").scrollTop, 405);
  assert.equal(
    host.querySelector('[data-room-id="project-a"]').getBoundingClientRect().top,
    -105,
  );
});

test("首页只允许创建者删除项目，取消不发请求，失败后可以重试", async (t) => {
  let attempts = 0;
  const requests = apiFixture(t, undefined, (url, options) => {
    if (options.method !== "DELETE") return;
    assert.equal(url, "/api/rooms/project-a");
    return ++attempts === 1
      ? response({ error: "删除暂时失败" }, 503)
      : response({ deleted: true });
  });
  const { host } = await mount(t);
  assert.equal(host.querySelector('[aria-label="删除项目：成员项目"]'), null);
  const open = () => click(button(host, "删除项目：原项目"));
  await open();
  assert.match(
    host.querySelector('[role="dialog"]').textContent,
    /原项目.*永久删除.*所有成员/,
  );
  await click(button(host, "取消"));
  assert.equal(attempts, 0);
  await open();
  await click(button(host, "删除整个项目"));
  assert.match(
    host.querySelector('[role="alert"]').textContent,
    /删除暂时失败/,
  );
  await click(button(host, "删除整个项目"));
  assert.equal(attempts, 2);
  assert.equal(host.querySelector('[role="dialog"]'), null);
  assert.deepEqual(
    [...host.querySelectorAll(".room-card-body h2")].map(
      (el) => el.textContent,
    ),
    ["成员项目"],
  );
  assert.equal(
    requests.find((r) => r.method === "DELETE").headers["X-QD-Account"],
    user.id,
  );
  assert.ok(
    !requests.some((r) => r.url === "/api/rooms/project-a" && !r.method),
  );
});

test("已打开的项目被创建者删除时返回首页，其他项目仍能进入", async (t) => {
  apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await act(async () => sockets.at(-1).onclose({ code: 4004 }));
  assert.equal(location.search, "");
  assert.deepEqual(
    [...host.querySelectorAll(".room-card-body h2")].map(
      (el) => el.textContent,
    ),
    ["成员项目"],
  );
  await click(host.querySelector(".room-card"));
  assert.equal(new URL(location.href).searchParams.get("room"), "joined");
});

async function sendCapture(host, text) {
  if (!host.querySelector(".capture-composer textarea"))
    await click(button(host, "Agent"));
  const field = host.querySelector(".capture-composer textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    ).set.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await submit(host);
}

test("多选交给助手：右键和顶部入口保留三项，提交整组，确认前不写入", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const calls = [];
  apiFixture(t, undefined, (path, options) => {
    if (path !== "/api/agent/chat/arranged-capture") return;
    calls.push(JSON.parse(options.body));
    return response({ text: "收到三项", tasks: [], commands: [] });
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  const titles = ["核对通告", "试音", "音乐授权", "其他待办"];
  const note = {
    ...createObject(original.id, "note"),
    noteKind: "checklist",
    blocks: titles.map((title) => makeBlock(title)),
  };
  const sync = (revision, data) =>
    act(async () => {
      sockets.at(-1).onmessage({
        data: JSON.stringify({
          type: "snapshot",
          rows: [{ id: note.id, revision, deleted: false, data }],
        }),
      });
    });
  await sync(1, note);
  const dispatch = (index, type, options) =>
    act(async () => {
      host.querySelectorAll(".pending-panel .todo-copy")[index].dispatchEvent(
        new MouseEvent(type, { bubbles: true, cancelable: true, ...options }),
      );
    });
  const select = async () => {
    for (const index of [0, 1, 2])
      await dispatch(index, "pointerdown", { shiftKey: index > 0 });
  };
  await select();
  await dispatch(1, "pointerdown", { button: 2 });
  await dispatch(1, "contextmenu", { button: 2 });
  await click(button(document.querySelector('[role="menu"]'), "交给助手"));
  assert.equal(host.querySelectorAll(".todo-row.is-selected").length, 3);
  assert.match(
    host.querySelector(".capture-focus").textContent,
    /3 项.*核对通告.*试音.*音乐授权/,
  );
  await sendCapture(host, "帮我梳理这些事情的先后顺序");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].handoff, true);
  assert.deepEqual(calls[0].targets.map((t) => t.title), titles.slice(0, 3));
  assert.ok(calls[0].targets.every((t) => t.selected));
  await click(button(host, "收起助手"));
  await select();
  await click(button(host, "Agent"));
  assert.match(host.querySelector(".capture-focus").textContent, /3 项/);
  await sendCapture(host, "完成");
  assert.equal(host.querySelectorAll(".capture-review li").length, 3);
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 4);
  await click(button(host.querySelector(".capture-review"), "取消"));
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 4);
  await click(button(host, "收起助手"));
  await select();
  await click(button(host, "Agent"));
  await sendCapture(host, "完成");
  const changed = {
    ...note,
    blocks: note.blocks.filter((_, index) => index !== 1),
  };
  await sync(2, changed);
  await click(button(host, "确认执行"));
  assert.match(host.textContent, /所选待办已变化/);
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 3);
  assert.equal(host.querySelectorAll(".done-panel .todo-row").length, 0);

  await click(button(host, "收起助手"));
  await select();
  await click(button(host, "Agent"));
  await sync(3, { ...changed, locked: true });
  await sendCapture(host, "帮我梳理这三条");
  assert.equal(calls.length, 1, "锁定后不能发送缩减的交接范围");
  assert.equal(
    host.querySelector(".capture-composer textarea").value,
    "帮我梳理这三条",
  );
});

test("追问跨开关、项目切换和重载接续原轮，回复包含真实问题且最后只执行一次", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const calls = [];
  const question = "要完成国内的还是海外的？";
  apiFixture(t, undefined, (path, options) => {
    if (path !== "/api/agent/chat/arranged-capture") return;
    const body = JSON.parse(options.body);
    calls.push(body);
    if (body.entries.length === 1)
      return response({
        text: question,
        needsClarification: true,
        tasks: [],
        commands: [],
      });
    const target = body.targets.find((row) => row.title === "海外签约");
    return response({
      text: "请核对",
      needsClarification: false,
      tasks: [],
      commands: [{ op: "complete", target: target.ref, value: "" }],
    });
  });
  const { host, render } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  const frame = { ...createInspirationBoard(original.id), title: "签约项目" };
  const oldMessage = {
    role: "user",
    text: "签约要区分地区",
    at: "2026-01-01T00:00:00.000Z",
  };
  for (const [project, rows] of [
    [
      frame.id,
      [oldMessage, { ...oldMessage, text: "本机建议", localOnly: true }],
    ],
    ["ungrouped", [{ ...oldMessage, text: "别处的随记" }]],
  ]) {
    const key =
      "qingdan.capture.day:" +
      JSON.stringify([user.id, original.id, project, "2026-01-01"]);
    localStorage.setItem(key, JSON.stringify(rows));
  }
  const notes = ["国内签约", "海外签约"].map((title) => ({
    ...createObject(original.id, "note"),
    parentId: frame.id,
    noteKind: "checklist",
    blocks: [makeBlock(title)],
  }));
  async function loadTasks() {
    await act(async () =>
      sockets.at(-1).onmessage({
        data: JSON.stringify({
          type: "snapshot",
          rows: [frame, ...notes].map((data) => ({
            id: data.id,
            revision: 1,
            deleted: false,
            data,
          })),
        }),
      }),
    );
    await click(host.querySelector('[role="tab"][aria-label="签约项目"]'));
  }
  await loadTasks();
  await sendCapture(host, "把谈妥的那份协议算作已完成吧");
  assert.deepEqual(calls[0].history, [
    { role: "user", text: "签约要区分地区" },
  ]);
  assert.ok(host.querySelector('[aria-label="等待补充"]'));
  assert.equal(host.querySelector(".capture-thinking"), null);
  await click(button(host, "收起助手"));
  await click(host.querySelector('[role="tab"][aria-label="未分组"]'));
  await sendCapture(host, "新增待办：买铅笔");
  assert.equal(host.querySelector('[aria-label="等待补充"]'), null);
  assert.equal(calls.length, 1);
  await render({ key: "reload" });
  if (host.querySelector(".room-card"))
    await click(host.querySelector(".room-card"));
  if (!host.querySelector(".project-tabs")) await click(button(host, "排列"));
  await loadTasks();
  await click(button(host, "Agent"));
  assert.ok(host.querySelector('[aria-label="等待补充"]'));
  assert.equal(calls.length, 1);
  await sendCapture(host, "海外那份");
  assert.equal(calls.length, 2);
  assert.equal(calls[1].roundId, calls[0].roundId);
  assert.deepEqual(
    calls[1].entries.map((e) => e.text),
    ["把谈妥的那份协议算作已完成吧", "海外那份"],
  );
  assert.deepEqual(calls[1].questions, [{ after: 1, text: question }]);
  assert.match(host.querySelector(".capture-review").textContent, /海外签约/);
  await click(button(host, "确认执行"));
  assert.match(host.querySelector(".pending-panel").textContent, /国内签约/);
  assert.doesNotMatch(
    host.querySelector(".pending-panel").textContent,
    /海外签约/,
  );
  assert.equal(host.querySelector(".capture-review"), null);
});

test("同名和简称先在本项目处理；外部候选可在原对话选择、核对和取消", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  await sendCapture(
    host,
    "新建灵感板「剪辑」，添加待办：提交开票资料、核对付款凭证",
  );
  await sendCapture(
    host,
    "新建灵感板「财务」，添加待办：提交开票资料、寄送工牌照片",
  );
  const count = (name) =>
    host.querySelector(
      '[role="tab"][aria-label="' + name + '"] .project-tab-count',
    ).textContent;
  await sendCapture(host, "把其他项目里的开票那件事标为完成");
  assert.match(
    host.querySelector(".capture-choice").textContent,
    /剪辑.*提交开票资料/,
  );
  await click(button(host.querySelector(".capture-review"), "取消"));
  assert.equal(count("剪辑"), "2");
  assert.equal(count("财务"), "2");
  await sendCapture(host, "把开票那件事标记为完成");
  assert.match(
    host.querySelector(".capture-review").textContent,
    /财务.*提交开票资料/s,
  );
  assert.doesNotMatch(
    host.querySelector(".capture-review").textContent,
    /剪辑/,
  );
  await click(button(host, "确认执行"));
  assert.equal(count("剪辑"), "2");
  assert.equal(count("财务"), "1");
  await sendCapture(host, "在「剪辑」项目里，把开票那件事标记为完成");
  assert.match(
    host.querySelector(".capture-review").textContent,
    /剪辑.*提交开票资料/s,
  );
  await click(button(host, "确认执行"));
  assert.equal(count("剪辑"), "1");
  for (const action of ["取消", "确认执行"]) {
    await sendCapture(host, "完成「核对付款凭证」");
    assert.match(
      host.querySelector(".capture-choice").textContent,
      /剪辑.*核对付款凭证/,
    );
    await sendCapture(host, "第一个");
    assert.match(
      host.querySelector(".capture-review").textContent,
      /剪辑.*核对付款凭证/s,
    );
    assert.equal(count("剪辑"), "1");
    await click(button(host.querySelector(".capture-review"), action));
  }
  assert.equal(count("剪辑"), "0");
  assert.equal(count("财务"), "1");
  assert.equal(
    requests.filter((r) => r.url.endsWith("/arranged-capture")).length,
    0,
  );
});

test("首批候选缺少语义目标，补查词仍未命中时只需再查一次未展示的待办", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const calls = [];
  const title = "把原片转码给调色师";
  apiFixture(t, undefined, (path, options) => {
    if (path !== "/api/agent/chat/arranged-capture") return;
    const body = JSON.parse(options.body);
    calls.push(body);
    const match = body.targets.find((row) => row.title === title);
    return response(
      match
        ? {
            text: "已定位",
            tasks: [],
            commands: [{ op: "complete", target: match.ref, value: "" }],
          }
        : {
            text: "你指的是哪份素材？",
            needsClarification: true,
            lookupTerms: ["交接素材", "素材交接"],
            tasks: [],
            commands: [],
          },
    );
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  const note = {
    ...createObject(original.id, "note"),
    noteKind: "checklist",
    blocks: [
      ...Array.from({ length: 115 }, (_, n) => makeBlock("核对台账" + n)),
      makeBlock(title),
    ],
  };
  await act(async () =>
    sockets.at(-1).onmessage({
      data: JSON.stringify({
        type: "snapshot",
        rows: [{ id: note.id, revision: 1, deleted: false, data: note }],
      }),
    }),
  );
  await sendCapture(host, "把「交接素材」标为完成");
  assert.equal(calls.length, 2);
  assert.ok(!calls[0].targets.some((row) => row.title === title));
  assert.ok(calls[1].targets.some((row) => row.title === title));
  assert.equal(calls[1].lookupPass, true);
  assert.equal(calls[1].targets.length, 16);
  assert.equal(calls[0].roundId, calls[1].roundId);
  assert.deepEqual(calls[0].entries, calls[1].entries);
  assert.match(
    host.querySelector(".capture-review").textContent,
    /把原片转码给调色师/,
  );
  await click(button(host, "确认执行"));
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 115);
});

test("已查完当前项目时给出查找结果，等待补充且不会重复请求模型", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = apiFixture(t, undefined, (path) => {
    if (path.endsWith("/arranged-capture"))
      return response({
        text: "我来帮你查。",
        tasks: [],
        commands: [],
        needsClarification: false,
        lookupTerms: ["核销凭单"],
      });
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  await sendCapture(host, "只在本项目找，看看是不是有核销凭单。");
  assert.match(
    host.querySelector(".capture-log").textContent,
    /没找到.*核销凭单/,
  );
  assert.ok(host.querySelector('[aria-label="等待补充"]'));
  assert.equal(
    requests.filter((r) => r.url.endsWith("/arranged-capture")).length,
    1,
  );
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 0);
});

test("连接检查只发送项目标识，验证失败保留原话且不会自动重试", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = apiFixture(t, undefined, (path) => {
    if (path === "/api/agent/chat/arranged-capture")
      return response({ error: "模型服务拒绝了访问凭据。" }, 502);
    if (path === "/api/agent/chat/arranged-connection")
      return response({ status: 401, host: "models.example.com", model: "example", editable: true });
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  await click(button(host, "Agent"));
  const input = host.querySelector(".capture-composer textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set.call(input, "核对设计草稿");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await submit(host);
  await click(button(host, "检查连接"));
  assert.match(host.querySelector(".capture-error").textContent, /HTTP 401/);
  assert.match(host.querySelector(".capture-log").textContent, /核对设计草稿/);
  const check = requests.find(r => r.url.endsWith("/arranged-connection"));
  assert.deepEqual(JSON.parse(check.body), {canvasId: original.id, sectionId: "ungrouped"});
  assert.equal(requests.filter(r => r.url.endsWith("/arranged-capture")).length, 1);
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 0);
});

test("项目的上次整理失败后，新的进度消息独立回复，原话仍在历史里", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = [];
  apiFixture(t, undefined, (url, options) => {
    if (!url.endsWith("/arranged-capture")) return;
    requests.push(JSON.parse(options.body));
    return requests.length === 1
      ? response({ error: "模型回复格式无效，未生成建议。" }, 502)
      : response({ text: "收到，轻单的 bug 已修复。", tasks: [] });
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await sendCapture(host, "核对测试草稿");
  assert.ok(host.querySelector(".capture-error"));
  await sendCapture(host, "我已经修改过轻单的bug了");
  assert.equal(requests.length, 2);
  assert.notEqual(requests[0].roundId, requests[1].roundId);
  assert.deepEqual(
    requests[1].entries.map((e) => e.text),
    ["我已经修改过轻单的bug了"],
  );
  assert.ok(requests[1].history.some((e) => e.text === "核对测试草稿"));
  assert.match(
    host.querySelector(".capture-log").textContent,
    /轻单的 bug 已修复/,
  );
  assert.equal(host.querySelector(".capture-error"), null);
});

test("从报错或首页进入同一助手设置，新建和编辑连接都在面板内", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const originalFormData = globalThis.FormData;
  globalThis.FormData = window.FormData;
  t.after(() => {
    globalThis.FormData = originalFormData;
  });
  const endpoint = "/api/agent/chat/models";
  const catalog = {
    defaultId: "unselected",
    assistantId: null,
    profiles: [],
    modelsEndpoint: endpoint,
    apiFormats: ["responses", "chat_completions"],
  };
  const requests = apiFixture(t, undefined, (url, options) => {
    if (url.endsWith("/arranged-capture"))
      return response({ error: "模型回复格式无效，未生成建议。" }, 502);
    if (url.endsWith("/arranged-connection"))
      return response({
        status: 200,
        listed: true,
        model: "layout-model",
        host: "models.example.com",
      });
    if (url !== endpoint) return;
    if (options.method !== "POST") return response(catalog);
    const body = JSON.parse(options.body);
    assert.equal(body.action, "add");
    assert.equal(body.useForAssistant, true);
    catalog.assistantId = "layout";
    catalog.profiles = [
      {
        id: "layout",
        model: body.model,
        service: body.service,
        baseUrl: body.baseUrl,
        configured: true,
        editable: true,
      },
    ];
    return response({ ...catalog, added: "layout" });
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await sendCapture(host, "你好");
  await click(button(host.querySelector(".capture-error"), "模型设置"));
  const settings = host.querySelector(
    '.ar-preferences[role="dialog"][data-capture]',
  );
  assert.ok(settings);
  assert.equal(host.querySelector(".agent-workspace"), null);
  assert.equal(settings.querySelector('[aria-label="当前对话主模型"]'), null);
  assert.equal(
    button(settings, "模型连接").getAttribute("aria-pressed"),
    "true",
  );
  await click(button(settings, "新建助手连接"));
  const form = settings.querySelector(".qd-model-inline-editor form");
  assert.ok(form);
  assert.equal(document.querySelector(".agent-workspace-drawer"), null);
  for (const [key, value] of Object.entries({
    service: "测试连接",
    baseUrl: "https://models.example.com/v1",
    apiFormat: "responses",
    model: "layout-model",
    apiKey: "test-only",
  }))
    form.elements.namedItem(key).value = value;
  await act(async () =>
    form.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    ),
  );
  assert.equal(
    settings.querySelector('[aria-label="助手模型"]').value,
    "layout",
  );
  await click(button(settings, "检查助手连接"));
  assert.match(settings.textContent, /通过连接检查/);
  assert.deepEqual(
    JSON.parse(
      requests.find((r) => r.url.endsWith("/arranged-connection")).body,
    ),
    { canvasId: original.id, sectionId: "ungrouped" },
  );
  await click(settings.querySelector(".qd-model-manage-toggle"));
  await click(button(settings, "编辑 测试连接 layout-model"));
  const keyField = settings.querySelector('input[name="apiKey"]');
  assert.equal(keyField.value, "");
  await act(async () =>
    keyField.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  assert.ok(settings.isConnected);
  assert.equal(settings.querySelector(".qd-model-form"), null);
  assert.equal(document.querySelector(".agent-workspace-drawer"), null);
  await click(button(settings, "返回轻单助手"));
  assert.match(host.querySelector(".capture-user-message").textContent, /你好/);
  assert.ok(host.querySelector(".capture-error"));
  await click(button(host, "助手设置"));
  assert.equal(host.querySelector('[aria-label="助手模型"]').value, "layout");
  assert.equal(
    requests.filter((r) => r.url.endsWith("/arranged-capture")).length,
    1,
  );
});

test("排列助手关闭后可继续引导，过时回复不会写入，标题、备注和截止字段一起加入未完成", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const calls = [];
  apiFixture(t, undefined, (path, options) => {
    if (path === "/api/agent/chat/arranged-capture") {
      return new Promise((resolve) =>
        calls.push({ input: JSON.parse(options.body), resolve }),
      );
    }
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  const handle = host.querySelector(".workspace-agent-handle");
  await act(async () => {
    handle.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 400));
  });
  async function write(text) {
    const input = host.querySelector(".capture-composer textarea");
    assert.ok(input && !input.disabled);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit(host);
  }
  await write("周五前把两版封面给小林，都是 PNG，不要水印。");
  await click(button(host, "收起助手"));
  assert.equal(handle.dataset.busy, "true");
  await click(handle);
  await write("改到周四18点，其他要求照旧。");
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls[1].input.entries.map((e) => e.text),
    [
      "周五前把两版封面给小林，都是 PNG，不要水印。",
      "改到周四18点，其他要求照旧。",
    ],
  );
  await click(button(host, "收起助手"));
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 0);
  const revealed = [];
  t.mock.method(window.HTMLElement.prototype, "scrollIntoView", function () {
    if (this.matches(".pending-panel .todo-row")) revealed.push(this);
  });
  async function reply(index, title, dueLocal) {
    await act(async () =>
      calls[index].resolve(
        response({
          text: "已整理",
          tasks: [{ title, dueLocal, detail: "两版均为 PNG，禁止水印。" }],
        }),
      ),
    );
  }
  await reply(1, "给小林两版封面", "2026-12-10T18:00");
  await reply(0, "过时的周五版本", "2026-12-11");
  assert.equal(handle.dataset.busy, undefined);
  const rows = host.querySelectorAll(".pending-panel .todo-row");
  assert.equal(rows.length, 1);
  assert.equal(revealed.length, 1);
  assert.equal(revealed[0], rows[0]);
  assert.equal(host.querySelector(".workspace-agent-panel"), null);
  assert.ok(rows[0].classList.contains("located"));
  assert.match(rows[0].textContent, /给小林两版封面/);
  assert.ok(rows[0].querySelector('[aria-label^="修改截止时间"]'));
  assert.doesNotMatch(host.textContent, /过时的周五版本/);
  await click(button(rows[0], "查看备注：给小林两版封面"));
  assert.match(document.body.textContent, /两版均为 PNG，禁止水印/);
  await click(button(document, "关闭备注"));
  await click(handle);
  assert.match(host.querySelector(".capture-log").textContent, /其他要求照旧/);
  const receipt = button(host, "定位待办：给小林两版封面");
  assert.match(receipt.textContent, /18:00/);
  await click(receipt);
  assert.equal(host.querySelector(".workspace-agent-panel"), null);
  assert.ok(host.querySelector(".pending-panel .todo-row.located"));
  await click(handle);
  await click(button(host, "助手设置"));
  await click(button(host, "历史记录"));
  await click(host.querySelector(".capture-day"));
  assert.ok(host.querySelector(".capture-calendar .rdp-month_grid"));
  await click(button(host, "回到今天"));
  assert.match(host.querySelector(".capture-log").textContent, /给小林两版封面/);
  await click(button(host, "返回轻单助手"));
  await write("今天剪得很顺。");
  await act(async () =>
    calls[2].resolve(response({ text: "记下了。", tasks: [] })),
  );
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 1);
  await write("整理素材，再给小林发链接。");
  const composer = host.querySelector(".capture-composer textarea");
  composer.focus();
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    ).set.call(composer, "下一条还在写");
    composer.dispatchEvent(new Event("input", { bubbles: true }));
    calls[3].resolve(response({
      text: "已整理",
      tasks: [
        { title: "整理素材", detail: "", dueLocal: null },
        { title: "给小林发链接", detail: "", dueLocal: null },
      ],
    }));
  });
  const added = host.querySelectorAll(".pending-panel .todo-row.located");
  assert.equal(added.length, 2);
  assert.match(added[0].textContent, /整理素材/);
  assert.match(added[1].textContent, /给小林发链接/);
  assert.equal(revealed.at(-1), added[1]);
  assert.equal(document.activeElement, composer);
  assert.equal(composer.value, "下一条还在写");
});

test("画布助手建板和加待办，排列显示同一项目，转入未分组可撤销", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  const send = async (text) => {
    if (!host.querySelector(".capture-composer textarea"))
      await click(button(host, "Agent"));
    const field = host.querySelector(".capture-composer textarea");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit(host);
  };
  const tabs = () => [...host.querySelectorAll('.project-tabs [role="tab"]')];
  const selected = () =>
    tabs()
      .find((el) => el.getAttribute("aria-selected") === "true")
      .getAttribute("aria-label");
  await send("新建灵感板「春季拍摄」，添加待办：选场地、写脚本");
  assert.equal(host.querySelectorAll(".inspiration-board").length, 1);
  assert.match(host.querySelector(".frame-title").textContent, /春季拍摄/);
  await click(button(host, "排列"));
  assert.deepEqual(
    tabs().map((el) => el.getAttribute("aria-label")),
    ["春季拍摄", "未分组"],
  );
  assert.equal(selected(), "春季拍摄");
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 2);
  await send("把「写脚本」移回未分组");
  assert.ok(host.querySelector(".capture-review"));
  await click(button(host, "确认执行"));
  const counts = () =>
    tabs().map((el) => el.querySelector(".project-tab-count").textContent);
  assert.deepEqual(counts(), ["1", "1"]);
  await send("撤销");
  await click(button(host, "确认执行"));
  assert.deepEqual(counts(), ["2", "0"]);
  await send("创建一个灵感板，叫后期制作");
  assert.equal(selected(), "后期制作");
  assert.deepEqual(counts(), ["2", "0", "0"]);
  assert.equal(tabs().at(-1).getAttribute("aria-label"), "未分组");
  assert.ok(!requests.some((r) => r.url.endsWith("/arranged-capture")));
});

test("排列助手用本地指令创建真实父子项，模型批量修改先核对，删除可以取消", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = apiFixture(t, undefined, (path, options) => {
    if (path !== "/api/agent/chat/arranged-capture") return;
    const { targets } = JSON.parse(options.body);
    const child = targets.find((it) => it.title === "定场地");
    const parent = targets.find((it) => it.title === "拍摄");
    assert.equal(child.parent, parent.ref);
    return response({
      text: "建议",
      tasks: [],
      commands: [
        { op: "rename", target: child.ref, value: "确认场地" },
        { op: "deadline", target: child.ref, value: "2026-12-11T15:00" },
      ],
    });
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  await click(button(host, "Agent"));
  const send = async (text) => {
    const field = host.querySelector(".capture-composer textarea");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await submit(host);
  };
  const pending = () => host.querySelector(".pending-panel");
  const rows = () => [...pending().querySelectorAll(".todo-row")];
  await send("新建待办「拍摄」，子待办：定场地、收道具");
  assert.equal(rows().length, 3);
  assert.deepEqual(
    rows().map((r) => r.dataset.depth),
    ["0", "1", "1"],
  );
  assert.equal(
    requests.filter((r) => r.url.endsWith("/arranged-capture")).length,
    0,
  );
  await send("帮我细化场地的标题和周五下午三点的时间");
  assert.ok(host.querySelector(".capture-review"));
  assert.match(pending().textContent, /定场地/);
  await click(button(host, "确认执行"));
  assert.match(pending().textContent, /确认场地/);
  assert.equal(pending().querySelectorAll(".todo-due-time").length, 1);
  await send("删除确认场地");
  assert.equal(rows().length, 3);
  await click(button(host.querySelector(".capture-review"), "取消"));
  assert.equal(rows().length, 3);
  assert.equal(host.querySelector(".capture-review"), null);
  await send("删除确认场地");
  await click(button(host, "确认执行"));
  assert.equal(rows().length, 2);
  await send("撤销");
  await click(button(host, "确认执行"));
  assert.equal(rows().length, 3);
});

test("原回执可以补上这周的截止时间，保留已有时间和手动清空的时间", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  const titles = ["排版", "发链接", "归档"];
  const now = new Date();
  const dayKey = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map(value => String(value).padStart(2, "0")).join("-");
  const end = new Date(now);
  const weekday = now.getDay() || 7;
  end.setDate(now.getDate() + (weekday <= 5 ? 5 : 7) - weekday);
  end.setHours(23, 59, 0, 0);
  const notes = titles.map(title => ({
    ...createObject(original.id, "note"), noteKind: "checklist", blocks: [makeBlock(title)],
  }));
  notes[1].blocks[0].dueAt = null;
  notes[2].blocks[0].dueAt = "2027-02-03T10:00:00.000Z";
  localStorage.setItem(
    "qingdan.capture.day:" + JSON.stringify([user.id, original.id, "ungrouped", dayKey]),
    JSON.stringify([
      { id: "old:1", role: "user", text: "这周要排版、发链接、归档", at: now.toISOString() },
      { id: "old:reply", role: "assistant", text: "已加入", noteIds: notes.map(n => n.id), at: now.toISOString() },
    ]),
  );
  await act(async () => sockets.at(-1).onmessage({ data: JSON.stringify({
    type: "snapshot", rows: notes.map(data => ({ id: data.id, revision: 1, deleted: false, data })),
  }) }));
  await click(button(host, "排列"));
  await click(button(host, "Agent"));
  assert.equal(host.querySelectorAll(".capture-restore-time").length, 1);
  await click(button(host, "补上截止时间：排版"));
  assert.equal(host.querySelectorAll(".capture-restore-time").length, 0);
  assert.equal(host.querySelectorAll(".pending-panel .todo-row").length, 3);
  const deadline = note => host.querySelector('[data-task-id="' + note.blocks[0].id + '"] .todo-due-time')?.dateTime;
  assert.equal(deadline(notes[0]), end.toISOString());
  assert.equal(deadline(notes[1]), undefined);
  assert.equal(deadline(notes[2]), "2027-02-03T10:00:00.000Z");
  assert.equal(requests.some(r => r.url.includes("/arranged-capture")), false);
});

async function sharedTodoWorkspace(t, { bound = false } = {}) {
  localStorage.clear();
  sessionStorage.clear();
  const board = {
    ...createInspirationBoard(original.id),
    title: "共享待办项目",
  };
  const note = {
    ...createObject(original.id, "note"),
    parentId: board.id,
    noteKind: "checklist",
    blocks: [makeBlock("核对共享状态")],
  };
  const binding = {
    bindingId: "shared-binding",
    revision: 1,
    enabled: true,
    runnerId: "shared-runner",
    workspaceId: "shared-workspace",
  };
  const noticeTarget = {
    bindingId: "notice-binding", bindingRevision: 1, sectionId: "ungrouped", runId: "pending-batch",
  };
  localStorage.setItem("qingdan.observed-batch:" + JSON.stringify([user.id, original.id]),
    JSON.stringify({version: 1, value: noticeTarget}));
  let remoteTasks = [
    {
      noteId: note.id,
      taskId: note.blocks[0].id,
      text: "核对共享状态",
      done: false,
      generation: 1,
      specRevision: 1,
      noteRevision: 1,
      specStatus: "ready",
      editableText: true,
      instruction: "核对共享状态",
      acceptance: "三个视图一致",
      acceptanceChecks: [],
    },
  ];
  const requests = apiFixture(t, undefined, (url, options) => {
    if (url.startsWith("/api/agent/bindings?") && new URL(url, "http://localhost").searchParams.get("sectionId") === noticeTarget.sectionId)
      return response({ binding: {...binding, bindingId: noticeTarget.bindingId} });
    if (url === "/api/agent/execution/tools" && JSON.parse(options.body).name === "codex_get_run")
      return response({result:{run:{...noticeTarget, queue:{phase:"waiting_human"}}}});
    if (url.startsWith("/api/agent/bindings?"))
      return response({ binding: bound ? binding : null });
    if (url === "/api/agent/devices") return response({ devices: [] });
    if (url === "/api/agent/execution/checklist") {
      const body = JSON.parse(options.body);
      if (body.action === "create")
        remoteTasks = [
          ...remoteTasks,
          {
            ...remoteTasks[0],
            noteId: "remote-new-note",
            taskId: "remote-new-task",
            ...body.tasks[0],
          },
        ];
      return response({
        canvasId: original.id,
        sectionId: board.id,
        sequence: 1,
        tasks: remoteTasks,
        ...(body.action === "create"
          ? { operationId: "created-remotely" }
          : {}),
      });
    }
    if (url.startsWith("/api/agent/execution/runs?"))
      return response({ runs: [] });
    if (url.startsWith("/api/local-runner/"))
      return response({
        runnerId: binding.runnerId,
        connectionStatus: "online",
        models: [],
      });
    if (url.startsWith("/api/agent/chat/state"))
      return response({
        provider: { configured: true },
        thread: null,
        threads: [],
        messages: [],
        memories: [],
        job: null,
      });
    if (url.startsWith("/api/agent/"))
      return response({ error: "此隔离测试未启用其他 Agent 服务" }, 503);
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await act(async () =>
    sockets.at(-1).onmessage({
      data: JSON.stringify({
        type: "snapshot",
        rows: [board, note].map((data) => ({
          id: data.id,
          revision: 1,
          data,
          deleted: false,
        })),
      }),
    }),
  );
  const openAgent = async () => {
    await click(button(host, "查看并处理请求"));
    await click(host.querySelector('summary[aria-label="切换当前项目"]'));
    await click(button(host, "选择项目：" + board.title));
    const closeBinding = document.querySelector(
      '[aria-label="关闭绑定 agent"]',
    );
    if (closeBinding) await click(closeBinding);
  };
  return {
    host,
    requests,
    openAgent,
    setRemoteDone(done) {
      remoteTasks = remoteTasks.map((task) => ({ ...task, done }));
    },
  };
}

for (const bound of [false, true]) {
  test(`${bound ? "已绑定" : "未绑定"} Agent 添加的待办在排列和画布中立即可见`, async (t) => {
    const { host, openAgent } = await sharedTodoWorkspace(t, { bound });
    await openAgent();
    await click(button(host, "添加待办"));
    const input = host.querySelector('textarea[aria-label="新待办"]');
    assert.ok(input);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set.call(input, "Agent 创建的共享待办");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button(host, "保存新待办"));
    await click(button(host, "排列"));
    assert.ok(host.querySelector('[aria-label="完成：Agent 创建的共享待办"]'));
    await click(button(host, "画布"));
    const checkbox = host.querySelector(
      'input[aria-label="完成：Agent 创建的共享待办"]',
    );
    assert.ok(checkbox);
    assert.equal(checkbox.checked, false);
    await openAgent();
    assert.match(
      host.querySelector('ol[aria-label="真实待办"]').textContent,
      /Agent 创建的共享待办/,
    );
  });

  test(`${bound ? "已绑定" : "未绑定"} Agent 与排列画布双向同步完成状态`, async (t) => {
    const { host, openAgent, setRemoteDone } = await sharedTodoWorkspace(t, {
      bound,
    });
    await click(button(host, "排列"));
    await click(button(host, "完成：核对共享状态"));
    await openAgent();
    assert.ok(host.querySelector('[aria-label="移回待办：核对共享状态"]'));
    await click(button(host, "移回待办：核对共享状态"));
    await click(button(host, "画布"));
    assert.equal(
      host.querySelector('input[aria-label="完成：核对共享状态"]').checked,
      false,
    );
    await openAgent();
    await click(button(host, "标记完成待办：核对共享状态"));
    await click(button(host, "排列"));
    assert.equal(
      button(host, "取消完成：核对共享状态").getAttribute("aria-checked"),
      "true",
    );
    await click(button(host, "画布"));
    assert.equal(
      host.querySelector('input[aria-label="完成：核对共享状态"]').checked,
      true,
    );
    setRemoteDone(true);
    await click(host.querySelector('input[aria-label="完成：核对共享状态"]'));
    await openAgent();
    assert.match(
      host.querySelector('ol[aria-label="真实待办"]').textContent,
      /核对共享状态/,
    );
    assert.equal(
      host.querySelector('[aria-label="移回待办：核对共享状态"]'),
      null,
    );
  });
}

test("助手入口随视图切换，更多功能保留原有操作", async (t) => {
  apiFixture(t);
  globalThis.projectRenameDraftRead = () => ({
    view: { dynamicIsland: { enabled: true, pinned: true } },
  });
  t.after(() => {
    delete globalThis.projectRenameDraftRead;
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  for (const surface of ["画布", "排列"]) {
    await click(button(host, surface));
    assert.deepEqual(
      [...host.querySelectorAll(".view-mode-switch button")].map((item) =>
        item.textContent.trim(),
      ),
      ["画布", "排列"],
    );
    assert.ok(host.querySelector(".workspace-agent-handle"));
    assert.equal(host.querySelector(".dynamic-island-mode-button"), null);
    assert.equal(host.querySelector(".dynamic-island"), null);
    assert.ok(host.querySelector('button[aria-label="轻岛"]'));
    assert.equal(button(host, surface).getAttribute("aria-pressed"), "true");
    assert.equal(
      host.querySelector('.nav-start [aria-label="运维资产"]'),
      null,
    );
    assert.equal(host.querySelector('[aria-label="Agent 验证"]'), null);
    assert.equal(host.querySelector(".topbar .lucide-bot"), null);
    assert.equal(host.querySelector('[aria-label="运维资产"]'), null);
    assert.ok(button(host, "邀请协作"));
    assert.ok(button(host, "搜索画布"));
    assert.ok(button(host, "外观与壁纸"));
    const more = button(host, "更多功能");
    await click(more);
    const menu = document.querySelector(".workspace-more");
    assert.ok(menu);
    for (const label of ["帮助", "导出备份", "回收站", "显示待办作者头像"])
      assert.ok(button(menu, label));
    await click(more);
  }
});

for (const features of [undefined, { agent: false }])
  test(`线上 Agent ${features ? "停用" : "未声明可用"}时仅显示开发中提示，旧视图偏好不能绕过`, async (t) => {
    const requests = apiFixture(t, undefined, (url) =>
      url === "/api/session" ? response({ user, features }) : undefined,
    );
    globalThis.projectRenameDraftRead = () => ({ view: { surface: "agent" } });
    t.after(() => {
      delete globalThis.projectRenameDraftRead;
    });
    const { host } = await mount(t);
    await click(host.querySelector(".room-card"));
    assert.match(
      host.querySelector('[role="status"][aria-label="Agent 开发状态"]')
        ?.textContent || "",
      /正在开发中/,
    );
    assert.equal(host.querySelector(".agent-workspace"), null);
    assert.equal(host.querySelector(".agent-workspace textarea"), null);
    await click(button(host, "返回排列"));
    assert.equal(button(host, "排列").getAttribute("aria-pressed"), "true");
    await click(button(host, "Agent"));
    assert.match(host.textContent, /Agent 正在开发中/);
    assert.equal(
      requests.some(({ url }) =>
        /^\/api\/(agent|local-runner|local-agent)/.test(url),
      ),
      false,
    );
  });

test("官网用户恢复旧工作区的项目对话，无需连接本机服务", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  const requests = apiFixture(t, undefined, (url) => {
    if (url === "/api/session")
      return response({ user, features: { agent: true, webAgent: true } });
    if (url === "/api/agent/devices")
      return response({ enabled: true, devices: [] });
    if (url.startsWith("/api/agent/bindings?"))
      return response({ binding: null });
    if (url.startsWith("/api/agent/chat/state"))
      return response({
        threads: [],
        thread: null,
        messages: [],
        memories: [],
        job: null,
        provider: { configured: true, model: "test-model" },
        memoryEpoch: 0,
      });
  });
  globalThis.projectRenameDraftRead = () => ({ view: { surface: "agent" } });
  t.after(() => { delete globalThis.projectRenameDraftRead; });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  assert.ok(host.querySelector(".agent-workspace"));
  assert.equal(document.querySelector('[aria-label="关闭绑定 agent"]'), null);
  assert.ok(
    requests.some(
      ({ url }) =>
        url.startsWith("/api/agent/chat/state?") &&
        new URL(url, "https://release.invalid").searchParams.get(
          "bindingId",
        ) === "web:project-a:ungrouped",
    ),
  );
  assert.equal(
    requests.some(({ url }) => url.startsWith("/api/local-")),
    false,
  );
});

test("同账号重新校验后停用 Agent 会立即卸载操作区", async (t) => {
  let enabled = true;
  apiFixture(t, undefined, (url) =>
    url === "/api/session"
      ? response({ user, features: { agent: enabled } })
      : undefined,
  );
  globalThis.projectRenameDraftRead = () => ({ view: { surface: "agent" } });
  t.after(() => { delete globalThis.projectRenameDraftRead; });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  assert.ok(host.querySelector(".agent-workspace"));
  enabled = false;
  await act(async () => window.dispatchEvent(new Event("focus")));
  assert.equal(!!host.querySelector(".agent-workspace"), false);
  assert.match(host.textContent, /Agent 正在开发中/);
});

test("首次打开有提醒的助手后，输入、发送、确认和再次打开都留在同一个首页", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  // Keep the real presence lifecycle active under JSDOM, including the
  // render between closing the dock and removing its reminder cards.
  window.Element.prototype.animate = () =>
    assert.fail("减少动态效果时不应播放动画");
  window.matchMedia = (query) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    addEventListener() {},
    removeEventListener() {},
  });
  t.after(() => {
    delete window.Element.prototype.animate;
    delete window.matchMedia;
  });
  const note = {
    ...createObject(original.id, "note"),
    noteKind: "checklist",
    blocks: [makeBlock("检查样片")],
  };
  const state = newReview("Asia/Shanghai");
  state.items.push({
    id: "follow-up",
    noteId: note.id,
    taskId: note.blocks[0].id,
    reason: "follow",
    at: Date.now(),
    until: null,
    due: null,
    read: false,
  });
  const greeting = "你好！有什么需要我记录的，都可以直接说。";
  const requests = apiFixture(t, undefined, (url, options) => {
    if (url.endsWith("/assistant-review")) return response(state);
    if (url.endsWith("/arranged-capture")) {
      assert.equal(JSON.parse(options.body).entries.at(-1).text, "你好");
      return response({ text: greeting, tasks: [], commands: [] });
    }
  });
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  await act(async () =>
    sockets.at(-1).onmessage({
      data: JSON.stringify({
        type: "snapshot",
        rows: [{ id: note.id, data: note, revision: 1, deleted: false }],
      }),
    }),
  );
  const handle = host.querySelector(".workspace-agent-handle");
  await click(handle);
  const frame = host.querySelector(".ar-window");
  const field = frame.querySelector(".ar-chat textarea");
  const card = frame.querySelector(".ar-item");
  const heading = frame.querySelector(".capture-identity").textContent;
  assert.match(card.textContent, /检查样片/);
  assert.ok(field && !field.disabled);
  await act(async () => {
    field.click();
    field.focus();
  });
  assert.equal(document.activeElement, field);
  assert.equal(host.querySelector(".workspace-agent-panel"), frame);
  assert.equal(frame.querySelector(".ar-item"), card);
  assert.equal(frame.querySelector(".capture-identity").textContent, heading);
  await sendCapture(host, "你好");
  const reminders = frame.querySelector('[aria-label="待办提醒列表"]');
  const conversation = frame.querySelector(
    '[role="log"][aria-label="与轻单助手的对话"]',
  );
  assert.equal(reminders.querySelector(".ar-item"), card);
  assert.ok(
    reminders.compareDocumentPosition(conversation) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  );
  assert.equal(
    conversation.querySelector(".capture-user-message").textContent,
    "你好",
  );
  assert.equal(
    conversation.querySelector(".capture-answer > p").textContent,
    greeting,
  );
  assert.ok(conversation.querySelector(".capture-answer > .capture-mark"));
  assert.equal(conversation.querySelector(".ar-item"), null);
  assert.equal(frame.querySelector(".capture-review, .capture-error"), null);
  await sendCapture(host, "新增待办：寄样片");
  assert.match(frame.querySelector(".capture-log").textContent, /寄样片/);
  await sendCapture(host, "删除「寄样片」");
  assert.match(frame.querySelector(".capture-review").textContent, /寄样片/);
  await click(button(frame, "确认执行"));
  assert.equal(frame.querySelector(".ar-chat textarea"), field);
  assert.equal(frame.querySelector(".ar-item"), card);
  assert.doesNotMatch(
    host.querySelector(".pending-panel").textContent,
    /寄样片/,
  );
  await click(button(frame, "收起助手"));
  await click(handle);
  assert.ok(host.querySelector(".ar-window .ar-chat textarea"));
  assert.equal(
    host.querySelector(".ar-window .capture-answer > p").textContent,
    greeting,
  );
  assert.equal(
    requests.filter((r) => r.url.endsWith("/arranged-capture")).length,
    1,
  );
});

test("默认助手切换操作示例、日历和提醒时保持同一尺寸", async (t) => {
  localStorage.clear();
  apiFixture(t);
  const style = document.createElement("style");
  for (const sheet of ["workspace-agent-dock.css", "assistant-review.css"]) {
    style.textContent += await readFile(
      new URL("../src/agent/" + sheet, import.meta.url),
      "utf8",
    );
  }
  document.head.append(style);
  t.after(() => style.remove());
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "Agent"));
  const size = () => {
    const { width, height } = getComputedStyle(
      host.querySelector(".workspace-agent-panel"),
    );
    return { width, height };
  };
  const expected = size();
  assert.equal(expected.height, "560px");
  assert.match(
    getComputedStyle(
      host.querySelector(".workspace-agent-panel"),
    ).getPropertyValue("--panel-width"),
    /\b520px\b/,
  );
  await click(button(host, "助手设置"));
  await click(button(host, "操作示例"));
  assert.ok(host.querySelector(".capture-examples"));
  assert.deepEqual(size(), expected);
  await click(button(host, "历史记录"));
  await click(host.querySelector(".capture-day"));
  assert.ok(host.querySelector(".capture-calendar"));
  assert.deepEqual(size(), expected);
  await click(button(host, "提醒设置"));
  assert.ok(host.querySelector(".ar-scroll"));
  assert.deepEqual(size(), expected);
  await click(button(host, "返回轻单助手"));
  assert.deepEqual(size(), expected);
});

test("旧的助手布局和拖动、双击、方向键都不能改变固定窗口", async (t) => {
  localStorage.clear();
  const oldLayout = JSON.stringify({
    version: 1,
    value: { width: 805, height: 660, top: 125, right: 24 },
  });
  const keys = ["capture", "workspace"].flatMap((mode) =>
    ["window", "sheet"].map(
      (device) =>
        "qingdan.agent-layout:" + JSON.stringify([user.id, mode, device]),
    ),
  );
  for (const key of keys) localStorage.setItem(key, oldLayout);
  apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  const frame = () => host.querySelector(".workspace-agent-panel");
  async function checkFixed() {
    const node = frame();
    assert.ok(node);
    assert.equal(
      node.querySelector(
        ".agent-panel-edge, .agent-panel-measure, .agent-layout-reset",
      ),
      null,
    );
    assert.equal(
      node.querySelector('[role="separator"][aria-controls="' + node.id + '"]'),
      null,
    );
    const heading = node.querySelector(".workspace-agent-heading");
    assert.equal(heading.querySelector(".capture-identity").title, "");
    await act(async () => {
      for (const [type, x] of [
        ["pointerdown", 120],
        ["pointermove", 320],
        ["pointerup", 320],
        ["dblclick", 120],
      ]) {
        heading.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: x,
          }),
        );
      }
      heading.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          key: "ArrowLeft",
          shiftKey: true,
        }),
      );
    });
    for (const property of ["width", "height", "top", "right"])
      assert.equal(node.style[property], "", property);
    assert.ok(keys.every((key) => localStorage.getItem(key) === oldLayout));
  }
  await click(button(host, "Agent"));
  await checkFixed();
  await click(button(host, "全部提醒"));
  await checkFixed();
  const inbox = frame();
  await click(inbox.querySelector(".ar-chat textarea"));
  assert.equal(frame(), inbox);
  await click(button(host, "助手设置"));
  await checkFixed();
  await click(button(host, "返回轻单助手"));
  await click(button(host, "收起助手"));
  await click(button(host, "排列"));
  await click(button(host, "Agent"));
  await checkFixed();
});

test("切换画布时静止指针不会打开助手，离开后重新悬停仍可打开", async (t) => {
  localStorage.clear();
  sessionStorage.clear();
  apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await click(button(host, "排列"));
  const point = { bubbles: true, clientX: 648, clientY: 31, detail: 1 };
  await act(async () => {
    button(host, "画布").dispatchEvent(new MouseEvent("click", point));
  });
  const handle = host.querySelector(".topbar .workspace-agent-handle");
  for (const expected of ["false", "true"]) {
    await act(async () => {
      handle.dispatchEvent(new MouseEvent("pointerover", point));
      await new Promise((resolve) => setTimeout(resolve, 400));
    });
    assert.equal(handle.getAttribute("aria-expanded"), expected);
    await act(async () => {
      handle.dispatchEvent(new MouseEvent("pointerout", point));
    });
  }
});

test("画布和排列的助手就地打开设置，返回后保留草稿", async (t) => {
  apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  assert.ok(host.querySelector(".topbar .workspace-agent-handle"));
  await click(button(host, "Agent"));
  assert.ok(
    host.querySelector(
      ".workspace-agent-panel.ar-window[data-capture] .ar-chat textarea",
    ),
  );
  assert.equal(host.querySelector(".agent-workspace"), null);
  assert.equal(button(host, "画布").getAttribute("aria-pressed"), "true");
  const input = host.querySelector(".capture-composer textarea");
  assert.ok(input && !input.disabled);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    ).set.call(input, "保留我的画布草稿");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(
    host.querySelector(
      '[title="打开完整对话"],[aria-label="完整对话"],[aria-label="查看随记"]',
    ),
    null,
  );
  await click(button(host, "助手设置"));
  const panel = host.querySelector(
    '.workspace-agent-panel[data-capture][aria-label="助手设置"]',
  );
  assert.ok(panel);
  assert.equal(host.querySelector(".agent-workspace"), null);
  assert.equal(document.querySelector(".agent-workspace-drawer"), null);
  assert.equal(button(host, "Agent").getAttribute("aria-expanded"), "true");
  assert.ok(host.querySelector('[aria-label="画布工具"]'));
  assert.equal(host.querySelector('[aria-label="Agent 验证"]'), null);
  assert.equal(host.querySelector(".topbar .lucide-bot"), null);
  await click(button(host, "外观与壁纸"));
  assert.ok(host.querySelector(".qd-skin-editor"));
  await click(button(host, "关闭外观设置"));
  assert.equal(host.querySelector(".qd-skin-editor"), null);
  assert.equal(host.querySelector(".ar-preferences"), panel);
  assert.equal(button(host, "Agent").getAttribute("aria-expanded"), "true");
  await click(button(host, "返回轻单助手"));
  assert.equal(button(host, "画布").getAttribute("aria-pressed"), "true");
  assert.equal(
    host.querySelector(".capture-composer textarea").value,
    "保留我的画布草稿",
  );
  await click(button(host, "排列"));
  assert.equal(host.querySelector(".agent-workspace"), null);
  assert.equal(button(host, "排列").getAttribute("aria-pressed"), "true");
  assert.ok(host.querySelector(".topbar .ar-leading .view-mode-switch"));
  assert.ok(host.querySelector(".topbar .workspace-agent-handle"));
  assert.equal(host.querySelectorAll(".workspace-agent-handle").length, 1);
  assert.ok(
    host.querySelector(
      ".arranged-toolbar .arranged-project-heading .project-navigation",
    ),
  );
  await click(button(host, "Agent"));
  assert.equal(
    host.querySelector('[aria-label="今天的事或问题"]').value,
    "保留我的画布草稿",
  );
  await click(button(host, "助手设置"));
  assert.ok(host.querySelector(".ar-preferences"));
  assert.equal(host.querySelector(".agent-workspace"), null);
  await click(button(host, "画布"));
  assert.equal(host.querySelector(".agent-workspace"), null);
  assert.ok(host.querySelector(".topbar .workspace-agent-handle"));
  assert.ok(host.querySelector('[aria-label="画布工具"]'));
});

test("收纳入口只在画布模式显示，切回后保留原收纳箱", async (t) => {
  apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  const dock = createObject(original.id, "collection");
  await act(async () =>
    sockets.at(-1).onmessage({
      data: JSON.stringify({
        type: "snapshot",
        rows: [{ id: dock.id, revision: 1, data: dock, deleted: false }],
      }),
    }),
  );
  const originalDock = host.querySelector(".collection-dock");
  assert.ok(!!originalDock);
  const dockId = originalDock.dataset.objectId;
  await click(button(host, "排列"));
  assert.equal(host.querySelectorAll(".arranged-collection").length, 0);
  assert.equal(host.querySelectorAll(".collection-dock").length, 0);
  await click(button(host, "画布"));
  assert.equal(host.querySelector(".collection-dock")?.dataset.objectId, dockId);
});

test("排列分开展示创建时间与截止时间，保留灵感板、清单和便签创建时间", async (t) => {
  apiFixture(t);
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  const createdAt = "2026-10-01T01:02:00.000Z";
  const board = { ...createInspirationBoard(original.id), createdAt };
  const checklist = {
    ...createObject(original.id, "note"),
    parentId: board.id,
    noteKind: "checklist",
    createdAt,
    blocks: [
      {
        ...makeBlock("核对创建时间"),
        createdAt: "2026-10-02T03:04:00.000Z",
        dueAt: "2027-01-01T12:00:00.000Z",
      },
    ],
  };
  const sticky = {
    ...createObject(original.id, "note"),
    noteKind: "text",
    createdAt,
  };
  await act(async () =>
    sockets.at(-1).onmessage({
      data: JSON.stringify({
        type: "snapshot",
        rows: [board, checklist, sticky].map((data) => ({
          id: data.id,
          revision: 1,
          data,
          deleted: false,
        })),
      }),
    }),
  );
  assert.equal(
    host.querySelector(".frame-created-at").getAttribute("datetime"),
    createdAt,
  );
  assert.equal(host.querySelectorAll(".board-add").length, 0);
  assert.equal(host.querySelectorAll(".note-created-at").length, 2);
  await click(button(host, "排列"));
  const time = host.querySelector(
    `[data-task-id="${checklist.blocks[0].id}"] .todo-created-meta time`,
  );
  assert.equal(time?.getAttribute("datetime"), "2026-10-02T03:04:00.000Z");
  const due = host.querySelector(".pending-panel .todo-due-time");
  assert.equal(due?.getAttribute("datetime"), "2027-01-01T12:00:00.000Z");
  assert.match(due.textContent, /截止/);
  assert.ok(
    [...host.querySelectorAll(".checklist-created-at")].some(
      (el) => el.getAttribute("datetime") === createdAt,
    ),
  );
});

test("首页重命名入口只对创建者显示，保存后卡片与再次进入的标题更新", async (t) => {
  const requests = apiFixture(t);
  const { host } = await mount(t);
  assert.equal(
    host.querySelectorAll('[aria-label^="修改项目名称："]').length,
    1,
  );
  assert.equal(host.querySelector("button button"), null);
  await openRename(host);
  assert.equal(host.querySelector('[role="dialog"] input').value, "原项目");
  assert.equal(
    document.activeElement,
    host.querySelector('[role="dialog"] input'),
  );
  await fill(host, "  本周计划  ");
  await submit(host);
  const patch = requests.find((entry) => entry.method === "PATCH");
  assert.equal(patch.url, "/api/rooms/project-a");
  assert.equal(patch.headers["X-QD-Account"], user.id);
  assert.deepEqual(JSON.parse(patch.body), { name: "本周计划" });
  assert.equal(host.querySelector('[role="dialog"]'), null);
  assert.ok(
    [...host.querySelectorAll("h2")].some(
      (heading) => heading.textContent === "本周计划",
    ),
  );
  await click(host.querySelector(".room-card"));
  assert.equal(host.querySelector(".board-title").textContent, "本周计划");
  assert.equal(sockets.at(-1).readyState, 1);
  await click(button(host, "修改项目名称：本周计划"));
  await fill(host, "画布内改名");
  await submit(host);
  assert.equal(host.querySelector(".board-title").textContent, "画布内改名");
  await click(button(host, "返回画布列表"));
  assert.ok(
    [...host.querySelectorAll("h2")].some(
      (heading) => heading.textContent === "画布内改名",
    ),
  );
});

test("空名称不提交，取消不修改；失败保留输入并能重试，保存期间不重复发送", async (t) => {
  let resolve;
  let attempts = 0;
  const requests = apiFixture(t, (body) => {
    attempts++;
    return attempts === 1
      ? new Promise((done) => {
          resolve = done;
        })
      : response({ room: { ...original, name: body.name } });
  });
  const { host } = await mount(t);
  await openRename(host);
  await fill(host, "   ");
  assert.equal(button(host, "保存名称").disabled, true);
  await submit(host);
  assert.equal(attempts, 0);
  await fill(host, "待保存名称");
  await submit(host);
  await submit(host);
  assert.equal(attempts, 1);
  assert.equal(host.querySelector('[role="dialog"] input').disabled, true);
  await act(async () => resolve(response({ error: "网络暂时不可用" }, 503)));
  assert.match(
    host.querySelector('[role="dialog"] [role="alert"]').textContent,
    /网络暂时不可用/,
  );
  assert.equal(host.querySelector('[role="dialog"] input').value, "待保存名称");
  await submit(host);
  assert.equal(attempts, 2);
  await click(button(host, "修改项目名称：待保存名称"));
  await fill(host, "不会保存");
  await click(button(host, "取消"));
  assert.equal(requests.filter((entry) => entry.method === "PATCH").length, 2);
  assert.ok(
    [...host.querySelectorAll("h2")].some(
      (heading) => heading.textContent === "待保存名称",
    ),
  );
});

test("会话失效后迟到的改名响应不会进入登录界面", async (t) => {
  let resolve;
  apiFixture(
    t,
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { host } = await mount(t);
  await openRename(host);
  await fill(host, "旧账号私有名称");
  await submit(host);
  await act(async () =>
    window.dispatchEvent(new Event("qingdan-session-expired")),
  );
  await act(async () =>
    resolve(response({ room: { ...original, name: "旧账号私有名称" } })),
  );
  assert.equal(host.textContent.includes("旧账号私有名称"), false);
  assert.equal(host.querySelector('[role="dialog"]'), null);
  assert.ok(host.querySelector('input[autocomplete="username"]'));
});

test("取消弹窗并离开项目后迟到保存只更新列表，不重新打开画布", async (t) => {
  let resolve;
  apiFixture(
    t,
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  await openRename(host);
  await fill(host, "离开后的新名");
  await submit(host);
  await click(button(host, "关闭弹窗"));
  await click(button(host, "返回画布列表"));
  await act(async () =>
    resolve(response({ room: { ...original, name: "离开后的新名" } })),
  );
  assert.ok(host.querySelector(".home"));
  assert.equal(location.search, "");
  assert.ok(
    [...host.querySelectorAll("h2")].some(
      (heading) => heading.textContent === "离开后的新名",
    ),
  );
});

test("改名同步本地备份元数据，不重连、重写对象或产生撤销记录", async (t) => {
  let workspace;
  function Probe({ room }) {
    workspace = useRoomWorkspace(room, user);
    return null;
  }
  const { render } = await mount(t, Probe, { room: original });
  const objects = workspace.state.objects;
  const socket = sockets.at(-1);
  const connections = sockets.length;
  await render({ room: { ...original, name: "元数据新名称" } });
  assert.equal(workspace.state.boards[0].name, "元数据新名称");
  assert.equal(workspace.state.objects, objects);
  assert.equal(workspace.canUndo, false);
  assert.equal(sockets.length, connections);
  assert.equal(socket.readyState, 1);
  assert.deepEqual(socket.sent, []);
});

for (const destination of ["列表", "详情"])
  test(`改名成功后较早发出的${destination}读取不能覆盖新名称`, async (t) => {
    let finishSave, finishRead;
    let delayRead = false,
      freshName = "";
    const path = destination === "列表" ? "/api/rooms" : "/api/rooms/project-a";
    apiFixture(
      t,
      () =>
        new Promise((resolve) => {
          finishSave = resolve;
        }),
      (url) => {
        if (url !== path) return null;
        if (freshName)
          return response(
            destination === "列表"
              ? { rooms: [{ ...original, name: freshName }] }
              : { room: { ...original, name: freshName } },
          );
        return delayRead
          ? new Promise((resolve) => {
              finishRead = resolve;
            })
          : null;
      },
    );
    const { host } = await mount(t);
    if (destination === "列表") await click(host.querySelector(".room-card"));
    await openRename(host);
    await fill(host, "已保存的新名称");
    await submit(host);
    await click(button(host, "关闭弹窗"));
    delayRead = true;
    await click(
      destination === "列表"
        ? button(host, "返回画布列表")
        : host.querySelector(".room-card"),
    );
    assert.ok(finishRead);
    await act(async () =>
      finishSave(response({ room: { ...original, name: "已保存的新名称" } })),
    );
    await act(async () =>
      finishRead(
        response(
          destination === "列表" ? { rooms: [original] } : { room: original },
        ),
      ),
    );
    assert.equal(
      host.querySelector(
        destination === "列表" ? ".room-card h2" : ".board-title",
      ).textContent,
      "已保存的新名称",
    );
    freshName = "另一设备的更新";
    if (destination === "列表") {
      await click(host.querySelector(".room-card"));
      await click(button(host, "返回画布列表"));
    } else {
      await click(button(host, "返回画布列表"));
      await click(host.querySelector(".room-card"));
    }
    assert.equal(
      host.querySelector(
        destination === "列表" ? ".room-card h2" : ".board-title",
      ).textContent,
      freshName,
    );
  });

test("草稿初始化完成前收到改名也采用最新名称", async (t) => {
  let finishDraft, workspace;
  const pending = new Promise((resolve) => {
    finishDraft = resolve;
  });
  globalThis.projectRenameDraftRead = () => pending;
  t.after(() => {
    delete globalThis.projectRenameDraftRead;
  });
  function Probe({ room }) {
    workspace = useRoomWorkspace(room, user);
    return null;
  }
  const { render } = await mount(t, Probe, { room: original });
  assert.equal(workspace.state, null);
  await render({ room: { ...original, name: "初始化中的新名称" } });
  await act(async () => finishDraft(undefined));
  assert.equal(workspace.state.boards[0].name, "初始化中的新名称");
  assert.equal(workspace.canUndo, false);
});

test("邀请失败解除生成状态，可重试，重置期间不能复制旧链接", async (t) => {
  sessionStorage.clear();
  let finish;
  const requests = apiFixture(t, undefined, (url) =>
    url === "/api/rooms/project-a/invite"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : undefined,
  );
  const { host } = await mount(t);
  await click(host.querySelector(".room-card"));
  const opener = button(host, "邀请协作");
  opener.focus();
  await click(opener);
  const dialog = host.querySelector('[role="dialog"][aria-label="邀请协作"]');
  assert.match(dialog.querySelector('[role="status"]').textContent, /正在生成/);
  await act(async () => finish(response({ error: "连接中断" }, 503)));
  assert.doesNotMatch(dialog.querySelector("textarea").placeholder, /正在生成/);
  assert.match(dialog.querySelector('[role="alert"]').textContent, /连接中断/);
  assert.equal(button(dialog, "复制邀请链接").disabled, true);
  await click(button(dialog, "重试生成邀请链接"));
  await act(async () => finish(response({ invite: "sample-token" })));
  assert.match(dialog.querySelector("textarea").value, /sample-token/);
  await click(button(dialog, "重置邀请链接"));
  assert.equal(button(dialog, "复制邀请链接").disabled, true);
  assert.equal(dialog.querySelector("textarea").value, "");
  await act(async () => finish(response({ invite: "new-token" })));
  assert.match(dialog.querySelector("textarea").value, /new-token/);
  assert.equal(requests.filter((r) => r.url.endsWith("/invite")).length, 3);
  await act(async () =>
    dialog.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  assert.equal(document.activeElement, opener);
});
