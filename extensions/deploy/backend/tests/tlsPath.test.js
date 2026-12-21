'use strict';

/**
 * The one function that decides whether a TLS file named in a project record
 * may be read, and reads it.
 *
 * Tenants `alpha` and `beta` side by side under one temporary root. The route
 * level cases are in `tlsPathContainment.test.js`; this file pins the order of
 * the checks, the priority between the two fields, the races around the open,
 * and that every descriptor is closed.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ssc = require('../selfSignedCert');
const projectStore = require('../projectStore');
const { confineTls } = require('../tlsPath');

const WIN = process.platform === 'win32';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-tlspath-'));
const ALPHA = { root: path.join(ROOT, 'alpha') };
const BETA = { root: path.join(ROOT, 'beta') };
fs.mkdirSync(ALPHA.root, { recursive: true });
fs.mkdirSync(BETA.root, { recursive: true });

const betaSite = { id: 'b-site' };
ssc.ensureFor(BETA, betaSite, { want: true, protectKey: () => { } });
const BETA_KEY = betaSite.tls.keyFile;
const BETA_CERTS = path.dirname(BETA_KEY);

const OWN_DIR = path.join(ALPHA.root, 'deploy', 'own');
fs.mkdirSync(OWN_DIR, { recursive: true });
const PAIR = ssc.generate(ssc.hostNames(), ssc.generateCa());
const OWN_CERT = path.join(OWN_DIR, 'site.pem');
const OWN_KEY = path.join(OWN_DIR, 'site.key');
fs.writeFileSync(OWN_CERT, PAIR.cert);
fs.writeFileSync(OWN_KEY, PAIR.key);

const ABSENT = path.join(OWN_DIR, 'absent.pem');

/** A refusal, without the bytes a refusal must never carry. */
function refused(v, field, reason) {
    assert.strictEqual(v.ok, false, `expected a refusal, got ${JSON.stringify(v)}`);
    assert.strictEqual(v.field, field, JSON.stringify(v));
    assert.strictEqual(v.reason, reason, JSON.stringify(v));
    assert.strictEqual(v.bytes, undefined);
}

/** The real fs, with the calls a test wants to watch or change. */
function spyFs(over) {
    const real = fs;
    const realpathSync = Object.assign(
        (...a) => real.realpathSync(...a),
        { native: (over && over.realpathNative) || ((...a) => real.realpathSync.native(...a)) });
    return Object.assign({}, real, { realpathSync }, over);
}

/**
 * One hard link to a key of `beta`, made once. Null when the volume makes none.
 * Linked to a copy, not to `BETA_KEY`: U1 and U2 open `BETA_KEY` and must be
 * refused for the path or the identity, not because it has a second name.
 */
let hardLinkToBeta;
function betaHardLink() {
    if (hardLinkToBeta !== undefined) return hardLinkToBeta;
    const link = path.join(OWN_DIR, 'h.key');
    const target = path.join(BETA_CERTS, 'b-copy.key');
    try {
        fs.copyFileSync(BETA_KEY, target);
        fs.linkSync(target, link);
        hardLinkToBeta = link;
    } catch (_) {
        hardLinkToBeta = null;
    }
    return hardLinkToBeta;
}

/* ------------------------------------------------------------------ */

test('a pair inside the tenant is read, byte for byte', () => {
    const v = confineTls(ALPHA, { certFile: OWN_CERT, keyFile: OWN_KEY });
    assert.strictEqual(v.ok, true, JSON.stringify(v));
    assert.ok(v.bytes.certFile.equals(fs.readFileSync(OWN_CERT)));
    assert.ok(v.bytes.keyFile.equals(fs.readFileSync(OWN_KEY)));
    assert.deepStrictEqual(confineTls(ALPHA, { certFile: OWN_CERT, keyFile: OWN_KEY }, { read: false }), { ok: true });
});

test('only the fields named are checked and read', () => {
    const v = confineTls(ALPHA, { certFile: OWN_CERT });
    assert.strictEqual(v.ok, true);
    assert.deepStrictEqual(Object.keys(v.bytes), ['certFile']);
});

test('the four reasons, reading or not', () => {
    for (const read of [true, false]) {
        refused(confineTls(ALPHA, { certFile: 'relative.pem' }, { read }), 'certFile', 'form');
        refused(confineTls(ALPHA, { certFile: path.join(BETA.root, 'x.pem') }, { read }), 'certFile', 'outside');
        const missing = confineTls(ALPHA, { certFile: ABSENT }, { read });
        refused(missing, 'certFile', 'unreadable');
        assert.strictEqual(missing.errno, 'ENOENT');
    }
});

test('a missing tenant folder is a programming error, never "no check"', () => {
    assert.throws(() => confineTls(undefined, { certFile: OWN_CERT }), TypeError);
    assert.throws(() => confineTls({}, { certFile: OWN_CERT }), TypeError);
    assert.throws(() => confineTls({ root: '' }, { certFile: OWN_CERT }), TypeError);
});

test('a key outside the tenant is refused before the certificate is looked for', () => {
    for (const read of [true, false]) {
        refused(confineTls(ALPHA, { certFile: ABSENT, keyFile: BETA_KEY }, { read }), 'keyFile', 'outside');
    }
});

test('a certificate missing inside the tenant does not hide a key that leaves it by a junction', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const link = path.join(ALPHA.root, 'deploy', 'lnk-prio');
    fs.symlinkSync(BETA_CERTS, link, 'junction');
    const keyFile = path.join(link, 'b-site.key');
    for (const read of [true, false]) {
        refused(confineTls(ALPHA, { certFile: ABSENT, keyFile }, { read }), 'keyFile', 'outside');
    }
    // A missing file behind that junction is outside too, not "missing": the
    // answer must not tell whether `beta` has the file.
    refused(confineTls(ALPHA, { certFile: path.join(link, 'nope.pem') }, { read: false }), 'certFile', 'outside');
});

test('a name that starts with two dots is a name, not a climb', () => {
    const file = path.join(OWN_DIR, '..pem');
    fs.writeFileSync(file, PAIR.cert);
    assert.strictEqual(confineTls(ALPHA, { certFile: file }).ok, true);
});

test('the tenant folder itself is not a file inside it', () => {
    refused(confineTls(ALPHA, { certFile: ALPHA.root }, { read: false }), 'certFile', 'outside');
});

test('malformed paths: device prefixes, streams, reserved names', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const bare = ALPHA.root.replace(/^[\\/]+/, '');
    const bad = [
        `\\\\?\\${ALPHA.root}\\x.pem`,
        `\\\\.\\${ALPHA.root}\\x.pem`,
        `//?/${bare}/x.pem`,
        `//./${bare}/x.pem`,
        `\\/?\\${bare}\\x.pem`,
        `/\\.\\${bare}\\x.pem`,
        `${OWN_CERT}:flux`,
        'C:x.pem',
        path.join(OWN_DIR, 'COM1.pem'),
        path.join(ALPHA.root, 'deploy', 'NUL', 'x.pem'),
        path.join(OWN_DIR, 'con .txt'),
        path.join(OWN_DIR, 'CONOUT$'),
        path.join(OWN_DIR, 'aux.pem'),
        path.join(OWN_DIR, 'LPT9'),
        path.join(OWN_DIR, 'com\u00b9.key'),
        path.join(OWN_DIR, 'conin$'),
        path.join(OWN_DIR, 'nul.'),
        '',
        '   ',
        `${OWN_DIR}\\a\u0007.pem`,
        path.join(OWN_DIR, 'x'.repeat(4100))
    ];
    for (const p of bad) {
        const v = confineTls(ALPHA, { certFile: p }, { read: false });
        assert.strictEqual(v.reason, 'form', `${JSON.stringify(p)}: ${JSON.stringify(v)}`);
    }
    // Anchored on the whole component: these only start like a device.
    for (const name of ['console.pem', 'nullable.key', 'com10.pem', 'auxiliary.pem', 'lpt.pem']) {
        const file = path.join(OWN_DIR, name);
        fs.writeFileSync(file, PAIR.cert);
        assert.strictEqual(confineTls(ALPHA, { certFile: file }).ok, true, name);
    }
});

test('a UNC path is judged by where it leads, not refused for its shape', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const unc = `\\\\localhost\\${BETA_KEY[0]}$${BETA_KEY.slice(2)}`;
    refused(confineTls(ALPHA, { keyFile: unc }, { read: false }), 'keyFile', 'outside');
    // A tenant whose own folder is reached by UNC keeps working.
    const uncRoot = `\\\\localhost\\${ALPHA.root[0]}$${ALPHA.root.slice(2)}`;
    const v = confineTls({ root: uncRoot }, { certFile: `${uncRoot}\\deploy\\own\\site.pem` }, { read: false });
    assert.notStrictEqual(v.reason, 'form', JSON.stringify(v));
});

test('a folder named like a file, and a file too large to be a certificate, are unreadable', () => {
    const dir = path.join(OWN_DIR, 'folder.pem');
    fs.mkdirSync(dir, { recursive: true });
    const v = confineTls(ALPHA, { certFile: dir });
    refused(v, 'certFile', 'unreadable');
    assert.ok(['EISDIR', 'EPERM', 'EACCES'].includes(v.errno), v.errno);

    const big = path.join(OWN_DIR, 'big.pem');
    fs.writeFileSync(big, Buffer.alloc(1024 * 1024 + 1, 0x41));
    const b = confineTls(ALPHA, { certFile: big });
    refused(b, 'certFile', 'unreadable');
    assert.strictEqual(b.errno, 'EFBIG');
});

test('a folder with subfolders is unreadable, not a hard link: its link count is not a count of names', () => {
    // A folder's link count grows with its subfolders on most file systems
    // (each one's `..`). NTFS reports 1, ext4 reports 2 or more: the verdict
    // must not depend on which one holds the tenant folder.
    const dir = path.join(OWN_DIR, 'nested.pem');
    fs.mkdirSync(path.join(dir, 'child'), { recursive: true });
    const spy = spyFs({
        fstatSync: (...a) => {
            const s = fs.fstatSync(...a);
            if (s.isDirectory()) s.nlink = typeof s.nlink === 'bigint' ? 3n : 3;
            return s;
        }
    });
    const v = confineTls(ALPHA, { certFile: dir }, { fs: spy });
    refused(v, 'certFile', 'unreadable');
    assert.strictEqual(v.errno, 'EISDIR');
});

test('a hard link is refused, even to a file of the same tenant', (t) => {
    const twin = path.join(OWN_DIR, 'twin.key');
    try {
        fs.linkSync(OWN_KEY, twin);
    } catch (e) {
        return t.skip(`this volume made no hard link: ${e.code}`);
    }
    t.after(() => fs.rmSync(twin, { force: true }));
    // Assumed on purpose: realpath cannot tell which of the names is the
    // original, so a second name is refused whatever it points at. Copy instead.
    refused(confineTls(ALPHA, { keyFile: twin }), 'keyFile', 'outside');
});

test('an oversized certificate does not hide a key that is a hard link to another tenant', (t) => {
    const link = betaHardLink();
    if (!link) return t.skip('this volume made no hard link');
    const big = path.join(OWN_DIR, 'big.pem');
    fs.writeFileSync(big, Buffer.alloc(1024 * 1024 + 1, 0x41));
    refused(confineTls(ALPHA, { certFile: big, keyFile: link }), 'keyFile', 'outside');

    // And the protection route's helper, which switches a stored pair on, says so.
    const project = { id: 'site-x', tls: { enabled: false, certFile: big, keyFile: link } };
    assert.throws(() => ssc.ensureFor(ALPHA, project, { gated: true, protectKey: () => { } }),
        (e) => e.code === 'tls_path_outside_tenant' && !e.message.includes(BETA.root));
    assert.strictEqual(project.tls.enabled, false, 'nothing switched on');
});

test('a component ending in a dot or a space is malformed, a name that only holds dots is not', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    for (const p of [
        path.join(ALPHA.root, 'deploy', 'own.', 'site.pem'),
        path.join(ALPHA.root, 'deploy', 'own ', 'site.pem'),
        path.join(OWN_DIR, 'site.pem.'),
        `${OWN_DIR}\\...\\site.pem`
    ]) {
        for (const read of [true, false]) {
            refused(confineTls(ALPHA, { certFile: p }, { read }), 'certFile', 'form');
        }
    }
    // `.` and `..` are steps, folded away before the folder checks.
    assert.strictEqual(confineTls(ALPHA, { certFile: `${OWN_DIR}\\.\\site.pem` }).ok, true);
    assert.strictEqual(confineTls(ALPHA, { certFile: `${OWN_DIR}\\x\\..\\site.pem` }).ok, true);
    assert.strictEqual(confineTls(ALPHA, { certFile: path.join(OWN_DIR, '..dots.pem') }, { read: false }).reason, 'unreadable');
});

test('a link that leads nowhere, named as the file itself, is outside, not missing', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const nowhere = path.join(OWN_DIR, 'nowhere.key');
    fs.symlinkSync(path.join(BETA.root, 'not-there'), nowhere, 'junction');
    for (const read of [true, false]) {
        refused(confineTls(ALPHA, { keyFile: nowhere }, { read }), 'keyFile', 'outside');
    }
});

test('the key hook runs once, on the key, only once every check has passed', (t) => {
    const seen = [];
    const hook = (f) => seen.push(f);
    const v = confineTls(ALPHA, { certFile: OWN_CERT, keyFile: OWN_KEY }, { protectKey: hook });
    assert.strictEqual(v.ok, true, JSON.stringify(v));
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(fs.statSync(seen[0]).ino, fs.statSync(OWN_KEY).ino, 'the key, not the certificate');

    seen.length = 0;
    confineTls(ALPHA, { certFile: OWN_CERT, keyFile: OWN_KEY }, { read: false, protectKey: hook });
    assert.strictEqual(seen.length, 0, 'a check that does not open the file does not touch it');
    refused(confineTls(ALPHA, { keyFile: BETA_KEY }, { protectKey: hook }), 'keyFile', 'outside');
    refused(confineTls(ALPHA, { certFile: ABSENT, keyFile: OWN_KEY }, { protectKey: hook }), 'certFile', 'unreadable');
    const link = betaHardLink();
    if (link) refused(confineTls(ALPHA, { keyFile: link }, { protectKey: hook }), 'keyFile', 'outside');
    assert.strictEqual(seen.length, 0, 'nothing refused is touched');

    const failed = confineTls(ALPHA, { certFile: OWN_CERT, keyFile: OWN_KEY },
        { protectKey: () => { throw new Error('acl'); } });
    refused(failed, 'keyFile', 'unprotected');
});

test('the key hook never touches a file that does not read as a private key', () => {
    const seen = [];
    const hook = (f) => seen.push(f);
    const notKey = path.join(OWN_DIR, 'settings.key');
    fs.writeFileSync(notKey, '{"not":"a key"}');
    const v = confineTls(ALPHA, { keyFile: notKey }, { protectKey: hook });
    refused(v, 'keyFile', 'unreadable');
    // A certificate named as the key is not a key either.
    refused(confineTls(ALPHA, { keyFile: OWN_CERT }, { protectKey: hook }), 'keyFile', 'unreadable');
    const big = path.join(OWN_DIR, 'big.key');
    fs.writeFileSync(big, Buffer.alloc(1024 * 1024 + 1, 0x41));
    refused(confineTls(ALPHA, { keyFile: big }, { protectKey: hook }), 'keyFile', 'unreadable');
    assert.deepStrictEqual(seen, []);
    // Without the hook, nothing changes: the bytes are read as they are.
    assert.strictEqual(confineTls(ALPHA, { keyFile: notKey }).ok, true);
});

test('every descriptor is closed, including the first when the second is refused', (t) => {
    const link = betaHardLink();
    if (!link) return t.skip('this volume made no hard link');
    let opened = 0;
    let closed = 0;
    const spy = spyFs({
        openSync: (...a) => { const fd = fs.openSync(...a); opened++; return fd; },
        closeSync: (fd) => { closed++; return fs.closeSync(fd); }
    });
    refused(confineTls(ALPHA, { certFile: OWN_CERT, keyFile: link }, { fs: spy }), 'keyFile', 'outside');
    assert.strictEqual(opened, 2);
    assert.strictEqual(closed, 2);

    opened = 0; closed = 0;
    assert.strictEqual(confineTls(ALPHA, { certFile: OWN_CERT, keyFile: OWN_KEY }, { fs: spy }).ok, true);
    assert.strictEqual(opened, 2);
    assert.strictEqual(closed, 2);
});

/* ------------------------------------------------------------------ */
/* a junction swapped around the open                                  */
/* ------------------------------------------------------------------ */

/**
 * `<alpha>\deploy\swap-<n>\x\b-site.key` is a decoy of alpha's own. The swap
 * turns `x` into a junction to the certificates of `beta`; the unswap puts the
 * real folder back.
 */
function swapRig(n) {
    const base = path.join(ALPHA.root, 'deploy', `swap-${n}`);
    const x = path.join(base, 'x');
    const kept = path.join(base, 'x-real');
    fs.mkdirSync(x, { recursive: true });
    fs.copyFileSync(OWN_KEY, path.join(x, 'b-site.key'));
    return {
        file: path.join(x, 'b-site.key'),
        swap() { fs.renameSync(x, kept); fs.symlinkSync(BETA_CERTS, x, 'junction'); },
        unswap() { fs.unlinkSync(x); fs.renameSync(kept, x); }
    };
}

test('U1: a junction swapped in just before the open is seen, and nothing of beta is returned', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    assert.strictEqual(fs.statSync(BETA_KEY).nlink, 1, 'the key of beta has one name, so nlink cannot be what refuses');
    const rig = swapRig(1);
    let swaps = 0;
    const spy = spyFs({ openSync: (...a) => { rig.swap(); swaps++; return fs.openSync(...a); } });
    refused(confineTls(ALPHA, { keyFile: rig.file }, { fs: spy }), 'keyFile', 'outside');
    assert.strictEqual(swaps, 1);
});

test('U2: a junction swapped in for the open and out again is seen by the file identity', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    assert.strictEqual(fs.statSync(BETA_KEY).nlink, 1, 'the key of beta has one name, so nlink cannot be what refuses');
    const rig = swapRig(2);
    let swaps = 0;
    const spy = spyFs({
        openSync: (...a) => {
            rig.swap();
            swaps++;
            try { return fs.openSync(...a); } finally { rig.unswap(); }
        }
    });
    refused(confineTls(ALPHA, { keyFile: rig.file }, { fs: spy }), 'keyFile', 'outside');
    assert.strictEqual(swaps, 1);
});

/* ------------------------------------------------------------------ */
/* the folders a site's own process can write                          */
/* ------------------------------------------------------------------ */

test('U3: a file under a site folder is refused before the disk is touched, races included', (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    // The race a check by path cannot close: `x` alternates folder, junction,
    // folder, junction across the first realpath, the open, the second realpath
    // and the final stat. Only refusing the whole subtree closes it.
    const dataDir = projectStore.dataDir(ALPHA, 'p1');
    const base = path.join(dataDir, 'race');
    const x = path.join(base, 'x');
    const kept = path.join(base, 'x-real');
    fs.mkdirSync(x, { recursive: true });
    fs.copyFileSync(OWN_KEY, path.join(x, 'b-site.key'));
    const toJunction = () => { fs.renameSync(x, kept); fs.symlinkSync(BETA_CERTS, x, 'junction'); };
    const toFolder = () => { fs.unlinkSync(x); fs.renameSync(kept, x); };
    let opened = 0;
    let realpaths = 0;
    const spy = spyFs({
        realpathNative: (...a) => {
            if (String(a[0]).includes('race')) {
                realpaths++;
                if (realpaths === 2) toFolder();
            }
            return fs.realpathSync.native(...a);
        },
        openSync: (...a) => { opened++; toJunction(); return fs.openSync(...a); },
        statSync: (...a) => {
            if (String(a[0]).includes('race')) toJunction();
            return fs.statSync(...a);
        }
    });
    refused(confineTls(ALPHA, { keyFile: path.join(x, 'b-site.key') }, { fs: spy }), 'keyFile', 'outside');
    assert.strictEqual(opened, 0, 'refused on the name, before any open');
});

test('a site folder is refused by name and by what it really is, missing file included', (t) => {
    const dataDir = projectStore.dataDir(ALPHA, 'p1');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.copyFileSync(OWN_CERT, path.join(dataDir, 'own.pem'));
    for (const read of [true, false]) {
        refused(confineTls(ALPHA, { certFile: path.join(dataDir, 'own.pem') }, { read }), 'certFile', 'outside');
        refused(confineTls(ALPHA, { certFile: path.join(dataDir, 'absent.pem') }, { read }), 'certFile', 'outside');
    }
    if (!WIN) return;
    // A trailing dot: Windows strips it from a path in its usual form, so
    // `sites.` may or may not mean `sites` depending on how the path is opened.
    // Refused for its shape, so the answer does not depend on that.
    const dotted = path.join(ALPHA.root, 'deploy', 'sites.', 'p1', 'data');
    for (const read of [true, false]) {
        refused(confineTls(ALPHA, { certFile: path.join(dotted, 'own.pem') }, { read }), 'certFile', 'form');
    }
    // Through a junction under the tenant folder that leads into a site folder,
    // and for a missing file too: the nearest existing ancestor is what decides.
    const link = path.join(ALPHA.root, 'deploy', 'lnk-sites');
    fs.symlinkSync(dataDir, link, 'junction');
    refused(confineTls(ALPHA, { certFile: path.join(link, 'own.pem') }), 'certFile', 'outside');
    refused(confineTls(ALPHA, { certFile: path.join(link, 'absent.pem') }, { read: false }), 'certFile', 'outside');
});

/* ------------------------------------------------------------------ */
/* the callers that only check, or only renew                          */
/* ------------------------------------------------------------------ */

test('renewal never touches a certificate outside the tenant, and renews one that is gone', () => {
    const ca = ssc.loadOrCreateCa(ALPHA, { protectKey: () => { } });
    assert.strictEqual(ssc.needsRenewal(ALPHA, betaSite.tls.certFile, ca.cert), false);
    assert.strictEqual(ssc.needsRenewal(ALPHA, ABSENT, ca.cert), true);
});
