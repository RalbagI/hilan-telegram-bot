import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync, writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { Store, StateKeyError } from '../src/store.mjs';
import { saveHilanSecrets } from '../src/mcp.ts';
import { getOffset, rememberOffset } from '../src/telegram.mjs';

test('Telegram migrates a legacy cursor and resets safely before the ID reseed window',()=>{
  const state=new Map([['offset',900]]);
  const start=1_000_000_000;
  assert.equal(getOffset(state,start),900);
  assert.equal(getOffset(state,start+5*86400000),900);
  assert.equal(getOffset(state,start+6*86400000),0);
  rememberOffset(state,50,start+7*86400000);
  assert.equal(getOffset(state,start+7*86400000),50);
});

test('the actual CLI rejects concurrent setup, doctor and run before opening state',t=>{
  const home=mkdtempSync(path.join(os.tmpdir(),'hilan-cli-lock-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const script=path.resolve('src/cli.mjs');
  const lock=path.join(home,'operation.lock');
  for(const mode of ['setup','doctor','run','enable-writes']){
    const r=spawnSync('flock',[lock,process.execPath,script,mode],{
      env:{...process.env,HILAN_BOT_DATA:home,HILAN_BOT_KEY:home+'.key'},encoding:'utf8',timeout:2000});
    assert.equal(r.status,1,r.stderr);
    assert.equal(existsSync(path.join(home,'bot.sqlite')),false);
  }
});

test('local setup fails closed if the provider key grants other users access', t=>{
  const home=mkdtempSync(path.join(os.tmpdir(),'hilan-provider-key-'));
  const key=path.join(home,'provider.key');
  const previous=process.env.HILAN_CREDENTIAL_KEY;
  t.after(()=>{
    if(previous===undefined)delete process.env.HILAN_CREDENTIAL_KEY;
    else process.env.HILAN_CREDENTIAL_KEY=previous;
    rmSync(home,{recursive:true,force:true});
  });
  writeFileSync(key,Buffer.alloc(32),{mode:0o644});
  process.env.HILAN_CREDENTIAL_KEY=key;
  const data=path.join(home,'data');
  assert.throws(()=>saveHilanSecrets(data,'123','synthetic-only','example.net'),/private 32-byte/);
  assert.equal(existsSync(path.join(data,'hilan','credentials.enc')),false);
});

test('a lost bot state key is not regenerated and ciphertext is preserved',t=>{
  const home=mkdtempSync(path.join(os.tmpdir(),'hilan-bot-key-loss-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const key=path.join(home,'bot.key');
  const data=path.join(home,'state');
  const store=new Store(data,key);
  store.set('config',{owner:17,label:'synthetic'});
  store.close();
  const saved=readFileSync(key);
  unlinkSync(key);
  assert.throws(()=>new Store(data,key),StateKeyError);
  assert.equal(existsSync(key),false);
  writeFileSync(key,saved,{mode:0o600});
  const reopened=new Store(data,key);
  try {assert.equal(reopened.get('config').owner,17);} finally {reopened.close();}
});
test('a lost provider key is not replaced during setup and ciphertext is preserved',t=>{
  const home=mkdtempSync(path.join(os.tmpdir(),'hilan-provider-key-loss-'));
  const key=path.join(home,'provider.key');
  const previous=process.env.HILAN_CREDENTIAL_KEY;
  t.after(()=>{
    if(previous===undefined)delete process.env.HILAN_CREDENTIAL_KEY;
    else process.env.HILAN_CREDENTIAL_KEY=previous;
    rmSync(home,{recursive:true,force:true});
  });
  process.env.HILAN_CREDENTIAL_KEY=key;
  const data=path.join(home,'data');
  saveHilanSecrets(data,'123','synthetic-only','example.net');
  const encrypted=path.join(data,'hilan','credentials.enc');
  const saved=readFileSync(encrypted);
  unlinkSync(key);
  assert.throws(()=>saveHilanSecrets(data,'123','new-synthetic','example.net'),/original .* missing/i);
  assert.equal(existsSync(key),false);
  assert.deepEqual(readFileSync(encrypted),saved);
});
