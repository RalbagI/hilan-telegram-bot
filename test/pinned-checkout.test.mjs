import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { applyHilanPatch, assertPatchedCheckout } from "../scripts/hilan-patch.mjs";

test("backend build rejects unrelated changes to tracked files", t=>{
  const dir=mkdtempSync(path.join(os.tmpdir(),"pinned-backend-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:dir,stdio:"pipe"});
  git("init","--quiet");
  writeFileSync(path.join(dir,"one.txt"),"clean\n");
  writeFileSync(path.join(dir,"another.txt"),"untouched\n");
  git("add","one.txt","another.txt");
  git("-c","user.name=Test","-c","user.email=test@example.invalid","commit","--quiet","-m","fixture");
  writeFileSync(path.join(dir,"one.txt"),"patched\n");
  const patch=path.join(dir,"change.patch");
  writeFileSync(patch,git("diff","--","one.txt"));
  git("restore","one.txt");
  applyHilanPatch(dir,patch,[]);
  assert.doesNotThrow(()=>assertPatchedCheckout(dir,patch));
  writeFileSync(path.join(dir,"another.txt"),"local change\n");
  assert.throws(()=>assertPatchedCheckout(dir,patch),/differs/);
});
