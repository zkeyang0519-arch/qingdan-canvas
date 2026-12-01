import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { launchHistoryPilot } from "./fixtures/chat-history-pilot.mjs";
import {
  openResponsesFixture,
  callItem,
  textItem,
} from "./fixtures/pi-local-responses.mjs";

test(
  "来源项目撤权后，原文定位拒绝读取且其他项目的派生回复屏蔽正文和引用",
  { timeout: 45000 },
  async (t) => {
    const root = path.resolve(".tmp");
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(path.join(root, "history-forget-"));
    let center,
      origin,
      recalled = 0,
      pilot;
    const distinctive = "杏仁日程霜";
    const model = await openResponsesFixture(() => {
      if (!center) return textItem("收到。");
      recalled++;
      if (recalled === 1)
        return callItem("search_chat_history", { query: "收到" }, "lookup");
      if (recalled === 2)
        return callItem(
          "read_chat_history",
          {
            bindingId: origin.bindingId,
            chatId: center.chatId,
            messageId: center.userId,
          },
          "read-center",
        );
      return textItem("回看资料后确认，窗口还提到" + distinctive + "。");
    });
    t.after(async () => {
      try {
        await pilot?.close();
      } finally {
        await model.close();
        assert.equal(path.dirname(dir), root);
        await rm(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    });
    pilot = await launchHistoryPilot(dir, model.settings);
    origin = await pilot.project("日历项目");
    const target = { bindingId: "pi-local-binding", bindingRevision: 1 };
    // Both the read centre and its neighbours belong to the same source binding.
    const seed = await pilot.send(origin, distinctive);
    center = { chatId: seed.chatId, userId: seed.answer.id };
    const sourceWindow =
      "/api/agent/chat/history-window?" +
      new URLSearchParams({
        ...origin,
        chatId: center.chatId,
        messageId: center.userId,
      });
    const result = await pilot.send(target, "请查过去聊天的原文", {
      historyScope: { bindings: [origin] },
    });
    assert.deepEqual(
      result.answer.historySources.map((s) => s.messageId),
      [seed.answer.id],
    );
    assert.ok(
      (await pilot.call(sourceWindow)).messages.some(
        (m) => m.text === distinctive,
      ),
    );
    // The pilot exposes no end-user revoke route. Stop its isolated runtime,
    // revoke the fixture's own D1 binding, then reopen with the same state.
    await pilot.close();
    let revoked = 0;
    const stateDir = path.join(dir, "state");
    for (const entry of await readdir(stateDir, {
      recursive: true,
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !entry.name.endsWith(".sqlite")) continue;
      const db = new DatabaseSync(path.join(entry.parentPath, entry.name));
      try {
        const targetTable = db
          .prepare(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_bindings'",
          )
          .get();
        if (targetTable)
          revoked += db
            .prepare(
              "UPDATE agent_bindings SET enabled=0 WHERE binding_id=? AND enabled=1",
            )
            .run(origin.bindingId).changes;
      } finally {
        db.close();
      }
    }
    assert.equal(revoked, 1);
    const freshService =
      await import("../scripts/pi-local/server.mjs?visibility-restart");
    pilot = await launchHistoryPilot(dir, model.settings, freshService);
    await assert.rejects(pilot.call(sourceWindow), /授权|绑定|来源/);
    const state = await pilot.call(
      "/api/agent/chat/state?" +
        new URLSearchParams({
          bindingId: target.bindingId,
          chatId: result.chatId,
        }),
    );
    const cited = state.messages.find((m) => m.id === result.answer.id);
    assert.equal(cited.invalidated, true);
    assert.deepEqual(cited.historySources, []);
    assert.ok(!JSON.stringify(cited).includes(distinctive));
  },
);
