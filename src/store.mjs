import { mkdirSync, readFileSync, writeFileSync, chmodSync, statSync } from 'node:fs';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

export class Store {
  constructor(dir, keyFile) {
    mkdirSync(dir, {recursive:true,mode:0o700});
    mkdirSync(path.dirname(keyFile), {recursive:true,mode:0o700});
    try { writeFileSync(keyFile,randomBytes(32),{flag:'wx',mode:0o600}); }
    catch (e) { if(e.code!=='EEXIST') throw e; }
    if ((statSync(keyFile).mode & 0o077)!==0) throw Error('State key must be private');
    this.key=readFileSync(keyFile);
    const file=path.join(dir,'bot.sqlite');
    this.database=new DatabaseSync(file);
    chmodSync(file,0o600);
    this.database.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS state(k TEXT PRIMARY KEY,v BLOB NOT NULL)');
    this.get('config'); // Refuse startup if an existing store cannot be decrypted.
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
