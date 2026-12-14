import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isWorkday } from '../src/calendar.mjs';
import data from '../src/data/israel-yomtov.json' with { type:'json' };

test('calendar uses the Israeli festival dates, not diaspora second days or eve dates',()=>{
  assert.equal(isWorkday('2027-04-21'),true); // Festival eve.
  assert.equal(isWorkday('2027-04-22'),false); // Pesach I.
  assert.equal(isWorkday('2027-04-23'),false); // Friday.
  assert.equal(isWorkday('2027-04-28'),false); // Pesach VII.
  assert.equal(isWorkday('2027-04-29'),true); // No Pesach VIII in Israel.
  assert.equal(isWorkday('2027-06-12'),false); // Saturday.
});
test('invalid and unsupported dates never qualify for an automatic review',()=>{
  for(const date of [null,20270422,'2020-02-30','2036-01-02','2019-12-31','2027-4-04','invalid'])
    assert.equal(isWorkday(date),false);
  assert.equal(isWorkday('2020-01-01'),true);
  assert.equal(isWorkday('2035-12-31'),true);
});
test('bundled holiday list is sorted and complete for the supported years',()=>{
  assert.equal(data.region,'Israel');
  assert.equal(data.license,'CC BY 4.0');
  assert.deepEqual(data.dates,[...new Set(data.dates)].sort());
  for(let year=2020;year<=2035;year++){
    assert.equal(data.dates.filter(d=>d.startsWith(year+'-')).length,8);
  }
});
