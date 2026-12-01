import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import {
  callItem,
  openResponsesFixture,
  textItem,
} from "./fixtures/pi-local-responses.mjs";
import {
  historyQuestion,
  launchHistoryPilot,
  seedHistoryProjects,
} from "./fixtures/chat-history-pilot.mjs";

test(
  "跨项目查证通过完整聊天入口，限定来源并定位日期变更和未确认的提议",
  { timeout: 90000 },
  async (t) => {
    const root = path.resolve(".tmp");
    await mkdir(root, { recursive: true });
    const dir = await mkdtemp(path.join(root, "history-e2e-"));
    let records,
      round = 0;
    const fixture = await openResponsesFixture((request, n) => {
      if (!records) return textItem("收到这条排期信息。");
      assert.doesNotMatch(JSON.stringify(request.body), /雪豹灯塔/);
      const tools = request.body.tools.map((t) => t.name);
      round++;
      assert.ok(tools.includes("search_chat_history"));
      if (round === 2 || round === 3)
        assert.ok(tools.includes("read_chat_history"));
      if (round === 1)
        return callItem("search_chat_history", { query: "上线" }, "search" + n);
      if (round === 2) {
        assert.match(JSON.stringify(request.body.input), /品牌组/);
        assert.match(JSON.stringify(request.body.input), /交付组/);
      }
      if (round === 2 || round === 3) {
        const which = round === 2 ? "changed" : "proposed",
          binding = round === 2 ? records.brand : records.delivery;
        return callItem(
          "read_chat_history",
          {
            bindingId: binding.bindingId,
            chatId: records[which].chatId,
            messageId: records[which].userId,
          },
          "read" + n,
        );
      }
      return textItem(
        "品牌组已经确认改为 12 月 8 日。交付组的 12 月 11 日仍是提议。",
      );
    });
    let pilot;
    t.after(async () => {
      try {
        await pilot?.close();
      } finally {
        await fixture.close();
        assert.equal(path.dirname(dir), root);
        await rm(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    });
    pilot = await launchHistoryPilot(dir, fixture.settings);
    records = await seedHistoryProjects(pilot);
    const { projects } = await pilot.call("/api/agent/chat/history-projects");
    assert.ok(
      projects.some(
        (p) =>
          p.bindingId === records.brand.bindingId &&
          p.projectTitle === "品牌排期",
      ),
    );
    const { answer } = await pilot.send(
      { bindingId: "pi-local-binding", bindingRevision: 1 },
      historyQuestion,
      { historyScope: { bindings: [records.brand, records.delivery] } },
    );
    assert.equal(round, 4);
    assert.ok(Array.isArray(answer.historySources), "已读取的来源应随回复返回");
    assert.deepEqual(
      new Set(answer.historySources.map((s) => s.messageId)),
      new Set([records.changed.userId, records.proposed.userId]),
    );
    for (const source of answer.historySources) {
      const params = new URLSearchParams(
        Object.fromEntries(
          ["bindingId", "bindingRevision", "chatId", "messageId"].map((k) => [
            k,
            String(source[k]),
          ]),
        ),
      );
      const window = await pilot.call(
        "/api/agent/chat/history-window?" + params,
      );
      assert.ok(
        window.messages.some(
          (m) => m.messageId === source.messageId && m.text.includes("上线"),
        ),
      );
    }
  },
);
