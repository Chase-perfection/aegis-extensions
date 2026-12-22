'use strict';

// A site account has Modify on its `data` folder, where SYSTEM reads and
// writes too. Emptied, the folder could become a junction to another
// organisation's folder; the keep file makes sure it never is empty.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const projectStore = require('../projectStore');
const keyAcl = require('../keyAcl');
const { requireRealFs } = require('./helpers/realFs');
const H = require('./helpers/reparse');

function tenant(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-pin-'));
    t.after(() => H.removeNoFollow ? H.removeNoFollow(root) : fs.rmSync(root, { recursive: true, force: true }));
    return { root, tenantPaths: { root: path.join(root, 'tenant') } };
}

test('a new data folder is pinned at birth: keep file in it, pin beside it naming this very folder', (t) => {
    const { tenantPaths } = tenant(t);
    const dir = projectStore.ensureDataDir(tenantPaths, 'site-a', { platform: 'linux' });
    const keep = fs.readdirSync(dir, { withFileTypes: true }).find((e) => e.name === '.aegis-keep');
    assert.ok(keep && keep.isFile(), 'no keep file');
    const pin = JSON.parse(fs.readFileSync(path.join(path.dirname(dir), 'data.pin.json'), 'utf8'));
    assert.deepStrictEqual(pin, { ino: String(fs.lstatSync(dir, { bigint: true }).ino), attempts: 0 });
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), true);
    // Idempotent: called again, nothing changes.
    projectStore.ensureDataDir(tenantPaths, 'site-a', { platform: 'linux' });
    assert.deepStrictEqual(fs.readdirSync(dir), ['.aegis-keep']);
});

test('a data folder made before the keep file is left as it is, and is not pinned', (t) => {
    const { tenantPaths } = tenant(t);
    const dir = projectStore.dataDir(tenantPaths, 'site-a');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'app.db'), 'x');
    projectStore.ensureDataDir(tenantPaths, 'site-a', { platform: 'linux' });
    assert.deepStrictEqual(fs.readdirSync(dir), ['app.db']);
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), false);
});

test('the account\'s own keep file, or a pin naming another folder, does not count as pinned', (t) => {
    const { tenantPaths } = tenant(t);
    const dir = projectStore.ensureDataDir(tenantPaths, 'site-a', { platform: 'linux' });
    // A data folder put back by hand: the pin names the old one.
    // Made before the old one goes, so it cannot reuse its file id.
    fs.renameSync(dir, dir + '.old');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, '.aegis-keep'), 'mine');
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), false);
    // No pin at all, only the account's file.
    fs.unlinkSync(path.join(path.dirname(dir), 'data.pin.json'));
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), false);
});

test('real icacls: the keep file names only SYSTEM, Administrators and the service, and keeps that under a grant on data', (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const { tenantPaths } = tenant(t);
    const dir = projectStore.ensureDataDir(tenantPaths, 'site-a');
    const keep = path.join(dir, '.aegis-keep');
    const me = H.currentSid();
    const GUESTS = 'S-1-5-32-546';
    const sids = (target) => {
        const line = H.daclLines(H.saveDacl(target))[0];
        // The runner's built-in Administrator (RID 500) is written LA.
        const sid = (s) => (s === 'LA' && /-500$/.test(me) ? me : s);
        return { protected: /^D:P/.test(line.split('(')[0]), sids: H.aces(line).map((a) => sid(a.sid)).sort() };
    };
    const expected = [keyAcl.SYSTEM_SID, keyAcl.ADMINISTRATORS_SID, me].filter((s, i, a) => a.indexOf(s) === i).sort();
    assert.deepStrictEqual(sids(keep), { protected: true, sids: expected });
    // What grantData does for the site account, here for Guests.
    H.icacls([dir, '/grant', `*${GUESTS}:(OI)(CI)(M)`, '/L', '/Q']);
    assert.deepStrictEqual(sids(keep).sids, expected, 'the grant on data reached the keep file');
});

test('real file system: a pinned data folder cannot become a mount point, in either form', (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const { root, tenantPaths } = tenant(t);
    const dir = projectStore.ensureDataDir(tenantPaths, 'site-a', { platform: 'linux' });
    const witness = path.join(root, 'other-tenant');
    fs.mkdirSync(witness);
    fs.writeFileSync(path.join(witness, 'secret'), 'S'.repeat(100));
    const r = H.mountPoints([{ kind: 'plain', link: dir, target: witness }, { kind: 'volume', link: dir, target: witness }]);
    assert.deepStrictEqual(r.map((x) => x.ok), [false, false], 'a mount point was set on data');
    assert.deepStrictEqual(r.map((x) => x.code), [145, 145]);
    assert.deepStrictEqual(fs.readdirSync(dir), ['.aegis-keep']);
});

// A data folder made before the keep file is pinned at a cold start: renamed
// aside, a new pinned one made, and its entries moved across by the site
// account itself. `move` stands for that account here, by plain renames.
function legacy(t) {
    const { tenantPaths } = tenant(t);
    const dir = projectStore.dataDir(tenantPaths, 'site-a');
    fs.mkdirSync(path.join(dir, 'uploads'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'app.db'), 'db');
    fs.writeFileSync(path.join(dir, 'uploads', 'a.png'), 'png');
    // The account's own keep file, left before the update.
    fs.writeFileSync(path.join(dir, '.aegis-keep'), 'mine');
    const project = path.dirname(dir);
    const legacies = () => fs.readdirSync(project).filter((n) => n.startsWith('data.legacy-'));
    return { tenantPaths, dir, project, legacies };
}

function mover({ stuck = [] } = {}) {
    const calls = [];
    const move = async ({ account, from, to, dropKeep }) => {
        calls.push({ account, from: path.basename(from), to: path.basename(to), dropKeep });
        if (dropKeep) fs.rmSync(path.join(from, '.aegis-keep'), { force: true });
        for (const name of fs.readdirSync(from)) {
            if (!dropKeep && name === '.aegis-keep') continue;
            if (stuck.includes(name)) continue;
            fs.renameSync(path.join(from, name), path.join(to, name));
        }
    };
    return { move, calls };
}

const OFF_WIN = { platform: 'linux' };

test('a legacy data folder is moved by the account into a new pinned one, its own keep file dropped', async (t) => {
    const { tenantPaths, dir, legacies } = legacy(t);
    const { move, calls } = mover();
    const granted = [];
    const out = await projectStore.pinLegacyData({
        dataDir: dir, account: 'run-a', move, grant: async (d, a) => granted.push([path.basename(d).replace(/-[0-9a-f]{32}$/, ''), a]), deps: OFF_WIN, log: () => { }
    });
    assert.strictEqual(out, 'pinned');
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), true);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['.aegis-keep', 'app.db', 'uploads']);
    assert.strictEqual(fs.readFileSync(path.join(dir, '.aegis-keep'), 'utf8'), '', 'the keep file is the one SYSTEM made');
    assert.strictEqual(fs.readFileSync(path.join(dir, 'uploads', 'a.png'), 'utf8'), 'png');
    assert.deepStrictEqual(legacies(), [], 'the emptied legacy folder is gone');
    assert.deepStrictEqual(calls.map((c) => [c.account, c.to, c.dropKeep]), [['run-a', 'data', true]]);
    assert.deepStrictEqual(granted, [['data', 'run-a'], ['data.legacy', 'run-a']]);
});

test('a pinned data folder is not moved again', async (t) => {
    const { tenantPaths } = tenant(t);
    const dir = projectStore.ensureDataDir(tenantPaths, 'site-a', OFF_WIN);
    const { move, calls } = mover();
    assert.strictEqual(await projectStore.pinLegacyData({ dataDir: dir, account: 'run-a', move, deps: OFF_WIN }), 'pinned');
    assert.deepStrictEqual(calls, []);
});

test('an entry the account cannot move cancels the pinning twice, then the folder is pinned and the rest kept aside', async (t) => {
    const { tenantPaths, dir, legacies } = legacy(t);
    const lines = [];
    const run = () => projectStore.pinLegacyData({ dataDir: dir, account: 'run-a', move: mover({ stuck: ['app.db'] }).move, deps: OFF_WIN, log: (l) => lines.push(l) });

    for (const n of [1, 2]) {
        assert.strictEqual(await run(), 'cancelled');
        assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), false);
        assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['app.db', 'uploads'], 'everything put back');
        assert.deepStrictEqual(legacies(), []);
        assert.strictEqual(projectStore.readPin(tenantPaths, 'site-a').attempts, n);
    }
    assert.ok(lines.some((l) => l.includes('app.db')), lines.join('\n'));

    assert.strictEqual(await run(), 'pinned-with-residue');
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), true);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['.aegis-keep', 'uploads']);
    const [aside] = legacies();
    assert.deepStrictEqual(fs.readdirSync(path.join(path.dirname(dir), aside)), ['app.db']);
});

test('a data folder turned into a junction just before the rename is removed as a link, its target left whole, nothing moved', { skip: process.platform !== 'win32' && 'junctions are Windows only' }, async (t) => {
    const { tenantPaths, dir, root } = Object.assign(legacy(t), {});
    const victim = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-pin-victim-'));
    t.after(() => fs.rmSync(victim, { recursive: true, force: true }));
    fs.writeFileSync(path.join(victim, 'secret.txt'), 'other tenant');
    const { move, calls } = mover();
    const out = await projectStore.pinLegacyData({
        dataDir: dir, account: 'run-a', move, deps: OFF_WIN, log: () => { },
        beforeRename: async () => {
            fs.rmSync(dir, { recursive: true });
            fs.symlinkSync(victim, dir, 'junction');
        }
    });
    assert.strictEqual(out, 'pinned');
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(fs.readdirSync(victim), ['secret.txt']);
    assert.deepStrictEqual(fs.readdirSync(dir), ['.aegis-keep']);
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), true);
    void root;
});

test('during a push the outgoing version holds data: nothing is pinned, the next cold start does it', { skip: process.platform !== 'win32' && 'Windows paths' }, async () => {
    const runtime = require('../runtime');
    let called = false;
    const out = await runtime.pinBeforeStart({ dataDir: 'C:\\x\\data', account: 'run-a', keepPorts: [3201] }, { pin: async () => { called = true; } });
    assert.strictEqual(out, 'running');
    assert.strictEqual(called, false);
    let seen;
    await runtime.pinBeforeStart({ dataDir: 'C:\\x\\site\\data', account: 'run-a', keepPorts: [] }, {
        pin: async (o) => { seen = o; await o.move({ from: 'a', to: 'b' }); },
        move: async (o) => { seen.moved = o; }
    });
    assert.strictEqual(seen.account, 'run-a');
    assert.strictEqual(seen.moved.logDir, path.join('C:\\x\\site', 'pin-logs'));
});

test('the account moves entries by a fixed command, both paths through the environment', { skip: process.platform !== 'win32' && 'Windows paths' }, async () => {
    const launcher = require('../build/launcher');
    let seen;
    await launcher.moveAsAccount({ account: 'run-a', from: 'C:\\s\\data.legacy-x', to: 'C:\\s\\data', dropKeep: true, logDir: 'C:\\s\\pin-logs' },
        { launch: async (o) => { seen = o; }, makeDir: () => { } });
    assert.strictEqual(seen.buildCmd, launcher.MOVE_CMD);
    assert.deepStrictEqual(seen.buildEnv, { AEGIS_MOVE_FROM: 'C:\\s\\data.legacy-x', AEGIS_MOVE_TO: 'C:\\s\\data' });
    assert.ok(!seen.buildCmd.includes('data.legacy'), 'no path on the command line');
    for (const bad of ['data', 'C:\\', 'C:\\s\\"x', 'C:\\s\\%x%']) {
        assert.throws(() => launcher.moveAsAccount({ account: 'run-a', from: bad, to: 'C:\\s\\data', dropKeep: true, logDir: 'C:\\l' }, { launch: async () => { } }), TypeError);
    }
});

test('a data folder still in use is not pinned now, and nothing moves', async (t) => {
    const { tenantPaths, dir, legacies } = legacy(t);
    const { move, calls } = mover();
    const lines = [];
    const out = await projectStore.pinLegacyData({
        dataDir: dir, account: 'run-a', move, deps: OFF_WIN, log: (l) => lines.push(l),
        rename: () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); }
    });
    assert.strictEqual(out, 'busy');
    assert.deepStrictEqual(calls, []);
    assert.deepStrictEqual(legacies(), []);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['.aegis-keep', 'app.db', 'uploads']);
    assert.strictEqual(projectStore.isPinned(tenantPaths, 'site-a'), false);
    assert.ok(lines.some((l) => l.includes('next cold start')), lines.join('\n'));
});

test('a folder left aside by an earlier attempt stops a new one, and the log names it', async (t) => {
    const { dir, project, legacies } = legacy(t);
    fs.mkdirSync(path.join(project, 'data.legacy-' + 'a'.repeat(32)));
    const { move, calls } = mover();
    const lines = [];
    const out = await projectStore.pinLegacyData({ dataDir: dir, account: 'run-a', move, deps: OFF_WIN, log: (l) => lines.push(l) });
    assert.strictEqual(out, 'left');
    assert.deepStrictEqual(calls, []);
    assert.strictEqual(legacies().length, 1);
    assert.ok(lines.some((l) => l.includes('data.legacy-' + 'a'.repeat(32))), lines.join('\n'));
});
