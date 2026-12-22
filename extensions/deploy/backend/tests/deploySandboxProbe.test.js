'use strict';

const test = require('node:test');

// The CI runner has Windows Developer Mode on, which the host check refuses;
// that refusal has its own tests (deployHostChecks.test.js).
require('../build/hostChecks').setReader(() => '');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPool } = require('../build/accountPool');
const { probeAll } = require('../build/sandboxProbe');

function tmpRoot() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-probe-'));
}

const refused = (account) => Object.assign(new Error('Command failed'),
    { code: 3, sandboxStart: true, output: `could not start the build as ${account} (Windows error 1326)\n` });

test('a probe takes out the account that will not start, and leaves the others in service', async () => {
    const pool = createPool(['a', 'b']);
    const seen = [];
    const results = await probeAll({
        pool, workspaceRoot: tmpRoot(),
        runLauncher: async ({ account, buildCmd }) => {
            seen.push([account, buildCmd]);
            if (account === 'b') throw refused('b');
        }
    });
    assert.deepStrictEqual(seen, [['a', 'exit 0'], ['b', 'exit 0']]);
    assert.deepStrictEqual(results.map((r) => [r.account, r.ok]), [['a', true], ['b', false]]);
    assert.strictEqual(pool.freeCount(), 1);
    assert.strictEqual(await pool.borrow(), 'a');
});

test('a probe that passes puts a quarantined account back in service', async () => {
    const pool = createPool(['a']);
    pool.quarantine(await pool.borrow(), 'error 1326');
    pool.release('a');
    assert.strictEqual(pool.freeCount(), 0);

    await probeAll({ pool, workspaceRoot: tmpRoot(), runLauncher: async () => {} });
    assert.strictEqual(pool.freeCount(), 1);
    assert.strictEqual(pool.health()[0].ok, true);
});

test('a probe that times out says so without taking the account out', async () => {
    const pool = createPool(['a']);
    const [r] = await probeAll({
        pool, workspaceRoot: tmpRoot(),
        runLauncher: async () => { throw Object.assign(new Error('command timed out after 30000ms'), { code: 1 }); }
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(pool.freeCount(), 1, 'a slow host says nothing about the account');
});

test('a probe waits for a slot a build holds instead of running beside it', async () => {
    const pool = createPool(['a']);
    const held = await pool.borrow();
    let ran = false;
    const probing = probeAll({ pool, workspaceRoot: tmpRoot(), runLauncher: async () => { ran = true; } });
    await new Promise((r) => setImmediate(r));
    assert.strictEqual(ran, false);
    pool.release(held);
    await probing;
    assert.strictEqual(ran, true);
});

/*
 * The probe does not empty the workspace (a build does, borrowed), so it
 * sets the workspace's access list only when that list is not already exact,
 * and never through a link the last build left in it.
 */

const { scopeWorkspace } = require('../build/builder');
const { requireRealFs } = require('./helpers/realFs');
const H = require('./helpers/reparse');

/**
 * A launcher stand-in that plays the account's own emptying with the fixed
 * command, run by this machine's cmd.exe under the current user, from a
 * folder of its own. Pushes `[account, folder]` on `purged` for each folder.
 */
function asTheAccount(purged) {
    return async (o) => {
        const env = o.buildEnv || {};
        const dirs = Object.keys(env).filter((k) => /^AEGIS_EMPTY_\d+$/.test(k)).map((k) => env[k]);
        if (!dirs.length) return;
        for (const d of dirs) purged.push([o.account, d]);
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-account-cwd-'));
        try {
            H.cmd(o.buildCmd, { cwd, env: Object.assign({}, process.env, env) });
        } finally {
            fs.rmdirSync(cwd);
        }
    };
}

/** builder.scopeWorkspace with an access list kept in memory. */
function scopedWith(acl) {
    return (dir, account, opts) => scopeWorkspace(dir, account, Object.assign({}, opts, {
        platform: 'win32', acl, sidOf: async () => 'S-1-5-21-1-2-3-1009', traverse: async () => { }
    }));
}

test('a workspace whose list is exact is not granted again by the probe', async () => {
    const replaced = [];
    const acl = { daclMatches: () => true, exactDacl: (dir) => replaced.push(dir) };
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'a'));
    fs.writeFileSync(path.join(root, 'a', 'kept.txt'), 'x');
    await probeAll({ pool: createPool(['a']), workspaceRoot: root, runLauncher: async () => { }, scopeWorkspace: scopedWith(acl) });
    assert.deepStrictEqual(replaced, []);
    assert.ok(fs.existsSync(path.join(root, 'a', 'kept.txt')), 'the probe emptied the workspace');
});

test('a workspace whose list is not exact and holds a junction: the junction goes, then the list is set on the empty folder', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const root = tmpRoot();
    t.after(() => H.removeNoFollow(root));
    const w = path.join(root, 'witness');
    fs.mkdirSync(path.join(w, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(w, 'sub', 'keep.txt'), 'k');
    const before = H.saveDacl(w, { tree: true });
    const workspace = path.join(root, 'a');
    fs.mkdirSync(workspace);
    fs.writeFileSync(path.join(workspace, 'left.txt'), 'x');
    H.junction(path.join(workspace, 'node_modules'), w);
    const replaced = [];
    const acl = { daclMatches: () => false, exactDacl: (dir) => replaced.push([dir, fs.readdirSync(dir)]) };
    const purged = [];
    await probeAll({ pool: createPool(['a']), workspaceRoot: root, runLauncher: asTheAccount(purged), scopeWorkspace: scopedWith(acl) });
    assert.deepStrictEqual(purged, [['a', workspace]], 'the workspace was not emptied as the account');
    assert.deepStrictEqual(replaced, [[workspace, []]]);
    assert.strictEqual(H.saveDacl(w, { tree: true }), before, 'the list went through the junction');
    assert.ok(fs.existsSync(path.join(w, 'sub', 'keep.txt')), 'the walk went through the junction');
});

// Not exact means another account may write it: the backend does not walk it
// to look for a link either. The account empties it, whatever it holds.
test('a workspace whose list is not exact is emptied by its account, never walked by the backend', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const root = tmpRoot();
    t.after(() => H.removeNoFollow(root));
    const workspace = path.join(root, 'a');
    fs.mkdirSync(path.join(workspace, 'node_modules'), { recursive: true });
    const replaced = [];
    const acl = { daclMatches: () => false, exactDacl: (dir) => replaced.push([dir, fs.readdirSync(dir)]) };
    const purged = [];
    await probeAll({ pool: createPool(['a']), workspaceRoot: root, runLauncher: asTheAccount(purged), scopeWorkspace: scopedWith(acl) });
    assert.deepStrictEqual(purged, [['a', workspace]], 'the workspace was not emptied as the account');
    assert.deepStrictEqual(replaced, [[workspace, []]]);
});

test('an account listed for sites too is never probed', async () => {
    const pool = createPool(['a', 'x'], { shared: ['x'] });
    const seen = [];
    const results = await probeAll({ pool, workspaceRoot: tmpRoot(), runLauncher: async ({ account }) => { seen.push(account); } });
    assert.deepStrictEqual(seen, ['a']);
    assert.deepStrictEqual(results.map((r) => [r.account, r.ok]), [['a', true], ['x', false]]);
    assert.strictEqual(pool.isExcluded('x'), true);
});

// pwsh runs as SYSTEM and opens the logs itself: never in the workspace the
// account writes, where a link sends that write anywhere. Same folder as a
// build's, `<root>\<account>.logs`, and gone once the probe is over.
test('a probe names its logs in the account logs folder, never in the workspace, and removes them', async () => {
    const root = tmpRoot();
    let seen = null;
    const [r] = await probeAll({
        pool: createPool(['a']), workspaceRoot: root,
        runLauncher: async (opts) => {
            seen = opts;
            fs.writeFileSync(opts.installLog, 'x');
            fs.writeFileSync(opts.buildLog, 'x');
        }
    });
    assert.strictEqual(r.ok, true);
    const logs = path.join(root, 'a.logs');
    assert.ok(seen.installLog && seen.buildLog, 'the probe passed no log path');
    for (const f of [seen.installLog, seen.buildLog]) {
        assert.strictEqual(path.dirname(f), logs);
        assert.match(path.basename(f), /^[0-9a-f]{32}-(install|build)\.log$/);
    }
    assert.deepStrictEqual(fs.readdirSync(logs), []);
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'a')), []);
});

test('a workspace with a link its account could not empty fails the probe, and gets no list', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const root = tmpRoot();
    t.after(() => H.removeNoFollow(root));
    const w = path.join(root, 'witness');
    fs.mkdirSync(w);
    const workspace = path.join(root, 'a');
    fs.mkdirSync(workspace);
    H.junction(path.join(workspace, 'node_modules'), w);
    const replaced = [];
    const acl = { daclMatches: () => false, exactDacl: (dir) => replaced.push(dir) };
    const [r] = await probeAll({
        pool: createPool(['a']), workspaceRoot: root, scopeWorkspace: scopedWith(acl),
        runLauncher: async () => { }
    });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(replaced, []);
    assert.ok(fs.existsSync(path.join(workspace, 'node_modules')), 'the backend removed what the account left');
});
