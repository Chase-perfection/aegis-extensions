'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const keyAcl = require('../keyAcl');

function fakeRun({ sid = 'S-1-5-21-111-222-333-1001', failIcacls = false, saves = [] } = {}) {
    const calls = [];
    let saved = 0;
    let granted = [];
    const run = (cmd, args) => {
        calls.push([cmd, args]);
        if (cmd === 'whoami') return `"host\\svc","${sid}"\r\n`;
        if (cmd === 'icacls' && args[1] === '/inheritance:r') {
            granted = args.slice(3).map((g) => /^\*([^:]+):/.exec(g)[1]);
        }
        if (cmd === 'icacls' && args[1] === '/save' && !failIcacls) {
            // Each /save returns the next SDDL given, then exactly what was granted.
            const sddl = saves[saved++] || `D:PAI${granted.map((g) => `(A;OICI;FA;;;${g})`).join('')}`;
            fs.writeFileSync(args[2], Buffer.from(`﻿x\r\n${sddl}\r\n`, 'utf16le'));
            return '';
        }
        if (failIcacls) {
            const e = new Error('Command failed');
            e.stderr = 'Access is denied.';
            throw e;
        }
        return '';
    };
    return { run, calls };
}

test('protect runs icacls with inheritance removed and grants by SID', () => {
    const { run, calls } = fakeRun();
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    const whoami = calls.filter((c) => c[0] === 'whoami');
    assert.strictEqual(whoami.length, 1);
    assert.deepStrictEqual(whoami[0][1], ['/user', '/fo', 'csv', '/nh']);
    const icacls = calls.filter((c) => c[0] === 'icacls');
    // The grant, then one read back; a clean ACL needs no removal.
    assert.strictEqual(icacls.length, 2);
    assert.strictEqual(icacls[1][1][1], '/save');
    assert.deepStrictEqual(icacls[0], ['icacls', [
        'C:\\x\\machine.key', '/inheritance:r', '/grant:r',
        '*S-1-5-18:F', '*S-1-5-21-111-222-333-1001:F'
    ]]);
});

test('protect does not grant Administrators', () => {
    const { run, calls } = fakeRun();
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    assert.ok(!JSON.stringify(calls).includes('S-1-5-32-544'));
});

test('protect grants SYSTEM once when the service runs as SYSTEM', () => {
    const { run, calls } = fakeRun({ sid: 'S-1-5-18' });
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    const args = calls.find((c) => c[0] === 'icacls')[1];
    assert.deepStrictEqual(args.filter((a) => a.startsWith('*')), ['*S-1-5-18:F']);
});

test('protect throws key_acl_failed with the tool stderr on failure', () => {
    const { run } = fakeRun({ failIcacls: true });
    assert.throws(
        () => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /Access is denied/.test(e.message)
    );
});

test('protect throws key_acl_failed when the SID cannot be read', () => {
    const run = () => 'garbage';
    assert.throws(
        () => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed'
    );
});

test('protectDir grants SYSTEM and the service SID with inheritance to children, inheritance removed', () => {
    const { run, calls } = fakeRun();
    keyAcl.protectDir('C:\\x\\.machine.key.ab12', { run, platform: 'win32' });
    assert.deepStrictEqual(calls.find((c) => c[0] === 'icacls'), ['icacls', [
        'C:\\x\\.machine.key.ab12', '/inheritance:r', '/grant:r',
        '*S-1-5-18:(OI)(CI)F', '*S-1-5-21-111-222-333-1001:(OI)(CI)F'
    ]]);
});

test('protectDir with admins also grants Administrators, for the store folder an elevated script writes', () => {
    const { run, calls } = fakeRun();
    keyAcl.protectDir('C:\\x\\deploy', { run, platform: 'win32', admins: true });
    assert.deepStrictEqual(calls.find((c) => c[0] === 'icacls'), ['icacls', [
        'C:\\x\\deploy', '/inheritance:r', '/grant:r',
        '*S-1-5-18:(OI)(CI)F', '*S-1-5-21-111-222-333-1001:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'
    ]]);
});

test('protectDir throws key_acl_failed with the tool stderr on failure', () => {
    const { run } = fakeRun({ failIcacls: true });
    assert.throws(
        () => keyAcl.protectDir('C:\\x\\d', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /Access is denied/.test(e.message)
    );
});

test('takeOwnership sets the service SID as owner of the folder and everything in it', () => {
    const { run, calls } = fakeRun();
    keyAcl.takeOwnership('C:\\x\\deploy', { run, platform: 'win32' });
    assert.deepStrictEqual(calls.find((c) => c[0] === 'icacls'), ['icacls', [
        'C:\\x\\deploy', '/setowner', '*S-1-5-21-111-222-333-1001', '/T', '/C', '/L', '/Q'
    ]]);
});

test('takeOwnership throws key_acl_failed when an entry cannot be taken', () => {
    const { run } = fakeRun({ failIcacls: true });
    assert.throws(
        () => keyAcl.takeOwnership('C:\\x\\deploy', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /ownership/.test(e.message) && /Access is denied/.test(e.message)
    );
});

test('protectDir removes explicit entries for other principals and every deny entry', () => {
    const svc = 'S-1-5-21-111-222-333-1001';
    const { run, calls } = fakeRun({ saves: [
        `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${svc})(A;OICI;FA;;;BA)(A;OICI;FA;;;BU)(A;;FA;;;S-1-5-21-9-9-9-2001)(D;;WD;;;SY)`,
    ] });
    keyAcl.protectDir('C:\\x\\deploy', { run, platform: 'win32', admins: true });
    assert.deepStrictEqual(calls.filter((c) => c[0] === 'icacls' && /^\/remove/.test(c[1][1])).map((c) => c[1]), [
        ['C:\\x\\deploy', '/remove:g', '*S-1-5-32-545', '*S-1-5-21-9-9-9-2001'],
        ['C:\\x\\deploy', '/remove:d', '*S-1-5-18'],
    ]);
});

test('protect keeps Administrators out of the key: an explicit Administrators entry is removed', () => {
    const svc = 'S-1-5-21-111-222-333-1001';
    const { run, calls } = fakeRun({ saves: [`D:PAI(A;;FA;;;SY)(A;;FA;;;${svc})(A;;FA;;;BA)`] });
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    assert.ok(calls.some((c) => c[0] === 'icacls' && c[1][1] === '/remove:g' && c[1][2] === '*S-1-5-32-544'));
});

test('an entry still there after the removal throws key_acl_failed', () => {
    const bad = 'D:PAI(A;;FA;;;SY)(A;;FA;;;BU)';
    const { run } = fakeRun({ saves: [bad, bad] });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /still/.test(e.message));
});

test('an object or unknown entry the removal cannot target throws key_acl_failed', () => {
    const odd = 'D:PAI(A;;FA;;;SY)(OA;;FA;;;S-1-5-21-9-9-9-2001)';
    const { run } = fakeRun({ saves: [odd, odd] });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed');
});

test('untrustedEntries reads aliases and full SIDs', () => {
    const r = keyAcl.untrustedEntries('D:PAI(A;OICI;FA;;;SY)(A;ID;0x1200a9;;;BU)(D;;FA;;;WD)(A;;FA;;;S-1-5-21-1-2-3-500)',
        new Set(['S-1-5-18']));
    assert.deepStrictEqual(r, { allow: ['S-1-5-32-545', 'S-1-5-21-1-2-3-500'], deny: ['S-1-1-0'], other: 0 });
});

test('untrustedEntries reads the SDDL line only, never a path holding D: and a parenthesis', () => {
    const file = 'D:\\Aegis (old)\\deploy\r\nD:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BU)\r\n';
    assert.deepStrictEqual(keyAcl.untrustedEntries(file, new Set(['S-1-5-18'])).allow, ['S-1-5-32-545']);
});

test('untrustedEntries throws when the save holds no DACL', () => {
    assert.throws(() => keyAcl.untrustedEntries('C:\\x\\deploy\r\n', new Set()), (e) => e.code === 'key_acl_failed');
});

test('an entry the pattern cannot read (conditional, nested parentheses) counts as unremovable', () => {
    const r = keyAcl.untrustedEntries('D:PAI(A;;FA;;;SY)(XA;;FA;;;WD;(Member_of {SID(BA)}))', new Set(['S-1-5-18']));
    assert.ok(r.other > 0);
});

test('real icacls: protectDir strips an explicit Users entry it did not grant (Windows)', { skip: process.platform !== 'win32' }, () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-scrub-'));
    const dir = path.join(parent, 'store');
    const aclFile = path.join(parent, 'acl');
    const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
    fs.mkdirSync(dir);
    try {
        execFileSync(icacls, [dir, '/grant', '*S-1-5-32-545:(OI)(CI)F']);
        keyAcl.protectDir(dir);
        execFileSync(icacls, [dir, '/save', aclFile]);
        const sddl = fs.readFileSync(aclFile).toString('utf16le');
        assert.ok(!/;BU\)/.test(sddl) && !/S-1-5-32-545/.test(sddl), sddl);
        assert.ok(/D:PAI?\(/.test(sddl), 'inheritance removed');
    } finally {
        try { execFileSync(icacls, [dir, '/reset', '/T', '/C', '/Q']); } catch (_) { /* best effort */ }
        fs.rmSync(parent, { recursive: true, force: true });
    }
});

test('assertNoLinks refuses a junction inside the folder', { skip: process.platform !== 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-links-'));
    try {
        fs.mkdirSync(path.join(dir, 'store'));
        fs.mkdirSync(path.join(dir, 'other'));
        fs.symlinkSync(path.join(dir, 'other'), path.join(dir, 'store', 'j'), 'junction');
        assert.throws(() => keyAcl.assertNoLinks(path.join(dir, 'store')), (e) => e.code === 'key_acl_failed');
        fs.rmSync(path.join(dir, 'store', 'j'));
        keyAcl.assertNoLinks(path.join(dir, 'store'));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('takeOwnership does nothing off Windows', () => {
    let ran = false;
    keyAcl.takeOwnership('/var/lib/aegis/deploy', { run: () => { ran = true; return ''; }, platform: 'linux' });
    assert.strictEqual(ran, false);
});

test('real icacls: takeOwnership succeeds on a folder this account already owns (Windows)', { skip: process.platform !== 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-own-'));
    try {
        fs.writeFileSync(path.join(dir, 'f'), 'x');
        keyAcl.takeOwnership(dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('protect is skipped off Windows: chmod 0600 only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-keyacl-'));
    try {
        const f = path.join(dir, 'machine.key');
        fs.writeFileSync(f, 'k');
        let ran = false;
        keyAcl.protect(f, { run: () => { ran = true; return ''; }, platform: 'linux' });
        assert.strictEqual(ran, false);
        if (process.platform !== 'win32') assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('real icacls on a temp file works for the current user (Windows)', { skip: process.platform !== 'win32' }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-keyacl-'));
    try {
        const f = path.join(dir, 'machine.key');
        fs.writeFileSync(f, 'k');
        keyAcl.protect(f);
        assert.strictEqual(fs.readFileSync(f, 'utf8'), 'k');

        // Read the ACL back. Counted, not matched by principal name: the
        // names are localised.
        const sys32 = path.join(process.env.SystemRoot, 'System32');
        const acl = execFileSync(path.join(sys32, 'icacls.exe'), [f], { encoding: 'utf8' });
        assert.ok(!acl.includes('(I)'), 'inheritance is off');
        const who = execFileSync(path.join(sys32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
        const expected = who.includes('"S-1-5-18"') ? 1 : 2;
        assert.strictEqual((acl.match(/:\(/g) || []).length, expected);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('protect refuses to look tools up on PATH when SystemRoot is unset', () => {
    const saved = { SystemRoot: process.env.SystemRoot, windir: process.env.windir };
    try {
        delete process.env.SystemRoot;
        delete process.env.windir;
        // On Windows env names are case-insensitive; deleting both is enough.
        assert.throws(
            () => keyAcl.protect('C:\\x\\machine.key', { platform: 'win32' }),
            (e) => e.code === 'key_acl_failed' && /SystemRoot/.test(e.message)
        );
    } finally {
        for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
    }
});

// --- How icacls spells the service account --------------------------------
//
// `/save` writes a principal as an SDDL alias when it has one, and some
// aliases are relative to the host: the built-in Administrator of the local
// account database (RID 500) is `LA`, its Guest (RID 501) `LG`. A service
// running as that Administrator finds its own grant read back as `LA`.

const MACHINE = 'S-1-5-21-111-222-333';
const WELL_KNOWN = { 'S-1-5-18': 'SY', 'S-1-5-32-544': 'BA', 'S-1-5-32-545': 'BU' };
// How `/save` writes the rights icacls grants, as read on a real host.
const MASKS = { F: 'FA', '(R)': 'FR', '(RA,S)': '0x100080' };
// A file made where nothing is inherited, by an elevated administrator.
const CREATOR_DEFAULT = [{ type: 'A', sid: 'S-1-5-18' }, { type: 'A', sid: 'S-1-5-32-544' }];

/**
 * A small icacls: one explicit DACL per path, `/grant:r`, `/remove:g`,
 * `/remove:d` and `/save`, which writes each SID the way the host does.
 * `dacls` seeds the entries a path holds before Aegis touches it; `stuck`
 * lists SIDs whose removal icacls reports done but does not do; `onNew` is
 * what a path seen for the first time starts with (the probe file), as
 * explicit entries: a file made where nothing is inherited gets the default
 * DACL of its creator's token, which for an elevated administrator holds
 * SYSTEM and Administrators with full control.
 */
function hostRun({ sid, machine = MACHINE, dacls = {}, stuck = [], onNew = [], spellAs = {} }) {
    const acl = new Map(Object.entries(dacls).map(([p, e]) => [p, e.map((x) => ({ ...x }))]));
    const calls = [];
    const spell = (s) => spellAs[s] || WELL_KNOWN[s]
        || (s === `${machine}-500` ? 'LA' : s === `${machine}-501` ? 'LG' : s);
    const of = (p) => {
        if (!acl.has(p)) acl.set(p, onNew.map((x) => ({ ...x })));
        return acl.get(p);
    };
    const run = (cmd, args) => {
        calls.push([cmd, args]);
        if (cmd === 'whoami') return `"host\\svc","${sid}"\r\n`;
        const [target, op, ...rest] = args;
        const entries = of(target);
        if (op === '/inheritance:r' || op === '/grant:r') {
            // `/grant:r` replaces the explicit allow entries of the SID it names.
            for (const g of args.slice(args.indexOf('/grant:r') + 1).filter((a) => !a.startsWith('/'))) {
                const [, who, flags, perm] = /^\*([^:]+):((?:\((?:OI|CI)\))*)(F|\([A-Z,]+\))$/.exec(g);
                const keep = acl.get(target).filter((e) => e.type !== 'A' || e.sid !== who);
                keep.push({ type: 'A', sid: who, flags: flags ? 'OICI' : '', mask: MASKS[perm] });
                acl.set(target, keep);
            }
        } else if (op === '/remove:g' || op === '/remove:d') {
            const type = op === '/remove:g' ? 'A' : 'D';
            const gone = rest.map((s) => s.slice(1)).filter((s) => !stuck.includes(s));
            acl.set(target, entries.filter((e) => e.type !== type || !gone.includes(e.sid)));
        } else if (op === '/save') {
            const sddl = `D:PAI${of(target).map((e) => `(${e.type};${e.flags || ''};${e.mask || 'FA'};;;${spell(e.sid)})`).join('')}`;
            fs.writeFileSync(rest[0], Buffer.from(`\uFEFF${path.basename(target)}\r\n${sddl}\r\n`, 'utf16le'));
        }
        return '';
    };
    return { run, calls, acl };
}

const LOCAL_ADMIN = `${MACHINE}-500`;

test('a service running as the built-in Administrator protects its key: icacls reads its grant back as LA', () => {
    const { run, acl } = hostRun({ sid: LOCAL_ADMIN });
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    assert.deepStrictEqual(acl.get('C:\\x\\machine.key').map((e) => e.sid), ['S-1-5-18', LOCAL_ADMIN]);
});

test('a service running as the built-in Administrator restricts its store folder, Administrators included', () => {
    const { run } = hostRun({ sid: LOCAL_ADMIN });
    keyAcl.protectDir('C:\\x\\deploy', { run, platform: 'win32', admins: true });
    keyAcl.protectDir('C:\\x\\deploy\\.machine.key.ab12', { run, platform: 'win32' });
});

test('the built-in Administrator is trusted only when it is the service account: LA beside another service fails', () => {
    const { run } = hostRun({ sid: `${MACHINE}-1001`, dacls: { 'C:\\x\\machine.key': [{ type: 'A', sid: LOCAL_ADMIN }] } });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /still/.test(e.message));
});

test('a domain account with RID 500 does not make the local Administrator (LA) trusted', () => {
    const { run } = hostRun({ sid: 'S-1-5-21-777-888-999-500', dacls: { 'C:\\x\\machine.key': [{ type: 'A', sid: LOCAL_ADMIN }] } });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed');
});

test('as the built-in Administrator, the local Guest (LG) on the key still fails', () => {
    const { run } = hostRun({ sid: LOCAL_ADMIN, dacls: { 'C:\\x\\machine.key': [{ type: 'A', sid: `${MACHINE}-501` }] } });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed');
});

test('as the built-in Administrator, another user of the host is removed from the key', () => {
    const other = `${MACHINE}-1002`;
    const { run, calls, acl } = hostRun({ sid: LOCAL_ADMIN, dacls: { 'C:\\x\\machine.key': [{ type: 'A', sid: other }] } });
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    assert.ok(calls.some((c) => c[1][1] === '/remove:g' && c[1].includes(`*${other}`)));
    assert.ok(!acl.get('C:\\x\\machine.key').some((e) => e.sid === other));
});

test('as the built-in Administrator, another user that cannot be removed fails', () => {
    const other = `${MACHINE}-1002`;
    const { run } = hostRun({ sid: LOCAL_ADMIN, stuck: [other], dacls: { 'C:\\x\\machine.key': [{ type: 'A', sid: other }] } });
    // The message carries the DACL that was left, so a log tells which entry.
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /still/.test(e.message) && e.message.includes(`(left: D:PAI(A;;FA;;;${other})`));
});

test('as the built-in Administrator, a deny entry for the service account itself still fails', () => {
    const { run } = hostRun({ sid: LOCAL_ADMIN, stuck: [LOCAL_ADMIN], dacls: { 'C:\\x\\machine.key': [{ type: 'D', sid: LOCAL_ADMIN }] } });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed');
});

test('the probe finds the service account beside the default entries of a new file (SYSTEM, Administrators)', () => {
    const { run, acl } = hostRun({ sid: LOCAL_ADMIN, dacls: { 'C:\\x\\machine.key': [] }, onNew: CREATOR_DEFAULT });
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    assert.deepStrictEqual(acl.get('C:\\x\\machine.key').map((e) => e.sid), ['S-1-5-18', LOCAL_ADMIN]);
});

test('the store folder is restricted when new files carry the creator default DACL', () => {
    const { run } = hostRun({ sid: LOCAL_ADMIN, dacls: { 'C:\\x\\deploy': [] }, onNew: CREATOR_DEFAULT });
    keyAcl.protectDir('C:\\x\\deploy', { run, platform: 'win32', admins: true });
});

test('the probe gives the service account its full control back before deleting the file', () => {
    const { run, calls } = hostRun({ sid: LOCAL_ADMIN, dacls: { 'C:\\x\\machine.key': [] }, onNew: CREATOR_DEFAULT });
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    const probe = calls.filter((c) => c[0] === 'icacls' && /[\\/]probe$/.test(c[1][0]) && c[1].includes('/grant:r'));
    assert.deepStrictEqual(probe.map((c) => c[1].slice(1)), [
        ['/inheritance:r', '/grant:r', `*${LOCAL_ADMIN}:(RA,S)`, '/L'],
        ['/grant:r', `*${LOCAL_ADMIN}:F`, '/L'],
    ]);
});

test('a probe that reads back a group alias (DU) for the service is refused', () => {
    const svc = `${MACHINE}-1001`;
    const { run } = hostRun({ sid: svc, spellAs: { [svc]: 'DU' } });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /as DU/.test(e.message));
});

test('a probe that reads back LA for a service whose RID is not 500 is refused', () => {
    const svc = `${MACHINE}-1001`;
    const { run } = hostRun({ sid: svc, spellAs: { [svc]: 'LA' } });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /as LA/.test(e.message));
});

test('no probe folder is left beside the key, whether the probe is believed or refused', () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-probe-left-'));
    try {
        const key = path.join(parent, 'machine.key');
        const ok = hostRun({ sid: LOCAL_ADMIN, dacls: { [key]: [] }, onNew: CREATOR_DEFAULT });
        keyAcl.protect(key, { run: ok.run, platform: 'win32' });
        assert.deepStrictEqual(fs.readdirSync(parent), []);
        const refused = hostRun({ sid: LOCAL_ADMIN, dacls: { [key]: [] },
            onNew: [...CREATOR_DEFAULT, { type: 'A', sid: `${MACHINE}-501`, mask: '0x100080' }] });
        assert.throws(() => keyAcl.protect(key, { run: refused.run, platform: 'win32' }), (e) => e.code === 'key_acl_failed');
        assert.deepStrictEqual(fs.readdirSync(parent), []);
    } finally {
        fs.rmSync(parent, { recursive: true, force: true });
    }
});

test('a probe where another entry carries the same mark is not believed', () => {
    const { run } = hostRun({ sid: LOCAL_ADMIN, dacls: { 'C:\\x\\machine.key': [] },
        onNew: [...CREATOR_DEFAULT, { type: 'A', sid: `${MACHINE}-501`, mask: '0x100080' }] });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /cannot tell/.test(e.message));
});

test('a probe where the mark is a deny entry is not believed', () => {
    const { run } = hostRun({ sid: LOCAL_ADMIN, dacls: { 'C:\\x\\machine.key': [] },
        onNew: [{ type: 'D', sid: `${MACHINE}-501`, mask: '0x100080' }] });
    assert.throws(() => keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' }),
        (e) => e.code === 'key_acl_failed' && /cannot tell/.test(e.message));
});

test('a service account written as a full SID never triggers the probe', () => {
    const { run, calls } = hostRun({ sid: `${MACHINE}-1001` });
    keyAcl.protect('C:\\x\\machine.key', { run, platform: 'win32' });
    assert.strictEqual(calls.filter((c) => c[0] === 'icacls').length, 2);
});

test('untrustedEntries never reads a principal from the object prototype', () => {
    const r = keyAcl.untrustedEntries('D:PAI(A;;FA;;;SY)(A;;FA;;;constructor)', new Set(['S-1-5-18']));
    assert.deepStrictEqual(r, { allow: [], deny: [], other: 1 });
});

/**
 * The SID prefix of the local account database, read from how icacls spells
 * RID 501 of the current account's domain: `LG` only when that domain is the
 * local one. Null when the current account is a domain account.
 */
function localMachinePrefix(dir) {
    const sys32 = path.join(process.env.SystemRoot, 'System32');
    const who = execFileSync(path.join(sys32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' });
    const m = /"(S-1-5-21-\d+-\d+-\d+)-\d+"/.exec(who);
    if (!m) return null;
    const f = path.join(dir, 'spell');
    const save = path.join(dir, 'spell.acl');
    fs.writeFileSync(f, '');
    execFileSync(path.join(sys32, 'icacls.exe'), [f, '/grant', `*${m[1]}-501:R`]);
    execFileSync(path.join(sys32, 'icacls.exe'), [f, '/save', save]);
    const local = /;LG\)/.test(fs.readFileSync(save).toString('utf16le'));
    fs.rmSync(f);
    fs.rmSync(save);
    return local ? m[1] : null;
}

test('real icacls: a key protected for the built-in Administrator of this host passes the check (Windows)', { skip: process.platform !== 'win32' }, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-keyacl-la-'));
    try {
        const prefix = localMachinePrefix(dir);
        if (!prefix) { t.skip('the current account is not a local one, so the local SID prefix is unknown'); return; }
        const sys32 = path.join(process.env.SystemRoot, 'System32');
        // icacls for real; whoami answers as the host's built-in Administrator.
        const run = (cmd, args) => (cmd === 'whoami'
            ? `"host\\admin","${prefix}-500"\r\n`
            : execFileSync(path.join(sys32, `${cmd}.exe`), args, { encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }));
        const f = path.join(dir, 'machine.key');
        fs.writeFileSync(f, 'k');
        keyAcl.protect(f, { run, platform: 'win32' });
        execFileSync(path.join(sys32, 'icacls.exe'), [f, '/save', path.join(dir, 'acl')]);
        const sddl = fs.readFileSync(path.join(dir, 'acl')).toString('utf16le');
        assert.match(sddl, /^D:PAI?\(A;;FA;;;(SY|LA)\)\(A;;FA;;;(SY|LA)\)\r?$/m);
    } finally {
        // This account owns the key and the probe beside it, but has no entry
        // on either.
        try { execFileSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [dir, '/reset', '/T', '/C', '/Q']); } catch (_) { /* best effort */ }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('real icacls: the local Guest (LG) left on a folder makes protectDir fail (Windows)', { skip: process.platform !== 'win32' }, (t) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-keyacl-lg-'));
    const dir = path.join(parent, 'store');
    const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
    fs.mkdirSync(dir);
    try {
        const prefix = localMachinePrefix(parent);
        if (!prefix) { t.skip('the current account is not a local one, so the local SID prefix is unknown'); return; }
        execFileSync(icacls, [dir, '/grant', `*${prefix}-501:(OI)(CI)R`]);
        assert.throws(() => keyAcl.protectDir(dir), (e) => e.code === 'key_acl_failed');
    } finally {
        try { execFileSync(icacls, [dir, '/reset', '/T', '/C', '/Q']); } catch (_) { /* best effort */ }
        fs.rmSync(parent, { recursive: true, force: true });
    }
});

/*
 * Reading and replacing a folder's access list by SID, for the folders a
 * sandbox account works in. Never by name (the hosts are localised), never
 * through a link (`/L` on every call), and a list that cannot be read is an
 * error, never "no entry".
 */

/** A runner whose `/save` answers `sddl`, and which records every call. */
function saveRun(sddl, { sid = 'S-1-5-21-111-222-333-1001' } = {}) {
    const calls = [];
    const run = (cmd, args) => {
        calls.push([cmd, args]);
        if (cmd === 'whoami') return `"host\\svc","${sid}"\r\n`;
        if (cmd === 'icacls' && args[1] === '/save') {
            fs.writeFileSync(args[2], Buffer.from(`\uFEFFx\r\n${typeof sddl === 'function' ? sddl(calls) : sddl}\r\n`, 'utf16le'));
        }
        return '';
    };
    return { run, calls };
}

const SITE = 'S-1-5-21-111-222-333-1005';

test('daclEntries reads aliases, full SIDs, flags and masks', () => {
    const { run } = saveRun(`D:PAI(A;OICI;FA;;;SY)(A;OICIID;0x1301bf;;;${SITE})(D;OICI;0x100116;;;BU)(A;OICIIO;GA;;;CO)(A;;FR;;;S-1-5-32-546)`);
    assert.deepStrictEqual(keyAcl.daclEntries('C:\\x\\data', { run }), [
        { type: 'A', flags: ['OI', 'CI'], mask: 0x1f01ff, sid: 'S-1-5-18' },
        { type: 'A', flags: ['OI', 'CI', 'ID'], mask: 0x1301bf, sid: SITE },
        { type: 'D', flags: ['OI', 'CI'], mask: 0x100116, sid: 'S-1-5-32-545' },
        { type: 'A', flags: ['OI', 'CI', 'IO'], mask: 0x10000000, sid: 'S-1-3-0' },
        { type: 'A', flags: [], mask: 0x120089, sid: 'S-1-5-32-546' }
    ]);
});

test('daclEntries throws on an entry it cannot read, never reads it as absent', () => {
    for (const sddl of [
        `D:PAI(A;OICI;FA;;;SY)(XA;OICI;FA;;;WD;(Member_of {SID(BA)}))`,
        `D:PAI(OA;;CC;bf967aba-0de6-11d0-a285-00aa003049e2;;${SITE})`,
        `D:PAI(A;OICI;FA;;;ZZ)`
    ]) {
        const { run } = saveRun(sddl);
        assert.throws(() => keyAcl.daclEntries('C:\\x\\data', { run }), (e) => e.code === 'key_acl_failed', sddl);
    }
});

test('daclEntries names every call with /L', () => {
    const { run, calls } = saveRun('D:PAI(A;OICI;FA;;;SY)');
    keyAcl.daclEntries('C:\\x\\data', { run });
    for (const [cmd, args] of calls.filter((c) => c[0] === 'icacls')) assert.ok(args.includes('/L'), `${cmd} ${args.join(' ')}`);
});

test('hasExplicitGrant: an explicit inheritable allow for the SID, with at least the right', () => {
    const has = (sddl, sid, right) => keyAcl.hasExplicitGrant('C:\\x\\data', sid, right, saveRun(sddl));
    assert.strictEqual(has(`D:AI(A;OICI;0x1301bf;;;${SITE})`, SITE, 'M'), true);
    assert.strictEqual(has(`D:AI(A;OICI;FA;;;${SITE})`, SITE, 'M'), true, 'full control holds modify');
    assert.strictEqual(has(`D:AI(A;OICIID;0x1301bf;;;${SITE})`, SITE, 'M'), false, 'inherited');
    assert.strictEqual(has(`D:AI(A;OICIIO;0x1301bf;;;${SITE})`, SITE, 'M'), false, 'inherit only');
    assert.strictEqual(has(`D:AI(A;CI;0x1301bf;;;${SITE})`, SITE, 'M'), false, 'not carried to files');
    assert.strictEqual(has(`D:AI(A;OICI;0x1200a9;;;${SITE})`, SITE, 'M'), false, 'read only');
    assert.strictEqual(has(`D:AI(A;OICI;0x1301bf;;;S-1-5-21-111-222-333-1006)`, SITE, 'M'), false, 'another SID');
    assert.strictEqual(has(`D:AI(A;OICI;0x1200a9;;;${SITE})`, SITE, 'RX'), true);
});

test('hasExplicitGrant throws when the list cannot be read', () => {
    const run = (cmd) => {
        if (cmd === 'whoami') return '"host\\svc","S-1-5-18"\r\n';
        throw Object.assign(new Error('Command failed'), { stderr: 'Access is denied.' });
    };
    assert.throws(() => keyAcl.hasExplicitGrant('C:\\x\\data', SITE, 'M', { run }), (e) => e.code === 'key_acl_failed');
});

const BUILD_ENTRIES = [
    { sid: 'S-1-5-18', rights: 'F' },
    { sid: 'S-1-5-32-544', rights: 'F' },
    { sid: SITE, rights: 'M' },
    { sid: 'S-1-3-4', rights: 'M' }
];

test('exactDacl replaces the list, removes what it did not grant, by SID and with /L on each call', () => {
    const { run, calls } = saveRun((c) => (c.filter((x) => x[1][1] === '/save').length === 1
        ? `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;${SITE})(A;OICI;0x1301bf;;;OW)(A;OICI;FA;;;WD)(D;OICI;FA;;;SY)`
        : `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;${SITE})(A;OICI;0x1301bf;;;OW)`));
    keyAcl.exactDacl('C:\\x\\ws', BUILD_ENTRIES, { run });
    const icacls = calls.filter((c) => c[0] === 'icacls').map((c) => c[1]);
    assert.ok(icacls.some((a) => JSON.stringify(a) === JSON.stringify(['C:\\x\\ws', '/inheritance:r', '/grant:r',
        '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', `*${SITE}:(OI)(CI)M`, '*S-1-3-4:(OI)(CI)M', '/L'])), 'the grant');
    assert.ok(icacls.some((a) => a[1] === '/remove:g' && a.includes('*S-1-1-0')), 'Everyone removed');
    assert.ok(icacls.some((a) => a[1] === '/remove:d' && a.includes('*S-1-5-18')), 'deny removed');
    for (const a of icacls) assert.ok(a.includes('/L'), a.join(' '));
});

test('exactDacl throws when an entry it did not grant is still there', () => {
    const { run } = saveRun(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;${SITE})(A;OICI;0x1301bf;;;OW)(A;OICI;FA;;;WD)`);
    assert.throws(() => keyAcl.exactDacl('C:\\x\\ws', BUILD_ENTRIES, { run }), (e) => e.code === 'key_acl_failed' && /WD|S-1-1-0/.test(e.message));
});

test('daclMatches: protected, exactly the entries, at their masks; a read error is no match', () => {
    const exact = `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;${SITE})(A;OICI;0x1301bf;;;OW)`;
    const matches = (sddl) => keyAcl.daclMatches('C:\\x\\ws', BUILD_ENTRIES, saveRun(sddl));
    assert.strictEqual(matches(exact), true);
    assert.strictEqual(matches(exact.replace('D:PAI', 'D:AI')), false, 'inheritance not cut');
    assert.strictEqual(matches(`${exact}(A;OICI;FA;;;WD)`), false, 'one entry more');
    assert.strictEqual(matches(exact.replace(`0x1301bf;;;${SITE}`, `FA;;;${SITE}`)), false, 'full control for the account');
    assert.strictEqual(matches(exact.replace('(A;OICI;0x1301bf;;;OW)', '')), false, 'owner rights missing');
    assert.strictEqual(matches(`${exact}(D;OICI;FA;;;BU)`), false, 'a deny entry');
    const fails = (cmd) => {
        if (cmd === 'whoami') return '"host\\svc","S-1-5-18"\r\n';
        throw Object.assign(new Error('Command failed'), { stderr: 'Access is denied.' });
    };
    assert.strictEqual(keyAcl.daclMatches('C:\\x\\ws', BUILD_ENTRIES, { run: fails }), false);
});

test('real icacls: exactDacl removes an Everyone entry and a deny it did not grant (Windows)', { skip: process.platform !== 'win32' }, () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-exact-'));
    const dir = path.join(parent, 'ws');
    const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
    const me = /"(S-1-[0-9-]+)"/.exec(execFileSync(path.join(process.env.SystemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }))[1];
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'f.txt'), 'f');
    const entries = [{ sid: me, rights: 'F' }, { sid: 'S-1-5-18', rights: 'F' }, { sid: 'S-1-5-32-546', rights: 'M' }, { sid: 'S-1-3-4', rights: 'M' }];
    try {
        execFileSync(icacls, [dir, '/grant', '*S-1-1-0:(OI)(CI)F', '/Q']);
        execFileSync(icacls, [dir, '/deny', '*S-1-5-7:(OI)(CI)(W)', '/Q']);
        assert.strictEqual(keyAcl.daclMatches(dir, entries), false);
        keyAcl.exactDacl(dir, entries);
        assert.strictEqual(keyAcl.daclMatches(dir, entries), true);
        const sddl = (() => { execFileSync(icacls, [dir, '/save', path.join(parent, 'acl')]); return fs.readFileSync(path.join(parent, 'acl')).toString('utf16le'); })();
        assert.doesNotMatch(sddl, /;WD\)|S-1-1-0|\(D;/, sddl);
        assert.strictEqual(keyAcl.hasExplicitGrant(dir, 'S-1-5-32-546', 'M'), true);
    } finally {
        // This user keeps full control in the list it set: no reset needed.
        fs.rmSync(parent, { recursive: true, force: true });
    }
});

// Removed first, then granted: a grant that succeeds and a removal that fails
// would leave the foreign entry beside a list that reads as just set.
test('exactDacl removes the entries it did not grant before it grants', () => {
    const { run, calls } = saveRun((c) => (c.filter((x) => x[1][1] === '/save').length === 1
        ? `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;${SITE})(A;OICI;0x1301bf;;;OW)(A;OICI;FA;;;WD)(D;OICI;FA;;;SY)`
        : `D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1301bf;;;${SITE})(A;OICI;0x1301bf;;;OW)`));
    keyAcl.exactDacl('C:\\x\\ws', BUILD_ENTRIES, { run });
    const icacls = calls.filter((c) => c[0] === 'icacls').map((c) => c[1]);
    const grant = icacls.findIndex((a) => a.includes('/grant:r'));
    const removeAllow = icacls.findIndex((a) => a[1] === '/remove:g' && a.includes('*S-1-1-0'));
    const removeDeny = icacls.findIndex((a) => a[1] === '/remove:d' && a.includes('*S-1-5-18'));
    assert.ok(removeAllow !== -1 && removeAllow < grant, `Everyone removed after the grant: ${JSON.stringify(icacls)}`);
    assert.ok(removeDeny !== -1 && removeDeny < grant, `deny removed after the grant: ${JSON.stringify(icacls)}`);
});

test('a list line that cannot be read is key_acl_failed, never a bare error', () => {
    for (const sddl of ['D:PAI(A;OICI;FA;;;SY', 'D:PAI(A;OICI;FA;;;SY)junk', 'D:PAI(A;OICI;FA;;SY)']) {
        const { run } = saveRun(sddl);
        assert.throws(() => keyAcl.daclEntries('C:\\x\\data', { run }), (e) => e.code === 'key_acl_failed', JSON.stringify(sddl));
    }
});

test('an audit part after the list does not make the list unreadable', () => {
    const { run } = saveRun('D:PAI(A;OICI;FA;;;SY)S:AI(AU;OICISA;FA;;;WD)');
    assert.deepStrictEqual(keyAcl.daclEntries('C:\\x\\data', { run }).map((e) => e.sid), ['S-1-5-18']);
});
