/**
 * Day files: one record of counters and one list of visitor fingerprints per
 * project and per day, under the project's own folder, kept 13 months and 35
 * days respectively.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const store = require('../usageStore');
const { emptyDay } = require('../usageStats');
const projectStore = require('../projectStore');

function tenant() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-usage-'));
    return { root, deploy: path.join(root, 'deploy') };
}
const ID = 'site-a';

function day(date, visitors) {
    return Object.assign(emptyDay(date), { visitors });
}

test('addDays crosses months and years', () => {
    assert.equal(store.addDays('2026-12-31', 1), '2027-01-01');
    assert.equal(store.addDays('2026-03-01', -1), '2026-02-28');
});

test('statsDir lives inside the project folder', () => {
    const tp = tenant();
    assert.equal(store.statsDir(tp, ID), path.join(projectStore.projectDir(tp, ID), 'stats'));
});

test('writeDay then readDay round-trips; a truncated file reads as null', () => {
    const tp = tenant();
    store.writeDay(tp, ID, day('2026-12-15', 7), ['h1', 'h2']);
    assert.equal(store.readDay(tp, ID, '2026-12-15').visitors, 7);
    fs.writeFileSync(path.join(store.statsDir(tp, ID), 'days', '2026-12-14.json'), '{"date":');
    assert.equal(store.readDay(tp, ID, '2026-12-14'), null);
    assert.equal(store.readDay(tp, ID, '2026-12-13'), null);
});

test('readDays returns present days in date order', () => {
    const tp = tenant();
    for (const d of ['2026-12-15', '2026-12-09', '2026-12-11', '2026-12-08']) store.writeDay(tp, ID, day(d, 1), []);
    assert.deepEqual(store.readDays(tp, ID, '2026-12-15', 7).map((r) => r.date),
        ['2026-12-09', '2026-12-11', '2026-12-15']);
});

test('readVisitors unions the days before endDate, endDate excluded', () => {
    const tp = tenant();
    store.writeDay(tp, ID, day('2026-12-15', 1), ['today']);
    store.writeDay(tp, ID, day('2026-12-14', 1), ['d1']);
    store.writeDay(tp, ID, day('2026-11-17', 1), ['d28']);
    store.writeDay(tp, ID, day('2026-11-16', 1), ['d29']);
    assert.deepEqual([...store.readVisitors(tp, ID, '2026-12-15', 28)].sort(), ['d1', 'd28']);
});

test('purge keeps 35 days of fingerprints and 396 days of records', () => {
    const tp = tenant();
    for (const d of ['2026-11-09', '2026-11-10', '2025-11-13', '2025-11-14']) store.writeDay(tp, ID, day(d, 1), ['x']);
    store.purge(tp, ID, '2026-12-15');
    const dir = store.statsDir(tp, ID);
    assert.equal(fs.existsSync(path.join(dir, 'visitors', '2026-11-09.json')), false);
    assert.equal(fs.existsSync(path.join(dir, 'visitors', '2026-11-10.json')), true);
    assert.equal(fs.existsSync(path.join(dir, 'days', '2025-11-13.json')), false);
    assert.equal(fs.existsSync(path.join(dir, 'days', '2025-11-14.json')), true);
});

test('purge and reads on a project with no stats do not throw', () => {
    const tp = tenant();
    store.purge(tp, ID, '2026-12-15');
    assert.deepEqual(store.readDays(tp, ID, '2026-12-15', 30), []);
    assert.equal(store.readVisitors(tp, ID, '2026-12-15', 28).size, 0);
});

test('diskMb ignores the stats folder', () => {
    const tp = tenant();
    const dir = projectStore.projectDir(tp, ID);
    fs.mkdirSync(path.join(dir, 'current'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'current', 'a.bin'), Buffer.alloc(1024 * 1024));
    store.writeDay(tp, ID, day('2026-12-15', 1), []);
    fs.writeFileSync(path.join(store.statsDir(tp, ID), 'big.bin'), Buffer.alloc(3 * 1024 * 1024));
    assert.equal(store.diskMb(tp, ID), 1);
});
