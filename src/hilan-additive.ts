/** Pure, offline ADD preconditions. This module never submits provider requests.
 * Raw RowData must come from the selected employee/day, and DOM observations
 * from a separate complete parse of that same selection. Never use DOM rgi as ID.
 */
import { createHash } from "node:crypto";

export interface DayIdentity {
  employee: number;
  user: string;
  date: string;
}
export interface Interval {
  entry: string;
  exit: string;
  type: string;
  comment: string;
}
export interface Addition {
  entry: string;
  exit: string;
  type: string;
}
export interface ExactSnapshot {
  identity: DayIdentity;
  rows: Record<string, unknown>[];
  intervals: Interval[];
  revision: string;
}
const local = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Jerusalem",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
function validDate(day: string): boolean {
  return (
    /^20\d{2}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}
function canonical(value: unknown): string {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" &&
      Number.isFinite(value) &&
      (!Number.isInteger(value) || Number.isSafeInteger(value)))
  )
    return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  throw Error("Non-JSON snapshot field");
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || Array.isArray(value) || typeof value !== "object")
    throw Error("Invalid authoritative record");
  return value as Record<string, unknown>;
}
function text(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length > 4096 ||
    Array.from(value).some((c) => c.charCodeAt(0) < 32 && ![9, 10, 13].includes(c.charCodeAt(0)))
  )
    throw Error("Invalid authoritative field");
  return value;
}
function timestamp(value: unknown, day: string): string {
  const match = typeof value === "string" && /^\/Date\((-?\d+)\)\/$/.exec(value);
  if (!match) throw Error("Invalid timestamp");
  const ms = Number(match[1]);
  if (!Number.isSafeInteger(ms) || !Number.isFinite(new Date(ms).getTime()))
    throw Error("Invalid timestamp");
  const parts = Object.fromEntries(local.formatToParts(ms).map((p) => [p.type, p.value]));
  if (`${parts.year}-${parts.month}-${parts.day}` !== day) throw Error("Timestamp date mismatch");
  if (parts.second !== "00" || ms % 60000 !== 0) throw Error("Timestamp must use whole minutes");
  return `${parts.hour}:${parts.minute}`;
}
function interval(row: Record<string, unknown>, day: string): Interval {
  const time = (manual: string, original: string) => {
    const value = row[manual] ?? row[original];
    return value === null || value === undefined ? "" : timestamp(value, day);
  };
  const comment = row.Comment == null ? "" : text(row.Comment);
  // Hilan can send an empty employee row alongside a separate system report.
  const blankReport =
    row.Symbol == null &&
    comment === "" &&
    ["ManualEntry", "ManualExit", "OriginalEntry", "OriginalExit", "ManualTotal"].every(
      (field) => row[field] === null,
    );
  return {
    entry: time("ManualEntry", "OriginalEntry"),
    exit: time("ManualExit", "OriginalExit"),
    type: blankReport ? "" : text(object(row.Symbol).First),
    comment,
  };
}
export function hasBlankEmployeeReport(snapshot: ExactSnapshot): boolean {
  return snapshot.rows.some((row) => row.IsReportDeleted === false && row.Symbol == null);
}
const emptyReportId = "00000000-0000-0000-0000-000000000000";

/** The zero GUID is Hilan's unpersisted first-report row. */
export function hasFirstReportPlaceholder(snapshot: ExactSnapshot): boolean {
  const [row, ...others] = snapshot.rows.filter((item) => item.IsReportDeleted === false);
  return row?.ID === emptyReportId && row.Symbol == null && others.length === 0;
}

export function reportedIntervals(snapshot: ExactSnapshot): Interval[] {
  return hasFirstReportPlaceholder(snapshot) ? [] : snapshot.intervals;
}

export type FirstReportClassification = "automatic_vacation" | "unreported";

export function classifyHilanGridDay(
  grid: unknown,
  date: string,
): FirstReportClassification | "leave" | "unknown" {
  const days = (grid as { days?: unknown } | null)?.days;
  const rows = Array.isArray(days)
    ? days.filter((row) => (row as { date?: unknown } | null)?.date === date)
    : [];
  if (rows.length !== 1) return "unknown";
  const row = rows[0] as Record<string, unknown>;
  const type =
    typeof row.attendance_type === "string" ? row.attendance_type.trim().toLowerCase() : "";
  if (
    row.has_error === false &&
    ["vacation", "חופשה", "sick leave", "מחלה", "מילואים"].includes(type)
  ) {
    if (row.source !== "system_auto_fill") return "leave";
    return ["vacation", "חופשה"].includes(type) ? "automatic_vacation" : "unknown";
  }
  if (row.source === "unreported" && !row.entry_time && !row.exit_time && !type)
    return "unreported";
  return "unknown";
}

export class HilanFirstReportClassificationError extends Error {
  readonly unavailable: boolean;
  constructor(unavailable: boolean) {
    super("Hilan day classification changed or is unavailable");
    this.unavailable = unavailable;
  }
}
function multiset(intervals: Interval[]): string {
  return canonical(intervals.map((i) => canonical([i.entry, i.exit, i.type, i.comment])).sort());
}
/** Deduplicate only equal records sharing the same authoritative object ID.
 * Duplicate tuples with distinct IDs remain distinct; no DOM-to-ID positioning.
 * Unknown/range shapes fail closed until represented by the backend contract.
 */
export function exactSnapshot(
  identity: DayIdentity,
  raw: unknown[],
  dom: Interval[],
): ExactSnapshot {
  if (!validDate(identity.date)) throw Error("Invalid date");
  if (
    !Number.isSafeInteger(identity.employee) ||
    identity.employee <= 0 ||
    typeof identity.user !== "string" ||
    !/^\d+$/.test(identity.user)
  )
    throw Error("Invalid identity");
  if (raw.length > 1000 || dom.length > 1000) throw Error("Snapshot exceeds bounds");
  const byId = new Map<string, Record<string, unknown>>();
  for (const value of raw) {
    // Clone to isolate the precondition from mutations by a transport or caller.
    const row = object(JSON.parse(canonical(object(value))));
    const id = text(row.ID);
    if (!id || row.EmployeeId !== identity.employee || row.UserId !== identity.user)
      throw Error("Authoritative identity mismatch");
    if (timestamp(row.ReportDate, identity.date) !== "00:00")
      throw Error("Report date must be local midnight");
    if (row.IsRange !== false) throw Error("Unsupported range record");
    if (typeof row.IsReportDeleted !== "boolean") throw Error("Missing deletion status");
    const previous = byId.get(id);
    if (previous && canonical(previous) !== canonical(row))
      throw Error("Same-ID conflicting records");
    byId.set(id, row);
  }
  const rows = [...byId.values()].sort((a, b) => String(a.ID).localeCompare(String(b.ID)));
  const intervals = rows
    .filter((r) => r.IsReportDeleted === false)
    .map((r) => interval(r, identity.date));
  for (const observation of dom) {
    for (const value of Object.values(observation)) text(value);
    for (const value of [observation.entry, observation.exit])
      if (value !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw Error("Invalid DOM time");
  }
  if (multiset(intervals) !== multiset(dom))
    throw Error("Authoritative/DOM interval multiset mismatch");
  const snapshot = { identity: { ...identity }, rows, intervals };
  return { ...snapshot, revision: createHash("sha256").update(canonical(snapshot)).digest("hex") };
}
function validateAddition(desired: Addition): void {
  if (
    ![desired.entry, desired.exit].every(
      (v) => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v),
    ) ||
    typeof desired.type !== "string" ||
    !desired.type.trim() ||
    Array.from(desired.type).some((c) => c.charCodeAt(0) < 32) ||
    desired.type.length > 32
  )
    throw Error("ADD requires explicit entry, exit and type");
  if (desired.exit < desired.entry) throw Error("Unsupported overnight addition");
}
export function planAppend(
  expected: ExactSnapshot,
  fresh: ExactSnapshot,
  desired: Addition,
): { kind: "noop" | "append"; revision: string; desired: Addition } {
  validateAddition(desired);
  // Recompute to catch caller mutation as well as provider changes.
  const checked = exactSnapshot(fresh.identity, fresh.rows, fresh.intervals);
  const prior = exactSnapshot(expected.identity, expected.rows, expected.intervals);
  if (
    prior.revision !== expected.revision ||
    checked.revision !== fresh.revision ||
    checked.revision !== expected.revision
  )
    throw Error("ADD stale snapshot");
  if (hasBlankEmployeeReport(checked) && !hasFirstReportPlaceholder(checked))
    throw Error("ADD unavailable for a blank employee report");
  const exists = fresh.intervals.some(
    (i) => i.entry === desired.entry && i.exit === desired.exit && i.type === desired.type,
  );
  return { kind: exists ? "noop" : "append", revision: checked.revision, desired: { ...desired } };
}
/** Only one extra object, every original object's complete data unchanged.
 * A transport success is insufficient. Uncertain retries may read, never resend.
 */
export function verifyAppend(
  before: ExactSnapshot,
  after: ExactSnapshot,
  desired: Addition,
): boolean {
  validateAddition(desired);
  return verifyAdditionalRecord(before, after, desired, hasFirstReportPlaceholder(before));
}
function verifyAdditionalRecord(
  before: ExactSnapshot,
  after: ExactSnapshot,
  desired: Addition,
  firstReport = false,
): boolean {
  const old = exactSnapshot(before.identity, before.rows, before.intervals);
  const current = exactSnapshot(after.identity, after.rows, after.intervals);
  if (
    old.revision !== before.revision ||
    current.revision !== after.revision ||
    canonical(before.identity) !== canonical(after.identity)
  )
    return false;
  if (firstReport && after.rows.some((r) => r.ID === emptyReportId)) return false;
  const originals = new Map(
    before.rows
      .filter((r) => !firstReport || r.ID !== emptyReportId)
      .map((r) => [r.ID, canonical(r)]),
  );
  for (const row of after.rows)
    if (originals.has(row.ID) && originals.get(row.ID) !== canonical(row)) return false;
  if (![...originals.keys()].every((id) => after.rows.some((row) => row.ID === id))) return false;
  const exists = before.intervals.some(
    (i) => i.entry === desired.entry && i.exit === desired.exit && i.type === desired.type,
  );
  if (exists) return before.revision === after.revision;
  const added = after.rows.filter((r) => !originals.has(r.ID));
  if (added.length !== 1 || added[0]?.IsReportDeleted !== false) return false;
  const i = interval(added[0], after.identity.date);
  return (
    i.entry === desired.entry &&
    i.exit === desired.exit &&
    i.type === desired.type &&
    i.comment === ""
  );
}

/** Type-only whole-day leave is separate from timed ADD. Only an empty active
 * day is unambiguous; deleted authoritative records remain preserved. */
export function planLeave(expected: ExactSnapshot, fresh: ExactSnapshot, type: string): Addition {
  if (!/^\d{1,10}$/.test(type)) throw Error("Invalid leave type");
  const prior = exactSnapshot(expected.identity, expected.rows, expected.intervals);
  const current = exactSnapshot(fresh.identity, fresh.rows, fresh.intervals);
  if (
    prior.revision !== expected.revision ||
    current.revision !== fresh.revision ||
    prior.revision !== current.revision
  )
    throw Error("Leave stale snapshot");
  if (prior.intervals.length) throw Error("Whole-day leave requires empty active day");
  return { entry: "", exit: "", type };
}
export function verifyLeave(before: ExactSnapshot, after: ExactSnapshot, type: string): boolean {
  return verifyAdditionalRecord(before, after, planLeave(before, before, type));
}

export interface AdditiveBackend {
  read(identity: DayIdentity): Promise<ExactSnapshot>;
  /** Must select and revalidate revision immediately before its single append.
   * Never route through legacy update/delete/replace helpers or retry a save.
   */
  append(identity: DayIdentity, desired: Addition, revision: string): Promise<void>;
}
