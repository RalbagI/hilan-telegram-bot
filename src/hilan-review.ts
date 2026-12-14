/** Read-only review planner. A suggested interval is never evidence of work. */
import { createHash } from "node:crypto";
import { exactSnapshot, reportedIntervals, type ExactSnapshot, type Addition } from "./hilan-additive.ts";
export interface ReviewContext {
  snapshot: ExactSnapshot;
  calendar: { date: string; kind: "workday" | "holiday" | "unknown"; source: string };
  workTypes: string[];
}
/** Calendar arithmetic at UTC noon after obtaining the Jerusalem date avoids DST
 * duration assumptions. A Monday review examines Sunday, never Friday/Saturday.
 */
export function reviewDate(now: Date): string | undefined {
  const local = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const previous = new Date(`${local}T12:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return [5, 6].includes(previous.getUTCDay()) ? undefined : previous.toISOString().slice(0, 10);
}
const minutes = (time: string): number => {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN;
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
};
function reviewable({snapshot, calendar, workTypes}: ReviewContext) {
  const checked = exactSnapshot(snapshot.identity, snapshot.rows, snapshot.intervals);
  if (checked.revision !== snapshot.revision) throw Error("Invalid review snapshot");
  if (calendar.date !== snapshot.identity.date || calendar.kind !== "workday" || !calendar.source.trim() ||
      [5, 6].includes(new Date(calendar.date + "T12:00:00Z").getUTCDay())) return;
  const intervals = reportedIntervals(checked).map(i => ({start: minutes(i.entry), end: minutes(i.exit), type: i.type}))
    .sort((a,b) => a.start-b.start);
  if (intervals.some((i,n) => !workTypes.includes(i.type) || !Number.isFinite(i.start+i.end) ||
      i.end <= i.start || (n > 0 && intervals[n-1]!.end > i.start))) return;
  const total = intervals.reduce((sum,i) => sum+i.end-i.start,0);
  return total < 540 ? {intervals,total} : undefined;
}
export function recordedMinutes(context: ReviewContext): number | undefined {
  return reviewable(context)?.total;
}

const clock = (minute: number): string =>
  `${String(Math.floor(minute/60)).padStart(2,"0")}:${String(minute%60).padStart(2,"0")}`;

/** Retain the short-day windows from v1, but derive rather than draw the same
 * summary interval for a given exact snapshot. The bot stores that exact
 * proposal with its approval before sending the review. */
export function suggestedAddition(context: ReviewContext, wfhType: string):
  {addition: Addition; totalMinutes: number} | undefined {
  const review = reviewable(context);
  if (!review || !/^\d{1,10}$/.test(wfhType) || !context.workTypes.includes(wfhType)) return;
  const {intervals,total} = review;
  const seed=createHash("sha256").update("hilan-daily-v2:"+context.snapshot.revision).digest();
  const target=550+seed.readUInt32BE(0)%16;
  const duration=target-total;
  let start: number;
  if(!intervals.length)start=511+seed.readUInt32BE(4)%30; // 08:31–09:00
  else{
    const morningEnd=intervals[0]!.start-30;
    const eveningStart=intervals.at(-1)!.end+30;
    if(morningEnd-duration>=481)start=morningEnd-duration; // no earlier than 08:01
    else if(eveningStart+duration<=1439)start=eveningStart; // never crosses midnight
    else return;
  }
  const end=start+duration;
  if(start<0||end>1439||start>=end||intervals.some(i=>start<i.end&&i.start<end))return;
  return {addition:{entry:clock(start),exit:clock(end),type:wfhType},totalMinutes:target};
}
