import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

const root = fileURLToPath(new URL("../../", import.meta.url));
const directory = path.join(root, "scripts/web-agent");
async function assets() {
  const lock = JSON.parse(
    await readFile(path.join(root, "package-lock.json"), "utf8"),
  ).packages;
  const pkg = lock["node_modules/@openai/codex-win32-x64"];
  const version = lock["node_modules/@openai/codex"].version;
  if (
    pkg.version !== version + "-win32-x64" ||
    new URL(pkg.resolved).origin !== "https://registry.npmjs.org" ||
    !pkg.integrity.startsWith("sha512-")
  )
    throw Error("Windows Codex package lock mismatch.");
  const result = await build({
    entryPoints: [path.join(directory, "connect-agent.mjs")],
    bundle: true,
    format: "esm",
    platform: "node",
    target: "node24",
    write: false,
    loader: { ".ps1": "text" },
    define: {
      __QINGDAN_EXECUTION_PACKAGE__: JSON.stringify({
        version,
        url: pkg.resolved,
        integrity: pkg.integrity,
      }),
    },
  });
  const script = result.outputFiles[0].contents;
  const launcher = (
    await readFile(path.join(directory, "start.cmd"), "utf8")
  ).replace(/\r?\n/g, "\r\n");
  const zip = zipSync(
    { "connect-agent.mjs": script, "启动轻单连接.cmd": strToU8(launcher) },
    { mtime: new Date(2020, 0, 1) },
  );
  return { "connect-agent.mjs": script, "qingdan-connector.zip": zip };
}
export function webAgentDownload() {
  return {
    name: "qingdan-web-agent-download",
    async generateBundle() {
      for (const [name, source] of Object.entries(await assets()))
        this.emitFile({ type: "asset", fileName: "download/" + name, source });
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const name = req.url?.split("?")[0];
        if (
          ![
            "/download/connect-agent.mjs",
            "/download/qingdan-connector.zip",
          ].includes(name)
        )
          return next();
        try {
          const files = await assets();
          res.setHeader(
            "Content-Type",
            name.endsWith(".zip")
              ? "application/zip"
              : "text/javascript; charset=utf-8",
          );
          res.end(Buffer.from(files[path.posix.basename(name)]));
        } catch (error) {
          next(error);
        }
      });
    },
  };
}
