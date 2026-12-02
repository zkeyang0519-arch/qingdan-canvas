import test from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import {
  annotationVersion,
  resolveAnnotation,
  annotationsFit,
  annotationPrompt,
} from "../shared/agent/reply-annotation.ts";
import {
  sourceSelection,
  annotationRange,
} from "../src/agent/reply-selection.js";
import { mkdtempSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dom = new JSDOM('<div id="root"></div>', { url: "http://localhost" });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
const { createRoot } = await import("react-dom/client");
const dir = mkdtempSync(resolve("node_modules/.cache/answer-actions-"));
await build({
  entryPoints: [resolve("src/agent/AnswerActions.jsx")],
  bundle: true,
  format: "esm",
  platform: "node",
  packages: "external",
  outfile: resolve(dir, "ui.mjs"),
});
const { default: AnswerActions } = await import(
  pathToFileURL(resolve(dir, "ui.mjs"))
);
rmSync(dir, { recursive: true, force: true });

test("repeated text in Markdown lists and code retains its source occurrence and rejects changed versions", () => {
  const node = document.createElement("div");
  node.innerHTML = "<ul><li>相同</li><li><code>相同</code></li></ul>";
  document.body.append(node);
  const text = "- 相同\n- `相同`",
    target = node.querySelector("code").firstChild;
  const range = document.createRange();
  range.selectNodeContents(target);
  const s = window.getSelection();
  s.removeAllRanges();
  s.addRange(range);
  const offsets = sourceSelection(node, text);
  assert.equal(offsets.start, text.lastIndexOf("相同"));
  assert.equal(annotationRange(node, text, offsets).startContainer, target);
  const ref = {
    kind: "message",
    sourceId: "a",
    version: annotationVersion(text),
    note: "核对这一行",
    ...offsets,
  };
  assert.deepEqual(resolveAnnotation(ref, text), {
    source: "相同",
    note: "核对这一行",
  });
  assert.throws(() => resolveAnnotation(ref, text + "变化"), /来源已变化/);
  assert.equal(annotationsFit("x".repeat(11999), [ref]), false);
  assert.equal(
    annotationPrompt("追问", [resolveAnnotation(ref, text)]),
    "追问\n\n我对引用内容的批注：\n[1] 核对这一行",
  );
  s.removeAllRanges();
  node.remove();
});

test("a hidden Markdown link destination never steals the next visible occurrence, and cross-reply selection is rejected", () => {
  const root = document.createElement("div");
  root.innerHTML = '<p><a href="/重复">开头</a>重复</p>';
  const outside = document.createElement("p");
  outside.textContent = "其它回复";
  document.body.append(root, outside);
  const source = "[开头](/重复)重复",
    after = root.querySelector("p").lastChild,
    range = document.createRange(),
    selection = window.getSelection();
  range.selectNodeContents(after);
  selection.removeAllRanges();
  selection.addRange(range);
  assert.equal(sourceSelection(root, source).start, source.lastIndexOf("重复"));
  range.setEnd(outside.firstChild, 1);
  assert.match(sourceSelection(root, source).error, /一条回复/);
  selection.removeAllRanges();
  root.remove();
  outside.remove();
});
test("copy preserves Markdown and reports clipboard rejection; quote only calls the draft callback", async () => {
  const root = createRoot(document.getElementById("root"));
  const copied = [],
    quoted = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text) => copied.push(text) },
  });
  const text = "**结论**\n\n正文";
  try {
    await act(async () =>
      root.render(
        React.createElement(AnswerActions, {
          text,
          source: { kind: "message", sourceId: "assistant" },
          onQuote: (value) => quoted.push(value),
        }),
      ),
    );
    await act(async () =>
      document.querySelector('[aria-label="复制回答"]').click(),
    );
    assert.deepEqual(copied, [text]);
    assert.match(document.body.textContent, /已复制/);
    await act(async () =>
      document.querySelector('[aria-label="引用回答"]').click(),
    );
    assert.equal(quoted[0].sourceId, "assistant");
    assert.equal(quoted[0].start, 0);
    assert.equal(quoted[0].end, text.length);
    assert.equal(quoted[0].whole, true);
    navigator.clipboard.writeText = async () => {
      throw Error("denied");
    };
    await act(async () =>
      document.querySelector('[aria-label="复制回答"]').click(),
    );
    assert.match(
      document.querySelector('[role="status"]').textContent,
      /复制失败/,
    );
  } finally {
    await act(async () => root.unmount());
  }
});
