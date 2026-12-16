/**
 * What the card and the Performance table show: 7- and 30-day figures, the
 * week-on-week trend, and the verdict that names the dead weight.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { summarize } = require('../usageSummary');
const { emptyDay } = require('../usageStats');
const { addDays } = require('../usageStore');

const TODAY = '2026-12-15';
const ago = (n) => new Date(Date.parse(TODAY + 'T12:00:00Z') - n * 86400e3).toISOString();

// One record per day for `count` days ending today; `fill(i)` sets fields, i = days ago.
function days(count, fill) {
    const out = [];
    for (let i = count - 1; i >= 0; i--) out.push(Object.assign(emptyDay(addDays(TODAY, -i)), fill ? fill(i) : {}));
    return out;
}

test('fewer than 7 days of data is new', () => {
    assert.equal(summarize(days(3), TODAY, ago(3), false).verdict, 'new');
});

test('no visitor in 30 days on a site published 40 days ago is unused', () => {
    assert.equal(summarize(days(30), TODAY, ago(40), false).verdict, 'unused');
});

test('deployedAt as stored (milliseconds) is understood', () => {
    assert.equal(summarize(days(30), TODAY, Date.parse(ago(40)), false).verdict, 'unused');
});

test('no visitor in 30 days on a site published 10 days ago is active', () => {
    assert.equal(summarize(days(30), TODAY, ago(10), false).verdict, 'active');
});

test('a halving week is declining, trend down', () => {
    // prev week: 20 visitors on one day; this week: 9.
    const u = summarize(days(14, (i) => ({ visitors: i === 10 ? 20 : i === 2 ? 9 : 0 })), TODAY, ago(40), false);
    assert.deepEqual([u.verdict, u.trend, u.trendPct, u.visitors7, u.visitorsPrev7], ['declining', 'down', -55, 9, 20]);
});

test('a drop from fewer than 10 visitors is not declining', () => {
    const u = summarize(days(14, (i) => ({ visitors: i === 10 ? 8 : i === 2 ? 1 : 0 })), TODAY, ago(40), false);
    assert.equal(u.verdict, 'active');
});

test('a 4 % change is flat; no previous week gives no trend', () => {
    const flat = summarize(days(14, (i) => ({ visitors: i === 10 ? 100 : i === 2 ? 104 : 0 })), TODAY, ago(40), false);
    assert.deepEqual([flat.trend, flat.trendPct], ['flat', 4]);
    const none = summarize(days(14, (i) => ({ visitors: i === 2 ? 5 : 0 })), TODAY, ago(40), false);
    assert.deepEqual([none.trend, none.trendPct], [null, null]);
    const up = summarize(days(14, (i) => ({ visitors: i === 10 ? 100 : i === 2 ? 105 : 0 })), TODAY, ago(40), false);
    assert.equal(up.trend, 'up');
});

test('goal figures are null without a goal', () => {
    const u = summarize(days(7, () => ({ goalVisits: 2 })), TODAY, ago(40), false);
    assert.deepEqual([u.goalVisits7, u.goalVisits30], [null, null]);
    const g = summarize(days(7, () => ({ goalVisits: 2 })), TODAY, ago(40), true);
    assert.deepEqual([g.goalVisits7, g.goalVisits30], [14, 14]);
});

test('availability to one decimal, null without probes', () => {
    const u = summarize(days(7, (i) => ({ probes: i === 0 ? { ok: 999, fail: 1 } : { ok: 0, fail: 0 } })), TODAY, ago(40), false);
    assert.equal(u.availability7, 99.9);
    assert.equal(summarize(days(7), TODAY, ago(40), false).availability7, null);
});

test('returning and bounce rates', () => {
    const u = summarize(days(30, (i) => (i === 0 ? { visitors: 10, returningVisitors: 4, visits: 10, bounces: 4 } : {})),
        TODAY, ago(40), false);
    assert.deepEqual([u.returningPct, u.bouncePct30, u.visitors30], [40, 40, 10]);
    const none = summarize(days(7), TODAY, ago(40), false);
    assert.deepEqual([none.returningPct, none.bouncePct30], [null, null]);
});

test('disk comes from the latest day that has one', () => {
    const u = summarize(days(7, (i) => ({ diskMb: i === 0 ? 0 : i === 1 ? 12.5 : 3 })), TODAY, ago(40), false);
    assert.equal(u.diskMb, 12.5);
});
