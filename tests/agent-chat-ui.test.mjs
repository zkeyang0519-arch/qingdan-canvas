import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { browserLocks } from "./fixtures/browser-locks.mjs";

const dom = new JSDOM('<div id="root"></div>', {
  url: "http://127.0.0.1:8788",
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
test.beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  navigator.locks = browserLocks();
});
const { createRoot } = await import("react-dom/client");
const temp = mkdtempSync(resolve("node_modules/.cache/agent-chat-ui-"));
await build({
  entryPoints: [resolve("src/agent/ChatPanel.jsx")],
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  loader: { ".css": "empty" },
  outfile: resolve(temp, "ui.mjs"),
});
const { default: ChatPanel } = await import(
  pathToFileURL(resolve(temp, "ui.mjs"))
);
rmSync(temp, { recursive: true, force: true });

const field = (label) => document.querySelector(`[aria-label="${label}"]`);
const button = (label) =>
  [...document.querySelectorAll("button")].find(
    (element) =>
      element.textContent.trim() === label ||
      element.getAttribute("aria-label") === label,
  );
async function click(label) {
  const element = button(label);
  assert.ok(element, label);
  assert.equal(element.disabled, false, label);
  await act(async () => element.click());
}
async function edit(label, value) {
  const element = field(label);
  assert.ok(element, label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      element.tagName === "INPUT"
        ? window.HTMLInputElement.prototype
        : window.HTMLTextAreaElement.prototype,
      "value",
    ).set.call(element, value);
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
}
const thread = {
  id: "chat",
  bindingId: "bound",
  title: "检查文档",
  createdAt: "2026-11-05T00:00:00Z",
  updatedAt: "2026-11-05T00:00:00Z",
};
const assistant = {
  id: "assistant-1",
  bindingId: "bound",
  chatId: "chat",
  sequence: 2,
  role: "assistant",
  createdAt: thread.createdAt,
  text: "先整理项目的安装说明。",
  tasks: [
    {
      text: "整理安装说明",
      instruction: "检查 README",
      acceptance: "有安装步骤",
    },
  ],
  memories: [{ scope: "project", key: "文档语言", value: "简体中文" }],
  taskProposal: { status: "draft" },
  memoryStates: ["available"],
};

function fixture({ configured = true, bound = true, existing = false } = {}) {
  const calls = [];
  let selected = existing ? thread : null;
  let messages = existing ? [structuredClone(assistant)] : [];
  let job = null;
  let memories = [];
  let memoryEpoch = 0;
  let loseSave = false;
  let noSaveReceipt = false;
  let loseState = false;
  let submissions = 0;
  let bindingRevision = 2;
  let newChat = null;
  let sendStatus = "queued";
  let project;
  let failNew = false;
  const sentRequests = new Map();
  const requestCloud = async (route, options = {}) => {
    calls.push({ route, ...options });
    if (route.startsWith("/api/agent/bindings?"))
      return {
        binding: bound
          ? { bindingId: "bound", revision: bindingRevision, enabled: true }
          : null,
      };
    if (route.startsWith("/api/agent/chat/state")) {
      if (loseState && route.includes("bindingId=")) {
        loseState = false;
        throw Error("无法刷新聊天状态");
      }
      const requested = new URL(route, "https://local.test").searchParams.get(
        "chatId",
      );
      const viewingNew = newChat && requested === newChat.id;
      return structuredClone({
        provider: {
          configured,
          model: "deepseek-flash",
          format: "deepseek",
          host: "api.deepseek.com",
        },
        threads: [newChat, selected].filter(Boolean),
        thread: viewingNew ? newChat : selected,
        messages: viewingNew ? [] : messages,
        job: viewingNew ? null : job,
        memories,
        memoryEpoch,
        hasMore: false,
        ...(project ? { project } : {}),
      });
    }
    if (route.startsWith("/api/agent/chat/request?")) {
      const id = new URL(route, "https://fixture.test").searchParams.get(
        "requestId",
      );
      const sent = sentRequests.get(id);
      return sent
        ? structuredClone({
            found: true,
            thread,
            message: sent.message,
            job: { ...job, chatId: thread.id, userMessageId: sent.message.id },
          })
        : { found: false };
    }
    if (route.endsWith("/new")) {
      newChat = { ...thread, id: "new-chat", title: "新聊天" };
      if (failNew) {
        failNew = false;
        throw Object.assign(Error("项目总结尚未连接"), { status: 409 });
      }
      if (project) project = { ...project, status: "queued", ready: false };
      return { thread: newChat };
    }
    if (route.startsWith("/api/agent/project/state"))
      return structuredClone(project);
    if (route.endsWith("/annotation-source")) return { text: assistant.text };
    if (route.endsWith("/send")) {
      selected = thread;
      const message = {
        id: "user-1",
        bindingId: "bound",
        chatId: "chat",
        sequence: 1,
        role: "user",
        createdAt: thread.createdAt,
        text: options.body.text,
        ...(options.body.annotations
          ? {
              provenance: {
                annotations: structuredClone(options.body.annotations),
              },
            }
          : {}),
        tasks: [],
        memories: [],
      };
      messages = [message];
      job = {
        id: `job-${++submissions}`,
        status: sendStatus,
        chatId: thread.id,
        userMessageId: message.id,
      };
      sentRequests.set(options.body.requestId, { message });
      if (sendStatus === "succeeded") messages.push(structuredClone(assistant));
      return { thread, message, job };
    }
    if (route.endsWith("/save-tasks")) {
      if (noSaveReceipt) {
        noSaveReceipt = false;
        throw Object.assign(
          Error(
            "来源已变化，尚未查到保存回执。可再次核对，旧提案不会重新写入。",
          ),
          { status: 409 },
        );
      }
      if (loseSave) {
        loseSave = false;
        throw Error("保存回执未收到");
      }
      messages = messages.map((m) =>
        m.id === assistant.id
          ? { ...m, taskProposal: { status: "saved", operationId: "op" } }
          : m,
      );
      return {
        saved: true,
        messageId: assistant.id,
        operationId: "op",
        taskIds: ["task-1"],
      };
    }
    if (route.endsWith("/remember")) {
      const memory = {
        id: "m1",
        bindingId: "bound",
        scope: "project",
        key: "文档语言",
        value: "简体中文",
        sourceMessageId: assistant.id,
        revision: 2,
        status: "active",
        updatedAt: thread.createdAt,
      };
      memories = [memory];
      memoryEpoch++;
      messages = messages.map((m) =>
        m.id === assistant.id ? { ...m, memoryStates: ["saved"] } : m,
      );
      return memory;
    }
    if (route.endsWith("/memory")) {
      const body = options.body;
      memoryEpoch++;
      if (body.action === "delete") {
        memories = memories.filter((memory) => memory.id !== body.id);
        messages = messages.map((m) =>
          m.id === assistant.id
            ? { ...m, invalidated: true, memoryStates: ["deleted"] }
            : m,
        );
        return { memories, memoryEpoch };
      }
      const memory = {
        id: body.id || "m1",
        bindingId: body.bindingId ?? null,
        scope: body.scope,
        key: body.key,
        value: body.value,
        sourceMessageId: null,
        revision: (body.expectedRevision || 0) + 1,
        status: "active",
        updatedAt: thread.createdAt,
      };
      memories = [memory];
      return { memory, memories, memoryEpoch };
    }
    throw Error(`unexpected ${route}`);
  };
  return {
    calls,
    requestCloud,
    setProject(value) {
      project = structuredClone(value);
    },
    publishSummary(value) {
      project = structuredClone(value);
      selected = selected || thread;
      messages.push({
        ...assistant,
        id: "summary-message",
        sequence: 3,
        text: "汇总结果：已完成登录，下一步补充退出功能。",
        tasks: [],
        memories: [],
        provenance: { kind: "project_summary" },
      });
    },
    failNewInitialization() {
      failNew = true;
    },
    complete() {
      job = { ...job, status: "succeeded" };
      messages.push(structuredClone(assistant));
    },
    loseSave() {
      loseSave = true;
    },
    waitForSaveReceipt() {
      noSaveReceipt = true;
    },
    loseState() {
      loseState = true;
    },
    makeJobStale() {
      job = { ...job, status: "stale" };
    },
    rebind() {
      bindingRevision++;
    },
    terminalSend(status) {
      sendStatus = status;
    },
    recoverProposal(tasks) {
      messages = messages.map((message) => ({
        ...message,
        invalidated: true,
        taskProposal: { status: "saving", tasks },
      }));
    },
    existingProjectMemory() {
      memories = [
        {
          id: "m1",
          bindingId: "bound",
          scope: "project",
          key: "文档语言",
          value: "中文",
          sourceMessageId: null,
          revision: 1,
          status: "active",
          updatedAt: thread.createdAt,
        },
      ];
    },
  };
}

async function mount(f, extra = {}) {
  assert.equal(
    typeof ChatPanel,
    "function",
    "step 6 has a dedicated chat panel",
  );
  const root = createRoot(document.getElementById("root"));
  await act(async () =>
    root.render(
      React.createElement(ChatPanel, {
        roomId: "canvas",
        userId: "alice",
        pages: [{ id: "project", title: "我的项目" }],
        requestCloud: f.requestCloud,
        ...extra,
      }),
    ),
  );
  const close = () => act(async () => root.unmount());
  close.render = (next = {}) =>
    act(async () =>
      root.render(
        React.createElement(ChatPanel, {
          roomId: "canvas",
          userId: "alice",
          pages: [{ id: "project", title: "我的项目" }],
          requestCloud: f.requestCloud,
          ...extra,
          ...next,
        }),
      ),
    );
  return close;
}

test("批注独立于聊天草稿，重新进入可编辑、移除；送达后可查看已发送原文", async () => {
  const f = fixture({ existing: true });
  let close = await mount(f);
  try {
    await edit("聊天消息", "保留追问");
    const quote = () => act(async () => field("引用回答").click());
    await quote();
    await edit("编辑批注 1", "核对首条");
    assert.equal(field("聊天消息").value, "保留追问");
    await quote();
    await edit("编辑批注 2", "另一条");
    assert.equal(
      document.querySelectorAll('[aria-label="待发送引用"] li').length,
      2,
    );
    await close();
    close = await mount(f);
    assert.equal(
      document.querySelectorAll('[aria-label="待发送引用"] li').length,
      2,
    );
    await act(async () => field("移除引用 2").click());
    assert.equal(field("聊天消息").value, "保留追问");
    await act(async () => field("发送").click());
    const body = f.calls.find((x) => x.route.endsWith("/send")).body;
    assert.equal(body.text, "保留追问");
    assert.equal(body.annotations.length, 1);
    assert.equal(body.annotations[0].note, "核对首条");
    assert.ok(!("preview" in body.annotations[0]));
    const chip = document.querySelector('[aria-label="这条消息的引用"] button');
    assert.ok(chip);
    await act(async () => chip.click());
    assert.ok(
      document.querySelector(".qd-reference-source mark") ||
        document.querySelector("[data-reply-source]"),
    );
  } finally {
    await close();
  }
});
test("source rejection preserves the question and annotations until the user removes the invalid reference", async () => {
  const f = fixture({ existing: true });
  const original = f.requestCloud;
  let rejected = 0;
  f.requestCloud = async (route, options = {}) => {
    if (route.endsWith("/send") && options.body?.annotations?.length) {
      rejected++;
      throw Object.assign(Error("引用来源已不可用。"), { status: 404 });
    }
    return original(route, options);
  };
  const close = await mount(f);
  try {
    await act(async () => field("引用回答").click());
    await edit("聊天消息", "再检查一次");
    await act(async () => field("发送").click());
    assert.equal(rejected, 1);
    assert.equal(
      document.querySelectorAll('[aria-label="待发送引用"] li').length,
      1,
    );
    assert.equal(field("聊天消息").value, "再检查一次");
    assert.match(document.body.textContent, /来源已不可用/);
    await act(async () => field("移除引用 1").click());
    await act(async () => field("发送").click());
    assert.equal(
      f.calls.find((x) => x.route.endsWith("/send")).body.text,
      "再检查一次",
    );
  } finally {
    await close();
  }
});
const recallProjects = [
  {
    bindingId: "bound",
    bindingRevision: 2,
    projectTitle: "当前项目",
    canvasTitle: "个人画布",
  },
  {
    bindingId: "other",
    bindingRevision: 7,
    projectTitle: "报表",
    canvasTitle: "工作画布",
  },
];

test("查历史只在明确选择后发送项目授权，本轮送达后普通消息不携带范围", async () => {
  const f = fixture({ existing: true });
  f.terminalSend("succeeded");
  const original = f.requestCloud;
  let projectReads = 0;
  f.requestCloud = (route, options) => {
    if (route.endsWith("/history-projects")) {
      projectReads++;
      return Promise.resolve({ projects: recallProjects });
    }
    return original(route, options);
  };
  const close = await mount(f, { embedded: true });
  try {
    assert.equal(projectReads, 0);
    await click("查历史");
    const choices = [
      ...document.querySelectorAll(".agent-history-projects input"),
    ];
    assert.equal(choices.length, 2);
    assert.equal(choices[0].checked, true);
    await act(async () => choices[1].click());
    await click("用于本次提问");
    await edit("聊天消息", "上次讨论了什么？");
    await click("开始");
    const first = f.calls.filter((c) => c.route.endsWith("/send"))[0];
    assert.deepEqual(first.body.historyScope, {
      bindings: [
        { bindingId: "bound", bindingRevision: 2 },
        { bindingId: "other", bindingRevision: 7 },
      ],
    });
    assert.equal(first.body.bindingId, "bound");
    assert.ok(button("查历史"));
    await edit("聊天消息", "普通提问");
    await click("开始");
    assert.equal(
      f.calls.filter((c) => c.route.endsWith("/send")).at(-1).body.historyScope,
      undefined,
    );
    assert.equal(projectReads, 1);
  } finally {
    await close();
  }
});

test("查历史发送回执丢失后沿用原请求与原范围，核对成功后清空选择", async () => {
  const f = fixture({ existing: true }),
    original = f.requestCloud;
  let lost = true;
  f.requestCloud = async (route, options) => {
    if (route.endsWith("/history-projects"))
      return { projects: recallProjects };
    const value = await original(route, options);
    if (route.endsWith("/send") && lost) {
      lost = false;
      throw Error("发送回执丢失");
    }
    return value;
  };
  const close = await mount(f);
  try {
    await click("查历史");
    await click("用于本次提问");
    await edit("聊天消息", "查聊天历史");
    await click("发送");
    const sends = () => f.calls.filter((c) => c.route.endsWith("/send"));
    assert.equal(sends().length, 1);
    assert.deepEqual(sends()[0].body.historyScope, {
      bindings: [{ bindingId: "bound", bindingRevision: 2 }],
    });
    await click("刷新聊天与记忆");
    assert.ok(
      f.calls.some(
        (c) =>
          c.route.includes("/chat/request?") &&
          c.route.includes(sends()[0].body.requestId),
      ),
    );
    assert.equal(sends().length, 1);
    assert.ok(button("查历史"));
  } finally {
    await close();
  }
});

test("跨项目授权失效且服务端确认未受理后可重选项目，保留问题并不自动发送", async () => {
  const f = fixture({ existing: true }),
    original = f.requestCloud;
  const attempts = [];
  f.requestCloud = async (route, options) => {
    if (route.endsWith("/history-projects"))
      return { projects: recallProjects };
    if (route.endsWith("/send")) {
      attempts.push(options.body);
      if (attempts.length === 1)
        throw Object.assign(Error("历史项目授权已变化"), { status: 409 });
    }
    return original(route, options);
  };
  const close = await mount(f);
  try {
    await click("查历史");
    await act(async () =>
      document.querySelectorAll(".agent-history-projects input")[1].click(),
    );
    await click("用于本次提问");
    await edit("聊天消息", "查上周讨论的方案");
    await click("发送");
    assert.match(document.body.textContent, /历史项目授权已变化/);
    assert.equal(field("聊天消息").value, "查上周讨论的方案");
    assert.equal(attempts.length, 1);
    await click("查历史");
    await click("用于本次提问");
    await click("发送");
    assert.notEqual(attempts[0].requestId, attempts[1].requestId);
    assert.deepEqual(attempts[1].historyScope, {
      bindings: [{ bindingId: "bound", bindingRevision: 2 }],
    });
  } finally {
    await close();
  }
});

test("点击结构化历史来源定位原消息且保留草稿，权限撤销立即移除原文", async () => {
  const f = fixture({ existing: true }),
    original = f.requestCloud;
  const source = {
    ...recallProjects[1],
    chatId: "prior-chat",
    messageId: "prior-b",
    threadTitle: "上线安排",
    createdAt: thread.createdAt,
  };
  let denied = false,
    reads = 0;
  f.requestCloud = async (route, options) => {
    if (route.startsWith("/api/agent/chat/history-window?")) {
      reads++;
      const params = new URL(route, "https://fixture.test").searchParams;
      assert.deepEqual(Object.fromEntries(params), {
        bindingId: "other",
        bindingRevision: "7",
        chatId: "prior-chat",
        messageId: "prior-b",
      });
      if (denied) throw Object.assign(Error("来源已不可用"), { status: 403 });
      return {
        source,
        messages: [
          { messageId: "prior-a", role: "user", text: "前一条消息" },
          { messageId: "prior-b", role: "assistant", text: "有权查看的原文" },
          { messageId: "prior-c", role: "user", text: "后一条消息" },
        ],
      };
    }
    const data = await original(route, options);
    if (route.includes("/chat/state") && data.messages)
      data.messages = data.messages.map((m) => ({
        ...m,
        historySources: [source],
      }));
    return data;
  };
  const close = await mount(f);
  try {
    await edit("聊天消息", "保留正在写的草稿");
    const sources = document.querySelector("details.agent-history-sources");
    assert.equal(sources.open, false);
    await act(async () => sources.querySelector("summary").click());
    const citation = sources.querySelector("button");
    assert.match(citation.textContent, /报表.*上线安排/);
    assert.equal(reads, 0);
    await act(async () => citation.click());
    const dialog = field("历史原文");
    assert.match(
      dialog.querySelector('[aria-current="true"]').textContent,
      /有权查看的原文/,
    );
    assert.match(dialog.textContent, /前一条消息.*后一条消息/);
    await click("关闭历史原文");
    assert.equal(field("聊天消息").value, "保留正在写的草稿");
    assert.doesNotMatch(document.body.textContent, /有权查看的原文/);
    await act(async () => citation.click());
    denied = true;
    await act(async () => window.dispatchEvent(new window.Event("focus")));
    assert.equal(field("历史原文"), null);
    assert.match(document.body.textContent, /来源已不可用/);
    assert.doesNotMatch(document.body.textContent, /先整理项目的安装说明/);
    assert.doesNotMatch(document.body.textContent, /有权查看的原文/);
    await close.render({ userId: "bob" });
    assert.equal(field("历史原文"), null);
    assert.equal(f.calls.filter((c) => c.method === "POST").length, 0);
  } finally {
    await close();
  }
});

test("批量规划进入新聊天并保留原草稿，确认卡使用原计划标识发送", async () => {
  const f = fixture({ existing: true }),
    original = f.requestCloud;
  let handler,
    planning = false;
  const pendingTask = {
    id: "plan-batch",
    status: "waiting_plan",
    goal: "处理两项待办",
    plan: { status: "pending", questionId: "confirm-v1", revision: 1 },
    steps: [
      {
        id: "a",
        title: "检查说明",
        description: "检查说明",
        status: "pending",
      },
      {
        id: "b",
        title: "更新示例",
        description: "更新示例",
        status: "pending",
      },
    ],
    questions: [],
    activities: [],
  };
  f.requestCloud = async (route, options = {}) => {
    const value = await original(route, options);
    if (route.endsWith("/send") && options.body.chatId === "new-chat") {
      planning = true;
      return {
        ...value,
        thread: { ...thread, id: "new-chat" },
        message: { ...value.message, chatId: "new-chat" },
        job: { ...value.job, chatId: "new-chat", status: "succeeded" },
      };
    }
    if (
      planning &&
      route.startsWith("/api/agent/chat/state") &&
      route.includes("chatId=new-chat")
    )
      return {
        ...value,
        thread: { ...thread, id: "new-chat" },
        messages: [],
        job: null,
        harnessTask: pendingTask,
      };
    return value;
  };
  const close = await mount(f, {
    onPlanHandler: (submit) => {
      handler = submit;
    },
  });
  try {
    await edit("聊天消息", "保留原聊天草稿");
    assert.equal(typeof handler, "function");
    let accepted;
    await act(async () => {
      accepted = await handler([
        {
          text: "检查说明",
          instruction: "读取 README",
          acceptance: "安装步骤准确",
        },
        { text: "更新示例", acceptance: "示例可运行" },
      ]);
    });
    assert.equal(accepted, true);
    const sent = f.calls.filter((c) => c.route.endsWith("/send"));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].body.chatId, "new-chat");
    assert.match(sent[0].body.text, /安装步骤准确/);
    assert.match(sent[0].body.text, /示例可运行/);
    assert.ok(button("确认并开始执行"));
    assert.equal(document.querySelectorAll(".agent-task-activity").length, 2);
    assert.ok(
      Object.values(window.localStorage).some((value) =>
        value.includes("保留原聊天草稿"),
      ),
    );
    await click("确认并开始执行");
    const confirm = f.calls.filter((c) => c.route.endsWith("/send")).at(-1);
    assert.deepEqual(confirm.body.taskReply, {
      taskId: "plan-batch",
      questionId: "confirm-v1",
    });
    assert.equal(
      f.calls.some((c) => c.body?.name === "codex_create_run"),
      false,
    );
  } finally {
    await close();
  }
});

test("harness waiting can be stopped from the composer without an inline stop button", async () => {
  const f = fixture({ existing: true });
  const original = f.requestCloud;
  let status = "waiting_external";
  const stops = [];
  f.requestCloud = async (route, options = {}) => {
    if (route === "/local/task/stop") {
      stops.push(options.body);
      status = "cancelled";
      return { ok: true };
    }
    const value = await original(route, options);
    if (
      route.startsWith("/api/agent/chat/state") &&
      route.includes("bindingId=")
    )
      value.harnessTask = {
        id: "task-live",
        status,
        goal: "等待生成图片",
        steps: [],
        questions: [],
        activities: [],
        progress: "等待原任务",
        automaticWait: true,
      };
    return value;
  };
  const close = await mount(f, { embedded: true });
  try {
    assert.equal(button("停止任务推进"), undefined);
    assert.equal(document.querySelectorAll('[data-state="stop"]').length, 1);
    assert.ok(button("停止").closest(".agent-chat-composer"));
    await edit("聊天消息", "补充要求");
    assert.equal(document.querySelectorAll('[data-state="stop"]').length, 0);
    await edit("聊天消息", "");
    await click("停止");
    assert.deepEqual(stops, [
      { bindingId: "bound", chatId: "chat", taskId: "task-live" },
    ]);
    assert.equal(button("停止任务推进"), undefined);
  } finally {
    await close();
  }
});

test("a completed summary appears automatically with the drawer closed and keeps the chat draft", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture({ existing: true });
  const project = {
    bindingId: "bound",
    bindingRevision: 2,
    status: "running",
    ready: false,
    activeRunId: "summary-run",
    summaryRevision: 0,
    summary: null,
  };
  f.setProject(project);
  const close = await mount(f, { embedded: true, summaryOpen: false });
  try {
    assert.equal(document.querySelector('[aria-label="项目摘要"]'), null);
    await edit("聊天消息", "保留我的草稿");
    f.publishSummary({
      ...project,
      status: "ready",
      ready: true,
      summaryRevision: 1,
      sourceRunId: "summary-run",
      summary: { overview: "已完成登录" },
    });
    await act(async () => t.mock.timers.tick(2000));
    const messages = document.querySelector('[aria-label="聊天消息记录"]');
    assert.match(messages.textContent, /助手 · 项目摘要/);
    assert.match(messages.textContent, /下一步补充退出功能/);
    assert.equal(field("聊天消息").value, "保留我的草稿");
    await act(async () => t.mock.timers.tick(6000));
    assert.equal(messages.textContent.split("汇总结果").length - 1, 1);
    assert.equal(
      f.calls.filter((call) => call.route.endsWith("/send")).length,
      0,
    );
  } finally {
    await close();
  }
});

test("summary-created first chat transfers the unsent draft without sending it", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture();
  const project = {
    bindingId: "bound",
    bindingRevision: 2,
    status: "running",
    ready: false,
    activeRunId: "summary-run",
    summaryRevision: 0,
    summary: null,
  };
  f.setProject(project);
  const close = await mount(f, { embedded: true, summaryOpen: false });
  try {
    await edit("聊天消息", "等摘要后再发送这段需求");
    f.publishSummary({
      ...project,
      status: "ready",
      ready: true,
      summaryRevision: 1,
      sourceRunId: "summary-run",
      summary: { overview: "已完成登录" },
    });
    await act(async () => t.mock.timers.tick(2000));
    assert.equal(field("聊天消息").value, "等摘要后再发送这段需求");
    assert.match(
      document.querySelector('[aria-label="聊天消息记录"]').textContent,
      /下一步补充退出功能/,
    );
    assert.equal(
      f.calls.filter((call) => call.route.endsWith("/send")).length,
      0,
    );
  } finally {
    await close();
  }
});

test("embedded chat keeps its composer while memory drawer opens and removes trial navigation", async () => {
  window.sessionStorage.clear();
  const f = fixture({ existing: true });
  let closed = 0;
  const close = await mount(f, {
    embedded: true,
    onMemoryClose: () => closed++,
  });
  try {
    assert.equal(field("聊天项目"), null);
    assert.equal(document.querySelector('[aria-label="管理记忆"]'), null);
    await edit("聊天消息", "尚未发送的讨论");
    await close.render({ memoryOpen: true });
    assert.ok(document.querySelector('[role="dialog"][aria-label="记忆"]'));
    assert.equal(field("聊天消息").value, "尚未发送的讨论");
    await click("关闭记忆");
    assert.equal(closed, 1);
    await close.render({ memoryOpen: false });
    assert.equal(field("聊天消息").value, "尚未发送的讨论");
    assert.equal(f.calls.filter((c) => c.route.endsWith("/send")).length, 0);
    assert.doesNotMatch(document.body.textContent, /第 5 步|第 3 步/);
  } finally {
    await close();
  }
});

test("embedded proposal notifies adjacent checklist only after a confirmed save", async () => {
  window.sessionStorage.clear();
  const f = fixture({ existing: true }),
    saved = [];
  const close = await mount(f, {
    embedded: true,
    onTasksSaved: (receipt) => saved.push(receipt),
  });
  try {
    f.loseSave();
    await click("保存到真实清单");
    assert.equal(saved.length, 0);
    await click("保存到真实清单");
    assert.equal(saved.length, 1);
    assert.equal(saved[0].messageId, assistant.id);
    assert.match(document.body.textContent, /已保存到真实清单/);
    assert.doesNotMatch(document.body.textContent, /第 5 步/);
  } finally {
    await close();
  }
});

test("embedded drafts are isolated by account, project and chat and never automatically sent", async () => {
  window.sessionStorage.clear();
  const f = fixture({ existing: true });
  const close = await mount(f, { embedded: true });
  try {
    await edit("聊天消息", "项目甲草稿");
    await close.render({ pages: [{ id: "second", title: "另一个项目" }] });
    assert.equal(field("聊天消息").value, "");
    await edit("聊天消息", "项目乙草稿");
    await close.render();
    assert.equal(field("聊天消息").value, "项目甲草稿");
    await close.render({ userId: "bob" });
    assert.equal(field("聊天消息").value, "");
    await close.render();
    assert.equal(field("聊天消息").value, "项目甲草稿");
    await click("新聊天");
    assert.equal(field("聊天消息").value, "");
    await edit("聊天消息", "新聊天草稿");
    await click("查看聊天历史");
    await act(async () => {
      field("聊天历史").value = "chat";
      field("聊天历史").dispatchEvent(
        new window.Event("change", { bubbles: true }),
      );
    });
    assert.equal(field("聊天消息").value, "项目甲草稿");
    assert.equal(f.calls.filter((c) => c.route.endsWith("/send")).length, 0);
  } finally {
    await close();
  }
});

test("embedded project summary opens on demand without starting a native summary job", async () => {
  window.sessionStorage.clear();
  const f = fixture({ existing: true });
  f.setProject({
    status: "uninitialized",
    ready: false,
    summaryRevision: 0,
    summary: null,
  });
  const close = await mount(f, { embedded: true });
  try {
    assert.equal(document.querySelector('[aria-label="项目摘要"]'), null);
    await edit("聊天消息", "摘要准备前的草稿");
    await close.render({ summaryOpen: true });
    assert.ok(document.querySelector('[role="dialog"][aria-label="项目摘要"]'));
    assert.equal(field("聊天消息").value, "摘要准备前的草稿");
    assert.equal(f.calls.filter((c) => c.method === "POST").length, 0);
  } finally {
    await close();
  }
});

test("已知作业立即等候完成，单个在途读取即可显示回复", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture(),
    original = f.requestCloud;
  const waits = [];
  f.requestCloud = async (route, options) => {
    if (route.includes("waitForJobId=")) {
      await new Promise((resolve) =>
        waits.push({ signal: options.signal, resolve }),
      );
    }
    return original(route, options);
  };
  const close = await mount(f, { embedded: true });
  try {
    await edit("聊天消息", "检查说明");
    await click("开始");
    const pending = waits.filter((w) => !w.signal.aborted);
    assert.equal(pending.length, 1);
    await act(async () => t.mock.timers.tick(2100));
    assert.equal(waits.filter((w) => !w.signal.aborted).length, 1);
    f.complete();
    await act(async () => pending[0].resolve());
    assert.match(document.body.textContent, /先整理项目的安装说明/);
    // Same response must retire the old send receipt before switching chats,
    // even though /request returned a running job before the wait.
    assert.doesNotMatch(
      document.body.textContent,
      /原消息已保留，可核对处理结果/,
    );
    await click("新聊天");
    assert.doesNotMatch(
      document.body.textContent,
      /原消息已保留，可核对处理结果/,
    );
  } finally {
    await close();
    for (const w of waits) w.resolve();
  }
});

test("step 6 polls a queued chat and saves an edited proposal once using the same request ID on retry", async () => {
  const f = fixture(),
    close = await mount(f);
  try {
    await edit("聊天消息", "帮我检查文档");
    await click("发送");
    assert.match(document.body.textContent, /正在整理回复/);
    assert.equal(button("停止").disabled, false);
    f.complete();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 2150)));
    assert.match(document.body.textContent, /先整理项目的安装说明/);
    await edit("提案第 1 项执行要求", "检查 README 和 docs");
    f.loseSave();
    await click("保存到真实清单");
    assert.equal(field("提案第 1 项执行要求").value, "检查 README 和 docs");
    await click("保存到真实清单");
    assert.match(document.body.textContent, /已保存到真实清单/);
    const writes = f.calls.filter((call) => call.route.endsWith("/save-tasks"));
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0].body, writes[1].body);
    assert.deepEqual(writes[0].body.tasks, [
      {
        text: "整理安装说明",
        instruction: "检查 README 和 docs",
        acceptance: "有安装步骤",
      },
    ]);
    assert.equal(
      f.calls.filter((call) => call.route.endsWith("/send")).length,
      1,
    );
    assert.ok(f.calls.every((call) => call.accountId === "alice"));
  } finally {
    await close();
  }
});

test("a terminal send receipt immediately reads the assistant reply from state", async () => {
  const f = fixture();
  f.terminalSend("succeeded");
  const close = await mount(f);
  try {
    await edit("聊天消息", "读取已经完成的回复");
    await click("发送");
    assert.match(document.body.textContent, /先整理项目的安装说明/);
    const send = f.calls.findIndex((call) => call.route.endsWith("/send"));
    assert.equal(f.calls[send].body.bindingRevision, 2);
    assert.ok(
      f.calls
        .slice(send + 1)
        .some(
          (call) =>
            call.route.includes("/state") &&
            call.route.includes("bindingRevision=2"),
        ),
    );
  } finally {
    await close();
  }
});

test("a finished reply reconciles a temporarily missing receipt and unlocks the next message without losing its draft", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = fixture();
  const original = f.requestCloud;
  let hideReceipt = false;
  f.requestCloud = async (route, options) => {
    if (hideReceipt && route.startsWith("/api/agent/chat/request?")) {
      hideReceipt = false;
      return { found: false };
    }
    return original(route, options);
  };
  const close = await mount(f, { embedded: true });
  try {
    await edit("聊天消息", "第一条任务");
    await click("开始");
    await edit("聊天消息", "任务完成后继续这条消息");
    f.complete();
    hideReceipt = true;
    await act(async () => t.mock.timers.tick(700));
    assert.equal(field("聊天消息").disabled, false);
    await act(async () => t.mock.timers.tick(700));
    assert.equal(field("聊天消息").value, "任务完成后继续这条消息");
    assert.equal(button("开始").disabled, false);
    await click("开始");
    const sends = f.calls.filter((call) => call.route.endsWith("/send"));
    assert.equal(sends.length, 2);
    assert.equal(sends[1].body.text, "任务完成后继续这条消息");
  } finally {
    await close();
  }
});

test("an invalidated saving proposal checks for its original receipt without offering another write", async () => {
  const f = fixture({ existing: true });
  const tasks = [
    {
      text: "确认过的待办",
      instruction: "上次提交的编辑内容",
      acceptance: "按确认过的标准验收",
    },
  ];
  f.recoverProposal(tasks);
  const close = await mount(f);
  try {
    const requirement = field("提案第 1 项执行要求");
    assert.ok(requirement);
    assert.equal(requirement.value, tasks[0].instruction);
    assert.equal(requirement.readOnly, true);
    assert.match(
      document.body.textContent,
      /来源已变化，仅核对原保存结果，不会重新写入/,
    );
    assert.equal(button("核对并重试保存"), undefined);
    f.waitForSaveReceipt();
    await click("核对保存结果");
    assert.match(document.body.textContent, /尚未查到保存回执/);
    assert.equal(field("提案第 1 项执行要求").value, tasks[0].instruction);
    await click("核对保存结果");
    const writes = f.calls.filter((call) => call.route.endsWith("/save-tasks"));
    assert.equal(writes.length, 2);
    for (const write of writes) {
      assert.equal(write.body.bindingRevision, 2);
      assert.deepEqual(write.body.tasks, tasks);
    }
    assert.match(document.body.textContent, /已保存到真实清单/);
  } finally {
    await close();
  }
});

test("personal memory remains usable without a binding or a configured model", async () => {
  const f = fixture({ configured: false, bound: false }),
    close = await mount(f);
  try {
    assert.match(document.body.textContent, /服务端配置/);
    assert.equal(button("发送").disabled, true);
    await click("新增记忆");
    await edit("记忆名称", "回复语言");
    await edit("记忆内容", "中文");
    await click("保存记忆");
    assert.match(document.body.textContent, /手动添加/);
    await click("编辑记忆：回复语言");
    await edit("记忆内容", "简体中文");
    await click("保存记忆");
    const saves = f.calls.filter((call) => call.body?.action === "save");
    assert.equal(saves[0].body.scope, "personal");
    assert.equal("bindingId" in saves[0].body, false);
    assert.equal("bindingRevision" in saves[0].body, false);
    assert.equal(saves[1].body.expectedRevision, 1);
    assert.equal(saves[1].body.value, "简体中文");
    await click("删除记忆：回复语言");
    assert.equal(
      f.calls.find((call) => call.body?.action === "delete").body
        .expectedRevision,
      2,
    );
    assert.doesNotMatch(document.body.textContent, /回复语言/);
  } finally {
    await close();
  }
});

test("explicitly remembering uses the project revision and forgetting prevents using the old chat candidate", async () => {
  const f = fixture({ existing: true });
  f.existingProjectMemory();
  const close = await mount(f);
  try {
    assert.equal(
      f.calls.some((call) => call.route.endsWith("/remember")),
      false,
    );
    await click("记住：文档语言");
    const remember = f.calls.find((call) => call.route.endsWith("/remember"));
    assert.equal(remember.body.bindingId, "bound");
    assert.equal(remember.body.bindingRevision, 2);
    assert.equal(remember.body.expectedMemoryId, "m1");
    assert.equal(remember.body.expectedRevision, 1);
    await click("项目约定");
    assert.match(document.body.textContent, /来自聊天建议/);
    await click("删除记忆：文档语言");
    assert.equal(
      f.calls.find((call) => call.body?.action === "delete").body
        .bindingRevision,
      2,
    );
    assert.match(document.body.textContent, /先整理项目的安装说明/);
    assert.match(document.body.textContent, /记忆已删除/);
    assert.equal(button("记住：文档语言").disabled, true);
    assert.equal(button("保存到真实清单").disabled, true);
  } finally {
    await close();
  }
});

test("forgetting disables cached candidates even if the refresh fails", async () => {
  const f = fixture({ existing: true });
  f.existingProjectMemory();
  const close = await mount(f);
  try {
    await click("项目约定");
    f.loseState();
    await click("删除记忆：文档语言");
    assert.match(document.body.textContent, /无法刷新聊天状态/);
    assert.equal(button("记住：文档语言").disabled, true);
    assert.equal(button("保存到真实清单").disabled, true);
    await click("刷新聊天与记忆");
    assert.match(document.body.textContent, /记忆已删除/);
  } finally {
    await close();
  }
});

test("a stale model job restores the input and only an explicit resend submits a new job", async () => {
  const f = fixture(),
    close = await mount(f);
  try {
    await edit("聊天消息", "讨论项目要求");
    await click("发送");
    f.makeJobStale();
    await click("刷新聊天与记忆");
    assert.match(document.body.textContent, /记忆已更改，请重新发送/);
    assert.equal(field("聊天消息").value, "讨论项目要求");
    assert.equal(
      f.calls.filter((call) => call.route.endsWith("/send")).length,
      1,
    );
    await click("发送");
    const sends = f.calls.filter((call) => call.route.endsWith("/send"));
    assert.equal(sends.length, 2);
    assert.notEqual(sends[0].body.requestId, sends[1].body.requestId);
    assert.equal(sends[1].body.chatId, "chat");
  } finally {
    await close();
  }
});

test("a new chat keeps the prior project conversation selectable", async () => {
  const f = fixture({ existing: true }),
    close = await mount(f);
  try {
    await click("新聊天");
    assert.equal(
      f.calls.find((call) => call.route.endsWith("/new")).body.bindingRevision,
      2,
    );
    assert.equal(field("聊天历史").value, "new-chat");
    assert.doesNotMatch(document.body.textContent, /先整理项目的安装说明/);
    const picker = field("聊天历史");
    await act(async () => {
      picker.value = "chat";
      picker.dispatchEvent(new window.Event("change", { bubbles: true }));
    });
    assert.match(document.body.textContent, /先整理项目的安装说明/);
    assert.ok(f.calls.some((call) => call.route.includes("chatId=chat")));
  } finally {
    await close();
  }
});

test("新聊天等候自身状态时立即清除上一聊天的任务卡和补发结果", async () => {
  const f = fixture({ existing: true }),
    original = f.requestCloud;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let held = false;
  f.requestCloud = async (route, options) => {
    if (!route.startsWith("/api/agent/chat/state?"))
      return original(route, options);
    const target = new URL(route, "https://fixture.test").searchParams.get(
      "chatId",
    );
    if (target === "new-chat") {
      held = true;
      await gate;
    }
    const data = await original(route, options);
    if (data.thread?.id === "chat")
      data.harnessTask = {
        id: "old-chat-card",
        status: "completed",
        activeMessageId: "old-message",
        result: "旧聊天的独有交付文本",
        steps: [],
        activities: [],
        questions: [],
      };
    return data;
  };
  const close = await mount(f);
  try {
    assert.match(document.body.textContent, /旧聊天的独有交付文本/);
    await click("新聊天");
    assert.equal(held, true);
    assert.doesNotMatch(document.body.textContent, /旧聊天的独有交付文本/);
    await act(async () => release());
    assert.equal(field("聊天历史").value, "new-chat");
  } finally {
    release();
    await close();
  }
});

test("a changed binding revision clears the old draft before it can be sent", async () => {
  const f = fixture(),
    close = await mount(f);
  try {
    await edit("聊天消息", "旧项目要求");
    f.rebind();
    await click("发送");
    assert.equal(
      f.calls.some((call) => call.route.endsWith("/send")),
      false,
    );
    assert.equal(field("聊天消息").value, "");
  } finally {
    await close();
  }
});

test("summary updates preserve drafts and absent summaries no longer block ordinary chat", async () => {
  const f = fixture({ existing: true });
  const project = {
    bindingId: "bound",
    bindingRevision: 2,
    status: "queued",
    ready: false,
    stale: false,
    summaryRevision: 0,
    summary: null,
    activeRunId: "summary-run",
  };
  f.setProject(project);
  const close = await mount(f);
  try {
    assert.match(document.body.textContent, /等待项目空闲/);
    await edit("聊天消息", "保留这条准备发送的消息");
    assert.equal(button("发送").disabled, false);
    f.setProject({
      ...project,
      status: "ready",
      ready: true,
      summaryRevision: 1,
      summary: {
        overview: "已检查当前项目",
        completed: [],
        inProgress: [],
        pending: [],
        blockers: [],
        verification: [],
        uncertainties: [],
      },
    });
    await click("刷新总结状态");
    assert.equal(field("聊天消息").value, "保留这条准备发送的消息");
    assert.equal(button("发送").disabled, false);
    f.loseState();
    f.setProject({
      ...project,
      status: "ready",
      ready: true,
      summaryRevision: 2,
      sourceRunId: "refreshed-summary",
      summary: {
        overview: "新的项目摘要",
        completed: [],
        inProgress: [],
        pending: [],
        blockers: [],
        verification: [],
        uncertainties: [],
      },
    });
    await click("刷新总结状态");
    assert.equal(
      button("保存到真实清单").disabled,
      true,
      "changed summary must recheck prior proposals before adoption",
    );
    assert.match(document.body.textContent, /无法刷新聊天状态/);
    await click("刷新聊天与记忆");
    await click("新聊天");
    await edit("聊天消息", "新聊天的草稿");
    assert.equal(button("发送").disabled, false);
    assert.equal(f.calls.filter((c) => c.route.endsWith("/new")).length, 1);
    assert.equal(f.calls.filter((c) => c.route.endsWith("/send")).length, 0);
  } finally {
    await close();
  }
});

test("retrying a newly persisted chat with failed initialization reuses its request", async () => {
  const f = fixture({ existing: true });
  f.failNewInitialization();
  const close = await mount(f);
  try {
    await click("新聊天");
    assert.match(document.body.textContent, /项目总结尚未连接/);
    await click("新聊天");
    const writes = f.calls.filter((c) => c.route.endsWith("/new"));
    assert.equal(writes.length, 2);
    assert.equal(writes[0].body.requestId, writes[1].body.requestId);
  } finally {
    await close();
  }
});
test("opening chat with an uninitialized summary waits for the start button", async () => {
  const f = fixture();
  f.setProject({
    status: "uninitialized",
    ready: false,
    bindingId: "bound",
    bindingRevision: 2,
    summaryRevision: 0,
    summary: null,
  });
  const close = await mount(f);
  try {
    assert.ok(button("开始总结"));
    assert.equal(
      f.calls.some((c) => c.route.endsWith("/initialize")),
      false,
    );
    assert.equal(button("发送").disabled, true);
  } finally {
    await close();
  }
});
