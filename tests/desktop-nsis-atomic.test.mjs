import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { getMakeNsisPath } from "app-builder-lib/out/toolsets/windows.js";
import { cleanupInstallation } from "../desktop/cleanup-installation.cjs";
import { buildUpdateDisplay } from "../scripts/lib/build-update-display.mjs";

let compiler;
test.before(async () => {
  if (process.platform === "win32") compiler = await getMakeNsisPath();
});

test(
  "silent update launched inside the installed application moves its long-path directory with the progress window running",
  { skip: process.platform !== "win32", timeout: 30000 },
  async (t) => {
    await fs.mkdir(path.resolve(".tmp"), { recursive: true });
    const base = await fs.realpath(path.resolve(".tmp"));
    const root = await fs.mkdtemp(path.join(base, "nsis-atomic-"));
    t.after(async () => {
      assert.equal(path.dirname(root), base);
      await fs.rm(root, { recursive: true, force: true });
    });
    const installed = path.join(root, "installed"),
      longRelative = path.join("x".repeat(100), "y".repeat(100), "data.txt");
    await fs.mkdir(path.dirname(path.join(installed, longRelative)), {
      recursive: true,
    });
    await fs.writeFile(path.join(installed, longRelative), "preserved fixture");
    const executable = path.join(root, "native-check.exe"),
      script = path.join(root, "check.nsi");
    const displayExe = path.join(root, "update-display.exe");
    await buildUpdateDisplay(displayExe);
    const content = [
      "Unicode true",
      '!include "LogicLib.nsh"',
      '!include "FileFunc.nsh"',
      '!define APP_ID "cn.zky.qingdao.beta"',
      '!define VERSION "test"',
      '!define APP_EXECUTABLE_FILENAME "QingdaoBeta.exe"',
      '!define UNINSTALL_FILENAME "Uninstall QingdaoBeta.exe"',
      '!define BUILD_RESOURCES_DIR "' + path.resolve("build") + '"',
      '!define isUpdated "1 = 1"',
      '!define isForceRun "1 = 1"',
      '!define QINGDAO_UPDATE_DISPLAY_EXE "' + displayExe + '"',
      '!include "' + path.resolve("build/desktop-installer.nsh") + '"',
      "!macroundef QingdaoInstallTrace",
      "!macro QingdaoInstallTrace text",
      "Push $R9",
      'FileOpen $R9 "' + path.join(root, "native.log") + '" a',
      "FileSeek $R9 0 END",
      'FileWrite $R9 "${text}$\\r$\\n"',
      "FileClose $R9",
      "Pop $R9",
      "ClearErrors",
      "!macroend",
      'OutFile "' + executable + '"',
      "SilentInstall silent",
      "RequestExecutionLevel user",
      "Section",
      'StrCpy $INSTDIR "' + installed + '"',
      "SetOutPath $INSTDIR",
      "!insertmacro customInit",
      "!insertmacro customRemoveFiles",
      "SetErrorLevel 0",
      "SectionEnd",
    ].join("\n");
    await fs.writeFile(script, content);
    const run = (file, args, { env = process.env, cwd = root } = {}) =>
      new Promise((resolve, reject) => {
        const child = spawn(file, args, {
          cwd,
          env,
          windowsHide: true,
          stdio: "pipe",
        });
        let out = "";
        child.stdout.on("data", (v) => (out += v));
        child.stderr.on("data", (v) => (out += v));
        child.on("error", reject);
        child.on("exit", (code) =>
          code === 0
            ? resolve()
            : reject(Error("NSIS exit " + code + ": " + out)),
        );
      });
    await run(compiler.path, ["/V2", script], {
      env: { ...process.env, ...compiler.env },
    });
    await run(executable, ["--updated", "/S", "--force-run"], {
      cwd: installed,
    });
    const names = (await fs.readdir(root)).filter((name) =>
      /^installed\.previous-\d+-[-\d]+$/.test(name),
    );
    const log = await fs.readFile(path.join(root, "native.log"), "utf8");
    assert.match(log, /update display launched/);
    assert.equal(names.length, 1, log);
    const backup = path.join(root, names[0]);
    assert.equal(
      await fs.readFile(path.join(backup, longRelative), "utf8"),
      "preserved fixture",
    );
    await assert.rejects(fs.access(installed));
    await cleanupInstallation(backup, installed, "cn.zky.qingdao.beta");
    await assert.rejects(fs.access(backup));
  },
);
