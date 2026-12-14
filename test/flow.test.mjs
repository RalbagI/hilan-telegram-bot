import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtempSync,rmSync,readFileSync} from 'node:fs';
import {Store} from '../src/store.mjs';
import {Bot} from '../src/bot.mjs';
import {Provider} from '../src/provider.mjs';
import {Telegram} from '../src/telegram.mjs';
import {isWorkday} from '../src/calendar.mjs';
import {HilanWriteError} from '../src/mcp.ts';
import {exactSnapshot} from '../src/hilan-additive.ts';
const day='2026-11-29', owner=813, freshDate=()=>new Date('2026-11-30T08:30:00Z');
const identity={date:day,user:'19001',employee:19};
const stamp=time=>`/Date(${Date.parse(day+'T'+time+':00+02:00')})/`;
function record(entry='09:00',exit='15:00',type='2',id='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'){
  return {ID:id,UserId:identity.user,EmployeeId:identity.employee,ReportDate:stamp('00:00'),IsRange:false,
    IsReportDeleted:false,ManualEntry:stamp(entry),ManualExit:stamp(exit),OriginalEntry:null,OriginalExit:null,ManualTotal:null,Comment:'',Symbol:{First:type}};
}
function snapshot(rows){
  const local=m=>new Date(Number(m.slice(6,-2))+7200_000).toISOString().slice(11,16);
  return exactSnapshot(identity,rows,rows.map(r=>r.Symbol?{type:r.Symbol.First,entry:r.ManualEntry?local(r.ManualEntry):'',exit:r.ManualExit?local(r.ManualExit):'',comment:r.Comment}:{type:'',entry:'',exit:'',comment:''}));
}
function fixture(t,{rows=[record()],cfg={},now=freshDate}={}){
  const dir=mkdtempSync(path.join(os.tmpdir(),'hilan-unit-'));
  const db=path.join(dir,'data'), key=path.join(dir,'key');
  let s=new Store(db,key), n=0;
  const sent=[],writes=[];
  let lose=false, err;
  let types=[{code:'2',name_he:'עבודה מהבית'},{code:'3',name_he:'מחלה'},{code:'4',name_he:'חופשה'}];
  s.set('config',{owner,writes:true,review:true,...cfg});
  const mcp={async call(_provider,tool,args){
    if(tool==='shaon_day_exact') return snapshot(rows);
    if(tool==='shaon_types') return {types};
    if(tool==='shaon_status')return {days:[{date:day,source:'unreported',attendance_type:''}]};
    if(tool==='shaon_add'||(['shaon_update_times','shaon_update_type'].includes(tool)&&args.execute)){
      writes.push([tool,args]);
      if(err)throw err;
      if(tool==='shaon_add'){
        const row=record(args.entry||'09:00',args.exit||'15:00',args.attendance_type,'aaaaaaaa-bbbb-cccc-dddd-ffffffffffff');
        if(args.leave_kind){row.ManualEntry=null;row.ManualExit=null;}
        rows=rows[0]?.Symbol?[...rows,row]:[row];
      }else{
        rows=[{...rows[0],...(args.entry?{ManualEntry:stamp(args.entry),ManualExit:stamp(args.exit)}:{Symbol:{First:args.attendance_type}})}];
      }
      return {};
    }
    if(tool==='shaon_update_times'||tool==='shaon_update_type')return {};
    throw Error('unexpected tool');
  }};
  const p=new Provider(mcp,identity);
  const telegram = new Telegram('123456:'+'x'.repeat(24),async(url,opt)=>{
    const method=url.split('/').at(-1), args=JSON.parse(opt.body);
    if(method==='answerCallbackQuery')return Response.json({ok:true,result:true});
    if(method!=='sendMessage')throw Error('Unexpected method');
    sent.push({...args,message_id:++n});
    if(lose)throw Error('Delivery uncertain');
    return Response.json({ok:true,result:{message_id:n}});
  });
  const reopen=()=>{s.close();s=new Store(db,key);return new Bot(s,p,telegram,isWorkday,now);};
  t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true});});
  const bot=new Bot(s,p,telegram,isWorkday,now);
  const msg=(text,id=owner,chatType='private',extra={})=>({message:{message_id:100,text,from:{id},chat:{id,type:chatType},...extra}});
  const click=(m,idx=0,who=owner,number=m.message_id)=>({callback_query:{id:'test',from:{id:who},
    data:(typeof idx==='string'?m.reply_markup.inline_keyboard.flat().find(b=>b.callback_data.endsWith(':'+idx)):m.reply_markup.inline_keyboard.flat()[idx]).callback_data,message:{message_id:number,chat:{id:who,type:'private'}}}});
  return {dir,bot,s,sent,writes,reopen,msg,click,change:v=>{rows=v;},lose:()=>{lose=true;},fail:(e=Error('Save outcome unknown'))=>{err=e;},setTypes:t=>{types=t;}};
}
test('pairing requires a fresh code and private chat; only the paired user can interact',async t=>{
  const code='a'.repeat(24);
  const x=fixture(t,{cfg:{owner:null,pairCode:code,pairExpires:+freshDate()+5000}});
  await x.bot.update(x.msg('/start '+code,owner,'group'));
  assert.equal(x.sent.length,0);
  await x.bot.update(x.msg('/start '+'b'.repeat(24)));
  assert.equal(x.sent.length,0);
  await x.bot.update(x.msg('/start '+code));
  assert.equal(x.s.get('config').owner,owner);
  await x.bot.update(x.msg('/day '+day,999));
  assert.equal(x.sent.length,1);
  const db=readFileSync(path.join(x.dir,'data','bot.sqlite-wal'));
  assert(!db.includes(Buffer.from(code)));
});
test('a daily suggestion displays the exact hours and approves the persisted change with one tap',async t=>{
  const x=fixture(t);
  await x.bot.daily();
  assert.equal(x.sent.length,1);
  const m=x.sent[0];
  assert.match(m.text,new RegExp(day));
  assert.match(m.text,/סה״כ מדווח: 6:00/);
  const [,entry,exit]=/מוצע: (\d\d:\d\d)–(\d\d:\d\d) \(עבודה מהבית\)/.exec(m.text);
  assert.match(m.text,/רק אם אלה השעות שעבדת בפועל/);
  assert.equal(x.writes.length,0);
  const bot=x.reopen();
  await bot.daily();
  assert.equal(x.sent.length,1);
  await bot.update(x.click(m,'ok',999));
  await bot.update(x.click(m,'ok',owner,95));
  assert.equal(x.writes.length,0);
  await bot.update(x.click(m,'ok'));
  await bot.update(x.click(m,'ok'));
  assert.equal(x.writes.length,1);
  assert.equal(x.writes[0][0],'shaon_add');
  assert.deepEqual(
    Object.fromEntries(['date','entry','exit','attendance_type'].map(k=>[k,x.writes[0][1][k]])),
    {date:day,entry,exit,attendance_type:'2'},
  );
  assert.equal(x.writes[0][1].expected.rows[0].ID,record().ID);
});
test('an edited day invalidates a daily suggestion before any save',async t=>{
  const x=fixture(t);
  await x.bot.daily();
  x.change([record('09:00','16:00')]);
  await x.bot.update(x.click(x.sent[0],'ok'));
  assert.equal(x.writes.length,0);
  assert.match(x.sent.at(-1).text,/היום השתנה/);
});
test('when no interval fits, daily review offers manual hours and skip but no approval',async t=>{
  const x=fixture(t,{rows:[record('08:00','08:20'),record('18:00','23:00','2','bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee')]});
  await x.bot.daily();
  const m=x.sent[0];
  assert.doesNotMatch(m.text,/מוצע/);
  assert.deepEqual(m.reply_markup.inline_keyboard.flat().map(b=>b.callback_data.split(':')[1]),['actual','skip']);
  assert.equal(x.writes.length,0);
});
test('skip suppresses subsequent review for the same day and never writes',async t=>{
  const x=fixture(t);await x.bot.daily();
  await x.bot.update(x.click(x.sent[0],'skip'));
  await x.bot.daily();
  assert.equal(x.sent.length,2);assert.equal(x.writes.length,0);
});
test('at cutoff, before 10:00, weekends, and holidays are silent',async t=>{
  const healthy=fixture(t,{rows:[record('08:00','17:00')]});
  await healthy.bot.daily();assert.equal(healthy.sent.length,0);
  const early=fixture(t,{now:()=>new Date('2026-11-30T07:59:00Z')});
  await early.bot.daily();assert.equal(early.sent.length,0);
  const sunday=fixture(t,{now:()=>new Date('2026-11-29T08:01:00Z')});
  await sunday.bot.daily();assert.equal(sunday.sent.length,0);
  assert.equal(isWorkday('2026-11-29'),true);
  assert.equal(isWorkday('2027-04-22'),false);
});
test('manual add and retroactive correction are separate exact previews',async t=>{
  const x=fixture(t);
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  assert.equal(x.writes.length,0);assert.match(x.sent[0].text,/08:00–16:00/);
  await x.bot.update(x.click(x.sent[0]));
  assert.equal(x.writes[0][0],'shaon_update_times');
  assert.equal(x.writes[0][1].expected.rows[0].ID,record().ID);
  assert.match(x.sent.at(-1).text,/אומת/);
  await x.bot.update(x.msg('/add '+day+' 17:00 18:00'));
  await x.bot.update(x.click(x.sent.at(-1)));
  assert.equal(x.writes[1][0],'shaon_add');
  assert.equal(x.writes[1][1].expected.rows.length,1);
});
test('changed approval snapshot is rejected before save',async t=>{
  const x=fixture(t);
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  x.change([record('10:00','15:00')]);
  await x.bot.update(x.click(x.sent[0]));
  assert.equal(x.writes.length,0);
  assert.match(x.sent.at(-1).text,/היום השתנה/);
});
test('uncertain save keeps the date locked across restart; reconcile never resends',async t=>{
  const x=fixture(t);
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  x.fail();await x.bot.update(x.click(x.sent[0]));
  assert.equal(x.writes.length,1);
  const bot=x.reopen();await bot.update(x.msg('/reconcile '+day));
  assert.match(x.sent.at(-1).text,/לא נשלחה בקשת שמירה נוספת/);
  await bot.update(x.click(x.sent[0]));
  await bot.update(x.msg('/add '+day+' 17:00 18:00'));
  assert.equal(x.writes.length,1);
  assert.match(x.sent.at(-1).text,/יום זה נעול/);
  x.change([record('08:00','16:00')]);
  await bot.update(x.msg('/reconcile '+day));
  assert.match(x.sent.at(-1).text,/אומת/);
  assert.equal(x.writes.length,1);
});
test('ambiguous send is never repeated; no approval can be applied',async t=>{
  const x=fixture(t);x.lose();
  await assert.rejects(x.bot.daily());
  await x.reopen().daily();
  assert.equal(x.sent.length,1);assert.equal(x.writes.length,0);
});
test('disable writes protects against manual preview and scheduled prompts',async t=>{
  const x=fixture(t,{cfg:{writes:false}});
  await x.bot.daily();await x.bot.update(x.msg('/add '+day+' 17:00 18:00'));
  assert.equal(x.writes.length,0);assert.match(x.sent[0].text,/כתיבה כבויה/);
});
test('actual-hours button opens a new date-bound preview, never writes immediately',async t=>{
  const x=fixture(t);await x.bot.daily();
  await x.bot.update(x.click(x.sent[0],'actual'));
  const prompt=x.sent.at(-1);
  assert.equal(prompt.reply_markup.force_reply,true);
  await x.bot.update(x.msg(day+' 17:15–18:00',owner,'private',{reply_to_message:{message_id:prompt.message_id}}));
  const m=x.sent.at(-1);
  assert.equal(x.writes.length,0);
  assert.match(m.text,/17:15–18:00/);
  await x.bot.update(x.click(m));
  assert.equal(x.writes.length,1);
  assert.equal(x.writes[0][1].entry,'17:15');
});
test('expired approval cannot submit even after restarting',async t=>{
  let now=freshDate();
  const x=fixture(t,{now:()=>now});
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  now=new Date(+now+24*3600_000+1);
  await x.reopen().update(x.click(x.sent[0]));
  assert.equal(x.writes.length,0);
});
test('manual corrections never choose one row out of several and overlap is rejected',async t=>{
  const x=fixture(t,{rows:[record(),record('17:00','18:00','2','99999999-bbbb-cccc-dddd-eeeeeeeeeeee')]});
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  await x.bot.update(x.msg('/add '+day+' 14:00 16:00'));
  assert.equal(x.writes.length,0);
  assert(x.sent.every(m=>!m.reply_markup));
});
test('first-report placeholder offers actual hours, not an unsupported leave action',async t=>{
  const placeholder={...record(),ID:'00000000-0000-0000-0000-000000000000',ManualEntry:null,ManualExit:null,Symbol:null};
  const x=fixture(t,{rows:[placeholder]});
  await x.bot.daily();
  assert.equal(x.sent.length,1);
  assert.deepEqual(x.sent[0].reply_markup.inline_keyboard.flat().map(b=>b.callback_data.split(':')[1]),['ok','actual','skip']);
  await x.bot.update(x.click(x.sent[0],'actual'));
  await x.bot.update(x.msg(day+' 09:00–15:00',owner,'private',{reply_to_message:{message_id:x.sent.at(-1).message_id}}));
  await x.bot.update(x.click(x.sent.at(-1)));
  assert.equal(x.writes.length,1);
  assert.equal(x.writes[0][1].expected.rows[0].ID,placeholder.ID);
});
test('read-only alert reserves only one daily send',async t=>{
  const x=fixture(t,{cfg:{alerts:true}});
  x.bot.p.call=async()=>({days:[{date:day,has_error:true,entry_time:'09:00',exit_time:null}]});
  await x.bot.alerts();await x.bot.alerts();
  assert.equal(x.sent.length,1);
  assert.match(x.sent[0].text,/יש ימי נוכחות לבדיקה/);
  assert.equal(x.writes.length,0);
});
test('doctor can discover exact provider identity but an unpinned or foreign identity cannot read by default',async()=>{
  const transport={call:async()=>snapshot([record()])};
  const unpinned=new Provider(transport,null);
  await assert.rejects(()=>unpinned.read(day));
  assert.deepEqual((await unpinned.read(day,{discover:true})).identity,identity);
  const foreign=new Provider(transport,{...identity,employee:20});
  await assert.rejects(()=>foreign.read(day,{discover:true}));
});

test('manual exact approval is bound to the original owner and preview message',async t=>{
  const x=fixture(t);
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  const m=x.sent[0];
  await x.bot.update(x.click(m,0,999));
  await x.bot.update(x.click(m,0,owner,999));
  assert.equal(x.writes.length,0);
  await x.bot.update(x.click(m));await x.bot.update(x.click(m));
  assert.equal(x.writes.length,1);
});
test('a legacy approval and an outstanding approval after local setup refresh cannot write',async t=>{
  const x=fixture(t);
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  const m=x.sent[0], key=m.reply_markup.inline_keyboard[0][0].callback_data.split(':')[0];
  const action=x.s.get('action:'+key);
  x.s.set('action:'+key,{...action,schema:1});
  await x.bot.update(x.click(m));
  x.s.set('action:'+key,action);
  x.s.set('config',{...x.s.get('config'),approvalEpoch:'new-local-setup'});
  await x.bot.update(x.click(m));
  assert.equal(x.writes.length,0);
});
test('daily actual-hours shorthand requires the exact prompt reply and is consumed once',async t=>{
  const x=fixture(t);
  await x.bot.daily();await x.bot.update(x.click(x.sent[0],'actual'));
  const prompt=x.sent.at(-1);
  const from=n=>x.msg(day+' 17:15–18:00',owner,'private',{reply_to_message:{message_id:n}});
  await x.bot.update(from(x.sent[0].message_id));assert.equal(x.sent.at(-1).reply_markup,undefined);
  await x.bot.update(from(prompt.message_id));assert(x.sent.at(-1).reply_markup.inline_keyboard);
  const preview=x.sent.at(-1);
  await x.bot.update(from(prompt.message_id));assert.equal(x.sent.at(-1).reply_markup,undefined);
  await x.bot.update(x.click(preview));
  assert.equal(x.writes.length,1);
});
test('changed attendance type label fails closed before provider submission',async t=>{
  const x=fixture(t);
  await x.bot.update(x.msg('/type '+day+' 3'));
  const preview=x.sent[0];
  x.setTypes([{code:'2',name_he:'עבודה מהבית'},{code:'3',name_he:'חופשה'}]);
  await x.bot.update(x.click(preview));
  assert.equal(x.writes.length,0);
  assert.equal(x.s.get('fence:'+day),undefined);
});
test('verified pre-save rejection unlocks the date; unknown and post-save errors do not',async t=>{
  for(const [error,locked] of [[new HilanWriteError('update_pre_stale'),false],
    [new HilanWriteError('update_post_save'),true],[Error('update_pre_stale'),true]]){
    const x=fixture(t);
    await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
    x.fail(error);await x.bot.update(x.click(x.sent[0]));
    assert.equal(Boolean(x.s.get('fence:'+day)),locked);
    await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
    assert.equal(Boolean(x.sent.at(-1).reply_markup),!locked);
    assert.equal(x.writes.length,1);
  }
});
test('exact readback of a timed correction rejects changes to an unrelated historical row',t=>{
  const x=fixture(t);
  const old=record();
  const unrelated={...record('17:00','18:00','2','99999999-bbbb-cccc-dddd-eeeeeeeeeeee'),IsReportDeleted:true};
  const changed={...old,ManualEntry:stamp('08:00')};
  const snap=rows=>exactSnapshot(identity,rows,snapshot(rows.filter(r=>!r.IsReportDeleted)).intervals);
  const fix={kind:'times',entry:'08:00',exit:'15:00'};
  assert.equal(x.bot.p.matches(snap([old,unrelated]),snap([changed,unrelated]),fix),true);
  assert.equal(x.bot.p.matches(snap([old,unrelated]),snap([changed,{...unrelated,Comment:'changed'}]),fix),false);
});
test('optional document commands do not call a backend left from older setup',async t=>{
  const x=fixture(t);
  x.bot.p.mcp.call=async()=>{assert.fail('optional backend disabled');};
  await x.bot.update(x.msg('/payroll'));
  await x.bot.update(x.msg('/balances'));
  assert.equal(x.sent.length,2);
});

test('eligible leave opens a distinct exact preview and still needs approval',async t=>{
  const x=fixture(t,{rows:[]});
  await x.bot.daily();await x.bot.update(x.click(x.sent[0],'sick'));
  assert.equal(x.writes.length,0);
  await x.bot.update(x.click(x.sent.at(-1)));
  assert.equal(x.writes.length,1);
  assert.equal(x.writes[0][1].leave_kind,'sick');
  assert.match(x.sent.at(-1).text,/אומת/);
});

test('disabling scheduled review revokes an outstanding review approval without blocking manual approvals', async t=>{
  const x=fixture(t);
  await x.bot.daily();
  const proposed=x.sent[0];
  await x.bot.update(x.msg('/review off'));
  await x.bot.update(x.click(proposed,'ok'));
  await x.bot.update(x.msg('/review on'));
  await x.bot.update(x.click(proposed,'ok'));
  assert.equal(x.writes.length,0);
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  await x.bot.update(x.click(x.sent.at(-1)));
  assert.equal(x.writes.length,1);
});

test('an inaccessible Telegram preview cannot authorize a write', async t=>{
  const x=fixture(t);
  await x.bot.update(x.msg('/fix '+day+' 08:00 16:00'));
  const cb=x.click(x.sent[0]);
  cb.callback_query.message.date=0;
  await x.bot.update(cb);
  assert.equal(x.writes.length,0);
});

test('a response without a real message id does not create an approvable action', async t=>{
  const x=fixture(t);
  x.bot.t.send=async()=>({});
  await assert.rejects(x.bot.daily(), /preview delivery was not verified/);
  await x.bot.daily();
  assert.equal(x.writes.length,0);
});
