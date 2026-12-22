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
