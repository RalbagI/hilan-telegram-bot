// All operator commands, including native and Docker runs, share the same OS lock.
import path from 'node:path';
import os from 'node:os';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.umask(0o077);
const data=path.resolve(process.env.HILAN_BOT_DATA??path.join(os.homedir(),'.local/share/hilan-telegram-bot'));
try {
  mkdirSync(data,{mode:0o700,recursive:true});
  const runtime=fileURLToPath(new URL('./cli-runtime.mjs',import.meta.url));
  process.execve('/usr/bin/flock',['flock','--nonblock','--no-fork',path.join(data,'operation.lock'),
    process.execPath,runtime,...process.argv.slice(2)],process.env);
} catch {
  console.error('Cannot start the Hilan command. Node.js 24 and Linux flock are required.');
  process.exitCode=1;
}
