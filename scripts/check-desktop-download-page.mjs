import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  validateDesktopDownloadPage,
  validatePreviewDownloadPage,
  verifyPublishedDesktopDownload,
} from "./lib/desktop-download-page.mjs";
import { fetchDesktopAsset } from "./lib/desktop-installation.mjs";

const args = process.argv.slice(2);
const online = args.includes("--online");
const preview = args.includes("--preview");
const wait = args.includes("--wait");
const assets = args.includes("--assets");
const release = args.includes("--release");
const pageUrl = "https://todo.zky.lol/download/";

async function pageHtml() {
  if (!online)
    return readFile(
      new URL("../public/download/index.html", import.meta.url),
      "utf8",
    );
  const response = await fetch(pageUrl, {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`线上下载页返回 HTTP ${response.status}。`);
  return response.text();
}

try {
  if (
    args.some(
      (arg) =>
        !["--preview", "--online", "--wait", "--assets", "--release"].includes(
          arg,
        ),
    ) ||
    (wait && !online) ||
    (release && preview)
  ) {
    throw new Error(
      "用法：npm run desktop:download:check -- [--preview | --release] [--assets | --online [--wait]]",
    );
  }
  // A development version can be ahead of the installer offered to existing users.
  let expectedVersion;
  if (preview || release) {
    const config = preview ? "../src-tauri/tauri.conf.json" : "../package.json";
    expectedVersion = JSON.parse(
      await readFile(new URL(config, import.meta.url), "utf8"),
    ).version;
  }
  const validate = preview
    ? validatePreviewDownloadPage
    : validateDesktopDownloadPage;
  const deadline = Date.now() + (wait ? 5 * 60_000 : 0);
  while (true) {
    try {
      const page = validate(await pageHtml(), expectedVersion);
      if (online || assets) {
        if (preview) {
          for (const url of [...page.installers, page.notes]) {
            const asset = await fetchDesktopAsset(url, {
              signal: AbortSignal.timeout(15_000),
            });
            await asset.body?.cancel();
          }
        } else {
          await verifyPublishedDesktopDownload(page);
        }
      }
      console.log(
        `${online ? "线上下载页" : "下载页源码"}已核对${preview ? "轻量版" : "正式版"} ${page.version}${online || assets ? "，公开安装包及更新说明可访问" : ""}。`,
      );
      break;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      console.log(`等待下载页部署：${error.message}`);
      await delay(Math.min(10_000, deadline - Date.now()));
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
