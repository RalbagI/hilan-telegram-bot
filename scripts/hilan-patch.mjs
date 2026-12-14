import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** Compare tracked files against the pinned HEAD plus exactly the shipped patch.
 * An independent index makes the check read-only with respect to the checkout.
 */
export function assertPatchedCheckout(checkout, patch) {
  const scratch=mkdtempSync(path.join(os.tmpdir(),"hilan-verify-"));
  try {
    const env={...process.env,GIT_INDEX_FILE:path.join(scratch,"index")};
    const git=(args)=>execFileSync("git",args,{cwd:checkout,env,stdio:"pipe"});
    git(["read-tree","HEAD"]);
    git(["apply","--cached",patch]);
    git(["diff","--quiet","--"]);
  } catch {
    throw Error("Backend working tree differs from the pinned revision and shipped patch. Use a clean tools directory.");
  } finally {
    rmSync(scratch,{recursive:true,force:true});
  }
}

/** Apply or upgrade only a recognized integration patch; leave unknown edits intact.
 * @param {string} checkout
 * @param {string} patch
 * @param {string | string[]} legacy
 */
export function applyHilanPatch(checkout, patch, legacy) {
  /** @param {string[]} args */
  const git = (args) => execFileSync("git", args, { cwd: checkout, stdio: "pipe" });
  try {
    git(["apply", "--reverse", "--check", patch]);
    return;
  } catch {
    // A reverse check does not write the checkout.
  }
  let predecessor;
  for (const candidate of Array.isArray(legacy) ? legacy : [legacy]) {
    try {
      git(["apply", "--reverse", "--check", candidate]);
      predecessor = candidate;
      break;
    } catch {
      // Only recognized predecessor patches may be removed.
    }
  }
  if (predecessor) git(["apply", "--reverse", predecessor]);
  try {
    git(["apply", "--check", patch]);
    git(["apply", patch]);
  } catch (error) {
    if (predecessor) git(["apply", predecessor]);
    throw error;
  }
}
