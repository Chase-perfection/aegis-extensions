'use strict';

const test = require('node:test');
const assert = require('node:assert');
const { createPool } = require('../build/accountPool');

test('borrow returns a slot immediately while capacity remains', async () => {
    const pool = createPool(['a', 'b', 'c']);
    const a = await pool.borrow();
    const b = await pool.borrow();
    assert.notStrictEqual(a, b);
    assert.strictEqual(pool.freeCount(), 1);
});

test('a 4th borrow on a pool of 3 queues instead of resolving', async () => {
    const pool = createPool(['a', 'b', 'c']);
    await pool.borrow(); await pool.borrow(); await pool.borrow();
    assert.strictEqual(pool.freeCount(), 0);

    let resolved = false;
    const p = pool.borrow().then((acct) => { resolved = true; return acct; });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(resolved, false, 'must not hand out a 4th slot from a pool of 3');
    assert.strictEqual(pool.waitingCount(), 1);

    pool.release('a');
    const acct = await p;
    assert.strictEqual(resolved, true);
    assert.strictEqual(acct, 'a', 'the queued borrower must receive the released slot, not a stale one');
});

test('release with no waiters returns the slot to the free list, not silently dropped', async () => {
    const pool = createPool(['a', 'b']);
    const x = await pool.borrow();
    assert.strictEqual(pool.freeCount(), 1);
    pool.release(x);
    assert.strictEqual(pool.freeCount(), 2, 'released slot must become borrowable again');
    const y = await pool.borrow();
    assert.ok(['a', 'b'].includes(y));
});

test('waiters are served in FIFO order, not LIFO', async () => {
    const pool = createPool(['a']);
    const held = await pool.borrow();
    const order = [];
    const p1 = pool.borrow().then((acct) => { order.push('first'); return acct; });
    const p2 = pool.borrow().then((acct) => { order.push('second'); return acct; });
    await new Promise((r) => setImmediate(r));

    pool.release(held);
    const gotP1 = await p1;
    assert.deepStrictEqual(order, ['first'], 'the earlier waiter must be served first');

    pool.release(gotP1);
    await p2;
    assert.deepStrictEqual(order, ['first', 'second']);
});

test('a quarantined slot is never handed out again, and restore puts it back', async () => {
    const pool = createPool(['a', 'b']);
    const a = await pool.borrow();
    pool.quarantine(a, 'Windows error 1326');
    pool.release(a);
    assert.strictEqual(pool.freeCount(), 1, 'the quarantined slot must not return to the free list');

    const b = await pool.borrow();
    assert.strictEqual(b, 'b');
    const waiting = pool.borrow();
    pool.restore('a');
    assert.strictEqual(await waiting, 'a', 'a restored slot goes to whoever is waiting');
    assert.deepStrictEqual(pool.health().map((h) => [h.account, h.ok]), [['a', true], ['b', null]]);
});

test('when every slot is quarantined, borrow refuses at once and waiters are refused, not hung', async () => {
    const pool = createPool(['a', 'b']);
    const a = await pool.borrow();
    const b = await pool.borrow();
    const waiting = pool.borrow();
    pool.quarantine(a, 'error 5');
    pool.release(a);
    pool.quarantine(b, 'error 1326');
    pool.release(b);

    await assert.rejects(waiting, (e) => e.code === 'sandbox_unavailable' && /a: error 5; b: error 1326/.test(e.message));
    await assert.rejects(pool.borrow(), (e) => e.code === 'sandbox_unavailable');
});

test('borrow(account) waits for that slot and leaves the others to anyone else', async () => {
    const pool = createPool(['a', 'b']);
    const a = await pool.borrow();
    let got = null;
    const wantA = pool.borrow('a').then((x) => { got = x; });
    assert.strictEqual(await pool.borrow(), 'b', 'a waiter for a named slot must not hold the free one');
    pool.release('b');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(got, null, 'releasing another slot must not satisfy it');
    pool.release(a);
    await wantA;
    assert.strictEqual(got, 'a');
});

/*
 * An account listed both for sites and for builds never builds. A build
 * walks and empties its account's folders as SYSTEM once the account's
 * processes are gone, and a site running as the same account is a process
 * of it that never goes.
 */

const SHARED = 'listed as both a site account and a build account: its builds are refused';

/** accountPool.js as it loads with these two variables. */
function loadWith(build, runtime) {
    const file = require.resolve('../build/accountPool');
    const saved = { b: process.env.AEGIS_BUILD_ACCOUNTS, r: process.env.AEGIS_RUNTIME_ACCOUNTS, warn: console.warn };
    const warned = [];
    if (build === undefined) delete process.env.AEGIS_BUILD_ACCOUNTS; else process.env.AEGIS_BUILD_ACCOUNTS = build;
    if (runtime === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS; else process.env.AEGIS_RUNTIME_ACCOUNTS = runtime;
    console.warn = (line) => warned.push(String(line));
    delete require.cache[file];
    try {
        return Object.assign(require(file), { warned });
    } finally {
        delete require.cache[file];
        console.warn = saved.warn;
        if (saved.b === undefined) delete process.env.AEGIS_BUILD_ACCOUNTS; else process.env.AEGIS_BUILD_ACCOUNTS = saved.b;
        if (saved.r === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS; else process.env.AEGIS_RUNTIME_ACCOUNTS = saved.r;
    }
}

test('an account in both lists is never lent, cannot be restored, and says why', async () => {
    const { defaultPool: pool, warned } = loadWith('a, x ,b', 'site-1,x');
    assert.ok(warned.some((l) => l.includes('x') && l.includes(SHARED)), `no line at load: ${warned.join(' | ')}`);
    const lent = [await pool.borrow(), await pool.borrow()];
    assert.deepStrictEqual(lent.sort(), ['a', 'b']);
    pool.release('a');
    pool.release('b');
    let got = null;
    pool.borrow('x').then((v) => { got = v; }, () => { });
    pool.restore('x');
    pool.release('x');
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(got, null, 'the shared account was handed out');
    assert.strictEqual(pool.isExcluded('x'), true);
    const row = pool.health().find((h) => h.account === 'x');
    assert.strictEqual(row.ok, false);
    assert.strictEqual(row.error, SHARED);
    for (let i = 0; i < 4; i++) {
        const lentNow = await pool.borrow();
        assert.notStrictEqual(lentNow, 'x');
        pool.release(lentNow);
    }
});

test('the default build accounts count when the variable is empty', () => {
    const { defaultPool: pool } = loadWith(undefined, 'aegis-build-02');
    assert.strictEqual(pool.isExcluded('aegis-build-02'), true);
    assert.strictEqual(pool.isExcluded('aegis-build-01'), false);
});

test('lists with nothing in common exclude nothing', () => {
    const { defaultPool: pool, warned } = loadWith('a,b', 'c');
    assert.deepStrictEqual(pool.health().map((h) => h.ok), [null, null]);
    assert.deepStrictEqual(warned, []);
});

// The same Windows account written two ways is still one account: case, a
// `.\` or a host prefix do not get a site account into the build pool.
test('a shared account is recognised whatever its case or prefix', () => {
    for (const shared of ['Aegis-Build-01', '.\\aegis-build-01', 'HOST01\\AEGIS-BUILD-01']) {
        const pool = createPool(['aegis-build-01', 'aegis-build-02'], { shared: [shared] });
        assert.strictEqual(pool.isExcluded('aegis-build-01'), true, shared);
        assert.strictEqual(pool.isExcluded('aegis-build-02'), false, shared);
    }
    const mod = loadWith('aegis-build-01,aegis-build-02', '.\\AEGIS-BUILD-02');
    assert.strictEqual(mod.defaultPool.isExcluded('aegis-build-02'), true);
    assert.strictEqual(mod.warned.length, 1);
});
