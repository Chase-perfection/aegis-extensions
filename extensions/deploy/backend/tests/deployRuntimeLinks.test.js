'use strict';

/**
 * The rights the runtime gives a site's account, against a link the site
 * placed itself.
 *
 * A site writes its `data` folder and its home, and a build can leave a link
 * in a release. A grant that walks one of those trees goes through a junction
 * in it and writes the account's right on the folder it points to: another
 * organisation's site, the data root, the machine's own folders. Here the
 * real `grantData` and `grantAccess` run on real folders holding a classic
 * junction and a volume junction to a witness filed under another
 * organisation of the test root; the witness must come out as it went in,
 * and the site's own entries must still carry the right, by inheritance.
 *
 * Windows only, without elevation. "The account" is Guests, an existing SID
 * that is not the current user. On a workstation a missing condition skips;
 * with AEGIS_REQUIRE_REAL_FS=1 it fails (helpers/realFs.js).
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { requireRealFs } = require('./helpers/realFs');
const H = require('./helpers/reparse');
const runtime = require('../runtime');

const WIN = process.platform === 'win32';
const ACCOUNT_SID = 'S-1-5-32-546';
const ACCOUNT = `*${ACCOUNT_SID}`;
const FOREIGN = 'S-1-5-32-545';
const MASK_M = 0x1301bf;
const MASK_RX = 0x1200a9;

function scratch(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-runtime-links-'));
    t.after(() => H.removeNoFollow(root));
    return root;
}

/** Another organisation's folder, with entries of its own so a change shows. */
function witness(dir) {
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'b');
    H.icacls([dir, '/grant', `*${FOREIGN}:(OI)(CI)(RX)`]);
    return dir;
}

function listTree(dir, base = dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        out.push(path.relative(base, p));
        if (e.isDirectory() && !e.isSymbolicLink()) out.push(...listTree(p, base));
    }
    return out.sort();
}

function state(w) {
    return { files: listTree(w), dacl: H.saveDacl(w, { tree: true }) };
}

function inheritedMasks(file, sid) {
    const [line] = H.daclLines(H.saveDacl(file));
    return H.aces(line).filter((a) => a.type === 'A' && a.sid === sid && a.flags.includes('ID')).map((a) => a.mask);
}

/** A site folder `<root>\tenants\alpha\...\<name>` holding a plain file and one junction per kind. */
function siteFolder(root, name, entry) {
    const folder = path.join(root, 'tenants', 'alpha', 'deploy', 'sites', 'shop', name);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, entry), 'x');
    const links = ['junction', 'volume'].map((kind) => ({
        kind,
        link: path.join(folder, `${kind}-link`),
        target: witness(path.join(root, 'tenants', 'beta', 'deploy', 'sites', 'x', `${name}-${kind}`))
    }));
    const mounted = H.mountPoints(links.filter((l) => l.kind !== 'junction'));
    for (const m of mounted) assert.ok(m.ok, `fixture: mount point ${m.link} not set (${m.code}): ${m.error}`);
    for (const l of links) if (l.kind === 'junction') H.junction(l.link, l.target);
    for (const l of links) {
        assert.deepStrictEqual(fs.readdirSync(l.link).sort(), fs.readdirSync(l.target).sort(), `fixture: ${l.kind} does not lead to its target`);
    }
    return { folder, links };
}

for (const [what, name, entry, grant, mask] of [
    ['data', 'data', 'plain.txt', 'grantData', MASK_M],
    ['home', path.join('run-home', '3201'), 'plain.txt', 'grantData', MASK_M],
    ['release', path.join('releases', 'abc'), 'index.js', 'grantAccess', MASK_RX]
]) {
    test(`a junction in a site's ${what} does not carry the site's right to the folder it points to`, async (t) => {
        if (!WIN) return requireRealFs(t, 'Windows only');
        const root = scratch(t);
        const { folder, links } = siteFolder(root, name, entry);
        const before = links.map((l) => state(l.target));

        await runtime[grant](folder, ACCOUNT);

        const changed = links.filter((l, i) => JSON.stringify(state(l.target)) !== JSON.stringify(before[i])).map((l) => l.kind);
        assert.deepStrictEqual(changed, [], `${grant} on a ${what} changed another organisation's folder through a link`);
        assert.deepStrictEqual(inheritedMasks(path.join(folder, entry), ACCOUNT_SID), [mask],
            `the ${what}'s own file does not carry the right by inheritance`);
    });
}

test('a data folder that is not there stops the start instead of passing unnoticed', async (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    await assert.rejects(runtime.grantData(path.join(root, 'missing'), ACCOUNT), (e) => e.code === 'runtime_acl_failed');
});
