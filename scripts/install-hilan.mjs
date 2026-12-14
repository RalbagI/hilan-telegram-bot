import process from "node:process";
import { applyHilanPatch, assertPatchedCheckout } from "./hilan-patch.mjs";
import console from "node:console";
import { execFileSync } from "node:child_process";
import { mkdirSync, existsSync, copyFileSync, chmodSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const data = path.resolve(process.argv[2] ?? path.join(os.homedir(), ".local/share/hilan-telegram-bot"));
const dir = path.join(data, "hilan", "tools");
mkdirSync(dir, { recursive: true, mode: 0o700 });
/** @param {string} cmd @param {string[]} args @param {string} cwd */
function run(cmd, args, cwd = dir) {
  execFileSync(cmd, args, { cwd, stdio: "inherit", timeout: 30 * 60_000 });
}
/** @type {[string,string,string][]} */
const sources = [
  [
    "shaon-source",
    "https://github.com/avivsinai/shaon.git",
    "c1737101901ec63ae1d625e83497d58d538e0f39",
  ],
  [
    "documents",
    "https://github.com/udah1/hilan-mcp.git",
    "981219ab8cc31fe3ad2dc1aab6630e2989ed68d3",
  ],
];
for (const [name, url, sha] of sources) {
  const checkout = path.join(dir, name);
  if (!existsSync(checkout)) {
    run("git", ["clone", "--quiet", url, checkout]);
    run("git", ["checkout", "--detach", sha], checkout);
  }
  const head = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: checkout,
    encoding: "utf8",
  }).trim();
  if (head !== sha) throw Error("Unexpected backend revision");
  if (name === "shaon-source") {
    const patch = path.join(root, "integrations/hilan/shaon.patch");
    applyHilanPatch(checkout, patch, []);
    assertPatchedCheckout(checkout, patch);
    run("cargo", ["build", "--locked", "--release", "-p", "shaon"], checkout);
    copyFileSync(path.join(checkout, "target/release/shaon"), path.join(dir, "shaon"));
    chmodSync(path.join(dir, "shaon"), 0o700);
  } else {
    const patch = path.join(root, "integrations/hilan/documents.patch");
    applyHilanPatch(checkout, patch, []);
    assertPatchedCheckout(checkout, patch);
    run("npm", ["ci"], checkout);
    run("npm", ["run", "build"], checkout);
    run("npx", ["--no-install", "playwright", "install", "chromium"], checkout);
  }
}
console.log(
  "Pinned Hilan backends installed. Run npm run setup to configure credentials.",
);
