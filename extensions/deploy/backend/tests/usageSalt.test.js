/**
 * The secret that turns an address and a browser into a fingerprint. It
 * changes every 35 days; the one before is kept 28 more so a visitor who came
 * last month still reads as returning.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { saltsFor, visitorId, _reset } = require('../usageSalt');

const DAY = 24 * 3600 * 1000;
function tenant() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-salt-'));
    return { root, deploy: path.join(root, 'deploy') };
}

test('the same salt on two calls, even after a restart', () => {
    const tp = tenant();
    const a = saltsFor(tp, 0);
    _reset();
    const b = saltsFor(tp, DAY);
    assert.equal(a.current.length, 32);
    assert.ok(a.current.equals(b.current));
    assert.equal(b.old, null);
});

test('rotates at 35 days and keeps the old salt 28 days more', () => {
    const tp = tenant();
    const first = saltsFor(tp, 0).current;
    assert.ok(saltsFor(tp, 34 * DAY).current.equals(first));
    const rotated = saltsFor(tp, 35 * DAY);
    assert.ok(!rotated.current.equals(first));
    assert.ok(rotated.old.equals(first));
    assert.ok(saltsFor(tp, 62 * DAY).old.equals(first));
    assert.equal(saltsFor(tp, 63 * DAY).old, null);
});

test('visitorId is stable, salted and 32 hex chars', () => {
    const s1 = Buffer.alloc(32, 1);
    const s2 = Buffer.alloc(32, 2);
    const id = visitorId(s1, '10.0.0.5', 'Firefox');
    assert.match(id, /^[0-9a-f]{32}$/);
    assert.equal(visitorId(s1, '10.0.0.5', 'Firefox'), id);
    assert.notEqual(visitorId(s2, '10.0.0.5', 'Firefox'), id);
    assert.notEqual(visitorId(s1, '10.0.0.5', 'Chrome'), id);
});

test('the salt file holds no address or browser', () => {
    const tp = tenant();
    const { current } = saltsFor(tp, 0);
    visitorId(current, '10.0.0.5', 'Firefox');
    const text = fs.readFileSync(path.join(tp.deploy, 'stats-salt.json'), 'utf8');
    assert.ok(!text.includes('10.0.0.5') && !text.includes('Firefox'));
});
