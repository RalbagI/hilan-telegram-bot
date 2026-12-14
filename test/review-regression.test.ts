import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store as AssistantStore } from "../src/store.mjs";
import { exactSnapshot } from "../src/hilan-additive.ts";
import {
  reviewDate,
  proposeReview,
  type ReviewContext,
} from "../src/hilan-review.ts";
function context(day = "2026-11-16", times: string[][] = []): ReviewContext {
  const stamp = (t: string) => `/Date(${Date.parse(`${day}T${t}:00+02:00`)})/`;
  const intervals = times.map(([entry, exit, type = "0"]) => ({
    entry: entry!,
    exit: exit!,
    type,
    comment: "",
  }));
  const snapshot = exactSnapshot(
    { employee: 27, user: "27001", date: day },
    intervals.map((i, n) => ({
      ID: String(n),
      EmployeeId: 27,
      UserId: "27001",
      ReportDate: stamp("00:00"),
      ManualEntry: i.entry ? stamp(i.entry) : null,
      ManualExit: i.exit ? stamp(i.exit) : null,
      Symbol: { First: i.type },
      IsRange: false,
      IsReportDeleted: false,
    })),
    intervals,
  );
  return {
    scope: "forum:-1:2",
    actionScope: "approved-scope",
    snapshot,
    calendar: { date: day, kind: "workday", source: "fake employer calendar" },
    workTypes: ["0", "10"],
    leaveTypes: ["2", "3"],
    wfhType: "10",
  };
}
function fixture(t: test.TestContext) {
  const root = mkdtempSync(path.join(os.tmpdir(), "hilan-review-"));
  const stores: AssistantStore[] = [];
  const open = () => {
    const s = new AssistantStore(path.join(root, "state"), path.join(root, "state.key"));
    stores.push(s);
    return s;
  };
  t.after(() => {
    stores.forEach((s) => s.close());
    rmSync(root, { recursive: true, force: true });
  });
  return { store: open(), open };
}
test("previous calendar date uses Jerusalem, weekdays, DST and year boundary", () => {
  assert.equal(reviewDate(new Date("2026-11-17T08:00:00Z")), "2026-11-16");
  assert.equal(reviewDate(new Date("2026-11-15T08:00:00Z")), undefined);
  assert.equal(reviewDate(new Date("2026-11-14T08:00:00Z")), undefined);
  assert.equal(reviewDate(new Date("2027-01-01T08:00:00Z")), "2026-12-31");
  assert.equal(reviewDate(new Date("2026-03-27T07:00:00Z")), "2026-03-26");
  assert.equal(reviewDate(new Date("2026-10-26T08:00:00Z")), "2026-10-25");
  assert.equal(reviewDate(new Date("2026-11-16T22:30:00Z")), "2026-11-16");
});
test("missing hours random bounds sampled once across process restart", (t) => {
  const f = fixture(t);
  for (const edge of [0, 1]) {
    let samples = 0;
    const c = context();
    c.actionScope += edge;
    const a = proposeReview(f.store, c, (_min, max) => {
      samples++;
      return edge ? max : _min;
    });
    assert.ok(a);
    assert.equal(a.totalMinutes, edge ? 565 : 550);
    assert.equal(a.addition.entry, edge ? "09:00" : "08:31");
    const b = proposeReview(f.open(), c, () => {
      throw Error("resampled");
    });
    assert.deepEqual(b, a);
    assert.equal(samples, 2);
  }
});
test("short days preserve all intervals; morning or evening has 30min gap", (t) => {
  const f = fixture(t);
  const a = proposeReview(f.store, context(undefined, [["10:20", "17:40"]]), (min) => min)!;
  assert.equal(a.addition.entry, "18:10");
  assert.equal(a.addition.exit, "20:00");
  assert.equal(a.totalMinutes, 550);
  const c = context(undefined, [["12:00", "19:20"]]);
  const b = proposeReview(f.store, c, (_min, max) => max)!;
  assert.equal(b.addition.exit, "11:30");
  assert.equal(b.addition.entry, "09:25");
  assert.equal(c.snapshot.intervals.length, 1);
});
test("540 minutes, leave, unknown calendar/types, weekends and ambiguous intervals stay quiet", (t) => {
  const f = fixture(t);
  const cases = [
    context(undefined, [["09:00", "18:00"]]),
    context(undefined, [["09:00", "18:01"]]),
    context(undefined, [["", "", "2"]]),
    context(undefined, [["09:00", "10:00", "99"]]),
    context(undefined, [["10:00", "09:00"]]),
    context(undefined, [
      ["09:00", "12:00"],
      ["11:00", "13:00"],
    ]),
    context("2026-11-14"),
  ];
  const unknown = context();
  unknown.calendar.kind = "unknown";
  cases.push(unknown);
  const holiday = context();
  holiday.calendar.kind = "holiday";
  cases.push(holiday);
  const wrong = context();
  wrong.calendar.date = "2026-11-15";
  cases.push(wrong);
  for (const c of cases)
    assert.equal(
      proposeReview(f.store, c, () => {
        throw Error("must not sample");
      }),
      undefined,
    );
});
test("different snapshot has different stable proposal key; changed fingerprint rejected", (t) => {
  const f = fixture(t),
    c = context();
  const a = proposeReview(f.store, c, (min) => min)!;
  const b = proposeReview(f.store, context(undefined, [["10:20", "17:40"]]), (min) => min)!;
  assert.notEqual(a.key, b.key);
  c.snapshot.revision = "0".repeat(64);
  assert.throws(() => proposeReview(f.store, c, (min) => min), /snapshot/);
});

test("no-slot decision persists without resampling after restart", (t) => {
  const f = fixture(t),
    c = context(undefined, [
      ["08:00", "08:20"],
      ["18:00", "23:00"],
    ]);
  let draws = 0;
  assert.equal(
    proposeReview(f.store, c, (min) => {
      draws++;
      return min;
    }),
    undefined,
  );
  assert.equal(draws, 1);
  assert.equal(
    proposeReview(f.open(), c, () => {
      throw Error("resampled no-slot");
    }),
    undefined,
  );
});
test("live WFH type mapping drift invalidates cached proposal without resampling", (t) => {
  const f = fixture(t),
    c = context();
  const original = proposeReview(f.store, c, (min) => min)!;
  c.wfhType = "11";
  c.workTypes = ["0", "11"];
  assert.equal(
    proposeReview(f.open(), c, () => {
      throw Error("resampled drift");
    }),
    undefined,
  );
  c.wfhType = "10";
  c.workTypes = ["0", "10"];
  assert.deepEqual(
    proposeReview(f.open(), c, () => {
      throw Error("resampled restore");
    }),
    original,
  );
});
