import { randomBytes, createHash } from 'node:crypto';
import { timingSafeEqual } from 'node:crypto';
import { isNoSaveError } from './mcp.ts';
import { dayKey, typeFingerprint, validDay, validTime } from './provider.mjs';
import { reportedIntervals } from './hilan-additive.ts';
import { recordedMinutes, reviewDate, suggestedAddition } from './hilan-review.ts';

const ttl=24*3600_000;
const rand=()=>randomBytes(12).toString('base64url');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length===b.length&&
  timingSafeEqual(Buffer.from(a),Buffer.from(b));
const clock=()=>new Date();
const row=(x)=>`${x.entry||'—'}–${x.exit||'—'} (סוג ${x.type})`;
const help='חילן: /day YYYY-MM-DD, /add YYYY-MM-DD HH:MM HH:MM [סוג], /fix YYYY-MM-DD HH:MM HH:MM, /type YYYY-MM-DD סוג, /leave YYYY-MM-DD sick|vacation, /types, /month YYYY-MM, /reports, /balances, /payroll, /payslip YYYY-MM, /form106 YYYY, /review on|off, /alerts on|off, /pdfsharing on|off, /sendpdf payslip|form106 תקופה, /reconcile YYYY-MM-DD';
const timeRange = (a,b)=>validTime(a)&&validTime(b)&&a<b;
function stableEvidence(value){
  if(Array.isArray(value))return value.map(stableEvidence).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if(value&&typeof value==='object'){
    const transient=/^(?:checkedAt|fetchedAt|syncedAt|updatedAt|timestamp|durationMs|requestId|path|pdfPath|downloadPath)$/i;
    return Object.fromEntries(Object.keys(value).filter(k=>!transient.test(k)).sort().map(k=>[k,stableEvidence(value[k])]));
  }
  return value??null;
}
export class Bot {
  constructor(store, provider, telegram, calendar, now=clock){
    Object.assign(this,{s:store,p:provider,t:telegram,calendar,now});
  }
  config(){return this.s.get('config');}
  async update(u){
    const cb=u.callback_query;
    const m=cb?.message??u.message;
    const user=cb?.from??m?.from;
    if(!m||m.chat?.type!=='private'||!user||user.is_bot||!Number.isSafeInteger(user.id)||user.id<=0||m.chat.id!==user.id||
      (!cb&&(m.forward_origin||m.sender_chat))) return;
    const cfg=this.config(), text=typeof m.text==='string'?m.text.trim():'';
    if(!cfg)return;
    if(!cfg.owner){
      const [,code]=/^\/start ([a-f0-9]{24})$/.exec(text)??[];
      if(!cb&&cfg.pairExpires>+this.now()&&same(code,cfg.pairCode)){
        this.s.tx(()=>{
          const c=this.config();
          if(c.owner||!same(code,c.pairCode)||c.pairExpires<=+this.now()) return;
          this.s.set('config',{...c,owner:user.id,pairCode:null,pairExpires:0});
        });
        if(this.config().owner===user.id) await this.t.send(user.id,'הצ׳אט חובר. '+help);
      }
      return;
    }
    if(cfg.owner!==user.id) return;
    if(cb) {
      await this.t.ack(cb.id).catch(()=>{});
      if(cb.message?.date===0)return; // Telegram cannot verify the original preview content on inaccessible messages.
      try {await this.callback(cb,user.id);}catch {await this.t.send(user.id,'הפעולה לא הושלמה. בדוק את היום המדויק; לא שולחים שוב פעולה שתוצאתה אינה ידועה.');}
      return;
    }
    try {await this.command(user.id,text,m.reply_to_message?.message_id);}
    catch {await this.t.send(user.id,'לא ניתן להשלים את הבקשה. בדוק שהתאריך, השעות והסוג תקינים ושחילן מחובר.');}
  }
  async command(owner,text,replyId){
    const normalized=/^(20\d\d-\d\d-\d\d) (\d\d:\d\d)\s*[–-]\s*(\d\d:\d\d)$/.exec(text);
    const slot=Number.isSafeInteger(replyId)&&replyId>0?'awaiting:'+replyId:null;
    const fallback=normalized?this.s.get('awaiting'):undefined; // safe migration of a previously displayed prompt
    const current=normalized&&slot?this.s.get(slot):undefined;
    const awaiting=current??fallback;
    const awaitingSlot=current?slot:'awaiting';
    if(normalized) {
      if(!this.config().review||!awaiting||
         (awaiting.reviewEpoch??null)!==(this.config().reviewEpoch??null)||awaiting.date!==normalized[1]||awaiting.expires<=+this.now()||
         (replyId!==awaiting.message||awaiting.epoch!==(this.config().approvalEpoch??null))) throw Error('Missing request');
      text=`/add ${normalized[1]} ${normalized[2]} ${normalized[3]}`;
    }
    const [op,d,a,b,c,...extra]=text.split(/\s+/);
    if(extra.length) throw Error('Unexpected arguments');
    if(op==='/review' && ['on','off'].includes(d)&&!a) {
      const cfg=this.config();
      const enabled=d==='on';
      this.s.set('config',{...cfg,review:enabled,
        reviewEpoch:cfg.review===enabled?cfg.reviewEpoch??null:rand()});
      return this.t.send(owner,d==='on'?'סקירת הנוכחות היומית הופעלה.':'סקירת הנוכחות היומית כובתה.');
    }
    if(['/alerts','/pdfsharing'].includes(op)&&['on','off'].includes(d)&&!a){
      this.s.set('config',{...this.config(),[op==='/alerts'?'alerts':'pdfSharing']:d==='on'});
      return this.t.send(owner,d==='on'?'האפשרות הופעלה לצ׳אט הזה.':'האפשרות כובתה.');
    }
    if(op==='/sendpdf'&&['payslip','form106'].includes(d)&&a&&!b){
      if(!this.config().pdfSharing||!this.p.document)throw Error('PDF sharing unavailable');
      const pdf=await this.p.document(d,a);
      return this.t.document(owner,pdf.filename,pdf.content);
    }
    if(op==='/types'&&!d) return this.t.send(owner,(await this.p.types()).map(t=>`${t.code}: ${t.name_he||t.name_en||''}`).join('\n').slice(0,3900));
    if(op==='/month'&&/^20\d\d-(0[1-9]|1[0-2])$/.test(d??'')&&!a)
      return this.t.send(owner,formatMonth(await this.p.call('shaon_status',{month:d}),d));
    if(op==='/reports'&&!a&&(!d||d==='corrections'))
      return this.readSummary(owner,await this.p.call(d==='corrections'?'shaon_corrections':'shaon_sheet'));
    if(op==='/balances'&&!d){
      if(!this.config().documents)throw Error('Documents unavailable');
      return this.readSummary(owner,await this.p.mcp.call('documents','getLeaveBalances',{}));
    }
    if(op==='/payroll'&&!d){
      if(!this.config().documents)throw Error('Documents unavailable');
      return this.readSummary(owner,await this.p.mcp.call('documents','syncPayslips',{monthsBack:3,skipPdf:true}));
    }
    if((op==='/payslip'||op==='/form106')&&!a){
      if(!this.p.document) throw Error('Documents unavailable');
      const report=await this.p.document(op.slice(1),d);
      return this.t.send(owner,`המסמך אומת ונשמר מקומית (${report.bytes} בתים). אפשר לייצא מהמחשב.`);
    }
    if(!['/day','/add','/fix','/type','/leave','/reconcile'].includes(op)) return this.t.send(owner,help);
    if(!validDay(d)) throw Error('Invalid date');
    if(op==='/reconcile'&&!a) {
      const fence=this.s.get('fence:'+d);
      if(!fence) return this.t.send(owner,'אין פעולה שממתינה לאימות ביום הזה.');
      const ok=await this.reconcile(this.s.get('action:'+fence));
      return this.t.send(owner,ok?'השינוי אומת בחילן.':'לא ניתן לאמת את השינוי. לא נשלחה בקשת שמירה נוספת.');
    }
    const before=await this.p.read(d);
    if(op==='/day'&&!a) return this.t.send(owner,`${d}\n${before.intervals.map(row).join('\n')||'אין דיווח'}`);
    if(!this.config().writes) return this.t.send(owner,'כתיבה כבויה עד לאימות תאימות המעסיק.');
    const types=await this.p.types();
    let change;
    if(op==='/add'&&timeRange(a,b)) change={kind:'add',entry:a,exit:b,type:c??this.p.code(types,'wfh'),defaultWork:!c};
    if(op==='/fix'&&timeRange(a,b)&&!c) change={kind:'times',entry:a,exit:b,type:reportedIntervals(before)[0]?.type};
    if(op==='/type'&&/^\d{1,10}$/.test(a??'')&&!b) change={kind:'type',type:a};
    if(op==='/leave'&&['sick','vacation'].includes(a)&&!b) change={kind:'leave',leaveKind:a,type:this.p.code(types,a),entry:'',exit:''};
    if(!change) throw Error('Invalid action');
    if(change.kind==='add'||change.kind==='leave'){
      const first=await this.p.firstReport(before);
      if(first==='unknown'||first==='leave') throw Error('Day ambiguous');
      if(first) change.firstReport=first;
    }
    change.typeEvidence=typeFingerprint(types,change.type);
    const needed=await this.p.prepare(before,change);
    if(awaiting)this.s.set(awaitingSlot,null);
    if(!needed)return this.t.send(owner,'הדיווח כבר תואם לבקשה.');
    return this.deliver(owner,before,change,types);
  }
  async readSummary(owner,data){
    const publicKeys=new Set(['date','month','period','year','total_hours','has_error','entry_time','exit_time','attendance_type','name','label','balance','unit','used','total','available','displayName','units','reportingPeriod','value','remaining','net','gross','pdfDownloaded']);
    const lines=[];
    const walk=(v,depth=0)=>{
      if(!v||typeof v!=='object'||depth>6||lines.length>=25)return;
      const printable=Object.entries(v).filter(([k,value])=>publicKeys.has(k)&&['number','string','boolean'].includes(typeof value));
      if(printable.length) lines.push(printable.map(([k,v])=>`${k}: ${String(v).slice(0,100)}`).join(' · '));
      for(const value of Object.values(v)) walk(value,depth+1);
    };
    walk(data);
    return this.t.send(owner,lines.join('\n').slice(0,3900)||'אין תוצאות מאומתות להצגה.');
  }
  async daily(){
    const cfg=this.config();
    if(!cfg.owner||!cfg.review||!cfg.writes)return;
    const now=this.now(), hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Jerusalem',hour:'2-digit',hourCycle:'h23'}).format(now));
    const date=reviewDate(now);
    if(hour<10||hour>=23||!date||this.s.get('review:'+date))return;
    if(!await this.calendar(date))return;
    const snapshot=await this.p.read(date);
    const types=await this.p.types();
    const work=types.filter(t=>[t.name_he,t.name_en].some(n=>typeof n==='string'&&
      ['עבודה מהבית','עבודה','רגיל','נוכחות רגילה','work','work from home','regular','regular work'].includes(n.trim().toLowerCase()))).map(t=>t.code);
    const first=await this.p.firstReport(snapshot);
    if(first==='unknown'||first==='leave')return;
    const context={snapshot,calendar:{date,kind:'workday',source:'Hebcal Israel'},workTypes:work};
    const total=recordedMinutes(context);
    if(total===undefined)return;
    let change=null, proposedTotal;
    try {
      const plan=suggestedAddition(context,this.p.code(types,'wfh'));
      if(plan){
        const proposed={kind:'add',...plan.addition,defaultWork:true,
          typeEvidence:typeFingerprint(types,plan.addition.type),...(first?{firstReport:first}:{})};
        if(await this.p.prepare(snapshot,proposed)){
          change=proposed;
          proposedTotal=plan.totalMinutes;
        }
      }
    }catch{/* No safe suggestion. Still offer entry of actual hours. */}
    // The exact proposed change and matching snapshot are persisted before sending.
    await this.deliver(cfg.owner,snapshot,change,types,{total,first,proposedTotal});
  }
  async alerts(){
    const cfg=this.config(), now=this.now();
    if(!cfg.owner||!cfg.alerts)return;
    const today=dayKey(now);
    const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Jerusalem',hour:'2-digit',hourCycle:'h23'}).format(now));
    if(hour<10||hour>=23||this.s.get('alert-ran')===today)return;
    this.s.set('alert-ran',today);
    const before=this.s.get('alert-state')??{}, next={}, notes=[];
    const update=async(key,title,load)=>{
      try {
        const evidence=await load();
        const digest=createHash('sha256').update(JSON.stringify(stableEvidence(evidence))).digest('hex');
        next[key]=digest;
        if(before[key]&&before[key]!==digest&&evidence?.length!==0)notes.push(title);
        if(!before[key]&&key==='attendance'&&evidence.length)notes.push(title);
      }catch{
        next[key]='unavailable';
        if(before[key]!=='unavailable')notes.push(title+' (לא זמין)');
      }
    };
    await update('attendance','יש ימי נוכחות לבדיקה (/month)',async()=>{
      const prior=new Date(today.slice(0,7)+'-01T12:00:00Z');prior.setUTCMonth(prior.getUTCMonth()-1);
      const months=[today.slice(0,7),prior.toISOString().slice(0,7)];
      const days=[];
      for(const month of months){
        const {days:rows}=await this.p.call('shaon_status',{month});
        if(!Array.isArray(rows))throw Error('Missing month');
        for(const row of rows)if(row.has_error===true&&validDay(row.date)&&row.date<today&&await this.calendar(row.date)&&!this.s.get('review:'+row.date))
          days.push([row.date,row.entry_time??null,row.exit_time??null]);
      }
      return days.sort();
    });
    if(cfg.documents){
      const call=(tool,args)=>this.p.mcp.call('documents',tool,args);
      await update('payroll','יש שינוי בתלושי השכר (/payroll)',()=>call('syncPayslips',{monthsBack:3,skipPdf:true}));
      await update('leave','יש שינוי ביתרות (/balances)',()=>call('getLeaveBalances',{}));
      await update('form106','יש שינוי בזמינות טופס 106 (/form106)',async()=>{
        const year=String(Number(today.slice(0,4))-1);
        const v=await call('syncForm106',{year});
        return [year,v.form106?.pdfDownloaded===true&&v.form106.year===year];
      });
    }
    this.s.set('alert-state',next);
    if(notes.length)await this.t.send(cfg.owner,notes.join('\n'));
  }
  async deliver(owner,before,change,types,review){
    const date=before.identity.date;
    const key=rand(), messageState={key,owner,before,change,expires:+this.now()+ttl,status:'sending',review:!!review,
      schema:2,epoch:this.config().approvalEpoch??null,reviewEpoch:this.config().reviewEpoch??null};
    const reserved=this.s.tx(()=>{
      if(this.s.get('fence:'+date)||review&&this.s.get('review:'+date))return false;
      this.s.set('action:'+key,messageState);
      if(review)this.s.set('review:'+date,key);
      return true;
    });
    if(!reserved){
      if(!review)return this.t.send(owner,`יום זה נעול. לבדיקה: /reconcile ${date}`);
      return;
    }
    const leaveChoices=[];
    // The pinned leave transport cannot replace a blank-report placeholder.
    if(review&&before.intervals.length===0){
      for(const [label,kind] of [['מחלה','sick'],['חופשה','vacation']]){
        try {this.p.code(types,kind);leaveChoices.push([label,kind]);}catch{/* Omit unavailable leave mappings. */}
      }
    }
    const choices=review?[...(change?[[['אישור השעות המוצעות','ok']]]:[]),
      [['הזנת שעות בפועל','actual'],['דילוג','skip']],...(leaveChoices.length?[leaveChoices]:[])]:
      [[['אישור','ok'],['דילוג','skip']]];
    const current=reportedIntervals(before).map(row).join(', ')||'אין דיווח';
    const type=types.find(t=>t.code===change?.type);
    const label=type?.name_he||type?.name_en||change?.type;
    const hhmm=n=>`${Math.floor(n/60)}:${String(n%60).padStart(2,'0')}`;
    let notice;
    if(review){
      notice=[`בדיקת נוכחות | ${date}`,`קיים: ${current}`,review.first==='automatic_vacation'?'בלוח מופיעה חופשה אוטומטית.':'',
        `סה״כ מדווח: ${hhmm(review.total)}`,
        change?`מוצע: ${change.entry}–${change.exit} (${label}) · סה״כ אחרי הוספה: ${hhmm(review.proposedTotal)}`:'',
        change?'אשר רק אם אלה השעות שעבדת בפועל. אחרת, הזן את השעות הנכונות או דלג.':
          'אם עבדת שעות שלא נרשמו, הזן את השעות שעבדת בפועל.'].filter(Boolean).join('\n');
    }else{
      const title=change.kind==='add'?'הוספת שעות':change.kind==='leave'?'דיווח היעדרות':'תיקון דיווח';
      const proposed=change.kind==='type'||change.kind==='leave'?label:`${change.entry}–${change.exit} (${label})`;
      notice=[`${title} | ${date}`,`קיים: ${current}`,change.firstReport==='automatic_vacation'?'בלוח מופיעה חופשה אוטומטית.':'',
        `מוצע: ${proposed}`,change.kind==='leave'?'אשר רק אם זו ההיעדרות בפועל.':'אשר רק אם זה תואם לדיווח בפועל.'].filter(Boolean).join('\n');
    }
    const m=await this.t.send(owner,notice,{inline_keyboard:choices.map(group=>group.map(([text,v])=>({text,callback_data:`${key}:${v}`})) )});
    if(!Number.isSafeInteger(m?.message_id)||m.message_id<=0)throw Error('Telegram preview delivery was not verified');
    this.s.set('action:'+key,{...messageState,message:m.message_id,status:'pending',verbs:choices.flat().map(([,verb])=>verb)});
    return m;
  }
  async callback(cb,owner){
    const [,key,verb]=/^([\w-]{16}):(ok|skip|actual|sick|vacation)$/.exec(cb.data??'')??[];
    const action=key&&this.s.get('action:'+key);
    if(!action||action.schema!==2||action.epoch!==(this.config().approvalEpoch??null)||action.owner!==owner||
      action.message!==cb.message.message_id||action.status!=='pending'||action.expires<=+this.now())return;
    const config=this.config();
    if(!config.writes||action.review&&(!config.review||(action.reviewEpoch??null)!==(config.reviewEpoch??null))||
      !Array.isArray(action.verbs)||!action.verbs.includes(verb))return;
    const date=action.before.identity.date;
    if(verb==='actual'||verb==='skip'||verb==='sick'||verb==='vacation'){
      if(verb!=='skip'&&!action.review)return;
      const accepted=this.s.tx(()=>{
        if(this.s.get('action:'+key)?.status!=='pending')return false;
        this.s.set('action:'+key,{...action,status:verb});
        return true;
      });
      if(!accepted)return;
      if(verb==='actual'){
        const prompt=await this.t.send(owner,`השב להודעה זו עם השעות שעבדת בפועל: ${date} HH:MM–HH:MM. אפשר גם להשתמש ב־/add.`,{force_reply:true});
        if(!Number.isSafeInteger(prompt?.message_id)||prompt.message_id<=0)throw Error('Telegram prompt delivery was not verified');
        this.s.set('awaiting:'+prompt.message_id,{date,expires:action.expires,message:prompt.message_id,epoch:action.epoch,reviewEpoch:action.reviewEpoch??null});
        return;
      }
      if(verb==='sick'||verb==='vacation')return this.command(owner,`/leave ${date} ${verb}`);
      return this.t.send(owner,'דולג. לא בוצע שינוי בחילן.');
    }
    if(!action.change||(action.review&&(!action.verbs?.includes('ok')||action.change.kind!=='add')))return;
    const before=await this.p.read(date);
    if(before.revision!==action.before.revision){
      this.s.set('action:'+key,{...action,status:'stale'});
      return this.t.send(owner,'היום השתנה מאז ההצעה. יש להפיק תצוגה מקדימה חדשה.');
    }
    const needed=await this.p.prepare(before,action.change);
    if(needed)await this.p.preview(before,action.change);
    const latest=await this.p.read(date);
    if(latest.revision!==before.revision){
      this.s.set('action:'+key,{...action,status:'stale'});
      return this.t.send(owner,'היום השתנה. לא בוצעה שמירה.');
    }
    const claimed=this.s.tx(()=>{
      const cfg=this.config();
      if(this.s.get('action:'+key)?.status!=='pending'||this.s.get('fence:'+date)||action.expires<=+this.now()||
         !cfg.writes||action.review&&(!cfg.review||(action.reviewEpoch??null)!==(cfg.reviewEpoch??null))||action.epoch!==(cfg.approvalEpoch??null))return false;
      this.s.set('action:'+key,{...action,status:needed?'submitting':'verified'});
      if(needed)this.s.set('fence:'+date,key);
      return true;
    });
    if(!claimed)return;
    if(!needed)return this.t.send(owner,'הדיווח כבר תואם לבקשה.');
    try{await this.p.submit(before,action.change);}catch(e){
      if(isNoSaveError(e)){
        this.s.tx(()=>{
          const current=this.s.get('action:'+key);
          if(current?.status==='submitting'&&this.s.get('fence:'+date)===key){
            this.s.set('action:'+key,{...current,status:'rejected'});
            this.s.set('fence:'+date,null);
          }
        });
        return this.t.send(owner,'חילן דחה את הבקשה לפני השמירה. לא בוצע שינוי; אפשר להפיק תצוגה מקדימה חדשה.');
      }
      // Unknown outcome. Read back only.
    }
    if(!await this.reconcile({...action,status:'submitting'}))
      return this.t.send(owner,`השמירה לא אומתה. אין לשלוח שוב. לבדיקה: /reconcile ${date}`);
    // Match the existing review: successful automated proposals do not add a chat message.
    if(!action.review)await this.t.send(owner,'השינוי אומת בחילן.');
  }
  async reconcile(action){
    if(!action||!['submitting','uncertain'].includes(action.status))return false;
    const date=action.before.identity.date;
    let ok=false;
    try {ok=this.p.matches(action.before,await this.p.read(date),action.change);}catch{/* Keep fence */}
    return this.s.tx(()=>{
      const current=this.s.get('action:'+action.key);
      if(current?.status==='verified')return true;
      if(this.s.get('fence:'+date)!==action.key)return false;
      this.s.set('action:'+action.key,{...current,status:ok?'verified':'uncertain'});
      if(ok)this.s.set('fence:'+date,null);
      return ok;
    });
  }
}
function formatMonth(grid,month){
  if(!Array.isArray(grid.days))throw Error('Invalid month');
  return [month,...grid.days.filter(d=>String(d.date).startsWith(month)).map(d=>`${d.date} ${d.entry_time||'—'}–${d.exit_time||'—'} ${d.has_error?'⚠️ ':''}${d.attendance_type||''}`)].join('\n').slice(0,3900);
}
