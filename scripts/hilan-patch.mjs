import { execFileSync } from "node:child_process";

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
