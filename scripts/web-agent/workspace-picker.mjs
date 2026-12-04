import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import path from "node:path";
import {
  pickerPath,
  pickerPort,
  webPickerPath,
} from "../../shared/agent/workspace-picker.mjs";
import pickerScript from "./choose-workspaces.ps1";

export function nativePicker(mode, projects, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      path.join(
        process.env.SystemRoot,
        "System32/WindowsPowerShell/v1.0/powershell.exe",
      ),
      ["-NoLogo", "-NoProfile", "-STA", "-Command", pickerScript],
      {
        windowsHide: true,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        signal,
      },
      (error, stdout) => {
        if (error)
          return reject(
            Error("Windows 工作区选择窗口未能完成，请重试。", { cause: error }),
          );
        try {
          const result = JSON.parse(stdout);
          if (
            !Array.isArray(result) ||
            result.some(
              (r) =>
                typeof r?.path !== "string" &&
                !(typeof r?.parent === "string" && typeof r.name === "string"),
            )
          )
            throw Error();
          resolve(result);
        } catch {
          reject(Error("无法读取工作区选择结果。"));
        }
      },
    );
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ mode, projects }), "utf8");
  });
}

const sites = new Set([
  "https://todo.zky.lol",
  "https://qingdan-canvas.zkeyang0519.workers.dev",
]);
async function redeemTicket(site, proof, signal) {
  const response = await fetch(site + "/api/runner/workspace-picker/redeem", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(proof),
  });
  return response.ok && (await response.json()).authorized === true;
}
export async function openPickerBridge({
  ownerId,
  runnerId,
  choose,
  browse,
  redeem = redeemTicket,
}) {
  const port = pickerPort(runnerId),
    host = "127.0.0.1:" + port;
  const server = createServer(async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(JSON.stringify(data));
    };
    if (
      req.headers.host !== host ||
      !sites.has(req.headers.origin) ||
      ![pickerPath, webPickerPath].includes(req.url)
    )
      return reply(403, { error: "不支持的工作区授权来源。" });
    res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      const headers = String(
        req.headers["access-control-request-headers"] || "",
      )
        .toLowerCase()
        .split(",")
        .map((h) => h.trim());
      if (
        req.headers["access-control-request-method"] !== "POST" ||
        !headers.includes("x-qingdan-local") ||
        headers.some((h) => !["content-type", "x-qingdan-local"].includes(h))
      )
        return reply(403, {});
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type, X-Qingdan-Local",
        "Access-Control-Allow-Private-Network": "true",
      });
      res.end();
      return;
    }
    if (
      req.method !== "POST" ||
      req.headers["x-qingdan-local"] !== "1" ||
      req.headers["content-type"]?.split(";")[0] !== "application/json"
    )
      return reply(403, {});
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > (req.url === webPickerPath ? 16384 : 1024))
          return reply(413, {});
        chunks.push(chunk);
      }
      let input;
      try {
        input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(400, {});
      }
      if (
        input?.ownerId !== ownerId ||
        input.runnerId !== runnerId ||
        typeof input !== "object"
      )
        return reply(403, { error: "账号或设备与当前连接不一致。" });
      const cancel = new AbortController();
      const abandoned = () => {
        if (!res.writableEnded) cancel.abort();
      };
      res.once("close", abandoned);
      try {
        if (res.destroyed) return;
        let result;
        if (req.url === webPickerPath) {
          if (
            !browse ||
            typeof input.operation !== "string" ||
            !/^[a-f0-9]{64}$/.test(input.ticket || "") ||
            Object.keys(input).length !== 4
          )
            return reply(403, { error: "无效的网页授权请求。" });
          const digest = createHash("sha256")
            .update(input.operation)
            .digest("hex");
          if (
            !(await redeem(
              req.headers.origin,
              { ownerId, runnerId, digest, ticket: input.ticket },
              cancel.signal,
            ))
          )
            return reply(403, { error: "网页授权已过期，请重新操作。" });
          const op = JSON.parse(input.operation);
          if (!op || typeof op !== "object" || Array.isArray(op))
            return reply(400, {});
          result = await browse(op, cancel.signal);
        } else {
          if (
            Object.keys(input).length !== 3 ||
            !["projects", "folder", "create"].includes(input.mode)
          )
            return reply(403, {});
          if (!choose)
            return reply(426, { error: "请刷新官网，在网页内选择工作区。" });
          result = await choose(input.mode, cancel.signal);
        }
        if (!res.destroyed) reply(200, result);
      } finally {
        res.off("close", abandoned);
      }
    } catch (e) {
      console.error("本机工作区授权未完成：", e.message);
      if (!res.destroyed)
        reply(409, {
          error:
            req.url === webPickerPath
              ? e.code === "EACCES" || e.code === "EPERM"
                ? "无法访问此文件夹，请选择其他目录。"
                : String(e.message || "无法读取目录，请重试。").slice(0, 400)
              : "工作区授权未完成，请查看本机连接窗口的提示。",
        });
    }
  });
  server.headersTimeout = 10000;
  server.requestTimeout = 10000;
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}
