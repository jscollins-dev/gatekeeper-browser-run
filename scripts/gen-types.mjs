// Runs `wrangler types`, then points `mainModule` at src/index. The wrangler config's `main` is the
// capnweb-validate build output, which `wrangler types` would otherwise copy into the declaration.
// Node only, so it behaves the same on macOS, Linux and Windows.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const run = spawnSync("pnpm", ["exec", "wrangler", "types"], { stdio: "inherit", shell: process.platform === "win32" });
if (run.status !== 0) process.exit(run.status ?? 1);

const file = "worker-configuration.d.ts";
const text = readFileSync(file, "utf8");
const fixed = text.replace("./.wrangler/validate/src/index", "./src/index");
if (fixed === text && !text.includes('import("./src/index")')) {
  console.error(`${file}: could not find the mainModule path to rewrite.`);
  process.exit(1);
}
writeFileSync(file, fixed);
