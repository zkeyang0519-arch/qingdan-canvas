"use strict";
const http = require("node:http");
const { productionOrigin } = require("../shared/desktop-origins.cjs");

// Connect to IPv4 loopback even for the Beta channel, whose HTTP Host is localhost.
// Never navigate, follow redirects, send cookies, or read an unbounded response.
function probeJson(url, path, signal, legacyBridge = false) {
  return new Promise((resolve) => {
    const request = http.request(
      {
        hostname: "127.0.0.1",
        port: url.port,
        path,
        method: legacyBridge ? "POST" : "GET",
        signal,
        headers: {
          Host: url.host,
          Accept: "application/json",
          ...(legacyBridge && {
            Origin: productionOrigin,
            "X-Qingdan-Local": "1",
            "Content-Type": "application/json",
          }),
        },
      },
      (response) => {
        const status = response.statusCode;
        if (
          status !== 200 ||
          response.headers["content-type"]
            ?.split(";")[0]
            .trim()
            .toLowerCase() !== "application/json"
        ) {
          resolve({ status });
          response.destroy();
          return;
        }
        const chunks = [];
        let bytes = 0;
        response.on("error", () => resolve(null));
        response.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes > 4096) {
            resolve(null);
            response.destroy();
          } else chunks.push(chunk);
        });
        response.on("end", () => {
          try {
            resolve({
              status,
              value: JSON.parse(Buffer.concat(chunks).toString("utf8")),
            });
          } catch {
            resolve(null);
          }
        });
      },
    );
    request.on("error", () => resolve(null));
    request.end(legacyBridge ? "{}" : undefined);
  });
}

async function verifyExternalService(workspaceUrl) {
  const url = new URL(workspaceUrl);
  const signal = AbortSignal.timeout(1800);
  const reply = await probeJson(url, "/api/local-service/version", signal);
  if (reply?.status === 200) {
    const info = reply.value;
    if (info?.protocol !== 1 || typeof info.managed !== "boolean") return false;
    if (Object.hasOwn(info, "service")) return info.service === "qingdan-agent";
    // Versions before the product marker returned one of these two exact shapes.
    return info.managed
      ? Object.keys(info).length === 3 &&
          typeof info.version === "string" &&
          /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(info.version)
      : Object.keys(info).length === 2;
  }
  // In older independent installations the Worker handled the unknown version
  // route. Verify both its public health response and the Agent's read-only bridge.
  if (![401, 404].includes(reply?.status)) return false;
  const health = (await probeJson(url, "/api/health", signal))?.value;
  if (
    health?.ok !== true ||
    health.environment !== "local" ||
    !Array.isArray(health.services) ||
    !["Workers", "Durable Objects", "D1", "R2"].every((name) =>
      health.services.includes(name),
    )
  )
    return false;
  const bridge = (
    await probeJson(url, "/api/local-desktop/online/probe", signal, true)
  )?.value;
  return bridge?.protocol === 1 && Object.keys(bridge).length === 1;
}

module.exports = { verifyExternalService };
