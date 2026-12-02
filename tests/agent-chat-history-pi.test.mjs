import assert from "node:assert/strict";
import { ChatHistoryTurn } from "../scripts/pi-local/history-turn.mjs";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

test("完整短原文只传一次；来源不匹配或仍需分页时继续逐条核对", async () => {
  const source = {
    bindingId: "a",
    bindingRevision: 1,
    chatId: "chat",
    messageId: "m1",
  };
  const items = [{ ...source, snippet: "定位片段" }];
  const original = { source, text: "这条消息的完整内容" };
  for (const [originals, cursor, ready] of [
    [[original], null, true],
    [[{ ...original, source: { ...source, bindingRevision: 2 } }], null, false],
    [
      [{ ...original, source: { ...source, messageId: "outside" } }],
      null,
      false,
    ],
    [[{ ...original, truncated: true }], null, false],
    [[original], "more", false],
  ]) {
    const turn = new ChatHistoryTurn();
    const response = await turn.call("search", { query: "定位" }, async () => ({
      items,
      nextCursor: cursor,
      verifiedOriginals: originals,
    }));
    assert.equal(turn.readOriginal, ready);
    assert.equal(turn.needsTool, !ready);
    if (ready)
      assert.deepEqual(response, {
        verifiedOriginals: originals,
        nextCursor: null,
      });
    else assert.deepEqual(response, { items, nextCursor: cursor });
  }
});
import { openPiChat } from "../scripts/pi-local/rpc-chat.mjs";
import { openMainPi } from "../scripts/pi-main/server.mjs";
import { requestsChatHistory } from "../scripts/pi-local/chat-contract.mjs";
import {
  callItem,
  openResponsesFixture,
  textItem,
} from "./fixtures/pi-local-responses.mjs";

const source = { bindingId: "b2", chatId: "old", messageId: "msg3" };
const scope = {
  accountId: "pi-local",
  bindingId: "pi-local-binding",
  chatId: "current",
  userMessageId: "u1",
  grantJobId: "grant1",
  visible: [],
};
async function setup(t, answer, options, apiFormat = "responses") {
  const base = path.resolve(".tmp");
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(path.join(base, "history-pi-"));
  const provider = await openResponsesFixture(answer, apiFormat);
  const pi = await openPiChat({
    directory,
    settings: provider.settings,
    taskHarness: true,
    requirePlanConfirmation: true,
    tools: { references: () => [], context: () => [] },
    ...options,
  });
  t.after(async () => {
    await pi.close();
    await provider.close();
    assert.equal(path.dirname(directory), base);
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  function turn(text, overrides = {}) {
    return pi.fetch(
      new Request("https://pi.internal/turn", {
        method: "POST",
        body: JSON.stringify({
          jobId: randomUUID(),
          sessionId: randomUUID(),
          scope: { ...scope, ...overrides },
          input: {
            text,
            history: [{ role: "assistant", text: "UNVERIFIED_OLD_ANSWER" }],
            memories: [],
          },
        }),
      }),
    );
  }
  return { pi, provider, turn, directory };
}

test("历史意图和显式选择进入只读查询，普通问答保持零工具", async (t) => {
  assert.equal(
    requestsChatHistory("查一下我们之前的聊天，发布时怎么定的？"),
    true,
  );
  assert.equal(requestsChatHistory("我们上次怎么定的？"), true);
  assert.equal(requestsChatHistory("我们上次为什么改了发布时间？"), true);
  assert.equal(
    requestsChatHistory("品牌项目和客户交付项目上次分别怎么定的截止日期？"),
    true,
  );
  assert.equal(requestsChatHistory("上次改失败，今天请修代码"), false);
  assert.equal(requestsChatHistory("帮我开发聊天搜索功能"), false);
  const hooks = [],
    lookups = [];
  const { turn, pi, directory, provider } = await setup(
    t,
    ({ body }, n) => {
      const prompt = JSON.stringify([body.instructions, body.input]);
      if (n === 4) {
        assert.equal(body.tools?.length || 0, 0);
        assert.doesNotMatch(prompt, /qingdan-chart/);
        return textItem("晚上八点");
      }
      assert.match(prompt, /qingdan-chart/);
      assert.deepEqual(
        body.tools.map((v) => v.name).sort(),
        n === 1
          ? ["search_chat_history"]
          : ["read_chat_history", "search_chat_history"],
      );
      assert.doesNotMatch(JSON.stringify(body.input), /UNVERIFIED_OLD_ANSWER/);
      if (n === 1) {
        assert.equal(body.tool_choice, "required");
        return callItem("search_chat_history", { query: "发布" }, "find");
      }
      if (n === 2) {
        assert.match(JSON.stringify(body.input), /snippet-marker/);
        return callItem("read_chat_history", source, "read");
      }
      assert.match(JSON.stringify(body.input), /full-marker/);
      return textItem("来源：发布计划。");
    },
    {
      beforeExecute: async (_scope, name) => hooks.push(name),
      historyLookup: async (grant, action, args) => {
        assert.equal(grant.grantJobId, "grant1");
        lookups.push(action);
        if (action === "search") {
          assert.deepEqual(args, { query: "发布" });
          return {
            items: [{ ...source, snippet: "snippet-marker" }],
            nextCursor: null,
          };
        }
        assert.deepEqual(args, source);
        return { source, messages: [{ ...source, text: "full-marker" }] };
      },
    },
  );
  const response = await turn("发布方案？", {
    historyScope: { bindings: [{ bindingId: "b2", bindingRevision: 1 }] },
  });
  assert.equal(response.status, 200, JSON.stringify(response.status));
  assert.deepEqual(await response.json(), {
    text: "来源：发布计划。",
    tasks: [],
    memories: [],
  });
  assert.deepEqual(lookups, ["search", "read"]);
  assert.deepEqual(hooks, [
    "history_model_request",
    "search_chat_history",
    "history_model_request",
    "read_chat_history",
    "history_model_request",
    "history_delivery",
  ]);
  assert.equal(pi.task(scope), null);
  const db = new DatabaseSync(path.join(directory, "task-harness.sqlite"), {
    readOnly: true,
  });
  try {
    for (const table of ["tasks", "task_archive", "task_retention_outbox"])
      assert.equal(db.prepare("select count(*) as n from " + table).get().n, 0);
  } finally {
    db.close();
  }
  assert.equal((await turn("20:00 是晚上几点？")).status, 200);
  assert.equal(provider.requests.length, 4);
});

for (const deniedAt of ["next_model", "delivery"])
  test("撤权后不交付或回放历史片段：" + deniedAt, async (t) => {
    let modelRequests = 0;
    const { turn, provider, pi } = await setup(
      t,
      (_r, n) =>
        n === 1
          ? callItem("search_chat_history", { query: "预算" })
          : n === 2
            ? callItem("read_chat_history", source)
            : textItem("受限历史材料 ANSWER_MARKER"),
      {
        historyLookup: async (_s, action) =>
          action === "search"
            ? { items: [{ ...source, snippet: "SNIPPET_MARKER" }] }
            : {
                messages: [{ ...source, text: "SNIPPET_MARKER" }],
                source,
              },
        beforeExecute: async (_s, name) => {
          if (
            name === "history_model_request" &&
            ++modelRequests === 2 &&
            deniedAt === "next_model"
          )
            throw Error("来源授权已失效");
          if (name === "history_delivery" && deniedAt === "delivery")
            throw Error("来源授权已失效");
        },
      },
    );
    const response = await turn("帮我找一下上次的聊天");
    const body = await response.json();
    assert.equal(response.status, 502);
    assert.match(body.error, /来源授权已失效/);
    assert.doesNotMatch(JSON.stringify(body), /ANSWER_MARKER|SNIPPET_MARKER/);
    assert.equal(provider.requests.length, deniedAt === "next_model" ? 1 : 3);
    assert.equal(pi.task(scope), null);
  });

test("纠正首轮猜测项目、时间和空游标，随后只读取真实命中的编号", async (t) => {
  const calls = [];
  const { turn } = await setup(
    t,
    ({ body }, n) => {
      if (n <= 2) {
        assert.deepEqual(
          body.tools.map((t) => t.name),
          ["search_chat_history"],
        );
        assert.deepEqual(Object.keys(body.tools[0].parameters.properties), [
          "query",
        ]);
        return callItem(
          "search_chat_history",
          n === 1
            ? {
                query: "上线",
                bindingId: "品牌组",
                chatId: "品牌组",
                cursor: "",
                dateFrom: "2000-01-01",
                dateTo: "2099-12-31",
              }
            : {
                query: "上线",
                bindingId: null,
                chatId: null,
                cursor: null,
                dateFrom: null,
                dateTo: null,
              },
          "s" + n,
        );
      }
      if (n <= 4)
        return callItem(
          "read_chat_history",
          n === 3
            ? { ...source, messageId: "invented" }
            : { ...source, offset: null },
          "r" + n,
        );
      return textItem("原文为下周一。");
    },
    {
      beforeExecute: async () => {},
      historyLookup: async (_s, action, args) => {
        calls.push([action, args]);
        return action === "search"
          ? { items: [{ ...source, snippet: "上线" }], nextCursor: null }
          : { messages: [{ ...source, text: "下周一" }], source };
      },
    },
  );
  const res = await turn("查一下我们以前的聊天");
  assert.equal(res.status, 200, JSON.stringify(await res.json()));
  assert.deepEqual(calls, [
    ["search", { query: "上线" }],
    ["read", source],
  ]);
});

test("仅命中片段时纠正提前作答，允许细化检索，原文分段读取后交付", async (t) => {
  const calls = [];
  const { provider, turn } = await setup(
    t,
    ({ body }, n) => {
      if (n <= 5)
        assert.equal(body.tool_choice, n <= 4 ? "required" : undefined);
      if (n === 1 || n === 3)
        return callItem(
          "search_chat_history",
          { query: n === 1 ? "日期" : "上线" },
          "s" + n,
        );
      if (n === 2) return textItem("过早猜测的答案");
      if (n === 4)
        return callItem("read_chat_history", { ...source, offset: 4000 }, "r");
      return textItem("来源原文：12 月 8 日。");
    },
    {
      beforeExecute: async () => {},
      historyLookup: async (_s, action, args) => {
        calls.push(action);
        if (action === "search")
          return { items: [{ ...source, snippet: "日期" }], nextCursor: null };
        assert.equal(args.offset, 4000);
        return {
          messages: [{ ...source, text: "12 月 8 日", offset: 4000 }],
          source,
        };
      },
    },
  );
  const response = await turn("我们上次为什么改了发布时间？");
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  assert.equal(body.text, "来源原文：12 月 8 日。");
  assert.deepEqual(calls, ["search", "search", "read"]);
  assert.equal(provider.requests.length, 5);
});

test("连续两次跳过命中原文会停止，空命中只交付缺少记录的说明", async (t) => {
  for (const hits of [true, false]) {
    const { turn, provider } = await setup(
      t,
      (_r, n) =>
        n === 1
          ? callItem("search_chat_history", { query: "预算" })
          : textItem("凭空推断的金额"),
      {
        beforeExecute: async () => {},
        historyLookup: async () => ({
          items: hits ? [{ ...source, snippet: "预算" }] : [],
          nextCursor: null,
        }),
      },
    );
    const res = await turn("查一下上次聊天的预算");
    const body = await res.json();
    assert.equal(res.status, hits ? 502 : 200);
    assert.doesNotMatch(JSON.stringify(body), /凭空推断/);
    assert.match(
      hits ? body.error : body.text,
      hits ? /未取得可核对/ : /当前项目内未查到/,
    );
    assert.equal(provider.requests.length, hits ? 3 : 2);
  }
});

for (const apiFormat of ["responses", "chat_completions"])
  test(
    apiFormat + " 保留最后一轮仅生成答案，检索过久时预留一次原文读取",
    async (t) => {
      const { turn, provider } = await setup(
        t,
        ({ body, path: requestPath }, n) => {
          if (n === 1) {
            const offered = body.tools.map((t) => t.function ?? t);
            assert.deepEqual(
              offered.map((t) => t.name),
              ["search_chat_history"],
            );
            assert.deepEqual(Object.keys(offered[0].parameters.properties), [
              "query",
            ]);
          }
          assert.equal(
            requestPath,
            apiFormat === "responses"
              ? "/v1/responses"
              : "/v1/chat/completions",
          );
          if (n <= 5)
            return callItem(
              "search_chat_history",
              { query: "会议" + n },
              "s" + n,
            );
          if (n === 6) {
            assert.deepEqual(
              body.tool_choice,
              apiFormat === "responses"
                ? {
                    type: "function",
                    name: "read_chat_history",
                  }
                : { type: "function", function: { name: "read_chat_history" } },
            );
            return callItem("read_chat_history", source, "r");
          }
          assert.equal(body.tool_choice, "none");
          return textItem("周四发布。");
        },
        {
          beforeExecute: async () => {},
          historyLookup: async (_scope, action) =>
            action === "read"
              ? { messages: [{ ...source, text: "周四发布" }], source }
              : { items: [{ ...source, snippet: "会议" }], nextCursor: null },
        },
        apiFormat,
      );
      const res = await turn("找上次聊天的会议结论");
      assert.equal(res.status, 200, JSON.stringify(await res.json()));
      assert.equal(provider.requests.length, 7);
    },
  );

test("主 Pi 历史工具使用原 job 的 Worker 授权和当前项目范围", async (t) => {
  const base = path.resolve(".tmp");
  await mkdir(base, { recursive: true });
  const directory = await mkdtemp(path.join(base, "main-history-"));
  const originals = {
    ...scope,
    accountId: "alice",
    historyScope: { bindings: [{ bindingId: "b2", bindingRevision: 1 }] },
  };
  const provider = await openResponsesFixture(({ body }, n) => {
    assert.doesNotMatch(JSON.stringify(body), /grant1|host-secret/);
    return n === 1
      ? callItem("search_chat_history", { query: "发布" })
      : textItem("没有找到对应的历史消息。");
  });
  let calls = 0;
  const bridge = await openMainPi({
    root: directory,
    profile: { ownerId: "alice", mappings: [] },
    environment: {},
    secret: "host-secret",
    toolModule: {
      openTools: () => ({ close() {} }),
      mcpCredentialFile: () => ({}),
    },
    services: { login: {}, waao: {}, codex: {} },
    validateContext: async (id) => {
      assert.equal(id, "grant1");
      return { accountId: "alice", scope: originals };
    },
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).pathname, "/api/internal/pi/history");
      assert.equal(init.headers.Authorization, "Bearer host-secret");
      assert.equal(init.redirect, "error");
      assert.deepEqual(JSON.parse(init.body), {
        jobId: "grant1",
        action: "search",
        query: "发布",
      });
      calls++;
      return Response.json({ items: [], nextCursor: null });
    },
  });
  t.after(async () => {
    await bridge.close();
    await provider.close();
    assert.equal(path.dirname(directory), base);
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const send = async (s) =>
    fetch(bridge.url + "/turn", {
      method: "POST",
      headers: {
        Authorization: "Bearer host-secret",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jobId: randomUUID(),
        sessionId: randomUUID(),
        accountId: "alice",
        scope: s,
        input: { text: "发布方案？", history: [], memories: [] },
        modelProfileId: "fixture",
        model: {
          model: provider.settings.model,
          baseUrl: provider.settings.baseUrl,
          apiFormat: "responses",
          apiKey: "fixture-only",
        },
      }),
    });
  const ok = await send(originals);
  assert.equal(ok.status, 200, JSON.stringify(await ok.json()));
  assert.equal(calls, 1);
  const rejected = await send({
    ...originals,
    historyScope: { bindings: [{ bindingId: "b3", bindingRevision: 1 }] },
  });
  assert.equal(rejected.status, 409);
  assert.equal(calls, 1);
});
