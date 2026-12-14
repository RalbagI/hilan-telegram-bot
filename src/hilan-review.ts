/** Offline proposal planning only. No send, callback or attendance-write authority.
 * The caller must supply maintained exact-date employer/work-calendar evidence
 * and live type codes. Unknown eligibility fails closed. A proposal is not work.
 */
import { createHash, randomInt } from "node:crypto";
type AssistantStore = {database:{exec(sql:string):void}; get<T>(key:string):T|undefined; set(key:string,value:unknown):void};
import {
  exactSnapshot,
  reportedIntervals,
  type ExactSnapshot,
  type FirstReportClassification,
  type Addition,
} from "./hilan-additive.ts";
export interface ReviewContext {
  scope: string;
  actionScope: string;
  snapshot: ExactSnapshot;
  calendar: { date: string; kind: "workday" | "holiday" | "unknown"; source: string };
  workTypes: string[];
  leaveTypes: string[];
  wfhType: string;
  firstReport?: FirstReportClassification;
}
export interface ReviewProposal {
  key: string;
  scope: string;
  actionScope: string;
  date: string;
  expectedRevision: string;
  addition: Addition;
  totalMinutes: number;
  calendarSource: string;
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
const clock = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
/** Inclusive secure samples, injected only for offline deterministic tests. */
export function proposeReview(
  store: AssistantStore,
  context: ReviewContext,
  sample: (min: number, max: number) => number = (min, max) => randomInt(min, max + 1),
): ReviewProposal | undefined {
  const { snapshot, calendar } = context;
  const checked = exactSnapshot(snapshot.identity, snapshot.rows, snapshot.intervals);
  if (checked.revision !== snapshot.revision) throw Error("Invalid proposal snapshot");
  if (!context.scope || !context.actionScope) throw Error("Missing proposal scope");
  if (
    calendar.date !== snapshot.identity.date ||
    calendar.kind !== "workday" ||
    !calendar.source.trim()
  )
    return;
  if ([5, 6].includes(new Date(`${calendar.date}T12:00:00Z`).getUTCDay())) return;
  if (!context.workTypes.includes(context.wfhType) || !/^\d{1,10}$/.test(context.wfhType)) return;
  const reported = reportedIntervals(checked);
  if (
    reported.some((i) => context.leaveTypes.includes(i.type) || !context.workTypes.includes(i.type))
  )
    return;
  const intervals = reported
    .map((i) => ({ start: minutes(i.entry), end: minutes(i.exit) }))
    .sort((a, b) => a.start - b.start);
  if (
    intervals.some(
      (i, n) =>
        !Number.isFinite(i.start + i.end) ||
        i.end <= i.start ||
        (n > 0 && intervals[n - 1]!.end > i.start),
    )
  )
    return;
  const total = intervals.reduce((sum, i) => sum + i.end - i.start, 0);
  if (total >= 540) return;
  const key = `hilan-review:${createHash("sha256")
    .update(
      JSON.stringify([
        context.scope,
        context.actionScope,
        snapshot.identity,
        snapshot.revision,
        ...(context.firstReport ? [context.firstReport] : []),
      ]),
    )
    .digest("hex")}`;
  // Serialize first-sampling across instances. There are no asynchronous calls
  // inside this transaction and no provider effects before/after it.
  store.database.exec("BEGIN IMMEDIATE");
  try {
    const existing = store.get<ReviewProposal | { unavailable: true; targetMinutes: number }>(key);
    if (existing !== undefined) {
      store.database.exec("COMMIT");
      // Type lookup is live evidence, not part of the day fingerprint. Never
      // apply an old code after its work-from-home mapping has changed.
      return "addition" in existing && existing.addition.type === context.wfhType
        ? existing
        : undefined;
    }
    const bounded = (min: number, max: number) => {
      const n = sample(min, max);
      if (!Number.isInteger(n) || n < min || n > max) throw Error("Random sample out of bounds");
      return n;
    };
    const target = bounded(550, 565),
      deficit = target - total;
    let start: number;
    if (!intervals.length) start = bounded(511, 540);
    else {
      const morningEnd = intervals[0]!.start - 30;
      const eveningStart = intervals.at(-1)!.end + 30;
      if (morningEnd - deficit >= 481) start = morningEnd - deficit;
      else if (eveningStart + deficit <= 1439) start = eveningStart;
      else {
        // Persist the sampled no-slot outcome as well. A retry cannot draw a
        // smaller target that would silently change this exact-date decision.
        store.set(key, { unavailable: true, targetMinutes: target });
        store.database.exec("COMMIT");
        return;
      }
    }
    const proposal: ReviewProposal = {
      key,
      scope: context.scope,
      actionScope: context.actionScope,
      date: snapshot.identity.date,
      expectedRevision: snapshot.revision,
      addition: { entry: clock(start), exit: clock(start + deficit), type: context.wfhType },
      totalMinutes: target,
      calendarSource: calendar.source,
    };
    store.set(key, proposal);
    store.database.exec("COMMIT");
    return proposal;
  } catch (error) {
    store.database.exec("ROLLBACK");
    throw error;
  }
}
