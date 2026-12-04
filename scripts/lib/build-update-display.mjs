import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
export async function buildUpdateDisplay(output) {
  const csc = path.join(
    process.env.SystemRoot,
    "Microsoft.NET/Framework64/v4.0.30319/csc.exe",
  );
  await promisify(execFile)(
    csc,
    [
      "/nologo",
      "/target:winexe",
      "/codepage:65001",
      "/reference:System.Windows.Forms.dll",
      "/reference:System.Drawing.dll",
      "/out:" + output,
      fileURLToPath(new URL("../../build/update-display.cs", import.meta.url)),
    ],
    { windowsHide: true, timeout: 60000 },
  );
}
