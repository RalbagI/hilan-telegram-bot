import { exactSnapshot, reportedIntervals, planAppend, planLeave, verifyAppend, verifyLeave, classifyHilanGridDay, hasFirstReportPlaceholder } from './hilan-additive.ts';
import { isDeepStrictEqual } from 'node:util';

export function dayKey(date=new Date()) {
  return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}
export function validDay(day) {
  return /^20\d{2}-\d{2}-\d{2}$/.test(day) && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0,10)===day && day<=dayKey();
}
export const validTime = t => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(t);
const labels={wfh:['עבודה מהבית','work from home'], sick:['מחלה','sick leave'], vacation:['חופשה','vacation']};
export function typeFingerprint(types, code){
  const matches=types.filter(t=>t.code===code);
  if(matches.length!==1)throw Error('סוג הנוכחות השתנה');
  const {name_he,name_en}=matches[0];
  return JSON.stringify([code,typeof name_he==='string'?name_he.trim():null,typeof name_en==='string'?name_en.trim():null]);
}
const expected = ({identity,rows,intervals}) => ({identity,rows,intervals});
export class Provider {
  constructor(mcp, identity) {this.mcp=mcp;this.identity=identity;}
  call(tool,args={}) {return this.mcp.call('shaon',tool,args);}
  async read(date, {discover=false}={}) {
    if (!validDay(date)) throw Error('תאריך לא תקין');
    const day=await this.call('shaon_day_exact',{date});
    if (day.identity?.date!==date || (!discover && !this.identity) ||
        (this.identity && (day.identity.employee!==this.identity.employee||day.identity.user!==this.identity.user)))
      throw Error('לא ניתן לאמת את היום והחשבון');
    return exactSnapshot(day.identity,day.rows,day.intervals);
  }
  async types(){
    const {types}=await this.call('shaon_types');
    if(!Array.isArray(types)) throw Error('סוגי הנוכחות לא זמינים');
    return types.filter(t=>/^\d{1,10}$/.test(String(t.code))).map(t=>({...t,code:String(t.code)}));
  }
  code(types,kind) {
    const hits=types.filter(t=>[t.name_he,t.name_en].some(n=>typeof n==='string'&&labels[kind].includes(n.trim().toLowerCase())));
    if(hits.length!==1) throw Error('לא נמצאה התאמה חד־משמעית לסוג הנוכחות');
    return hits[0].code;
  }
  async firstReport(snapshot){
    if(!hasFirstReportPlaceholder(snapshot)) return;
    return classifyHilanGridDay(await this.call('shaon_status',{month:snapshot.identity.date.slice(0,7)}),snapshot.identity.date);
  }
  async prepare(before, change) {
    const types=await this.types();
    if(typeFingerprint(types,change.type)!==change.typeEvidence) throw Error('סוג הנוכחות השתנה');
    if(change.firstReport && await this.firstReport(before)!==change.firstReport) throw Error('סיווג היום השתנה');
    if(change.kind==='add'){
      if(!validTime(change.entry)||!validTime(change.exit)||change.entry>=change.exit) throw Error('טווח השעות לא תקין');
      if(change.defaultWork && this.code(types,'wfh')!==change.type) throw Error('סוג הנוכחות השתנה');
      const needed=planAppend(before,before,change).kind==='append';
      if(needed && reportedIntervals(before).some(x=>!validTime(x.entry)||!validTime(x.exit)||
          x.entry>=x.exit||(change.entry<x.exit&&x.entry<change.exit))) throw Error('טווח חופף או יום לא חד־משמעי');
      return needed;
    }
    if(change.kind==='leave'){
      if(this.code(types,change.leaveKind)!==change.type) throw Error('סוג ההיעדרות השתנה');
      planLeave(before,before,change.type);return true;
    }
    const existing=reportedIntervals(before);
    if(existing.length!==1) throw Error('תיקון מדויק אפשרי רק ביום עם דיווח יחיד');
    const x=existing[0];
    if(!validTime(x.entry)||!validTime(x.exit)||x.entry>=x.exit) throw Error('דיווח לא חד־משמעי');
    if(change.kind==='type') return change.type!==x.type;
    if(change.kind!=='times'||!validTime(change.entry)||!validTime(change.exit)||change.entry>=change.exit||change.type!==x.type) throw Error('תיקון לא תקין');
    return change.entry!==x.entry||change.exit!==x.exit;
  }
  async preview(before,change) {
    const date=before.identity.date;
    if(change.kind==='times') await this.call('shaon_update_times',{date,entry:change.entry,exit:change.exit,expected:expected(before),execute:false});
    if(change.kind==='type') await this.call('shaon_update_type',{date,attendance_type:change.type,expected:expected(before),execute:false});
  }
  async submit(before,change){
    const date=before.identity.date;
    if(change.kind==='times') return this.call('shaon_update_times',{date,entry:change.entry,exit:change.exit,expected:expected(before),execute:true});
    if(change.kind==='type') return this.call('shaon_update_type',{date,attendance_type:change.type,expected:expected(before),execute:true});
    return this.call('shaon_add',{date,entry:change.entry,exit:change.exit,attendance_type:change.type,
      ...(change.kind==='leave'?{leave_kind:change.leaveKind}:{}),expected:expected(before)});
  }
  matches(before,after,change) {
    if(change.kind==='add') return verifyAppend(before,after,change);
    if(change.kind==='leave') return verifyLeave(before,after,change.type);
    if(!isDeepStrictEqual(before.identity,after.identity)||before.rows.length!==after.rows.length) return false;
    const a=reportedIntervals(before), b=reportedIntervals(after);
    if(a.length!==1||b.length!==1||before.intervals.length!==after.intervals.length) return false;
    const oldRow=before.rows.find(r=>r.IsReportDeleted===false);
    const freshRow=after.rows.find(r=>r.IsReportDeleted===false);
    if(!oldRow||!freshRow||oldRow.ID!==freshRow.ID||!isDeepStrictEqual(
      before.rows.filter(r=>r.ID!==oldRow.ID),after.rows.filter(r=>r.ID!==oldRow.ID)))return false;
    const mutable=new Set(['LastUpdate','UpdatedAt',...(change.kind==='times'?
      ['ManualEntry','ManualExit','ManualTotal']:['Symbol'])]);
    const immutable=(r)=>Object.fromEntries(Object.entries(r).filter(([k])=>!mutable.has(k)));
    if(!isDeepStrictEqual(immutable(oldRow),immutable(freshRow)))return false;
    const updated={...a[0],...(change.kind==='times'?{entry:change.entry,exit:change.exit}:{type:change.type})};
    return isDeepStrictEqual(b[0],updated) && isDeepStrictEqual(
      before.intervals.filter(i=>i!==a[0]&&!isDeepStrictEqual(i,a[0])),
      after.intervals.filter(i=>i!==b[0]&&!isDeepStrictEqual(i,b[0])));
  }
}
