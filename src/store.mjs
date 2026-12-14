import { mkdirSync, readFileSync, writeFileSync, chmodSync, existsSync, lstatSync } from 'node:fs';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

export class StateKeyError extends Error {}

export class Store {
  constructor(dir, keyFile) {
    const file = path.join(dir, 'bot.sqlite');
    if (!existsSync(keyFile)) {
      if ([file, file + '-wal', file + '-shm'].some(p => existsSync(p))) {
        throw new StateKeyError('The original state key is missing. Restore it from backup; no replacement key was created.');
      }
      mkdirSync(path.dirname(keyFile), {recursive: true, mode: 0o700});
      try { writeFileSync(keyFile, randomBytes(32), {flag: 'wx', mode: 0o600}); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    const stat = lstatSync(keyFile);
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) {
      throw new StateKeyError('The separate state key must be a private regular file (mode 0600).');
    }
    this.key = readFileSync(keyFile);
    if (this.key.length !== 32) throw new StateKeyError('Invalid state key. Restore the original 32-byte key.');
    mkdirSync(dir, {recursive: true, mode: 0o700});
    // Refuse existing symlinks, directories and special files before SQLite opens or chmods them.
    for (const p of [file, file + '-wal', file + '-shm']) {
      let entry;
      try { entry = lstatSync(p); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (entry && !entry.isFile()) throw new StateKeyError('State files must be regular files in a private directory.');
    }
    this.database = new DatabaseSync(file);
    try {
      chmodSync(file, 0o600);
      this.database.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY,v BLOB NOT NULL)');
      try { this.get('config'); }
      catch { throw new StateKeyError('Stored configuration could not be decrypted. Check the original key and backup.'); }
    } catch (e) {
      this.database.close();
      throw e;
    }
  }
  get(k) {
    const b=this.database.prepare('SELECT v FROM state WHERE k=?').get(k)?.v;
    if (!b) return;
    const decipher=createDecipheriv('aes-256-gcm',this.key,b.subarray(0,12));
    decipher.setAAD(Buffer.from(k));
    decipher.setAuthTag(b.subarray(12,28));
    return JSON.parse(Buffer.concat([decipher.update(b.subarray(28)),decipher.final()]));
  }
  set(k,value) {
    const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',this.key,iv);
    c.setAAD(Buffer.from(k));
    const enc=Buffer.concat([c.update(JSON.stringify(value)),c.final()]);
    this.database.prepare('INSERT INTO state VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k,Buffer.concat([iv,c.getAuthTag(),enc]));
  }
  tx(fn) {
    this.database.exec('BEGIN IMMEDIATE');
    try {const r=fn();this.database.exec('COMMIT');return r;}
    catch(e){this.database.exec('ROLLBACK');throw e;}
  }
  close(){this.database.close();}
}
