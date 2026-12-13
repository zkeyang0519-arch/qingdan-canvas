import { test, after } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { setTimeout as delay } from "node:timers/promises";
import { useEntryNotice, useWebUpdates } from "../src/ui/useWebUpdates.js";

const { window } = new JSDOM(
  '<div class="opening-gate" data-phase="entered"><div id="test"></div></div>',
  { url: "https://test.invalid", pretendToBeVisual: true },
);
Object.assign(globalThis, {
  window,
  document: window.document,
  localStorage: window.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});
window.document.hasFocus = () => true;
after(() => window.close());

async function mount(
  t,
  { cover = false, interact = false, denied = false, failed = false } = {},
) {
  const main = document.querySelector("#test");
  const gate = main.parentElement;
  gate.dataset.phase = cover ? "waiting" : "entered";
  const root = createRoot(main);
  const calls = [],
    alerts = [];
  let result,
    read = false;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "/api/profile/web-updates");
    assert.equal(options.headers["X-QD-Account"], "owner");
    const data = options.body ? JSON.parse(options.body) : {};
    calls.push(data.action || "list");
    if (data.action === "show") return Response.json({ claimed: !denied });
    if (data.action === "read") {
      if (failed) throw Error("offline");
      read = true;
      return Response.json({ ok: true });
    }
    return Response.json({
      items: [{ id: "example", level: "major", shown: false, unread: !read }],
    });
  });
  function Surface() {
    const ref = React.useRef(null);
    result = useWebUpdates("owner", ref);
    useEntryNotice({
      account: "owner",
      items: result.items,
      ready: true,
      skip: false,
      trigger: ref,
      announce: (items) => alerts.push(items),
    });
    return React.createElement("button", { ref }, "功能更新");
  }
  t.after(async () => {
    await act(async () => root.unmount());
    localStorage.clear();
  });
  await act(async () => root.render(React.createElement(Surface)));
  if (interact) window.dispatchEvent(new window.Event("pointerdown"));
  return {
    alerts,
    calls,
    get: () => result,
    online() {
      failed = false;
      window.dispatchEvent(new window.Event("online"));
    },
    enter() {
      gate.dataset.phase = "entered";
    },
  };
}

test("开场结束前不弹，展示后刷新状态不再自动弹出", async (t) => {
  const f = await mount(t, { cover: true });
  assert.deepEqual(f.calls, []);
  await act(async () => f.enter());
  await act(() => delay(650));
  assert.equal(f.alerts.length, 1);
  await act(async () => f.get().refresh());
  await act(() => delay(620));
  assert.deepEqual(f.calls, ["list", "show", "list"]);
  assert.equal(f.get().items[0].unread, true);
});

test("已开始操作时只留红点，不申请弹窗", async (t) => {
  const f = await mount(t, { interact: true });
  await act(() => delay(620));
  assert.deepEqual(f.calls, ["list"]);
  assert.equal(f.alerts.length, 0);
  assert.equal(f.get().items[0].unread, true);
});

test("同账号另一窗口已展示时不重复弹窗", async (t) => {
  const f = await mount(t, { denied: true });
  await act(() => delay(620));
  assert.deepEqual(f.calls, ["list", "show"]);
  assert.equal(f.alerts.length, 0);
});

test("已读回执失败先保留本机已读状态，联网后补交", async (t) => {
  const f = await mount(t, { failed: true, interact: true });
  await act(async () => f.get().read(f.get().items));
  assert.equal(f.get().pending, true);
  assert.equal(f.get().items[0].unread, false);
  await act(async () => f.online());
  assert.deepEqual(f.calls, ["list", "read", "list", "read"]);
  assert.equal(f.get().pending, false);
  assert.equal(f.get().items[0].unread, false);
});
