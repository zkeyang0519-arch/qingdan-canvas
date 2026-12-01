import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import * as localPi from "../../scripts/pi-local/server.mjs";

// All projects, messages and connector receipts in this scenario are fixtures.
export async function launchHistoryPilot(
  directory,
  settings,
  { start, stop } = localPi,
) {
  const connector = {
    connect: async () => ({ listTools: async () => [], close: async () => {} }),
  };
  try {
    const { origin, launcher } = await start({
      directory,
      listenPort: 0,
      settings,
      environment: {},
      modelCredentialFile: () => ({ load: async () => ({}) }),
      connectorServices: { codex: connector, waao: connector },
    });
    const ticket = (await readFile(launcher, "utf8")).match(
      /#ticket=([a-f0-9]+)/,
    )[1];
    const login = await fetch(origin + "/local/session", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    async function call(route, body) {
      const res = await fetch(origin + route, {
        method: body ? "POST" : "GET",
        headers: {
          Origin: origin,
          Cookie: cookie,
          "Content-Type": "application/json",
        },
        ...(body && { body: JSON.stringify(body) }),
      });
      const data = await res.json();
      assert.ok(res.ok, JSON.stringify(data));
      return data;
    }
    async function project(name) {
      const id = randomUUID();
      await call("/local/projects", { id, name });
      return { bindingId: "pi-bind-" + id, bindingRevision: 1 };
    }
    async function send(binding, text, options = {}) {
      const started = await call("/api/agent/chat/send", {
        ...binding,
        text,
        requestId: randomUUID(),
        ...options,
      });
      const query = new URLSearchParams({
        bindingId: binding.bindingId,
        chatId: started.thread.id,
      });
      const end = Date.now() + 180000;
      while (Date.now() < end) {
        const state = await call("/api/agent/chat/state?" + query);
        if (state.job?.status === "succeeded") {
          const answer = state.messages.find(
            (m) => m.replyTo === started.message.id && m.role === "assistant",
          );
          assert.ok(answer, "缺少此轮的回复");
          return {
            chatId: started.thread.id,
            userId: started.message.id,
            answer,
          };
        }
        assert.ok(
          !["failed", "cancelled", "stale"].includes(state.job?.status),
          JSON.stringify(state.job),
        );
        await delay(100);
      }
      throw Error("等待聊天回复超时");
    }
    return { call, project, send, close: stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

export const historyQuestion =
  "请查这两个项目的聊天历史。分别核对品牌组和交付组的上线日期，区分最终确认和仍在讨论的提议，并引用各自的用户原话。";
export async function seedHistoryProjects(pilot) {
  const brand = await pilot.project("品牌排期");
  const delivery = await pilot.project("客户交付");
  const other = await pilot.project("无关项目");
  const first = await pilot.send(
    brand,
    "品牌组最初提议 12 月 4 日上线，等待确认。",
  );
  const changed = await pilot.send(
    brand,
    "品牌组的上线日期我已经确认改到 12 月 8 日，替代原来的排期。",
    { chatId: first.chatId },
  );
  const proposed = await pilot.send(
    delivery,
    "交付组建议 12 月 11 日上线；客户尚未确认日期。",
  );
  await pilot.send(other, "另一组 12 月 29 日上线，核对词为雪豹灯塔。");
  return { brand, delivery, other, changed, proposed };
}
