import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import {
  parseReplyChart,
  replyChartPlainText,
} from "../shared/reply-chart.mjs";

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
const { createRoot } = await import("react-dom/client");
let ChatMarkdown;
let root;
let temp;

async function render(text, options = {}) {
  const source = resolve("src/agent/ChatMarkdown.jsx");
  assert.ok(existsSync(source), "ChatMarkdown must render rich chat messages");
  if (!ChatMarkdown) {
    temp = mkdtempSync(resolve("node_modules/.cache/agent-chat-markdown-"));
    await build({
      entryPoints: [source],
      bundle: true,
      format: "esm",
      platform: "node",
      packages: "external",
      loader: { ".css": "empty" },
      outfile: resolve(temp, "ui.mjs"),
    });
    ({ default: ChatMarkdown } = await import(
      pathToFileURL(resolve(temp, "ui.mjs"))
    ));
  }
  if (!root) root = createRoot(document.getElementById("root"));
  await act(async () =>
    root.render(React.createElement(ChatMarkdown, { text, ...options })),
  );
  return document.querySelector(".agent-chat-markdown");
}

test.afterEach(async () => {
  if (root) await act(async () => root.unmount());
  root = null;
  delete navigator.clipboard;
});
test.after(() => {
  if (temp) {
    assert.ok(temp.startsWith(resolve("node_modules/.cache") + sep));
    rmSync(temp, { recursive: true, force: true });
  }
  dom.window.close();
});

test("chat markdown renders readable paragraphs, emphasis, headings and quotations", async () => {
  const message = await render(
    "## 检查结果\n\n第一段有 **重点**、*解释* 和 `npm test`。\n保留换行。\n\n> 引用 **依据**\n\n最后一段。",
  );
  assert.equal(message.querySelector("h2").textContent, "检查结果");
  assert.equal(message.querySelector("p strong").textContent, "重点");
  assert.equal(message.querySelector("em").textContent, "解释");
  assert.equal(message.querySelector("p code").textContent, "npm test");
  assert.ok(message.querySelector("p").textContent.includes("保留换行。"));
  assert.equal(message.querySelector("blockquote strong").textContent, "依据");
  assert.equal(message.lastElementChild.textContent, "最后一段。");
});

test("chat markdown keeps nested list items inside their parent and preserves ordered starts", async () => {
  const message = await render(
    "3. 发布准备\n   - 检查测试\n   - 确认 **配置**\n4. 交付\n\n- [x] 已完成\n- [ ] 待确认",
  );
  const ordered = message.querySelector("ol");
  assert.equal(ordered.start, 3);
  assert.equal(ordered.children.length, 2);
  assert.equal(ordered.querySelectorAll("li > ul > li").length, 2);
  assert.equal(ordered.querySelector("ul strong").textContent, "配置");
  const tasks = [...message.querySelectorAll('input[type="checkbox"]')];
  assert.deepEqual(
    tasks.map((task) => task.checked),
    [true, false],
  );
  assert.ok(tasks.every((task) => task.disabled));
});

test("chat markdown renders GFM tables with inline content and escaped pipes", async () => {
  const message = await render(
    "| 项目 | 状态 | 数量 |\n| :--- | :---: | ---: |\n| **网页** | 已完成 | 2 |\n| A \\| B | `x|y` | 10 |",
  );
  const table = message.querySelector("table");
  assert.deepEqual(
    [...table.querySelectorAll("th")].map((cell) => cell.textContent),
    ["项目", "状态", "数量"],
  );
  assert.equal(table.querySelectorAll("tbody tr").length, 2);
  assert.equal(table.querySelector("td strong").textContent, "网页");
  assert.deepEqual(
    [...table.querySelectorAll("tbody tr")[1].children].map(
      (cell) => cell.textContent,
    ),
    ["A | B", "x|y", "10"],
  );
  assert.equal(table.querySelectorAll("th")[2].style.textAlign, "right");
  assert.equal(table.parentElement.tabIndex, 0);
});

test("chat markdown treats raw HTML and executable link destinations as inert text", async () => {
  const message = await render(
    '<img src=x onerror="alert(1)"><script>alert(2)</script>\n\n[unsafe](javascript:alert(3)) [data](data:text/html;base64,PHNjcmlwdD4=) [mixed](JaVaScRiPt:alert(4)) [encoded](jav&#x61;script:alert(5))\n\n`<svg onload=alert(6)>`',
  );
  assert.equal(message.querySelectorAll("img, script, svg, iframe").length, 0);
  assert.equal(message.querySelectorAll("a").length, 0);
  assert.ok(message.textContent.includes('<img src=x onerror="alert(1)">'));
  assert.equal(
    message.querySelector("code").textContent,
    "<svg onload=alert(6)>",
  );
  assert.ok(message.textContent.includes("unsafe"));
});

test("chat markdown creates safe links without losing balanced parentheses or link titles", async () => {
  const message = await render(
    '[文档](https://example.com/guide_(start) "查看文档") 和 [联系](mailto:team@example.com) 与 [页内](#details)。\n\n<https://example.com/reference>',
  );
  const links = [...message.querySelectorAll("a")];
  assert.equal(links.length, 4);
  assert.equal(links[0].href, "https://example.com/guide_(start)");
  assert.equal(links[0].title, "查看文档");
  assert.equal(links[0].target, "_blank");
  assert.ok(links[0].rel.includes("noopener"));
  assert.ok(links[0].rel.includes("noreferrer"));
  assert.equal(links[1].getAttribute("href"), "mailto:team@example.com");
  assert.equal(links[2].getAttribute("href"), "#details");
  assert.equal(links[3].textContent, "https://example.com/reference");
});

test("chat markdown keeps incomplete streaming fences readable and updates them as text arrives", async () => {
  let message = await render("先执行：\n\n```js\nconst value = '<tag>';\ncon");
  assert.equal(
    message.querySelector("pre code").textContent,
    "const value = '<tag>';\ncon",
  );
  assert.ok(message.textContent.includes("js"));
  assert.equal(message.querySelectorAll("tag").length, 0);
  message = await render(
    "先执行：\n\n```js\nconst value = '<tag>';\nconsole.log(value);\n```\n\n**完成**",
  );
  assert.equal(message.querySelectorAll("pre").length, 1);
  assert.equal(
    message.querySelector("pre code").textContent,
    "const value = '<tag>';\nconsole.log(value);",
  );
  assert.equal(message.lastElementChild.textContent, "完成");
  message = await render("尚未结束的 **强调 和 `代码");
  assert.equal(message.textContent, "尚未结束的 **强调 和 `代码");
});

test("chat code copy writes only the displayed code and confirms success", async () => {
  let copied;
  navigator.clipboard = {
    async writeText(text) {
      copied = text;
    },
  };
  const message = await render('```html\n<div title="test">& hello</div>\n```');
  const button = message.querySelector('button[aria-label="复制代码"]');
  assert.ok(button);
  await act(async () => button.click());
  assert.equal(copied, '<div title="test">& hello</div>');
  assert.ok(button.textContent.includes("已复制"));
  assert.equal(message.querySelector("pre div"), null);
});

test("chat code copy reports clipboard failure without claiming success", async () => {
  navigator.clipboard = {
    async writeText() {
      throw new Error("Clipboard permission denied");
    },
  };
  const message = await render("```sh\nnpm test\n```");
  const button = message.querySelector('button[aria-label="复制代码"]');
  await act(async () => button.click());
  assert.ok(button.textContent.includes("复制失败"));
  assert.equal(message.querySelector("pre code").textContent, "npm test");
});

test("chat markdown preserves long tokens and accepts empty messages", async () => {
  const token = "long_token_".repeat(1000);
  let message = await render(
    `路径：${token}\n\n| 文件 |\n| --- |\n| ${token} |`,
  );
  assert.equal(message.querySelector("p").textContent, `路径：${token}`);
  assert.equal(message.querySelector("td").textContent, token);
  message = await render(undefined);
  assert.equal(message.textContent, "");
});

test("chat headings keep literal hash characters that belong to the title", async () => {
  const message = await render("## C#\n\n### 标题 ###");
  assert.equal(message.querySelector("h2").textContent, "C#");
  assert.equal(message.querySelector("h3").textContent, "标题");
});

test("assistant summaries keep native heading hierarchy, nested lists, tables and code", async () => {
  const message = await render(
    "## 总结\n\n先看 **结论**。\n\n### 已完成\n\n- **重点**\n  - 内层说明\n- **限制**\n\n```js\nconst ready = true;\n```\n\n### 下一步\n\n| 项目 | 状态 |\n| --- | --- |\n| 阅读 | 待确认 |",
    { assistant: true },
  );
  assert.deepEqual(
    [...message.querySelectorAll("h2,h3")].map((h) => h.textContent),
    ["总结", "已完成", "下一步"],
  );
  assert.equal(message.querySelector("strong").textContent, "结论");
  assert.equal(message.querySelector("li > ul > li").textContent, "内层说明");
  assert.equal(
    message.querySelector("code").textContent,
    "const ready = true;",
  );
  assert.equal(message.querySelector("td").textContent, "阅读");
  assert.equal(message.querySelector(".agent-chat-timeline-list"), null);
});

test("only assistant lists whose items begin with dates or times become timelines", async () => {
  const text =
    "先挂作品。\n\n3. **09:00** 布展\n4. 14:00 开门\n\n- 12 月 1 日 提议\n- **2026-12-02** 确认\n\n其他事项：\n\n- 09:00 检查\n- 等回复";
  assert.equal(
    (await render(text)).querySelector(".agent-chat-timeline-list"),
    null,
  );
  const message = await render(text, { assistant: true });
  const timelines = message.querySelectorAll(".agent-chat-timeline-list");
  assert.equal(timelines.length, 2);
  assert.equal(timelines[0].tagName, "OL");
  assert.equal(timelines[0].start, 3);
  assert.equal(timelines[1].tagName, "UL");
  assert.equal(message.firstElementChild.textContent, "先挂作品。");
});

test("only completed assistant suggestions have locally checkable tasks; quotes stay literal", async () => {
  const text = "- [ ] 准备标签\n- [x] 已确认时间\n\n> - [ ] 原话";
  let message = await render(text, { assistant: true, streaming: true });
  assert.ok(
    [...message.querySelectorAll("input")].every((input) => input.disabled),
  );
  message = await render(text, { assistant: true });
  const [first, next, quoted] = message.querySelectorAll("input");
  assert.equal(first.checked, false);
  await act(async () => first.click());
  assert.equal(first.checked, true);
  assert.equal(next.checked, true);
  assert.equal(quoted.disabled, true);
  message = await render("- [ ] 新的建议", { assistant: true });
  assert.equal(message.querySelector("input").checked, false);
});

test("chat code copy does not confirm an older snapshot after streamed code changes", async () => {
  let finishCopy;
  navigator.clipboard = {
    writeText() {
      return new Promise((resolveCopy) => {
        finishCopy = resolveCopy;
      });
    },
  };
  let message = await render("```js\nlet value");
  await act(async () => message.querySelector("button").click());
  message = await render("```js\nlet value = 1;\n```");
  await act(async () => finishCopy());
  assert.equal(message.querySelector("button").textContent, "复制");
});

const sampleChart = {
  type: "bar",
  title: "收支",
  unit: "元",
  rows: [
    ["支出", -20],
    ["无变化", 0],
    ["收入", 40],
  ],
};

function chartFence(chart) {
  return ["```qingdan-chart", JSON.stringify(chart), "```"].join("\n");
}

test("only complete assistant chart fences render a labeled chart, with a common signed baseline", async () => {
  const text = chartFence(sampleChart);
  let message = await render(text);
  assert.equal(
    message.querySelector("pre code").textContent,
    JSON.stringify(sampleChart),
  );
  message = await render(text, { assistant: true });
  assert.equal(message.querySelector("figcaption").textContent, "收支（元）");
  assert.deepEqual(
    [...message.querySelectorAll("dt")].map((n) => n.textContent),
    ["支出", "无变化", "收入"],
  );
  assert.deepEqual(
    [...message.querySelectorAll(".agent-chart-number")].map(
      (n) => n.textContent,
    ),
    ["-20", "0", "40"],
  );
  const bars = [...message.querySelectorAll(".agent-chart-bar")];
  assert.equal(bars[0].style.left, "0%");
  assert.equal(bars[1].style.width, "0%");
  assert.ok(Math.abs(parseFloat(bars[2].style.left) - 100 / 3) < 0.01);
  message = await render(text.slice(0, -3), {
    assistant: true,
    streaming: true,
  });
  assert.ok(message.querySelector('[role="status"]'));
  assert.doesNotMatch(message.textContent, /"rows"/);
  message = await render(text.slice(0, -3), { assistant: true });
  assert.ok(message.querySelector("pre code").textContent.includes('"rows"'));
  assert.equal(message.querySelector("figure"), null);
});

test("line charts retain ordered exact values including flat series and escaped labels", async () => {
  const rows = [
    ["<label>", 0.00000001],
    ["第 2 天", 0.00000001],
  ];
  const text = chartFence({ type: "line", unit: "秒", rows });
  const message = await render(text, { assistant: true });
  assert.equal(
    message.querySelector("polyline").getAttribute("points"),
    "0,50 100,50",
  );
  assert.equal(message.querySelector("label"), null);
  assert.equal(message.querySelector("details dt").textContent, "<label>");
  assert.equal(message.querySelector("details dd").textContent, "1e-8 秒");
  assert.equal(
    message.querySelectorAll("details dl > div").length,
    rows.length,
  );
});

test("malformed or ambiguous chart data remain code; copying preserves ordinary, nested and quoted fences", async () => {
  for (const chart of [
    {
      ...sampleChart,
      rows: [
        ["A", null],
        ["B", 2],
      ],
    },
    {
      ...sampleChart,
      rows: [
        ["A", 1],
        ["A", 2],
      ],
    },
    { ...sampleChart, rows: [["A", 1]] },
    { ...sampleChart, extraData: 1 },
    {
      ...sampleChart,
      rows: [
        ["A", 1e18],
        ["B", 1],
      ],
    },
  ]) {
    const text = chartFence(chart);
    assert.equal(parseReplyChart(JSON.stringify(chart)), null);
    assert.equal(replyChartPlainText(text), text);
    const message = await render(text, { assistant: true });
    assert.equal(
      message.querySelector("pre code").textContent,
      JSON.stringify(chart),
    );
  }
  const text = chartFence(sampleChart);
  const examples = [
    "````md",
    text,
    "````",
    "",
    text
      .split("\n")
      .map((line) => "> " + line)
      .join("\n"),
  ].join("\n");
  const message = await render(examples, { assistant: true });
  assert.equal(message.querySelector("figure"), null);
  assert.equal(replyChartPlainText(examples), examples);
  const compound = (examples + "\n\n" + text + "\n尾注").replaceAll(
    "\n",
    "\r\n",
  );
  assert.equal(
    replyChartPlainText(compound),
    examples.replaceAll("\n", "\r\n") +
      "\r\n\r\n收支\r\n支出：-20 元\r\n无变化：0 元\r\n收入：40 元\r\n尾注",
  );
});

test("assistant file cards expose the complete text and preserve empty lines, tabs and line endings", async () => {
  const body = "\t姓名,时间  \r\n\r\n<template>,09:00\n";
  const file = '```csv file="签到表.csv"\r\n' + body + "```";
  const message = await render("已整理好。\n\n" + file, { assistant: true });
  const card = message.querySelector(".agent-reply-file");
  assert.equal(card.querySelector("figcaption span").textContent, "签到表.csv");
  assert.equal(card.querySelector("pre code").textContent, body);
  assert.equal(card.querySelector("template"), null);
  assert.equal(
    card.querySelector("button").getAttribute("aria-label"),
    "保存 签到表.csv",
  );
  assert.equal(card.querySelector("button").disabled, false);
  const empty = await render('~~~txt file="空文档.txt"\n~~~', {
    assistant: true,
  });
  assert.equal(empty.querySelector(".agent-reply-file code").textContent, "");
});

test("downloads are unavailable for unfinished replies, ordinary code, quoted content or unsafe filenames", async () => {
  const start = '```csv file="清单.csv"\na,b\n';
  let message = await render(start, { assistant: true, streaming: true });
  assert.equal(message.querySelector(".agent-reply-file"), null);
  const closed = start + "```";
  message = await render(closed, { assistant: true, streaming: true });
  assert.ok(message.querySelector(".agent-reply-file button").disabled);
  message = await render(closed);
  assert.equal(message.querySelector(".agent-reply-file"), null);
  message = await render(
    closed
      .split("\n")
      .map((line) => "> " + line)
      .join("\n"),
    { assistant: true },
  );
  assert.equal(message.querySelector(".agent-reply-file"), null);
  for (const info of [
    "csv",
    'csv file="../note.csv"',
    'csv file="C:\\note.csv"',
    'csv file="草稿.md"',
    'txt file="LPT1.txt"',
    'txt file="NUL .txt"',
    'txt file="x\u202Etxt.txt"',
    'html file="page.html"',
  ]) {
    message = await render([`\`\`\`${info}`, "data", "```"].join("\n"), {
      assistant: true,
    });
    assert.equal(message.querySelector(".agent-reply-file"), null, info);
    assert.equal(message.querySelector("pre code").textContent, "data", info);
  }
});
