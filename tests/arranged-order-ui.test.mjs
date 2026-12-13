import test, { after } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import React, { act, useRef, useState } from "react";

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
for (const name of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLFormElement",
  "HTMLSelectElement",
  "DocumentFragment",
  "Element",
  "Node",
  "NodeFilter",
  "MutationObserver",
  "CustomEvent",
  "MouseEvent",
  "Event",
  "getComputedStyle",
  "innerWidth",
  "innerHeight",
])
  globalThis[name] = dom.window[name];
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.getSelection = dom.window.getSelection.bind(dom.window);
dom.window.HTMLElement.prototype.scrollIntoView = function () {};
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
globalThis.requestAnimationFrame = (callback) =>
  setTimeout(() => callback(performance.now()), 10);
globalThis.cancelAnimationFrame = clearTimeout;
globalThis.localStorage = dom.window.localStorage;
window.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
});
const { createRoot } = await import("react-dom/client");
await mkdir(new URL("../.tmp", import.meta.url), { recursive: true });
const output = await mkdtemp(new URL("../.tmp/order-ui-", import.meta.url));
await build({
  stdin: {
    contents:
      'export { default as ArrangedWorkspace } from "./src/canvas/ArrangedWorkspace.jsx"; export { TodoToolsProvider } from "./src/canvas/TodoTools.jsx"; export { createWorkspace, createObject, makeBlock, restoreTrash } from "./src/canvas/model.js";',
    resolveDir: fileURLToPath(new URL("..", import.meta.url)),
    loader: "jsx",
  },
  bundle: true,
  packages: "external",
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "omit-css",
      setup(build) {
        build.onResolve({ filter: /\.css$/ }, (args) => ({
          path: args.path,
          namespace: "css",
        }));
        build.onLoad({ filter: /.*/, namespace: "css" }, () => ({
          contents: "",
          loader: "js",
        }));
      },
    },
  ],
  outfile: path.join(output, "ui.mjs"),
});
const {
  ArrangedWorkspace,
  TodoToolsProvider,
  createWorkspace,
  createObject,
  makeBlock,
  restoreTrash,
} = await import(pathToFileURL(path.join(output, "ui.mjs")));
after(async () => {
  dom.window.close();
  await rm(output, { recursive: true, force: true });
});

async function mount(t, { accountId, personal = false } = {}) {
  const original = createWorkspace(),
    boardId = original.boards[0].id;
  const note = {
    ...createObject(boardId, "note"),
    noteKind: "checklist",
    blocks: [
      { ...makeBlock("无日期"), id: "none" },
      { ...makeBlock("晚截止"), id: "late", dueAt: "2026-10-26T08:00:00.000Z" },
      {
        ...makeBlock("早截止"),
        id: "early",
        dueAt: "2026-10-24T08:00:00.000Z",
      },
      {
        ...makeBlock("已完成"),
        id: "done",
        done: true,
        completedAt: "2026-10-23T08:00:00.000Z",
      },
    ],
  };
  original.objects = [note];
  const host = document.createElement("main");
  document.body.append(host);
  const controls = { toasts: [] };
  function Fixture() {
    const [state, setState] = useState(original),
      [readOnly, setReadOnly] = useState(false),
      [editing, setEditing] = useState(null);
    const [libraryKey, setAccount] = useState(accountId);
    const [activeBoard, setBoard] = useState(boardId);
    const [modalBlocked, setModalBlocked] = useState(false);
    const current = useRef(state),
      apiRef = useRef(null);
    current.current = state;
    const update = (action) => {
      const next = action(current.current);
      current.current = next;
      setState(next);
    };
    const workspace = {
      state,
      current,
      update,
      readOnly,
      ...(personal && {
        status: "saved",
        profiles: [{ userId: libraryKey }],
        toggleBlock(noteId, taskId) {
          update((s) => ({
            ...s,
            objects: s.objects.map((n) =>
              n.id !== noteId
                ? n
                : {
                    ...n,
                    blocks: n.blocks.map((b) =>
                      b.id !== taskId
                        ? b
                        : {
                            ...b,
                            done: !b.done,
                            completedAt: b.done
                              ? null
                              : new Date().toISOString(),
                          },
                    ),
                  },
            ),
          }));
        },
      }),
      assets: new Map(),
      assetVersion: 0,
      begin() {},
      end() {},
    };
    Object.assign(controls, {
      update,
      setReadOnly,
      setAccount,
      setBoard,
      setModalBlocked,
      state: () => current.current,
      api: () => apiRef.current,
    });
    return React.createElement(
      TodoToolsProvider,
      { workspace, scope: "test", beforeAction() {}, onToast() {} },
      React.createElement(ArrangedWorkspace, {
        workspace,
        boardId: activeBoard,
        libraryKey,
        apiRef,
        editing,
        blocked: readOnly || modalBlocked,
        clipboardBlocked: modalBlocked,
        onEdit: (noteId, blockId) => setEditing({ noteId, blockId }),
        onExit: () => setEditing(null),
        onToast: (message) => controls.toasts.push(message),
        onCollection() {},
      }),
    );
  }
  const root = createRoot(host);
  await act(async () => root.render(React.createElement(Fixture)));
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  return { host, controls, note };
}
const order = (host) =>
  [...host.querySelectorAll(".pending-panel [data-task-id]")].map(
    (row) => row.dataset.taskId,
  );
const row = (host, id) => host.querySelector(`[data-task-id="${id}"]`);
async function click(element) {
  assert.ok(element);
  await act(async () => element.click());
}

async function pressKey(element, key, options = {}) {
  await act(async () =>
    element.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...options,
      }),
    ),
  );
}

async function typeInEditor(editor, text) {
  await act(async () => {
    editor.textContent = text;
    const selection = getSelection(),
      range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const clipboardBlocks = (controls) =>
  controls.state().objects.flatMap((object) => object.blocks || []);
const clipboardText = (block) =>
  block.runs
    .map((run) => (run.type === "text" ? run.text : `[[${run.label}]]`))
    .join("");
async function pasteClipboard(element, text, html = "") {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      files: [],
      getData: (type) => (type === "text/plain" ? text : html),
    },
  });
  await act(async () => element.dispatchEvent(event));
  return event;
}

test("剪贴板：列表粘贴多行和列表文字只创建一个待办并保留空行", async (t) => {
  const { host, controls } = await mount(t);
  const before = clipboardBlocks(controls).map((block) => block.id);
  await pasteClipboard(
    host.querySelector(".pending-panel .todo-panel-body"),
    "一行\r\n\r\n- 第二行",
    "<ul><li>一行</li><li>第二行</li></ul>",
  );
  const added = clipboardBlocks(controls).filter(
    (block) => !before.includes(block.id),
  );
  assert.equal(added.length, 1);
  assert.equal(clipboardText(added[0]), "一行\n\n- 第二行");
  assert.equal(added[0].done, false);
});

test("剪贴板：空白文字不创建待办", async (t) => {
  const { host, controls } = await mount(t);
  const before = structuredClone(controls.state());
  await pasteClipboard(host.querySelector(".todo-panel-body"), " \r\n\t ");
  assert.deepEqual(controls.state(), before);
});

test("剪贴板：新建输入框的多行文字保存为一个待办", async (t) => {
  const { host, controls } = await mount(t);
  const before = clipboardBlocks(controls).map((block) => block.id);
  await click(host.querySelector('[aria-label="左侧添加待办"]'));
  const input = host.querySelector(".todo-draft textarea");
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value",
  ).set;
  await act(async () => {
    setter.call(input, " 第一行\n\n- 第二行 ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  const added = clipboardBlocks(controls).filter(
    (block) => !before.includes(block.id),
  );
  assert.equal(added.length, 1);
  assert.equal(clipboardText(added[0]), " 第一行\n\n- 第二行 ");
});

for (const exit of ["blur", "Escape", "Enter"]) {
  test(`回车续写的空待办在 ${exit} 后移除，原待办和回收站保持不变`, async (t) => {
    const { host, controls } = await mount(t);
    const before = structuredClone(clipboardBlocks(controls));
    await click(row(host, "none").querySelector('[title="编辑待办"]'));
    await pressKey(host.querySelector(".block-editor"), "Enter");
    assert.equal(clipboardBlocks(controls).length, before.length + 1);
    const editor = host.querySelector(".block-editor");
    assert.equal(editor.textContent, "");
    // Whitespace is also an unfilled row.
    await typeInEditor(editor, " \n\t ");
    if (exit === "blur") await act(async () => editor.blur());
    else await pressKey(editor, exit);
    assert.deepEqual(clipboardBlocks(controls), before);
    assert.equal(
      host.querySelectorAll('[aria-label="编辑待办：空白待办"]').length,
      0,
    );
    assert.equal(controls.state().trash.length, 0);
    assert.deepEqual(controls.toasts, []);
  });
}

test("回车可以连续填写待办，退出时只移除最后未填写的一行", async (t) => {
  const { host, controls, note } = await mount(t);
  const before = structuredClone(note.blocks);
  await click(row(host, "none").querySelector('[title="编辑待办"]'));
  await pressKey(host.querySelector(".block-editor"), "Enter");
  await typeInEditor(host.querySelector(".block-editor"), "继续填写的待办");
  await pressKey(host.querySelector(".block-editor"), "Enter");
  await act(async () => host.querySelector(".block-editor").blur());
  const blocks = clipboardBlocks(controls);
  assert.equal(blocks.length, before.length + 1);
  assert.equal(clipboardText(blocks[1]), "继续填写的待办");
  assert.deepEqual(
    blocks.filter((block) => block.id !== blocks[1].id),
    before,
  );
  assert.equal(controls.state().trash.length, 0);
});

test("切换展示方式时移除回车留下的空待办，再切回不恢复空行", async (t) => {
  const { host, controls } = await mount(t);
  const before = structuredClone(clipboardBlocks(controls));
  await click(row(host, "none").querySelector('[title="编辑待办"]'));
  await pressKey(host.querySelector(".block-editor"), "Enter");
  await click(host.querySelector('[aria-label="切换到月历"]'));
  assert.deepEqual(clipboardBlocks(controls), before);
  await click(host.querySelector('[aria-label="切换到清单"]'));
  assert.deepEqual(clipboardBlocks(controls), before);
  assert.equal(
    host.querySelectorAll('[aria-label="编辑待办：空白待办"]').length,
    0,
  );
});

test("退出空行时保留协作者刚填入的内容", async (t) => {
  const { host, controls, note } = await mount(t);
  await click(row(host, "none").querySelector('[title="编辑待办"]'));
  await pressKey(host.querySelector(".block-editor"), "Enter");
  const editor = host.querySelector(".block-editor"),
    blankId = editor.closest("[data-task-id]").dataset.taskId;
  await act(async () =>
    controls.update((state) => ({
      ...state,
      objects: state.objects.map((object) =>
        object.id === note.id
          ? {
              ...object,
              blocks: object.blocks.map((block) =>
                block.id === blankId
                  ? {
                      ...block,
                      runs: [{ type: "text", text: "协作者已经填写" }],
                    }
                  : block,
              ),
            }
          : object,
      ),
    })),
  );
  await act(async () => editor.blur());
  const saved = clipboardBlocks(controls).find((block) => block.id === blankId);
  assert.ok(saved);
  assert.equal(clipboardText(saved), "协作者已经填写");
  assert.equal(controls.state().trash.length, 0);
});

test("回车续写保留中文输入法确认和 Shift+Enter 换行", async (t) => {
  const { host, controls } = await mount(t);
  const before = clipboardBlocks(controls).length;
  await click(row(host, "none").querySelector('[title="编辑待办"]'));
  await pressKey(host.querySelector(".block-editor"), "Enter");
  const editor = host.querySelector(".block-editor");
  await act(async () =>
    editor.dispatchEvent(
      new window.CompositionEvent("compositionstart", { bubbles: true }),
    ),
  );
  await pressKey(editor, "Enter", { isComposing: true });
  assert.equal(clipboardBlocks(controls).length, before + 1);
  await act(async () => editor.blur());
  assert.equal(
    clipboardBlocks(controls).length,
    before + 1,
    "组词中失焦不提前丢弃输入",
  );
  await typeInEditor(editor, "中文待办");
  await act(async () =>
    editor.dispatchEvent(
      new window.CompositionEvent("compositionend", {
        bubbles: true,
        data: "中文待办",
      }),
    ),
  );
  assert.ok(
    clipboardBlocks(controls).some(
      (block) => clipboardText(block) === "中文待办",
    ),
  );
  await act(async () => editor.focus());
  await pressKey(editor, "Enter", { shiftKey: true });
  assert.equal(clipboardBlocks(controls).length, before + 1);
});

test("剪贴板：编辑选区粘贴多行不拆分且保留待办身份和元数据", async (t) => {
  const { host, controls } = await mount(t);
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((object) => ({
        ...object,
        blocks: object.blocks.map((block) =>
          block.id === "done"
            ? {
                ...block,
                dueAt: "2026-11-11T08:00:00.000Z",
                remark: {
                  text: "保留备注",
                  updatedAt: "2026-11-01T08:00:00.000Z",
                },
              }
            : block,
        ),
      })),
    })),
  );
  const before = structuredClone(
    clipboardBlocks(controls).find((block) => block.id === "done"),
  );
  await act(async () =>
    row(host, "done")
      .querySelector(".todo-copy")
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  const editor = row(host, "done").querySelector(".block-editor");
  assert.ok(editor);
  const range = document.createRange();
  range.setStart(editor.firstChild, 1);
  range.setEnd(editor.firstChild, 2);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  await pasteClipboard(editor, "甲\r\n\r\n乙");
  const after = clipboardBlocks(controls).find((block) => block.id === "done");
  assert.equal(clipboardBlocks(controls).length, 4);
  assert.equal(clipboardText(after), "已甲\n\n乙成");
  assert.deepEqual({ ...after, runs: before.runs }, before);
});

function useClipboardFixture(t, clipboard) {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard,
  });
  t.after(() =>
    descriptor
      ? Object.defineProperty(navigator, "clipboard", descriptor)
      : delete navigator.clipboard,
  );
}
async function clipboardMenu(element) {
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: 100,
    clientY: 150,
  });
  await act(async () => element.dispatchEvent(event));
  return event;
}

test("剪贴板：右键复制完整正文及换行，锁定和只读不妨碍复制", async (t) => {
  let copied;
  useClipboardFixture(t, {
    writeText: async (text) => {
      copied = text;
    },
  });
  const { host, controls } = await mount(t);
  await act(async () => {
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((object) => ({
        ...object,
        locked: true,
        blocks: object.blocks.map((block) =>
          block.id === "late"
            ? { ...block, runs: [{ type: "text", text: "完整正文\n\n第二行" }] }
            : block,
        ),
      })),
    }));
    controls.setReadOnly(true);
  });
  await clipboardMenu(row(host, "late"));
  const menu = document.querySelector('[role="menu"]');
  assert.equal(labeledButton("删除", menu).disabled, true);
  assert.equal(labeledButton("复制文字", menu).disabled, false);
  await click(labeledButton("复制文字", menu));
  assert.equal(copied, "完整正文\n\n第二行");
  assert.equal(clipboardBlocks(controls).length, 4);
});

test("剪贴板：排列模式整篇便签复制全部正文而非截断标题", async (t) => {
  let copied;
  useClipboardFixture(t, {
    writeText: async (text) => {
      copied = text;
    },
  });
  const { host, controls } = await mount(t);
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((object) => ({ ...object, noteKind: "text" })),
    })),
  );
  await clipboardMenu(host.querySelector(".todo-row.is-article"));
  await click(
    labeledButton("复制文字", document.querySelector('[role="menu"]')),
  );
  assert.equal(copied, "无日期\n晚截止\n早截止\n已完成");
});

test("剪贴板：编辑区右键保留浏览器原生复制粘贴菜单", async (t) => {
  const { host } = await mount(t);
  await act(async () =>
    row(host, "late")
      .querySelector(".todo-copy")
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  const event = await clipboardMenu(
    row(host, "late").querySelector(".block-editor"),
  );
  assert.equal(event.defaultPrevented, false);
  assert.equal(document.querySelector('[role="menu"]'), null);
});

test("剪贴板：选中待办可用复制快捷键输出正文，编辑选区仍交给浏览器", async (t) => {
  const { host } = await mount(t);
  getSelection().removeAllRanges();
  await act(async () =>
    row(host, "late").dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 2 }),
    ),
  );
  let copied;
  const copyEvent = () => {
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        setData: (type, text) => {
          copied = { type, text };
        },
      },
    });
    return event;
  };
  const event = copyEvent();
  await act(async () => row(host, "late").dispatchEvent(event));
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(copied, { type: "text/plain", text: "晚截止" });
  await act(async () =>
    row(host, "late")
      .querySelector(".todo-copy")
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  copied = null;
  const nativeEvent = copyEvent();
  await act(async () =>
    row(host, "late").querySelector(".block-editor").dispatchEvent(nativeEvent),
  );
  assert.equal(nativeEvent.defaultPrevented, false);
  assert.equal(copied, null);
});

test("剪贴板：编辑区没有可粘贴文字时不删除当前选区", async (t) => {
  const { host, controls } = await mount(t);
  await act(async () =>
    row(host, "late")
      .querySelector(".todo-copy")
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  const editor = row(host, "late").querySelector(".block-editor");
  const range = document.createRange();
  range.selectNodeContents(editor);
  getSelection().removeAllRanges();
  getSelection().addRange(range);
  await pasteClipboard(editor, "");
  assert.equal(
    clipboardText(
      clipboardBlocks(controls).find((block) => block.id === "late"),
    ),
    "晚截止",
  );
});

test("剪贴板：从列表外单击待办后焦点进入列表，复制事件可到达处理器", async (t) => {
  const { host } = await mount(t);
  const outside = document.createElement("button");
  document.body.append(outside);
  t.after(() => outside.remove());
  outside.focus();
  getSelection().removeAllRanges();
  const pointer = new MouseEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    button: 0,
  });
  await act(async () =>
    row(host, "late").querySelector(".todo-copy").dispatchEvent(pointer),
  );
  assert.equal(pointer.defaultPrevented, true, "拖动排序仍然拦截原生指针动作");
  assert.ok(
    host.querySelector(".arranged-workspace").contains(document.activeElement),
    "焦点必须进入排列列表",
  );
  let copied;
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      setData: (_type, text) => {
        copied = text;
      },
    },
  });
  await act(async () => document.activeElement.dispatchEvent(event));
  assert.equal(copied, "晚截止");
});

test("剪贴板：只读时可复制，但弹窗阻挡时不能打开任务菜单", async (t) => {
  const { host, controls } = await mount(t);
  await act(async () => controls.setReadOnly(true));
  await clipboardMenu(row(host, "late"));
  assert.ok(labeledButton("复制文字", document.querySelector('[role="menu"]')));
  await act(async () => controls.setModalBlocked(true));
  await clipboardMenu(row(host, "late"));
  assert.equal(document.querySelector('[role="menu"]'), null);
});

test("剪贴板：空白处右键粘贴整段为一个未完成待办", async (t) => {
  useClipboardFixture(t, { readText: async () => "第一行\r\n\r\n第二行" });
  const { host, controls } = await mount(t);
  const before = clipboardBlocks(controls).map((block) => block.id);
  await clipboardMenu(host.querySelector(".pending-panel .todo-panel-body"));
  await click(
    labeledButton("粘贴为待办", document.querySelector('[role="menu"]')),
  );
  const added = clipboardBlocks(controls).filter(
    (block) => !before.includes(block.id),
  );
  assert.equal(added.length, 1);
  assert.equal(clipboardText(added[0]), "第一行\n\n第二行");
  assert.equal(added[0].done, false);
});

test("剪贴板：只读列表不能通过快捷键或右键粘贴写入", async (t) => {
  const { host, controls } = await mount(t);
  await act(async () => controls.setReadOnly(true));
  await pasteClipboard(host.querySelector(".todo-panel-body"), "不能写入");
  assert.equal(clipboardBlocks(controls).length, 4);
  await clipboardMenu(host.querySelector(".todo-panel-body"));
  assert.equal(
    labeledButton("粘贴为待办", document.querySelector('[role="menu"]'))
      .disabled,
    true,
  );
});

test("剪贴板：读取被拒绝时可在原列表使用快捷键粘贴", async (t) => {
  useClipboardFixture(t, {
    readText: async () => {
      throw new Error("NotAllowedError");
    },
  });
  const { host, controls } = await mount(t);
  const body = host.querySelector(".pending-panel .todo-panel-body");
  await clipboardMenu(body);
  await click(
    labeledButton("粘贴为待办", document.querySelector('[role="menu"]')),
  );
  assert.equal(clipboardBlocks(controls).length, 4);
  assert.match(controls.toasts.at(-1), /Ctrl.*V/);
  assert.equal(document.activeElement, body);
  await pasteClipboard(body, "改用快捷键\n第二行");
  assert.equal(clipboardBlocks(controls).length, 5);
});

test("剪贴板：复制被拒绝后展示完整文字供手动复制", async (t) => {
  useClipboardFixture(t, {
    writeText: async () => {
      throw new Error("NotAllowedError");
    },
  });
  const { host, controls } = await mount(t);
  await clipboardMenu(row(host, "late"));
  await click(
    labeledButton("复制文字", document.querySelector('[role="menu"]')),
  );
  const text = document.querySelector(
    'textarea[aria-label="待办文字（手动复制）"]',
  );
  assert.ok(text);
  assert.equal(text.value, "晚截止");
  assert.equal(text.readOnly, true);
  assert.equal((await clipboardMenu(text)).defaultPrevented, false);
  assert.equal(
    controls.toasts.some((message) => message === "已复制待办文字"),
    false,
  );
});

for (const transition of [
  "账号",
  "项目",
  "切走再切回",
  "画布",
  "只读",
  "锁定",
]) {
  test(`剪贴板：等待读取期间变化${transition}不会插入过期文字`, async (t) => {
    let resolve;
    useClipboardFixture(t, {
      readText: () =>
        new Promise((done) => {
          resolve = done;
        }),
    });
    const { host, controls } = await mountProjects(t);
    await clipboardMenu(host.querySelector(".pending-panel .todo-panel-body"));
    await click(
      labeledButton("粘贴为待办", document.querySelector('[role="menu"]')),
    );
    assert.ok(resolve, "已经发起读取");
    if (transition === "账号")
      await act(async () => controls.setAccount("another-account"));
    else if (transition === "只读")
      await act(async () => controls.setReadOnly(true));
    else if (transition === "画布")
      await act(async () => controls.setBoard("another-board"));
    else if (transition === "锁定")
      await act(async () =>
        controls.update((s) => ({
          ...s,
          objects: s.objects.map((object) =>
            object.id === "delivery" ? { ...object, locked: true } : object,
          ),
        })),
      );
    else {
      await click(host.querySelector('[role="tab"][aria-label="个人计划"]'));
      if (transition === "切走再切回")
        await click(host.querySelector('[role="tab"][aria-label="投递"]'));
    }
    await act(async () => resolve("不应被插入"));
    assert.equal(clipboardBlocks(controls).length, 4);
  });
}

async function mountProjects(t) {
  const fixture = await mount(t);
  const { controls, note } = fixture;
  const boardId = note.boardId;
  const delivery = {
    ...createObject(boardId, "frame"),
    id: "delivery",
    title: "投递",
  };
  const personal = {
    ...createObject(boardId, "frame"),
    id: "personal",
    title: "个人计划",
  };
  const image = {
    ...createObject(boardId, "image"),
    id: "delivery-image",
    parentId: delivery.id,
  };
  await act(async () =>
    controls.update((state) => ({
      ...state,
      objects: [delivery, personal, { ...note, parentId: delivery.id }, image],
      preferences: {
        ...state.preferences,
        views: { [boardId]: { arranged: { pageId: delivery.id } } },
      },
    })),
  );
  return { ...fixture, boardId, delivery, personal, image };
}

function labeledButton(label, scope = document) {
  assert.ok(scope, `找不到菜单：${label}`);
  const button = [...scope.querySelectorAll("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label ||
      item.textContent.trim() === label,
  );
  assert.ok(button, `找不到按钮：${label}`);
  return button;
}

async function projectAction(title, action) {
  await click(labeledButton(`项目标签操作：${title}`));
  await click(labeledButton(action, document.querySelector('[role="menu"]')));
}

test("标签菜单可以重命名未选中的项目，待办和当前标签保持对应", async (t) => {
  const { host, controls, note } = await mountProjects(t);
  await projectAction("个人计划", "重命名");
  const input = host.querySelector('[aria-label="灵感板名称"]');
  assert.equal(document.activeElement, input);
  assert.equal(input.value, "个人计划");
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value",
    ).set.call(input, "  生活计划  ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(labeledButton("保存名称", host));
  assert.equal(
    controls.state().objects.find((o) => o.id === "personal").title,
    "生活计划",
  );
  assert.equal(
    host
      .querySelector('[role="tab"][aria-selected="true"]')
      .getAttribute("aria-label"),
    "投递",
  );
  assert.ok(host.querySelector('[role="tab"][aria-label="生活计划"]'));
  assert.deepEqual(
    controls.state().objects.find((o) => o.id === note.id).blocks,
    note.blocks,
  );
  assert.deepEqual(order(host), ["none", "late", "early"]);
});

test("删除标签先确认，标签与待办图片一起移入回收站并能整组恢复", async (t) => {
  const { host, controls, note, image } = await mountProjects(t);
  const before = controls.state();
  await projectAction("投递", "删除标签");
  assert.match(
    host.querySelector('[role="dialog"]').textContent,
    /待办.*图片.*一起移入回收站/,
  );
  assert.strictEqual(controls.state(), before);
  await click(labeledButton("取消", host));
  assert.strictEqual(controls.state(), before);
  await projectAction("投递", "删除标签");
  await click(labeledButton("删除标签", host.querySelector('[role="dialog"]')));
  const state = controls.state();
  assert.equal(
    state.objects.some((o) => o.id === "delivery"),
    false,
  );
  assert.deepEqual(
    state.objects.map((o) => o.id),
    ["personal"],
  );
  assert.deepEqual(
    state.trash[0].objects.find((o) => o.id === note.id).blocks,
    note.blocks,
  );
  assert.deepEqual(
    state.trash[0].objects.map((o) => o.id),
    ["delivery", note.id, image.id],
  );
  assert.equal(
    host
      .querySelector('[role="tab"][aria-selected="true"]')
      .getAttribute("aria-label"),
    "个人计划",
  );
  assert.deepEqual(order(host), []);
  assert.equal(host.querySelector('[data-task-id="done"]'), null);
  await act(async () =>
    controls.update((s) => restoreTrash(s, state.trash[0].id)),
  );
  assert.equal(
    controls.state().objects.find((o) => o.id === note.id).parentId,
    "delivery",
  );
  assert.equal(
    controls.state().objects.find((o) => o.id === image.id).parentId,
    "delivery",
  );
  assert.deepEqual(
    controls.state().objects.find((o) => o.id === note.id).blocks,
    note.blocks,
  );
  assert.equal(controls.state().trash.length, 0);
  await click(labeledButton("投递", host));
  assert.deepEqual(order(host), ["none", "late", "early"]);
  assert.ok(host.querySelector('[data-task-id="done"]'));
  await projectAction("投递", "删除标签");
  await click(labeledButton("删除标签", host.querySelector('[role="dialog"]')));
  await projectAction("个人计划", "删除标签");
  await click(labeledButton("删除标签", host.querySelector('[role="dialog"]')));
  assert.equal(host.querySelectorAll('[role="tab"]').length, 1);
  assert.ok(
    host.querySelector(
      '[role="tab"][aria-label="未分组"][aria-selected="true"]',
    ),
  );
  assert.equal(controls.state().objects.length, 0);
});

async function setField(input, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value",
    ).set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("未分组可以确认清空与恢复，标签常驻，仅影响未归组内容", async (t) => {
  const { host, controls, boardId } = await mountProjects(t);
  const loose = {
    ...createObject(boardId, "note"),
    id: "legacy-note",
    blocks: [makeBlock("旧版待办")],
  };
  const image = { ...createObject(boardId, "image"), id: "legacy-image" };
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: [...s.objects, loose, image],
    })),
  );
  const before = controls.state();
  await projectAction("未分组", "清空未分组");
  await click(labeledButton("取消", host));
  assert.strictEqual(controls.state(), before);
  await projectAction("未分组", "清空未分组");
  await click(
    labeledButton("清空未分组", host.querySelector('[role="dialog"]')),
  );
  const deleted = controls.state();
  assert.deepEqual(
    deleted.objects.map((o) => o.id),
    before.objects.slice(0, -2).map((o) => o.id),
  );
  assert.deepEqual(
    deleted.trash[0].objects.map((o) => o.id),
    [loose.id, image.id],
  );
  assert.equal(
    host.querySelector(
      '[role="tab"]:last-of-type[aria-label="未分组"] .project-tab-count',
    )?.textContent,
    "0",
  );
  await act(async () =>
    controls.update((s) => restoreTrash(s, deleted.trash[0].id)),
  );
  await click(labeledButton("未分组", host));
  assert.ok(host.textContent.includes("旧版待办"));
  assert.deepEqual(
    controls.state().objects.find((o) => o.id === loose.id).blocks,
    loose.blocks,
  );
});

test("清空最后一条待办后仍有未分组标签，可以继续记录", async (t) => {
  const { host, controls } = await mount(t);
  await projectAction("未分组", "清空未分组");
  await click(
    labeledButton("清空未分组", host.querySelector('[role="dialog"]')),
  );
  assert.equal(host.querySelectorAll('[role="tab"]').length, 1);
  assert.ok(
    host.querySelector(
      '[role="tab"][aria-label="未分组"][aria-selected="true"]',
    ),
  );
  assert.equal(controls.state().objects.length, 0);
  await click(labeledButton("左侧添加待办", host));
  const input = host.querySelector('[aria-label="左侧新待办内容"]');
  await setField(input, "删空后继续记录");
  await act(async () =>
    input.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ),
  );
  assert.ok(host.querySelector('[role="tab"][aria-label="未分组"]'));
  assert.ok(host.textContent.includes("删空后继续记录"));
  assert.equal(controls.state().objects.length, 1);
});

test("未分组内容可整理为独立灵感板，保留内容位置并在重新载入后保留名称", async (t) => {
  const { host, controls, note } = await mount(t);
  await projectAction("未分组", "整理为灵感板");
  assert.match(
    host.querySelector('[role="dialog"]').textContent,
    /整理.*灵感板/,
  );
  await setField(host.querySelector('[aria-label="灵感板名称"]'), "历史计划");
  await click(labeledButton("创建灵感板", host));
  const renamed = controls.state();
  const group = renamed.objects.find((o) => o.type === "frame");
  const savedNote = renamed.objects.find((o) => o.id === note.id);
  assert.equal(group.title, "历史计划");
  assert.equal(savedNote.parentId, group.id);
  assert.deepEqual(savedNote.blocks, note.blocks);
  assert.deepEqual(
    [savedNote.x, savedNote.y, savedNote.width, savedNote.height],
    [note.x, note.y, note.width, note.height],
  );
  assert.equal(
    host
      .querySelector('[role="tab"][aria-selected="true"]')
      .getAttribute("aria-label"),
    "历史计划",
  );
  await act(async () =>
    controls.update(() => JSON.parse(JSON.stringify(renamed))),
  );
  assert.equal(host.querySelectorAll('[role="tab"]').length, 2);
  assert.equal(group.fixedBounds, true);
  assert.equal(
    [...host.querySelectorAll('[role="tab"]')]
      .at(-1)
      .getAttribute("aria-label"),
    "未分组",
  );
  assert.ok(host.querySelector('[role="tab"][aria-label="历史计划"]'));
  assert.deepEqual(order(host), ["none", "late", "early"]);
});

test("整理未选中的未分组保留当前标签，内容被移走后不再允许保存", async (t) => {
  const { host, controls, note } = await mountProjects(t);
  const loose = {
    ...note,
    id: "loose",
    parentId: null,
    blocks: [makeBlock("未分组事项")],
  };
  await act(async () =>
    controls.update((s) => ({ ...s, objects: [...s.objects, loose] })),
  );
  await projectAction("未分组", "整理为灵感板");
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((o) =>
        o.id === loose.id ? { ...o, parentId: "delivery" } : o,
      ),
    })),
  );
  assert.equal(labeledButton("创建灵感板", host).disabled, true);
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((o) =>
        o.id === loose.id ? { ...o, parentId: null } : o,
      ),
    })),
  );
  await setField(host.querySelector('[aria-label="灵感板名称"]'), "旧版内容");
  await click(labeledButton("创建灵感板", host));
  assert.equal(
    host
      .querySelector('[role="tab"][aria-selected="true"]')
      .getAttribute("aria-label"),
    "投递",
  );
  await click(labeledButton("旧版内容", host));
  assert.ok(host.textContent.includes("未分组事项"));
});

test("未分组遵守只读和确认期间的锁定保护，解锁后可删除", async (t) => {
  const { host, controls, note } = await mount(t);
  await act(async () => controls.setReadOnly(true));
  assert.equal(labeledButton("项目标签操作：未分组").disabled, true);
  await act(async () => controls.setReadOnly(false));
  await projectAction("未分组", "整理为灵感板");
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((o) => ({ ...o, locked: true })),
    })),
  );
  assert.equal(labeledButton("创建灵感板", host).disabled, true);
  await act(async () =>
    document.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  await projectAction("未分组", "清空未分组");
  const before = controls.state();
  assert.equal(
    labeledButton("清空未分组", host.querySelector('[role="dialog"]')).disabled,
    true,
  );
  assert.match(host.querySelector('[role="dialog"]').textContent, /锁定内容/);
  await click(
    labeledButton("清空未分组", host.querySelector('[role="dialog"]')),
  );
  assert.strictEqual(controls.state(), before);
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((o) => ({ ...o, locked: false })),
    })),
  );
  await click(
    labeledButton("清空未分组", host.querySelector('[role="dialog"]')),
  );
  assert.equal(
    controls.state().objects.some((o) => o.id === note.id),
    false,
  );
});

test("只读和锁定标签禁止操作，确认期间锁定或删除也不会改动内容", async (t) => {
  const { host, controls } = await mountProjects(t);
  await act(async () => controls.setReadOnly(true));
  assert.equal(labeledButton("项目标签操作：投递").disabled, true);
  await act(async () => controls.setReadOnly(false));
  await projectAction("投递", "删除标签");
  await act(async () =>
    controls.update((state) => ({
      ...state,
      objects: state.objects.map((o) =>
        o.id === "delivery" ? { ...o, locked: true } : o,
      ),
    })),
  );
  const locked = controls.state();
  assert.equal(
    labeledButton("删除标签", host.querySelector('[role="dialog"]')).disabled,
    true,
  );
  await click(labeledButton("删除标签", host.querySelector('[role="dialog"]')));
  assert.strictEqual(controls.state(), locked);
  await click(labeledButton("取消", host));
  assert.equal(labeledButton("项目标签操作：投递").disabled, true);
  await projectAction("个人计划", "重命名");
  await act(async () =>
    controls.update((state) => ({
      ...state,
      objects: state.objects.filter((o) => o.id !== "personal"),
    })),
  );
  assert.equal(labeledButton("保存名称", host).disabled, true);
});

test("标签键盘切换与菜单 Escape 关闭可用", async (t) => {
  const { host } = await mountProjects(t);
  const first = host.querySelector('[role="tab"][aria-label="投递"]');
  await act(async () => {
    first.focus();
    first.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  assert.equal(document.activeElement.getAttribute("aria-label"), "个人计划");
  await click(labeledButton("项目标签操作：投递"));
  const trigger = labeledButton("项目标签操作：个人计划");
  trigger.focus();
  await click(trigger);
  await act(async () =>
    document.activeElement.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  assert.equal(document.querySelector('[role="menu"]'), null);
  assert.equal(document.activeElement, trigger);
  assert.equal(host.querySelector('[aria-label="项目标签操作：未分组"]'), null);
});

test("项目标签菜单向画布快捷键报告阻挡状态，关闭后恢复", async (t) => {
  const { controls } = await mountProjects(t);
  assert.ok(!controls.api().isBlocked());
  await click(labeledButton("项目标签操作：投递"));
  assert.equal(controls.api().isBlocked(), true);
  await act(async () =>
    document.activeElement.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    ),
  );
  assert.ok(!controls.api().isBlocked());
});

test("删除标签将旧的嵌套分组一起归入回收站，恢复后保留原层级", async (t) => {
  const { host, controls, note, image, boardId } = await mountProjects(t);
  await act(async () =>
    controls.update((state) => ({
      ...state,
      objects: [
        ...state.objects.map((o) =>
          [note.id, image.id].includes(o.id) ? { ...o, parentId: "nested" } : o,
        ),
        {
          ...createObject(boardId, "frame"),
          id: "nested",
          parentId: "delivery",
          title: "子分组",
        },
      ],
    })),
  );
  await projectAction("投递", "删除标签");
  assert.match(
    host.querySelector('[role="dialog"]').textContent,
    /子分组.*一起移入回收站/,
  );
  await click(labeledButton("删除标签", host.querySelector('[role="dialog"]')));
  assert.deepEqual(
    controls.state().objects.map((o) => o.id),
    ["personal"],
  );
  const batch = controls.state().trash[0];
  assert.deepEqual(
    batch.objects.map((o) => o.id).sort(),
    ["delivery", image.id, "nested", note.id].sort(),
  );
  await act(async () => controls.update((s) => restoreTrash(s, batch.id)));
  assert.equal(
    controls.state().objects.find((o) => o.id === "nested").parentId,
    "delivery",
  );
  assert.equal(
    controls.state().objects.find((o) => o.id === note.id).parentId,
    "nested",
  );
  await click(labeledButton("投递", host));
  assert.deepEqual(order(host), ["none", "late", "early"]);
});

test("确认删除期间内容被锁定时保留整组，解锁后可一起删除", async (t) => {
  const { host, controls, image } = await mountProjects(t);
  await projectAction("投递", "删除标签");
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((o) =>
        o.id === image.id ? { ...o, locked: true } : o,
      ),
    })),
  );
  const locked = controls.state();
  const dialog = host.querySelector('[role="dialog"]');
  assert.match(dialog.textContent, /锁定内容.*解锁/);
  assert.equal(labeledButton("删除标签", dialog).disabled, true);
  await click(labeledButton("删除标签", dialog));
  assert.strictEqual(controls.state(), locked);
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((o) => ({ ...o, locked: false })),
    })),
  );
  await click(labeledButton("删除标签", host.querySelector('[role="dialog"]')));
  assert.deepEqual(
    controls.state().objects.map((o) => o.id),
    ["personal"],
  );
});

test("常用清单从账号读取，每次一键添加生成独立新待办且保留模板", async (t) => {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({ url, options });
    return Response.json({
      items: [
        {
          id: "lunch",
          text: "中午12点吃饭",
          createdAt: "2020-01-01T00:00:00.000Z",
        },
      ],
    });
  });
  const { host, controls } = await mount(t, { accountId: "account-lunch" });
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  await click(
    document.querySelector('[aria-label="添加常用待办：中午12点吃饭"]'),
  );
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  await click(
    document.querySelector('[aria-label="添加常用待办：中午12点吃饭"]'),
  );
  const lunches = controls
    .state()
    .objects.flatMap((o) => o.blocks || [])
    .filter((b) => b.runs?.[0]?.text === "中午12点吃饭");
  assert.equal(lunches.length, 2);
  assert.notEqual(lunches[0].id, lunches[1].id);
  assert.notEqual(lunches[0].createdAt, "2020-01-01T00:00:00.000Z");
  assert.ok(
    requests.every(
      (r) => r.options.headers["X-QD-Account"] === "account-lunch",
    ),
  );
});

test("常用清单保存失败保留输入并显示错误，重试成功后再清空", async (t) => {
  let fail = true;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.method === "POST") {
      if (fail)
        return Response.json({ error: "暂时无法保存" }, { status: 503 });
      return Response.json({
        items: [
          {
            id: "water",
            text: JSON.parse(options.body).text,
            createdAt: "2026-10-27T00:00:00.000Z",
          },
        ],
      });
    }
    return Response.json({ items: [] });
  });
  const { host } = await mount(t, { accountId: "account-retry" });
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  const input = document.querySelector('[aria-label="常用待办内容"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value",
    ).set.call(input, "喝水");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(document.querySelector(".quick-task-save"));
  assert.equal(input.value, "喝水");
  assert.match(
    document.querySelector(".quick-task-library").textContent,
    /暂时无法保存/,
  );
  fail = false;
  await click(document.querySelector(".quick-task-save"));
  assert.equal(input.value, "");
  assert.ok(!!document.querySelector('[aria-label="添加常用待办：喝水"]'));
});

test("只迁入当前账号的本地模板，云端删除后重开不会再次导入", async (t) => {
  const legacy = {
    id: "legacy-one",
    text: "旧账号模板",
    createdAt: "2026-10-20T00:00:00.000Z",
  };
  localStorage.setItem(
    "qingdan.quick-tasks:account-migrate",
    JSON.stringify([legacy]),
  );
  localStorage.setItem(
    "qingdan.quick-tasks:other-account",
    JSON.stringify([{ ...legacy, id: "private", text: "其他账号的模板" }]),
  );
  let items = [],
    imports = 0;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.method === "POST") {
      items.push(JSON.parse(options.body));
      imports++;
    }
    if (options.method === "DELETE") items = [];
    return Response.json({ items });
  });
  const { host } = await mount(t, { accountId: "account-migrate" });
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  assert.equal(imports, 1);
  assert.deepEqual(items, [legacy]);
  await click(
    document.querySelector('[aria-label="删除常用待办：旧账号模板"]'),
  );
  await click(document.querySelector('[aria-label="关闭弹窗"]'));
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  assert.equal(imports, 1);
  assert.equal(document.querySelectorAll(".quick-task-item").length, 0);
});

test("切换账号后旧清单请求迟到，不会显示或导入到新账号", async (t) => {
  let finishOld;
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.headers["X-QD-Account"] === "account-slow")
      return new Promise((resolve) => {
        finishOld = resolve;
      });
    return Response.json({
      items: [
        { id: "b", text: "新账号模板", createdAt: "2026-10-27T00:00:00.000Z" },
      ],
    });
  });
  const { host, controls } = await mount(t, { accountId: "account-slow" });
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  await act(async () => controls.setAccount("account-fast"));
  await act(async () =>
    finishOld(
      Response.json({
        items: [
          {
            id: "a",
            text: "旧账号私有模板",
            createdAt: "2026-10-27T00:00:00.000Z",
          },
        ],
      }),
    ),
  );
  assert.ok(
    !!document.querySelector('[aria-label="添加常用待办：新账号模板"]'),
  );
  assert.equal(
    document.querySelectorAll('[aria-label="添加常用待办：旧账号私有模板"]')
      .length,
    0,
  );
  assert.doesNotMatch(
    localStorage.getItem("qingdan.quick-tasks:account-fast"),
    /旧账号/,
  );
});

test("账号库满时保留待迁入的本地模板，删除一项后可以重试迁入", async (t) => {
  const legacy = {
    id: "pending",
    text: "待迁入模板",
    createdAt: "2026-10-20T00:00:00.000Z",
  };
  localStorage.setItem(
    "qingdan.quick-tasks:account-full",
    JSON.stringify([legacy]),
  );
  let items = Array.from({ length: 100 }, (_, i) => ({
    ...legacy,
    id: `saved-${i}`,
    text: `已保存${i}`,
  }));
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (options.method === "POST") {
      if (items.length === 100)
        return Response.json(
          { error: "常用清单最多保存 100 条" },
          { status: 409 },
        );
      items.push(JSON.parse(options.body));
    }
    if (options.method === "DELETE")
      items = items.filter((item) => !url.endsWith(`/${item.id}`));
    return Response.json({ items });
  });
  const { host } = await mount(t, { accountId: "account-full" });
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  const remove = document.querySelector('[aria-label="删除常用待办：已保存0"]');
  assert.ok(!!remove, "迁入失败仍可管理账号里的已有模板");
  assert.equal(remove.disabled, false);
  await click(remove);
  assert.deepEqual(
    JSON.parse(localStorage.getItem("qingdan.quick-tasks:account-full")),
    [legacy],
  );
  await click(document.querySelector(".quick-task-error button"));
  assert.ok(
    !!document.querySelector('[aria-label="添加常用待办：待迁入模板"]'),
  );
  assert.equal(items.length, 100);
});
test("单击已选待办会取消选中，Shift 多选和右键不会误取消", async (t) => {
  const { host, controls } = await mount(t);
  const tap = async (id, options = {}) => {
    const element = row(host, id).querySelector(".todo-copy");
    for (const type of ["pointerdown", "pointerup"]) {
      await act(async () =>
        element.dispatchEvent(
          new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            clientX: 30,
            clientY: 60,
            button: 0,
            ...options,
          }),
        ),
      );
    }
  };
  await tap("early");
  assert.deepEqual(controls.api().selectedTasks(), ["early"]);
  await tap("early", { button: 2 });
  assert.deepEqual(controls.api().selectedTasks(), ["early"]);
  await tap("late", { shiftKey: true });
  assert.deepEqual(controls.api().selectedTasks(), ["early", "late"]);
  await tap("early", { button: 2 });
  assert.deepEqual(controls.api().selectedTasks(), ["early", "late"]);
  assert.deepEqual(controls.api().selectedHandoff().ids, ["early", "late"]);
  await tap("late", { shiftKey: true });
  await tap("early");
  assert.deepEqual(controls.api().selectedTasks(), []);
  await tap("done");
  await tap("done");
  assert.equal(host.querySelectorAll(".todo-row.is-selected").length, 0);
  await tap("early");
  await tap("late", { shiftKey: true });
  await tap("none", { button: 2 });
  assert.deepEqual(controls.api().selectedTasks(), ["none"]);
  assert.equal(controls.api().selectedHandoff(), null);
});

test("点击项目名只收起视图，优先最早截止，完成后递补和空态可恢复", async (t) => {
  const { host, controls } = await mount(t, { personal: true });
  const title = host.querySelector(".project-fold-trigger");
  const tab = host.querySelector('.project-tab[aria-selected="true"]');
  const columns = host.querySelector(".arranged-columns");
  const summary = () => host.querySelector(".project-island");
  const before = controls.state().objects;
  await click(title);
  assert.ok(columns.hidden);
  assert.equal(title.getAttribute("aria-expanded"), "false");
  assert.equal(controls.state().objects, before);
  assert.match(summary().textContent, /早截止/);
  await click(tab);
  assert.equal(summary(), null);
  assert.deepEqual(order(host), ["none", "late", "early"]);
  await click(tab);
  for (const next of ["晚截止", "无日期", "全部待办已完成"]) {
    await click(summary().querySelector('[role="checkbox"]'));
    assert.ok(summary().textContent.includes(next));
  }
  await click(summary().querySelector(".project-island-body"));
  assert.equal(columns.hidden, false);
  assert.deepEqual(order(host), []);
});

async function drag(host, source, target, after = false) {
  const previous = document.elementFromPoint;
  // JSDOM has no layout or hit testing. Only the target lookup is supplied;
  // selection, pointer handlers, state updates and displayed order are real.
  document.elementFromPoint = () => row(host, target);
  try {
    for (const type of ["pointerdown", "pointermove", "pointerup"]) {
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientY: type === "pointerdown" ? 80 : after ? 10 : -10,
      });
      Object.defineProperty(event, "pointerId", { value: 1 });
      await act(async () => row(host, source).dispatchEvent(event));
    }
  } finally {
    document.elementFromPoint = previous;
  }
}

// The pointer stays captured by the source row. Hit-test the element actually
// under the pointer, just as Chromium does across the two panels.
function capturedPointer(t) {
  let hit;
  const previous = document.elementFromPoint;
  document.elementFromPoint = () => hit;
  t.after(() => {
    document.elementFromPoint = previous;
  });
  return async (
    source,
    type,
    under = source,
    { x = type === "pointerdown" ? 10 : 120, pointerType = "mouse" } = {},
  ) => {
    hit = under;
    const e = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: 50,
    });
    Object.defineProperties(e, {
      pointerId: { value: 11 },
      pointerType: { value: pointerType },
    });
    await act(async () => source.dispatchEvent(e));
  };
}

for (const empty of [false, true]) {
  test(`松手才完成被拖动的待办，目标为${empty ? "空的已完成框" : "已完成行中的复选框"}`, async (t) => {
    const { host, controls, note } = await mount(t, { personal: true });
    if (empty)
      await act(async () =>
        controls.update((s) => ({
          ...s,
          objects: s.objects.map((n) => ({
            ...n,
            blocks: n.blocks.filter((b) => !b.done),
          })),
        })),
      );
    const pointer = capturedPointer(t);
    const original = controls.state().objects;
    const source = row(host, "early").querySelector(".todo-copy");
    const dest = empty
      ? host.querySelector(".checklist-empty-done")
      : row(host, "done").querySelector('[role="checkbox"]');
    await pointer(source, "pointerdown");
    await pointer(source, "pointermove", dest);
    assert.ok(host.querySelector('[data-pane="left"][data-completion-hover]'));
    assert.ok(!host.querySelector(".pending-panel .drop-inside"));
    assert.equal(controls.state().objects, original);
    await pointer(source, "pointerup", dest);
    assert.equal(host.querySelector("[data-completion-hover]"), null);
    assert.deepEqual(order(host), ["none", "late"]);
    const saved = controls.state().objects.find((n) => n.id === note.id);
    const finished = saved.blocks.find((b) => b.id === "early");
    assert.ok(
      finished.done && Number.isFinite(Date.parse(finished.completedAt)),
    );
    assert.deepEqual(
      saved.blocks,
      original[0].blocks.map((b) =>
        b.id === "early"
          ? { ...b, done: true, completedAt: finished.completedAt }
          : b,
      ),
    );
    assert.ok(row(host, "early").closest(".done-panel"));
    // The usual checkbox can still undo completion in place.
    await click(row(host, "early").querySelector('[role="checkbox"]'));
    assert.deepEqual(controls.state().objects[0].blocks, original[0].blocks);
  });
}

test("拖入完成框只改变当前父项或子项，不改层级、同级顺序，也没有反向拖回手势", async (t) => {
  const { host, controls } = await mount(t, { personal: true }),
    pointer = capturedPointer(t);
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((n) => ({
        ...n,
        blocks: n.blocks.map((b) =>
          ["early", "late"].includes(b.id) ? { ...b, parentTaskId: "none" } : b,
        ),
      })),
    })),
  );
  const header = host.querySelector(".done-panel header");
  for (const id of ["late", "none"]) {
    const source = row(host, id);
    await pointer(source, "pointerdown");
    await pointer(source, "pointermove", header);
    await pointer(source, "pointerup", header);
    assert.ok(row(host, id).closest(".done-panel"));
  }
  const blocks = controls.state().objects[0].blocks;
  assert.deepEqual(
    blocks.map((b) => b.id),
    ["none", "late", "early", "done"],
  );
  assert.equal(blocks.find((b) => b.id === "late").parentTaskId, "none");
  assert.equal(blocks.find((b) => b.id === "early").parentTaskId, "none");
  assert.deepEqual(order(host), ["early"]);
  const completedChild = row(host, "late");
  const pending = row(host, "early");
  await pointer(completedChild, "pointerdown");
  await pointer(completedChild, "pointermove", pending);
  await pointer(completedChild, "pointerup", pending);
  assert.equal(controls.state().objects[0].blocks, blocks);
});

test("越栏后移出、Esc、取消捕获、失焦或在框外松手均撤销完成预览", async (t) => {
  const { host, controls } = await mount(t, { personal: true }),
    pointer = capturedPointer(t);
  const source = row(host, "none"),
    dest = host.querySelector(".done-panel");
  const outside = host.querySelector(".project-navigation"),
    objects = controls.state().objects;
  for (const cancel of [
    "leave",
    "release-outside",
    "Escape",
    "pointercancel",
    "lostpointercapture",
    "blur",
  ]) {
    await pointer(source, "pointerdown");
    await pointer(source, "pointermove", dest);
    assert.ok(host.querySelector("[data-completion-hover]"), cancel);
    if (cancel === "leave") await pointer(source, "pointermove", outside);
    else if (cancel === "Escape") await pressKey(source, "Escape");
    else if (cancel === "blur")
      await act(async () => window.dispatchEvent(new Event("blur")));
    else if (cancel !== "release-outside") await pointer(source, cancel, dest);
    if (cancel !== "release-outside")
      assert.equal(host.querySelector("[data-completion-hover]"), null, cancel);
    await pointer(
      source,
      "pointerup",
      cancel === "leave" || cancel === "release-outside" ? outside : dest,
    );
    assert.equal(host.querySelector("[data-completion-hover]"), null, cancel);
    assert.equal(controls.state().objects, objects, cancel);
  }
  // Keep touch scrolling and click-to-select intact.
  await pointer(source, "pointerdown", source, { pointerType: "touch" });
  await pointer(source, "pointermove", dest, { pointerType: "touch" });
  await pointer(source, "pointerup", dest, { pointerType: "touch" });
  assert.equal(controls.state().objects, objects);
  await pointer(source, "pointerdown");
  await pointer(source, "pointerup", dest, { x: 10 });
  assert.equal(controls.state().objects, objects);
});

test("锁定的其他便签仍禁止排序，可完成未锁定项；只读、锁定和协作者抢先完成不会误写", async (t) => {
  const { host, controls, note } = await mount(t, { personal: true }),
    pointer = capturedPointer(t);
  const extra = {
    ...createObject(note.boardId, "note"),
    locked: true,
    noteKind: "checklist",
    blocks: [{ ...makeBlock("协作者锁定"), id: "locked" }],
  };
  await act(async () =>
    controls.update((s) => ({ ...s, objects: [...s.objects, extra] })),
  );
  assert.equal(
    host.querySelector('[aria-label="按截止时间排序"]').disabled,
    true,
  );
  const dest = host.querySelector(".done-panel");
  async function drop(id) {
    const source = row(host, id);
    await pointer(source, "pointerdown");
    await pointer(source, "pointermove", dest);
    await pointer(source, "pointerup", dest);
  }
  const before = controls.state().objects;
  await drop("locked");
  assert.equal(controls.state().objects, before);
  await act(async () => controls.setReadOnly(true));
  await drop("early");
  assert.equal(controls.state().objects, before);
  await act(async () => controls.setReadOnly(false));
  await drop("early");
  assert.ok(row(host, "early").closest(".done-panel"));
  const source = row(host, "none");
  await pointer(source, "pointerdown");
  await pointer(source, "pointermove", dest);
  assert.ok(host.querySelector("[data-completion-hover]"));
  const completedAt = "2026-12-01T10:00:00.000Z";
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((n) =>
        n.id !== note.id
          ? n
          : {
              ...n,
              blocks: n.blocks.map((b) =>
                b.id === "none" ? { ...b, done: true, completedAt } : b,
              ),
            },
      ),
    })),
  );
  await pointer(source, "pointerup", dest);
  assert.equal(host.querySelector("[data-completion-hover]"), null);
  const remote = controls
    .state()
    .objects[0].blocks.find((b) => b.id === "none");
  assert.ok(remote.done);
  assert.equal(remote.completedAt, completedAt);
});

test("网页仅在允许动态效果时给临期倒计时加涟漪，行底色保持稳定", async (t) => {
  t.mock.method(Date, "now", () => Date.parse("2026-10-24T07:00:00Z"));
  const { host } = await mount(t);
  host.classList.add("cloud-canvas");
  const sheet = document.createElement("style");
  const layers = ["canvas/taskDeadline.css", "ui/appearance.css", "ui/luma.css"];
  sheet.textContent = (
    await Promise.all(
      layers.map((file) =>
        readFile(new URL("../src/" + file, import.meta.url), "utf8"),
      ),
    )
  ).join("\n");
  document.head.append(sheet);
  t.after(() => sheet.remove());

  const urgent = row(host, "early");
  const later = row(host, "late");
  assert.equal(urgent.dataset.deadline, "urgent");
  assert.equal(later.dataset.deadline, "normal");

  // jsdom doesn't compute pseudo-element styles. Match the actual rendered
  // buttons against the ripple rule in the motion-enabled media query.
  const ripple = Array.from(sheet.sheet.cssRules)
    .filter(
      (rule) =>
        rule.media?.mediaText === "(prefers-reduced-motion: no-preference)",
    )
    .flatMap((rule) => Array.from(rule.cssRules))
    .find((rule) =>
      rule.style?.getPropertyValue("animation").includes("task-deadline-ripple"),
    );
  assert.ok(ripple);
  assert.match(ripple.selectorText, /::after$/);
  assert.match(ripple.style.getPropertyValue("animation"), /4\.8s/);
  assert.equal(ripple.style.getPropertyValue("pointer-events"), "none");
  const target = ripple.selectorText.replace(/::after$/, "");
  const countdown = urgent.querySelector(".todo-deadline-button");
  for (const skin of ["classic", "tinted", "glass"]) {
    host.dataset.qdSkin = skin;
    const glow = getComputedStyle(urgent.querySelector(".todo-deadline-glow"));
    assert.equal(glow.animation, "none", skin);
    assert.equal(glow.opacity, "1", skin);
    assert.deepEqual([...host.querySelectorAll(target)], [countdown], skin);
  }
  host.classList.remove("cloud-canvas");
  assert.ok(!countdown.matches(target));
});

test("点击截止时间排序后可向上、向下拖动，无自动锁序，完成栏保持原状", async (t) => {
  const { host, controls } = await mount(t);
  const button = host.querySelector('[aria-label="按截止时间排序"]');
  assert.ok(button, "未完成栏提供一次性排序按钮");
  assert.equal(button.textContent.trim(), "", "DDL 排序按钮只显示图标");
  assert.ok(button.querySelector("svg"), "DDL 排序按钮保留排序图标");
  assert.deepEqual(order(host), ["none", "late", "early"]);
  await click(button);
  assert.deepEqual(order(host), ["early", "late", "none"]);
  await drag(host, "none", "early");
  assert.deepEqual(order(host), ["none", "early", "late"]);
  await drag(host, "early", "late", true);
  assert.deepEqual(order(host), ["none", "late", "early"]);
  assert.deepEqual(
    [...host.querySelectorAll(".done-panel [data-task-id]")].map(
      (r) => r.dataset.taskId,
    ),
    ["done"],
  );
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: s.objects.map((n) => ({
        ...n,
        blocks: n.blocks.map((b) =>
          b.id === "none" ? { ...b, dueAt: "2026-10-28T08:00:00.000Z" } : b,
        ),
      })),
    })),
  );
  assert.deepEqual(order(host), ["none", "late", "early"]);
  await click(button);
  assert.deepEqual(order(host), ["early", "late", "none"]);
  await act(async () => controls.setReadOnly(true));
  assert.equal(button.disabled, true);
  await drag(host, "none", "early");
  assert.deepEqual(order(host), ["early", "late", "none"]);
});

test("右键添加子待办并收起、展开、移出，支持在已完成事项下新增未完成子项", async (t) => {
  const { host, controls } = await mount(t);
  async function addChild(parent, text) {
    await clipboardMenu(row(host, parent));
    await click(
      labeledButton("添加子待办", document.querySelector('[role="menu"]')),
    );
    const field = host.querySelector('[aria-label="新子待办内容"]');
    assert.ok(
      field && field === document.activeElement,
      "菜单关闭后输入框应获得焦点",
    );
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        window.HTMLTextAreaElement.prototype,
        "value",
      ).set.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await pressKey(field, "Enter");
    return controls.state().objects.at(-1).blocks[0].id;
  }
  const child = await addChild("none", "准备资料");
  assert.deepEqual(order(host), ["none", child, "late", "early"]);
  assert.equal(row(host, child).dataset.depth, "1");
  const nested = await addChild(child, "核对附件");
  assert.equal(row(host, nested).dataset.depth, "2");
  await click(row(host, "none").querySelector(".todo-children-toggle"));
  assert.deepEqual(order(host), ["none", "late", "early"]);
  await click(row(host, "none").querySelector(".todo-children-toggle"));
  await clipboardMenu(row(host, child));
  await click(
    labeledButton("移为独立待办", document.querySelector('[role="menu"]')),
  );
  assert.equal(row(host, child).dataset.depth, "0");
  assert.equal(row(host, nested).dataset.parentTaskId, child);
  const follow = await addChild("done", "继续跟进");
  assert.ok(row(host, follow).closest(".pending-panel"));
  assert.equal(
    row(host, follow).querySelector(".todo-parent-caption").textContent,
    "已完成",
  );
});

test("拖动快速松手只排序，中心停留预览归入，移到边缘或按 Esc 会取消", async (t) => {
  const { host } = await mount(t);
  const previous = document.elementFromPoint;
  const target = row(host, "late");
  document.elementFromPoint = () => target;
  t.after(() => {
    document.elementFromPoint = previous;
  });
  target.getBoundingClientRect = () => ({ top: 100, height: 80 });
  const send = async (type, y) => {
    const e = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 40,
      clientY: y,
    });
    Object.defineProperty(e, "pointerId", { value: 2 });
    await act(async () => row(host, "early").dispatchEvent(e));
  };
  const hold = async () => {
    await send("pointerdown", 210);
    await send("pointermove", 133);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 520)));
    assert.ok(target.classList.contains("drop-inside"));
    assert.equal(row(host, "early").dataset.depth, "0");
  };
  await send("pointerdown", 210);
  await send("pointermove", 133);
  await send("pointerup", 133);
  assert.deepEqual(order(host), ["none", "early", "late"]);
  assert.equal(row(host, "early").dataset.depth, "0");
  await hold();
  await send("pointermove", 175);
  assert.ok(target.classList.contains("drop-after"));
  await send("pointerup", 175);
  assert.deepEqual(order(host), ["none", "late", "early"]);
  await hold();
  await pressKey(host, "Escape");
  await send("pointerup", 133);
  assert.equal(row(host, "early").dataset.depth, "0");
  await hold();
  await send("pointerup", 133);
  assert.equal(row(host, "early").dataset.parentTaskId, "late");
});

test("子待办直接上下拖到主项边缘或列表留白即可独立，退回或取消不改层级", async (t) => {
  const { host, controls } = await mount(t);
  await act(async () =>
    controls.update((state) => ({
      ...state,
      objects: state.objects.map((note) => ({
        ...note,
        blocks: note.blocks.map((b) =>
          b.id === "none" ? b : { ...b, parentTaskId: "none" },
        ),
      })),
    })),
  );
  const previous = document.elementFromPoint;
  let hit = row(host, "late");
  document.elementFromPoint = () => hit;
  t.after(() => {
    document.elementFromPoint = previous;
  });
  const send = async (type, y, id = "late") => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: 180,
      clientY: y,
    });
    Object.defineProperty(event, "pointerId", { value: 3 });
    await act(async () => row(host, id).dispatchEvent(event));
  };
  const marker = () => host.querySelector(".todo-lift-marker");
  const hint = () => host.querySelector(".todo-lift-hint");
  await send("pointerdown", 220);
  await send("pointermove", 230);
  assert.ok(!hint(), "在原行中移动不会移出");
  hit = host.querySelector(".pending-panel .todo-empty-row");
  await send("pointermove", 370);
  assert.equal(hint().textContent, "松手移为独立待办");
  assert.equal(
    marker().previousElementSibling,
    row(host, "early").parentElement,
  );
  assert.equal(row(host, "late").dataset.depth, "1", "仅预览，不提前保存");
  const removed = [];
  const observer = new MutationObserver((records) =>
    records.forEach((record) => removed.push(...record.removedNodes)),
  );
  observer.observe(marker().parentElement, { childList: true });
  hit = row(host, "none");
  hit.getBoundingClientRect = () => ({ top: 100, height: 80, bottom: 180 });
  await send("pointermove", 105);
  observer.disconnect();
  assert.equal(marker().nextElementSibling, hit.parentElement);
  assert.ok(
    !removed.includes(row(host, "late").parentElement),
    "向上调整插入线时不能移除正在捕获指针的待办",
  );
  hit = row(host, "late");
  await send("pointermove", 220);
  assert.ok(!marker() && !hint());
  await send("pointerup", 220);
  assert.equal(row(host, "late").dataset.depth, "1");
  await send("pointerdown", 220);
  hit = row(host, "none");
  await send("pointermove", 105);
  await pressKey(host, "Escape");
  await send("pointerup", 105);
  assert.equal(row(host, "late").dataset.depth, "1");
  await send("pointerdown", 220);
  hit = host.querySelector(".pending-panel .todo-panel-body");
  await send("pointermove", 380);
  await send("pointerup", 380);
  assert.deepEqual(order(host), ["none", "early", "late"]);
  assert.equal(row(host, "late").dataset.depth, "0");
  assert.ok(!marker() && !hint());
  hit = host.querySelector(".done-panel .todo-panel-body");
  await send("pointerdown", 180, "done");
  await send("pointermove", 120, "done");
  assert.ok(hint() && !marker());
  await send("pointerup", 120, "done");
  assert.equal(row(host, "done").dataset.parentTaskId, undefined);
  assert.ok(row(host, "done").closest(".done-panel"));
});

test("子待办沿直线或斜向拖到另一父项中间，立即换组，横向位移不会触发移出", async (t) => {
  const { host, controls } = await mount(t);
  await act(async () =>
    controls.update((state) => ({
      ...state,
      objects: state.objects.map((note) => ({
        ...note,
        blocks: note.blocks.map((block) =>
          block.id === "early" ? { ...block, parentTaskId: "none" } : block,
        ),
      })),
    })),
  );
  const previous = document.elementFromPoint;
  let hit = row(host, "late");
  document.elementFromPoint = () => hit;
  t.after(() => {
    document.elementFromPoint = previous;
  });
  for (const id of ["late", "none"]) {
    row(host, id).getBoundingClientRect = () => ({
      top: 100,
      height: 80,
      bottom: 180,
    });
  }
  const send = async (type, x, y) => {
    const event = new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX: x,
      clientY: y,
    });
    Object.defineProperty(event, "pointerId", { value: 6 });
    await act(async () => row(host, "early").dispatchEvent(event));
  };
  for (const [from, to, x] of [
    ["none", "late", 210],
    ["late", "none", 115],
  ]) {
    hit = row(host, to);
    await send("pointerdown", 210, 300);
    await send("pointermove", x, 140);
    assert.equal(
      hit.querySelector(".todo-nest-hint").textContent,
      "松手移入此待办",
    );
    assert.ok(!host.querySelector(".todo-lift-marker"));
    assert.equal(
      row(host, "early").dataset.parentTaskId,
      from,
      "预览期间留在原父项",
    );
    await send("pointerup", x, 140);
    assert.equal(row(host, "early").dataset.parentTaskId, to);
  }
  hit = row(host, "late");
  await send("pointerdown", 210, 300);
  await send("pointermove", 210, 140);
  await send("pointermove", 210, 108);
  assert.ok(!host.querySelector(".todo-nest-hint"));
  assert.equal(
    host.querySelector(".todo-lift-marker").nextElementSibling,
    hit.parentElement,
  );
  await send("pointerup", 210, 108);
  assert.equal(row(host, "early").dataset.depth, "0");
  assert.deepEqual(order(host), ["none", "early", "late"]);
});

test("本机复盘按需开启，保留未提交的调整，跳过后仍可手动补充且不向清单写入私有字段", async (t) => {
  const { IDBFactory } = await import("fake-indexeddb");
  const { loadLibrary } = await import("../src/assessment/device.js");
  const previous = globalThis.indexedDB;
  globalThis.indexedDB = new IDBFactory();
  const owner = "local-review-owner";
  const { host, controls } = await mount(t, {
    accountId: owner,
    personal: true,
  });
  t.after(() => {
    globalThis.indexedDB = previous;
  });
  const wait = async (predicate) => {
    for (let i = 0; i < 90; i++) {
      if (predicate()) return;
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    }
    assert.fail("本机经验库界面未能切换到预期状态");
  };
  await click(row(host, "none").querySelector(".qd-task-assessment"));
  const modal = host.querySelector(".qd-assess-modal");
  assert.ok(modal.querySelector(".qd-primary").disabled);
  await click(labeledButton("评分说明", modal));
  assert.match(modal.querySelector(".qd-assess-guide").textContent, /专注时间/);
  await click(labeledButton("收起说明", modal));
  const method = labeledButton("有现成步骤", modal);
  await click(method);
  assert.match(modal.querySelector('[role="tab"]').textContent, /还需选 1 项/);
  await click(labeledButton("局部取舍", modal));
  assert.match(modal.querySelector('[role="tab"]').textContent, /低至中/);
  await click(method);
  assert.match(modal.querySelector('[role="tab"]').textContent, /待评估/);
  await click(labeledButton("还原", modal));
  assert.ok(modal.querySelector(".qd-primary").disabled);
  const sw = host.querySelector('[role="switch"][aria-label="个人经验库"]');
  await wait(() => !sw.disabled);
  assert.equal(sw.getAttribute("aria-checked"), "false");
  assert.equal(modal.querySelector(".qd-primary").textContent, "提交");
  const picker = modal.querySelector(
    '[role="combobox"][aria-label="参考流程"]',
  );
  assert.match(picker.textContent, /不套用流程/);
  await click(picker);
  const options = [
    ...document.querySelectorAll('.qd-flow-menu [role="option"]'),
  ];
  assert.equal(options.length, 11);
  assert.equal(
    document.querySelectorAll(".qd-flow-menu [role=group]").length,
    4,
  );
  assert.equal(options[0].dataset.state, "checked");
  await click(
    options.find((o) => o.textContent.includes("网页与桌面联合发布")),
  );
  assert.match(picker.textContent, /网页与桌面联合发布/);
  assert.equal(picker.getAttribute("aria-expanded"), "false");
  const experience = labeledButton(
    "经常做",
    host.querySelector(".qd-assess-factors"),
  );
  await click(experience);
  assert.equal(experience.getAttribute("aria-checked"), "true");
  const axes = host.querySelectorAll(".qd-score-grid [role=tab]");
  assert.match(axes[0].getAttribute("aria-label"), /个人难度，低/);
  assert.match(axes[1].getAttribute("aria-label"), /任务复杂度，高/);
  await click(axes[1]);
  assert.ok(
    labeledButton(
      "分支或汇合",
      host.querySelector(".qd-assess-factors[data-state=active]"),
    ),
  );
  await click(axes[0]);
  await click(sw);
  await wait(
    () =>
      host.querySelector(".qd-assess-footer .qd-primary")?.textContent ===
      "确认并保存到本机",
  );
  assert.match(picker.textContent, /网页与桌面联合发布/);
  await click(host.querySelector(".qd-assess-footer .qd-primary"));
  await wait(() =>
    row(host, "none")
      .querySelector(".qd-task-assessment")
      ?.textContent.includes("复杂度 高"),
  );
  await click(row(host, "none").querySelector('[role="checkbox"]'));
  await wait(() => host.querySelector(".qd-review.is-inline"));
  await click(labeledButton("跳过", host.querySelector(".qd-review")));
  await click(row(host, "early").querySelector('[role="checkbox"]'));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 280)));
  assert.equal(host.querySelector(".qd-review"), null);
  await clipboardMenu(row(host, "none"));
  await click(
    labeledButton("补充复盘", document.querySelector('[role="menu"]')),
  );
  await click(labeledButton("差不多", host.querySelector(".qd-review")));
  await wait(() => host.querySelector(".qd-review-footer"));
  await pressKey(host.querySelector(".qd-assess-modal"), "Escape");
  assert.equal(
    (await loadLibrary(owner, controls.state().boards[0].id, "ungrouped"))
      .records[0].review.relative,
    "same",
  );
  assert.doesNotMatch(
    JSON.stringify(controls.state()),
    /qd-experience|difficulty|correction|joint|relative/,
  );
});

test("待办右键提供添加子待办、复制和删除，删除后只移除目标待办", async (t) => {
  const { host, controls } = await mount(t);
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    clientX: 100,
    clientY: 150,
  });
  await act(async () =>
    row(host, "late").querySelector(".todo-copy").dispatchEvent(event),
  );
  assert.equal(event.defaultPrevented, true, "必须阻止浏览器右键菜单");
  const menu = document.querySelector('[role="menu"]');
  assert.ok(menu);
  assert.ok(labeledButton("复制文字", menu));
  assert.equal(menu.querySelectorAll("button").length, 3);
  assert.ok(labeledButton("添加子待办", menu));
  await click(labeledButton("删除", menu));
  assert.deepEqual(order(host), ["none", "early"]);
  assert.equal(controls.state().trash[0].task.block.id, "late");
  assert.equal(document.querySelector('[role="menu"]'), null);
});

test("首次触摸选中行后，不能将同一次点击转给刚显现的删除按钮", async (t) => {
  const { host, controls } = await mount(t);
  const task = row(host, "late");
  const remove = task.querySelector(".todo-delete-trigger");
  const touch = (element, type) => act(async () => {
    const event = new MouseEvent(type, {
      bubbles: true, cancelable: true, button: 0, detail: 1,
    });
    Object.defineProperty(event, "pointerType", { value: "touch" });
    element.dispatchEvent(event);
  });
  await touch(task, "pointerdown");
  await touch(remove, "click");
  assert.deepEqual(controls.api().selectedTasks(), ["late"]);
  assert.equal(controls.state().trash.length, 0);
  await touch(remove, "pointerdown");
  await touch(remove, "click");
  assert.equal(controls.state().trash[0].task.block.id, "late");
});

test("排列模式每条待办的删除按钮只移除当前待办", async (t) => {
  const { host, controls } = await mount(t);
  const button = host.querySelector('[aria-label="删除待办：晚截止"]');
  assert.ok(button, "每条待办都应提供单条删除按钮");
  await click(button);
  assert.deepEqual(order(host), ["none", "early"]);
  const doneRow = host.querySelector('[data-task-id="done"]');
  assert.ok(doneRow, "完成栏待办不应被误删");
  assert.equal(controls.state().trash[0].task.block.id, "late");
});

test("清空已完成先确认数量，取消确认不会删除待办", async (t) => {
  const { host, controls } = await mount(t);
  const clearButton = host.querySelector('[aria-label="清空已完成待办"]');
  assert.ok(clearButton);
  const originalConfirm = window.confirm;
  let message = "";
  window.confirm = (value) => {
    message = value;
    return false;
  };
  try {
    await click(clearButton);
  } finally {
    window.confirm = originalConfirm;
  }
  assert.match(message, /1 条已完成待办/);
  assert.ok(host.querySelector('[data-task-id="done"]'));
  assert.equal(controls.state().trash.length, 0);
});

test("只读待办的紧凑右键菜单仍拦截浏览器菜单并禁止删除", async (t) => {
  const { host, controls } = await mount(t);
  await act(async () => controls.setReadOnly(true));
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
  });
  await act(async () => row(host, "early").dispatchEvent(event));
  assert.equal(event.defaultPrevented, true);
  assert.equal(
    labeledButton("添加子待办", document.querySelector('[role="menu"]'))
      .disabled,
    true,
  );
  assert.equal(
    labeledButton("删除", document.querySelector('[role="menu"]')).disabled,
    true,
  );
});

test("常用清单库可以保存模板并一键添加到当前清单", async (t) => {
  window.localStorage.clear();
  let items = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    if (options.method === "POST")
      items.push({
        ...JSON.parse(options.body),
        createdAt: "2026-10-27T00:00:00.000Z",
      });
    return Response.json({ items });
  });
  const { host, controls } = await mount(t, { accountId: "account-save" });
  await click(host.querySelector('[aria-label="打开常用清单"]'));
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog?.classList.contains("quick-task-library"));
  const input = dialog.querySelector('textarea[aria-label="常用待办内容"]');
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    "value",
  ).set;
  await act(async () => {
    setter.call(input, "中午12点吃饭");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(dialog.querySelector('button[type="submit"]'));
  const quick = dialog.querySelector(
    '[aria-label="添加常用待办：中午12点吃饭"]',
  );
  assert.ok(quick, "保存后立即出现可复用的待办模板");
  await click(quick);
  const added = controls
    .state()
    .objects.flatMap((object) => object.blocks || [])
    .find((block) => block.runs?.some((run) => run.text === "中午12点吃饭"));
  assert.ok(added, "点击模板后新增待办");
  assert.equal(document.querySelector('[role="dialog"]'), null);
});

test("大量已排序便签中回车拆分只改当前便签，后半段文字紧跟原事项", async (t) => {
  const { host, controls, note } = await mount(t);
  await act(async () =>
    controls.update((s) => ({
      ...s,
      objects: Array.from({ length: 201 }, (_, i) => ({
        ...note,
        id: `note-${i}`,
        blocks: [
          {
            ...makeBlock(i ? `任务${i}` : "beforeTAIL"),
            id: `split-${i}`,
            arrangedOrder: i,
          },
        ],
      })),
    })),
  );
  await act(async () =>
    row(host, "split-0")
      .querySelector(".todo-copy")
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  const editor = host.querySelector(".block-editor");
  const range = document.createRange();
  range.setStart(editor.firstChild, 6);
  range.collapse(true);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  await act(async () =>
    editor.dispatchEvent(
      new window.KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  assert.deepEqual(controls.toasts, []);
  const restored = host.querySelector(".block-editor");
  assert.equal(restored.textContent, "TAIL");
  await act(async () => restored.blur());
  assert.deepEqual(
    controls
      .state()
      .objects.find((o) => o.id === "note-0")
      .blocks.map((b) => b.runs.map((r) => r.text || "").join("")),
    ["before", "TAIL"],
  );
  assert.equal(order(host)[0], "split-0");
  assert.equal(order(host)[2], "split-1");
});

test("聚焦行内控件后能用键盘调整待办顺序并保留焦点", async (t) => {
  const { host } = await mount(t);
  const control = row(host, "late").querySelector("button");
  control.focus();
  const move = (key) =>
    act(async () => {
      control.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          key,
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
  await move("ArrowUp");
  assert.deepEqual(order(host), ["late", "none", "early"]);
  assert.equal(document.activeElement, control);
  await move("ArrowDown");
  assert.deepEqual(order(host), ["none", "late", "early"]);
});
