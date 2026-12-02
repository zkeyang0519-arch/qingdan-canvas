import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import {
  validateDesktopDownloadPage,
  validatePreviewDownloadPage,
  verifyPublishedDesktopDownload,
} from "../scripts/lib/desktop-download-page.mjs";

const html = await readFile(
  new URL("../public/download/index.html", import.meta.url),
  "utf8",
);
const script = await readFile(
  new URL("../public/download/download.js", import.meta.url),
  "utf8",
);
const page = validateDesktopDownloadPage(html);
const { version } = page;

test("日常下载页使用已公布的版本，指定正式发布目标时也必须匹配", () => {
  assert.equal(validateDesktopDownloadPage(html, version).version, version);
  const next = version.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  assert.throws(() => validateDesktopDownloadPage(html, next), /未更新/);
  assert.throws(
    () =>
      validateDesktopDownloadPage(
        html.replace(version + " · Windows", "即将发布"),
      ),
    /版本号无效/,
  );
});

test("部署前核实公开更新源、安装包及说明，拒绝不存在的开发版", async () => {
  const name = `Qingdao-Setup-${version}-x64.exe`;
  const sha512 = Buffer.alloc(64, 3).toString("base64");
  const feed = JSON.stringify({
    version,
    path: name,
    sha512,
    files: [{ url: name, sha512, size: 145 }],
  });
  const urls = [];
  const fetchRelease = async (url) => {
    urls.push(url);
    if (url.endsWith("/latest/download/latest.yml")) return new Response(feed);
    if (url === page.installer)
      return new Response(null, { headers: { "content-length": "145" } });
    return new Response(null, { status: url === page.notes ? 200 : 404 });
  };
  await verifyPublishedDesktopDownload(page, fetchRelease);
  assert.deepEqual(urls.slice(1), [page.installer, page.notes]);
  const unreleased = version.replace(/\d+$/, (patch) =>
    String(Number(patch) + 1),
  );
  await assert.rejects(
    verifyPublishedDesktopDownload(
      validateDesktopDownloadPage(html.replaceAll(version, unreleased)),
      fetchRelease,
    ),
    /正式更新源/,
  );
  await assert.rejects(
    verifyPublishedDesktopDownload(page, (url) =>
      url === page.installer
        ? new Response(null, { status: 404 })
        : fetchRelease(url),
    ),
    /无法取得轻岛更新/,
  );
});

test("轻量版版本、三个架构的安装包和更新说明必须一起更新", async () => {
  const { version } = JSON.parse(
    await readFile(
      new URL("../src-tauri/tauri.conf.json", import.meta.url),
      "utf8",
    ),
  );
  assert.equal(validatePreviewDownloadPage(html, version).installers.length, 3);
  const dom = new JSDOM(html);
  try {
    for (const node of dom.window.document.querySelectorAll(
      ".lightweight .version-number, .lightweight a",
    )) {
      const original = node.outerHTML;
      if (node.hasAttribute("href")) node.setAttribute("href", "old-release");
      else node.textContent = "旧验证版";
      assert.throws(
        () => validatePreviewDownloadPage(dom.serialize(), version),
        /未更新/,
      );
      node.outerHTML = original;
    }
  } finally {
    dom.window.close();
  }
});

test("下载页只更新标签、安装包或说明中的一部分时阻止发布", () => {
  for (const selector of [
    ".original .version-number",
    '.original a[data-channel="stable"]',
    ".original .release-link",
  ]) {
    const dom = new JSDOM(html);
    try {
      const target = dom.window.document.querySelector(selector);
      if (target.tagName === "A") {
        target.setAttribute("href", target.getAttribute("href") + ".outdated");
      } else {
        target.textContent = "旧版本 · Windows";
      }
      assert.throws(
        () => validateDesktopDownloadPage(dom.serialize(), version),
        /未更新/,
      );
    } finally {
      dom.window.close();
    }
  }
});

test("验证版卡片不能掩盖正式版下载卡片缺失", () => {
  const dom = new JSDOM(html);
  try {
    dom.window.document.querySelector(".original").remove();
    assert.throws(
      () => validateDesktopDownloadPage(dom.serialize(), version),
      /缺少正式版卡片/,
    );
  } finally {
    dom.window.close();
  }
});

test("直接访问统一下载页无需登录或消息通道，仍可下载并选择正确的返回入口", () => {
  const dom = new JSDOM(html, {
    url: "https://todo.zky.lol/download/",
    runScripts: "outside-only",
  });
  try {
    dom.window.BroadcastChannel = class {
      constructor() {
        throw Error("Unavailable");
      }
    };
    dom.window.eval(script);
    const links = [...dom.window.document.querySelectorAll("a[data-channel]")];
    assert.equal(links.length, 4);
    for (const link of links) {
      const url = new URL(link.href);
      assert.equal(url.origin, "https://github.com");
      assert.match(
        url.pathname,
        /^\/zkeyang0519-arch\/qingdan-canvas\/releases\/download\//,
      );
      assert.match(url.pathname, /\.(exe|dmg)$/);
      link.addEventListener("click", (event) => event.preventDefault(), {
        once: true,
      });
      link.dispatchEvent(
        new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }),
      );
      assert.deepEqual(
        [...dom.window.document.querySelectorAll("[data-selected]")],
        [link],
      );
      assert.equal(
        dom.window.document.getElementById("download-feedback").hidden,
        false,
      );
      assert.equal(
        new URL(
          dom.window.document.getElementById("continue-link").href,
        ).searchParams.get("desktop"),
        link.dataset.channel,
      );
    }
  } finally {
    dom.window.close();
  }
});
