import assert from "node:assert/strict";
import test from "node:test";
import {
  exactSnapshot,
  planAppend,
  verifyAppend,
} from "../src/hilan-additive.ts";

const identity = { employee: 27, user: "27001", date: "2026-11-15" };
const instant = (time: string) => `/Date(${Date.parse(`2026-11-15T${time}:00+02:00`)})/`;
const row = (id = "id-a", type = "0", entry = "12:15", exit = "18:07") => ({
  ID: id,
  EmployeeId: 27,
  UserId: "27001",
  ReportDate: instant("00:00"),
  ManualEntry: instant(entry),
  ManualExit: instant(exit),
  Symbol: { First: type, Second: "label" },
  IsReportDeleted: false,
  IsRange: false,
  Comment: "arbitrary comment",
  ClientData: { untouched: true },
});
const dom = (type = "0", entry = "12:15", exit = "18:07") => ({
  entry,
  exit,
  type,
  comment: "arbitrary comment",
});
const desired = { entry: "20:15", exit: "23:25", type: "10" };
const before = () => exactSnapshot(identity, [row(), row()], [dom()]);

test("authoritative identity, identical view deduplication, and duplicate intervals", () => {
  const snapshot = exactSnapshot(identity, [row(), row(), row("id-b")], [dom(), dom()]);
  assert.equal(snapshot.rows.length, 2);
  assert.equal(snapshot.intervals.length, 2);
  assert.deepEqual(
    snapshot.rows.map((r) => r.ID),
    ["id-a", "id-b"],
  );
  assert.throws(
    () => exactSnapshot(identity, [row(), { ...row(), Approval: 2 }], [dom()]),
    /conflicting/,
  );
  for (const mismatch of [
    { EmployeeId: 28 },
    { UserId: "other" },
    { ReportDate: instant("00:00").replace(/\d+/, "0") },
  ])
    assert.throws(
      () => exactSnapshot(identity, [{ ...row(), ...mismatch }], [dom()]),
      /identity|date/,
    );
  assert.throws(
    () => exactSnapshot(identity, [row("a"), row("b", "10")], [dom(), dom()]),
    /multiset/,
  );
  assert.throws(() => exactSnapshot(identity, [row("a"), row("b")], [dom()]), /multiset/);
});

test("timestamps must be exact Jerusalem dates and valid whole-minute times", () => {
  assert.throws(() => exactSnapshot({ ...identity, date: "2026-02-30" }, [], []), /date/);
  for (const value of [
    "/Date(NaN)/",
    "/Date(99999999999999999)/",
    instant("12:15").replace(/\d+/, String(Date.parse("2026-11-15T12:15:01+02:00"))),
    "/Date(0)/",
  ])
    assert.throws(
      () => exactSnapshot(identity, [{ ...row(), ManualEntry: value }], [dom()]),
      /timestamp|date|minute/,
    );
  const summerIdentity = { ...identity, date: "2026-07-01" };
  const stamp = (s: string) => `/Date(${Date.parse(`2026-07-01T${s}:00+03:00`)})/`;
  assert.equal(
    exactSnapshot(
      summerIdentity,
      [
        {
          ...row(),
          ReportDate: stamp("00:00"),
          ManualEntry: stamp("12:15"),
          ManualExit: stamp("18:07"),
        },
      ],
      [dom()],
    ).intervals[0]?.entry,
    "12:15",
  );
});

test("fresh precondition, explicit times, no-op exact tuple, no replacement or deletion", () => {
  const snapshot = before();
  const plan = planAppend(snapshot, before(), desired);
  assert.equal(plan.kind, "append");
  assert.deepEqual(snapshot.rows[0], row());
  assert.equal(
    planAppend(snapshot, before(), { entry: "12:15", exit: "18:07", type: "0" }).kind,
    "noop",
  );
  const changed = exactSnapshot(identity, [{ ...row(), Approval: 2 }], [dom()]);
  assert.throws(() => planAppend(snapshot, changed, desired), /stale/);
  for (const d of [
    { ...desired, entry: "" },
    { ...desired, exit: "24:00" },
    { ...desired, type: "" },
    { ...desired, exit: "00:15" },
  ])
    assert.throws(() => planAppend(snapshot, before(), d), /explicit|overnight/);
});

test("readback preserves the complete original record and exact multiset", () => {
  const snapshot = before();
  const addition = { ...row("id-new", "10", "20:15", "23:25"), Comment: "" };
  const addedDom = { ...desired, comment: "" };
  const after = exactSnapshot(identity, [row(), addition, addition], [dom(), addedDom]);
  assert.equal(verifyAppend(snapshot, after, desired), true);
  assert.equal(verifyAppend(snapshot, before(), desired), false);
  const changed = exactSnapshot(
    identity,
    [{ ...row(), ClientData: {} }, addition],
    [dom(), addedDom],
  );
  assert.equal(verifyAppend(snapshot, changed, desired), false);
  assert.equal(
    verifyAppend(snapshot, exactSnapshot(identity, [addition], [addedDom]), desired),
    false,
  );
  assert.equal(
    verifyAppend(
      snapshot,
      exactSnapshot(identity, [row(), addition, row("extra")], [dom(), addedDom, dom()]),
      desired,
    ),
    false,
  );
});

test("null manual times use original values; arbitrary empty intervals and types survive", () => {
  const original = {
    ...row(),
    ManualEntry: null,
    ManualExit: null,
    OriginalEntry: instant("12:15"),
    OriginalExit: instant("18:07"),
  };
  assert.equal(exactSnapshot(identity, [original], [dom()]).intervals.length, 1);
  const empty = {
    ...row("empty", "opaque-type"),
    ManualEntry: null,
    ManualExit: null,
    Comment: "",
  };
  assert.equal(
    exactSnapshot(identity, [empty], [{ entry: "", exit: "", type: "opaque-type", comment: "" }])
      .rows.length,
    1,
  );
  assert.throws(() => exactSnapshot(identity, [{ ...row(), IsRange: true }], [dom()]), /range/);
});

test("the exact snapshot preserves a blank employee report without a symbol", () => {
  const placeholder: Record<string, unknown> = {
    ...row(),
    ManualEntry: null,
    ManualExit: null,
    OriginalEntry: null,
    OriginalExit: null,
    ManualTotal: null,
  };
  delete placeholder.Symbol;
  delete placeholder.Comment;
  const blank = { entry: "", exit: "", type: "", comment: "" };
  const snapshot = exactSnapshot(identity, [placeholder], [blank]);
  assert.deepEqual(snapshot.rows, [placeholder]);
  assert.deepEqual(snapshot.intervals, [blank]);
  assert.throws(() => planAppend(snapshot, snapshot, desired), /blank employee report/);
  for (const mismatch of [
    { ManualEntry: instant("12:15") },
    { OriginalExit: instant("18:07") },
    { ManualTotal: 60 },
    { Symbol: {} },
    { Comment: "existing comment" },
  ])
    assert.throws(
      () => exactSnapshot(identity, [{ ...placeholder, ...mismatch }], [blank]),
      /Invalid authoritative/,
    );
  const incomplete = { ...placeholder };
  delete incomplete.ManualEntry;
  assert.throws(() => exactSnapshot(identity, [incomplete], [blank]), /Invalid authoritative/);
  assert.throws(
    () => exactSnapshot(identity, [placeholder], [{ ...blank, type: "0" }]),
    /multiset/,
  );
  const addition = row("new", desired.type, desired.entry, desired.exit);
  assert.equal(
    verifyAppend(
      snapshot,
      exactSnapshot(identity, [addition], [dom(desired.type, desired.entry, desired.exit)]),
      desired,
    ),
    false,
  );
});

test("snapshot isolates raw inputs and rejects mutated preconditions", () => {
  const raw = row();
  const snapshot = exactSnapshot(identity, [raw], [dom()]);
  raw.ClientData.untouched = false;
  assert.deepEqual(snapshot.rows[0]?.ClientData, { untouched: true });
  snapshot.rows[0].Approval = 2;
  assert.throws(() => planAppend(snapshot, before(), desired), /stale/);
});

test("first attendance replaces only the zero-ID placeholder and preserves deleted reports", () => {
  const placeholder: Record<string, unknown> = {
    ...row("00000000-0000-0000-0000-000000000000"),
    ManualEntry: null,
    ManualExit: null,
    OriginalEntry: null,
    OriginalExit: null,
    ManualTotal: null,
    Comment: null,
  };
  delete placeholder.Symbol;
  const blank = { entry: "", exit: "", type: "", comment: "" };
  const deleted = { ...row("deleted"), IsReportDeleted: true };
  const before = exactSnapshot(identity, [placeholder, deleted], [blank]);
  const added = { ...row("new", desired.type, desired.entry, desired.exit), Comment: "" };
  const reported = { ...dom(desired.type, desired.entry, desired.exit), comment: "" };
  const after = exactSnapshot(identity, [deleted, added], [reported]);
  assert.equal(planAppend(before, before, desired).kind, "append");
  assert.equal(verifyAppend(before, after, desired), true);
  assert.equal(verifyAppend(before, exactSnapshot(identity, [added], [reported]), desired), false);
  const mixed = exactSnapshot(identity, [placeholder, added], [blank, reported]);
  assert.throws(() => planAppend(mixed, mixed, desired), /blank employee report/);
  assert.equal(verifyAppend(before, mixed, desired), false);
});

test("idempotent exact tuple readback requires full unchanged snapshot", () => {
  const snapshot = before();
  const existing = { entry: "12:15", exit: "18:07", type: "0" };
  assert.equal(verifyAppend(snapshot, before(), existing), true);
  assert.equal(
    verifyAppend(snapshot, exactSnapshot(identity, [{ ...row(), Approval: 2 }], [dom()]), existing),
    false,
  );
  // Same type alone cannot count as an addition; identical tuples with distinct
  // authoritative IDs cannot be silently collapsed during preservation checks.
  assert.equal(
    verifyAppend(snapshot, exactSnapshot(identity, [row(), row("b")], [dom(), dom()]), desired),
    false,
  );
});

test("runtime identity and desired type validation reject coerced identities and control text", () => {
  assert.throws(
    () =>
      exactSnapshot(
        { ...identity, user: 27001 } as unknown as typeof identity,
        [{ ...row(), UserId: 27001 }],
        [dom()],
      ),
    /identity/,
  );
  for (const type of [" ", "\n", "10\r"])
    assert.throws(() => planAppend(before(), before(), { ...desired, type }), /explicit/);
});

test("unsafe nested integer values cannot become authoritative snapshots", () => {
  assert.throws(
    () => exactSnapshot(identity, [{ ...row(), Unknown: { nested: [9007199254740992] } }], [dom()]),
    /Non-JSON|Unsafe/,
  );
  const safe = { ...row(), Unknown: { max: Number.MAX_SAFE_INTEGER, fraction: 1.25 } };
  assert.deepEqual(exactSnapshot(identity, [safe], [dom()]).rows[0], safe);
});
