/** Read-only review classification. Never estimates or proposes unreported work. */
import { exactSnapshot, reportedIntervals, type ExactSnapshot } from "./hilan-additive.ts";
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
export function recordedMinutes({snapshot, calendar, workTypes}: ReviewContext): number | undefined {
  const checked = exactSnapshot(snapshot.identity, snapshot.rows, snapshot.intervals);
  if (checked.revision !== snapshot.revision) throw Error("Invalid review snapshot");
  if (calendar.date !== snapshot.identity.date || calendar.kind !== "workday" || !calendar.source.trim() ||
      [5, 6].includes(new Date(calendar.date + "T12:00:00Z").getUTCDay())) return;
  const intervals = reportedIntervals(checked).map(i => ({start: minutes(i.entry), end: minutes(i.exit), type: i.type}))
    .sort((a,b) => a.start-b.start);
  if (intervals.some((i,n) => !workTypes.includes(i.type) || !Number.isFinite(i.start+i.end) ||
      i.end <= i.start || (n > 0 && intervals[n-1]!.end > i.start))) return;
  const total = intervals.reduce((sum,i) => sum+i.end-i.start,0);
  return total < 540 ? total : undefined;
}
