import path from 'node:path';
import os from 'node:os';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Store, StateKeyError } from './store.mjs';
import { Telegram, getOffset, rememberOffset } from './telegram.mjs';
import { HilanMcp, readHilanSecrets, saveHilanSecrets } from './mcp.ts';
import { Provider, dayKey } from './provider.mjs';
import { Bot } from './bot.mjs';
import { isWorkday } from './calendar.mjs';

process.umask(0o077);
const data=path.resolve(process.env.HILAN_BOT_DATA??path.join(os.homedir(),'.local/share/hilan-telegram-bot'));
const key=path.resolve(process.env.HILAN_BOT_KEY??path.join(os.homedir(),'.config/hilan-telegram-bot/state.key'));
process.env.HILAN_CREDENTIAL_KEY??=path.join(path.dirname(key),'provider.key');
const backends=process.env.HILAN_TOOLS??path.resolve(data,'hilan/tools');
const mode=process.argv[2];
async function prompt(fields){
  if(!process.stdin.isTTY)throw Error('Local interactive setup required');
  let hidden=false;
  const stdout=new Writable({write(chunk,_enc,callback){if(!hidden)process.stdout.write(chunk);callback();}});
  const rl=createInterface({input:process.stdin,output:stdout,terminal:true});
  const out=[];
  try {
    for(const [label,secret] of fields){
      hidden=secret;
      if(secret)process.stdout.write(label);
      const value=await rl.question(secret?'':label);
      out.push(secret?value:value.trim());
      if(secret)process.stdout.write('\n');
    }
  }finally{rl.close();}
  return out;
}
async function init(s){
  const [employer,employee,org,token,password]=await prompt([
    ['Hilan employer subdomain: ',false],['Hilan employee number: ',false],
    ['Organization code (optional; needed for local payroll): ',false],['New Telegram bot token (hidden): ',true],['Hilan password (hidden): ',true]]);
  if(org&&!/^\d{1,12}$/.test(org))throw Error('Invalid organization code');
  const telegram=new Telegram(token);
  const bot=await telegram.call('getMe');
  const hook=await telegram.call('getWebhookInfo');
  if(!bot?.is_bot||!Number.isSafeInteger(bot.id)||!/^\w{5,64}$/.test(bot.username??'')||!hook||typeof hook.url!=='string'||hook.url)
    throw Error('Use a dedicated bot without a webhook');
  const old=s.get('config');
  if(old&&(old.botId!==bot.id||old.employee!==employee||old.employer!==employer))throw Error('Use a fresh data directory for a different bot or employee');
  // Freeze existing write approvals before starting any file or provider credential change.
  // If setup is interrupted, it must not leave old approvals usable with new credentials.
  const approvalEpoch=randomBytes(16).toString('hex');
  if(old)s.set('config',{...old,writes:false,review:false,alerts:false,pdfSharing:false,approvalEpoch});
  saveHilanSecrets(data,employee,password,employer);
  const docsBackend=path.join(backends,'documents/dist');
  let documents=false;
  const tenant = /^([a-z0-9-]+)\.net$/.exec(employer)?.[1];
  if(org&&tenant&&existsSync(path.join(docsBackend,'services/DatabaseService.js'))){
    const code=`
      const {getDbInstance}=await import(${JSON.stringify(pathToFileURL(path.join(docsBackend,'services/DatabaseService.js')).href)});
      const {encryptionKeyService}=await import(${JSON.stringify(pathToFileURL(path.join(docsBackend,'services/EncryptionKeyService.js')).href)});
      encryptionKeyService.setKey(process.env.HILAN_DB_KEY);
      const db=getDbInstance();
      await db.initialize();await db.upsertTenant(process.env.HILAN_TENANT,process.env.HILAN_ORG);
      await db.upsertCredentials(process.env.HILAN_TENANT,JSON.stringify({user_nm:process.env.HILAN_EMPLOYEE,password_nm:process.env.HILAN_PASSWORD}));
      await db.clearSession(process.env.HILAN_TENANT);await db.close();
    `;
    try{
      execFileSync(process.execPath,['--input-type=module','-e',code],{stdio:'pipe',timeout:30000,
        env:{PATH:process.env.PATH,HOME:process.env.HOME,XDG_DATA_HOME:path.join(data,'hilan/data'),HILAN_DB_KEY:readHilanSecrets(data).dbKey,
          HILAN_ORG:org,HILAN_TENANT:tenant,HILAN_EMPLOYEE:employee,HILAN_PASSWORD:password}});
      documents=true;
    }catch{console.error('Attendance credentials saved; payroll setup could not be verified.');}
  }
  const pairCode=old?.owner?null:randomBytes(12).toString('hex');
  s.set('config',{token,employee,employer,botId:bot.id,documents,tenant:documents?tenant:null,owner:old?.owner??null,providerIdentity:old?.providerIdentity??null,
    pairCode,pairExpires:pairCode?Date.now()+600_000:0,writes:false,review:false,alerts:false,pdfSharing:false,approvalEpoch});
  console.log(pairCode?`Open @${bot.username} privately and send /start ${pairCode} within 10 minutes. Writes are off.`:'Setup refreshed. Existing pairing preserved; writes are off.');
}
function verifyPdf(file,tenant){
  if(!/^[a-z0-9-]+$/.test(tenant??''))throw Error('No verified document tenant');
  const dir=realpathSync(path.join(data,'hilan/data/HilanMcp/pdfs',tenant)), target=realpathSync(path.join(dir,file));
  if(path.dirname(target)!==dir||!statSync(target).isFile()||statSync(target).size>20*1024*1024)throw Error('Invalid PDF path or size');
  const bytes=readFileSync(target);
  if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('Invalid PDF');
  return {bytes,name:file,sha256:createHash('sha256').update(bytes).digest('hex')};
}
function installDocumentReader(provider,cfg){
  if(!cfg.documents)return;
  provider.document=async(kind,value)=>{
    let filename;
    if(kind==='form106'&&/^20\d{2}$/.test(value??'')){
      const res=await provider.mcp.call('documents','syncForm106',{year:value});
      if(res.form106?.pdfDownloaded!==true||res.form106.year!==value)throw Error('Form unavailable');
      filename=`form106-${value}.pdf`;
    }else if(kind==='payslip'&&/^20\d\d-(0[1-9]|1[0-2])$/.test(value??'')){
      const p=value.slice(5)+'_'+value.slice(0,4);
      const res=await provider.mcp.call('documents','resyncPayslipMonth',{period:p,skipPdf:false});
      if(res.payslip?.pdfDownloaded!==true)throw Error('Payslip unavailable');
      filename=`payslip-${p}.pdf`;
    }else throw Error('Invalid document selection');
    const {bytes,sha256}=verifyPdf(filename,cfg.tenant);
    return {bytes:bytes.length,sha256,content:bytes,filename};
  };
}
async function run(s,cfg,provider){
  const bot=new Bot(s,provider,new Telegram(cfg.token),isWorkday);
  let stopped=false,lastReview=0,lastPoll=0;
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{stopped=true;});
  while(!stopped){
    try{
      let offset=getOffset(s);
      for(const u of await bot.t.updates(offset)){
        if(stopped)break;
        if(!Number.isSafeInteger(u.update_id)||u.update_id<offset)continue;
        // Consume before handling. A crash cannot replay an approval with a new key.
        offset=u.update_id+1;rememberOffset(s,offset);
        await bot.update(u).catch(()=>{}); // A failed or uncertain delivery does not replay the update.
      }
      lastPoll=Date.now();
    }catch{
      if(Date.now()-lastPoll>60_000){console.error('Telegram polling unavailable; retrying without resending actions.');lastPoll=Date.now();}
      await delay(3000);
    }
    if(!stopped&&Date.now()-lastReview>=60_000){
      lastReview=Date.now();
      try {await bot.daily();}catch{/* No invented proposal or repeated provider errors in Telegram. */}
      try {await bot.alerts();}catch{/* An uncertain delivery is not replayed. */}
    }
  }
}
async function main(){
  if(key===data||key.startsWith(data+path.sep))throw Error('Store the bot key outside the state directory');
  if(path.resolve(process.env.HILAN_CREDENTIAL_KEY)===key)throw Error('Use distinct bot and provider keys');
  mkdirSync(data,{mode:0o700,recursive:true});
  const s=new Store(data,key);
  let mcp;
  try{
    if(mode==='setup')return await init(s);
    const cfg=s.get('config');
    if(!cfg)throw Error('Run setup first');
    mcp=new HilanMcp(data);
    const provider=new Provider(mcp,cfg.providerIdentity);
    installDocumentReader(provider,cfg);
    if(mode==='doctor'||mode==='enable-writes'){
      const me=await new Telegram(cfg.token).call('getMe');
      if(me.id!==cfg.botId)throw Error('Wrong bot identity');
      const date=process.argv[3]??dayKey();
      const snapshot=await provider.read(date,{discover:mode==='doctor'});
      const types=await provider.types();
      provider.code(types,'wfh');
      console.log('Telegram bot identity and exact Hilan read/type lookup verified. No write sent.');
      if(mode==='doctor'){
        const {employee,user}=snapshot.identity;
        s.tx(()=>{const current=s.get('config');s.set('config',{...current,providerIdentity:{employee,user}});});
        return;
      }
      if(!cfg.owner)throw Error('Pair Telegram first');
      const [answer]=await prompt([['After a permitted employer pilot, type ENABLE WRITES: ',false]]);
      if(answer!=='ENABLE WRITES')throw Error('Write enablement not confirmed');
      // The CLI lock excludes setup, doctor and the polling process.
      s.tx(()=>{const current=s.get('config');s.set('config',{...current,writes:true});});
      console.log('Writes enabled for explicit Telegram approvals; daily review remains opt-in.');
      return;
    }
    if(mode==='export'){
      const name=process.argv[3], destination=process.argv[4];
      if(!/^(?:form106-20\d\d|payslip-(?:0[1-9]|1[0-2])_20\d\d)\.pdf$/.test(name??'')||!destination)throw Error('Provide exact PDF filename and new destination file');
      const pdf=verifyPdf(name,cfg.tenant);
      writeFileSync(destination,pdf.bytes,{flag:'wx',mode:0o600});
      console.log(`PDF exported; SHA-256 ${pdf.sha256}`);
      return;
    }
    if(mode==='run')return await run(s,cfg,provider);
    throw Error('Use setup, doctor, enable-writes, run, or export');
  }finally{await mcp?.close();s.close();}
}
main().catch(e=>{console.error(e instanceof StateKeyError||e.message?.startsWith('Use ')||e.message?.startsWith('Original Hilan credential key missing.')?e.message:'Command failed. Check local configuration, backend installation and account access.');process.exitCode=1;});
