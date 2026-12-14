import assert from "node:assert/strict";
import test from "node:test";
import { exactSnapshot } from "../src/hilan-additive.ts";
import {
  reviewDate,
  recordedMinutes,
  suggestedAddition,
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
    snapshot,
    calendar: { date: day, kind: "workday", source: "fake employer calendar" },
    workTypes: ["0", "10"],
  };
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
test("a short day returns recorded minutes only; no hours are invented", () => {
  assert.equal(recordedMinutes(context()),0);
  assert.equal(recordedMinutes(context(undefined, [["10:20", "17:40"]])),440);
  assert.equal(recordedMinutes(context(undefined, [["09:00","10:00"],["13:00","17:00","10"]])),300);
});
test("full workdays, non-work types, ambiguous rows and non-workdays stay quiet", () => {
  const cases = [
    context(undefined, [["09:00", "18:00"]]),
    context(undefined, [["", "", "2"]]),
    context(undefined, [["09:00", "10:00", "99"]]),
    context(undefined, [["10:00", "09:00"]]),
    context(undefined, [["09:00", "12:00"],["11:00", "13:00"]]),
    context("2026-11-14"),
  ];
  const unknown=context(); unknown.calendar.kind="unknown"; cases.push(unknown);
  const holiday=context(); holiday.calendar.kind="holiday"; cases.push(holiday);
  const wrong=context(); wrong.calendar.date="2026-11-15"; cases.push(wrong);
  for(const c of cases)assert.equal(recordedMinutes(c),undefined);
});
test("a changed fingerprint is rejected", () => {
  const c=context();
  c.snapshot.revision="0".repeat(64);
  assert.throws(()=>recordedMinutes(c),/snapshot/);
});

test("suggestions are stable for identical snapshots and fit the original empty-day window", () => {
  const c=context();
  const plan=suggestedAddition(c,"10")!;
  assert.deepEqual(plan,suggestedAddition(context(),"10"));
  assert(plan.addition.entry>="08:31" && plan.addition.entry<="09:00");
  assert(plan.totalMinutes>=550 && plan.totalMinutes<=565);
  assert.equal(plan.addition.type,"10");
});
test("a short-day suggestion never overlaps existing reports or crosses midnight", () => {
  const c=context(undefined,[["10:20","13:20"],["14:00","17:40"]]);
  const plan=suggestedAddition(c,"10")!;
  assert(plan.addition.exit<="09:50"||plan.addition.entry>="18:10");
  assert(plan.addition.exit<="23:59");
  assert.equal(suggestedAddition(context(undefined,[["08:00","08:20"],["18:00","23:00"]]),"10"),undefined);
  assert.equal(suggestedAddition(context(undefined,[["09:00","12:00"],["11:00","13:00"]]),"10"),undefined);
  assert.equal(suggestedAddition(c,"99"),undefined);
});
