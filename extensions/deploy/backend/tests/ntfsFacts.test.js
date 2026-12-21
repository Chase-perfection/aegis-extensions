'use strict';

/**
 * What Windows does with a link a sandboxed process can plant, measured on
 * this host. The link guard and the sandbox rely on each of these facts: an
 * assertion here that fails is a design that no longer holds, not a test to
 * adjust. Each value read is printed as one `[ntfs-fact]` line, so the CI log
 * of the runner says what it measured there.
 *
 * Every link points at a witness folder under the same temporary root, which
 * carries entries of its own (an allow for Users, a deny for anonymous logon
 * sessions) so that a change made through the link shows in its access list.
 * Where an operation replaces an access list, the current user keeps full
 * control, or the test could not clean up; "the account" is Guests, an
 * existing SID that is not the current user.
 *
 * Windows only. On a workstation without the variable a missing condition
 * skips; with AEGIS_REQUIRE_REAL_FS=1 it fails (helpers/realFs.js).
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const { requireRealFs, realFsRequired } = require('./helpers/realFs');
const H = require('./helpers/reparse');

const WIN = process.platform === 'win32';
const SYSTEM = 'S-1-5-18';
const ADMINS = 'S-1-5-32-544';
const OWNER_RIGHTS = 'S-1-3-4';
const ACCOUNT = 'S-1-5-32-546';
const FOREIGN = 'S-1-5-32-545';
const DENIED = 'S-1-5-7';
// A second existing SID, for a site whose account changed between two starts.
const NEXT_ACCOUNT = 'S-1-5-32-558';
const MASK_M = 0x1301bf;
const MASK_RX = 0x1200a9;

const ME = WIN ? H.currentSid() : null;

function note(t, key, value) {
    const line = `[ntfs-fact] ${key}: ${JSON.stringify(value)}`;
    t.diagnostic(line);
}

function scratch(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-ntfs-'));
    t.after(() => H.removeNoFollow(root));
    return root;
}

function witness(dir) {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'b');
    H.icacls([dir, '/grant', `*${FOREIGN}:(OI)(CI)(RX)`]);
    H.icacls([dir, '/deny', `*${DENIED}:(OI)(CI)(W)`]);
    return dir;
}

function listTree(dir, base = dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        out.push(path.relative(base, p) + (e.isDirectory() ? '\\' : ''));
        if (e.isDirectory() && !e.isSymbolicLink()) out.push(...listTree(p, base));
    }
    return out.sort();
}

/** The witness as a whole: its entries and the access list of each. */
function state(w) {
    return { files: listTree(w), dacl: H.saveDacl(w, { tree: true }) };
}

/**
 * Makes each `{ kind: 'junction' | 'volume' | ..., link, target }` and checks
 * the fixture itself: the link exists and lists what its target holds.
 */
function makeLinks(specs) {
    const mounted = H.mountPoints(specs.filter((s) => s.kind !== 'junction'));
    for (const m of mounted) assert.ok(m.ok, `fixture: mount point ${m.link} not set (${m.code}): ${m.error}`);
    for (const s of specs) if (s.kind === 'junction') H.junction(s.link, s.target);
    for (const s of specs) {
        if (s.file) continue;
        assert.deepStrictEqual(fs.readdirSync(s.link).sort(), fs.readdirSync(s.target).sort(),
            `fixture: ${s.kind} ${s.link} does not lead to its target`);
    }
}

function entryOf(p) {
    return fs.readdirSync(path.dirname(p), { withFileTypes: true }).find((e) => e.name.toLowerCase() === path.basename(p).toLowerCase());
}

/** An explicit, inheritable allow for `sid` with at least `mask`, as `hasExplicitGrant` will read it. */
function explicitGrant(saved, sid, mask) {
    const [line] = H.daclLines(saved);
    return H.aces(line).some((a) => a.type === 'A' && a.sid === sid && !a.flags.includes('ID') && !a.flags.includes('IO')
        && a.flags.includes('OI') && a.flags.includes('CI') && (a.mask & mask) === mask);
}

function inheritedGrant(saved, sid, mask) {
    const [line] = H.daclLines(saved);
    return H.aces(line).some((a) => a.type === 'A' && a.sid === sid && a.flags.includes('ID') && (a.mask & mask) === mask);
}

/** The masks of the inherited allows for `sid` on one entry. */
function inheritedMasks(saved, sid) {
    const [line] = H.daclLines(saved);
    return H.aces(line).filter((a) => a.type === 'A' && a.sid === sid && a.flags.includes('ID')).map((a) => a.mask);
}

/** Whether `sid` appears in any entry of one access list. */
function mentions(saved, sid) {
    const [line] = H.daclLines(saved);
    return H.aces(line).some((a) => a.sid === sid);
}

const KINDS = ['junction', 'volume'];

/**
 * The icacls sequences Deploy keeps, each against `p`, with the arguments the
 * code passes (`runtime.js` grantAccess and grantData, `builder.js`
 * scopeWorkspace): `/L` everywhere, and a grant on the named folder alone,
 * never `/T`, which goes through a junction with or without `/L` (logged
 * below, not asserted).
 */
const grantOnFolder = (p, sid, right) => [p, '/grant', `*${sid}:(OI)(CI)(${right})`, '/L', '/Q'];
const SEQUENCES = {
    'replace the access list exactly': (p) => [
        [p, '/inheritance:r', '/grant:r', `*${SYSTEM}:(OI)(CI)F`, `*${ADMINS}:(OI)(CI)F`, `*${ME}:(OI)(CI)F`,
            `*${ACCOUNT}:(OI)(CI)M`, `*${OWNER_RIGHTS}:(OI)(CI)M`, '/Q', '/L'],
        [p, '/remove:g', `*${FOREIGN}`, '/Q', '/L'],
        [p, '/remove:d', `*${DENIED}`, '/Q', '/L']
    ],
    'grant inheritable modify on the folder alone': (p) => [grantOnFolder(p, ACCOUNT, 'M')],
    'grant inheritable read on the folder alone': (p) => [grantOnFolder(p, ACCOUNT, 'RX')],
    'save': (p, dir) => [[p, '/save', path.join(dir, 'saved.acl'), '/L']]
};

function runSequence(seq) {
    const errors = [];
    for (const args of seq) {
        try { H.icacls(args); } catch (e) { errors.push({ args: args.slice(1).join(' '), status: e.status }); }
    }
    return errors;
}

/** The paths under the witness whose access list differs, by `/save` record. */
function changedPaths(before, after) {
    const records = (saved) => {
        const lines = String(saved).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const out = {};
        for (let i = 0; i + 1 < lines.length; i += 2) out[lines[i]] = lines[i + 1];
        return out;
    };
    const b = records(before);
    const a = records(after);
    return [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => b[k] !== a[k]).sort();
}

test('the host the facts below were measured on', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    note(t, 'host', { node: process.version, release: os.release(), arch: process.arch });
});

for (const [name, sequence] of Object.entries(SEQUENCES)) {
    test(`icacls ${name}, with /L, on a junction or on a folder holding one, leaves the folder it points to as it was`, (t) => {
        if (!WIN) return requireRealFs(t, 'Windows only');
        const root = scratch(t);
        const cases = [];
        for (const kind of KINDS) {
            for (const position of ['target', 'child']) {
                const dir = path.join(root, `${kind}-${position}`);
                fs.mkdirSync(dir);
                const w = witness(path.join(dir, 'w'));
                let link = path.join(dir, 'J');
                let op = link;
                if (position === 'child') {
                    op = path.join(dir, 'P');
                    fs.mkdirSync(op);
                    fs.writeFileSync(path.join(op, 'plain.txt'), 'p');
                    link = path.join(op, 'J');
                }
                cases.push({ kind, position, seq: sequence(op, dir), w, link });
            }
        }
        makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
        const changed = [];
        for (const c of cases) {
            const before = state(c.w);
            const errors = runSequence(c.seq);
            const after = state(c.w);
            const paths = changedPaths(before.dacl, after.dacl);
            note(t, 'icacls-L', { sequence: name, kind: c.kind, position: c.position, refused: errors, witnessPathsChanged: paths });
            if (paths.length || JSON.stringify(after.files) !== JSON.stringify(before.files)) changed.push(`${c.kind} as ${c.position}: ${paths.join(', ')}`);
        }
        assert.deepStrictEqual(changed, [], `"${name}" with /L changed the folder a junction points to`);
    });
}

test('the comparison above sees a change made through a junction', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = KINDS.map((kind) => {
        const dir = path.join(root, kind);
        fs.mkdirSync(dir);
        return { kind, w: witness(path.join(dir, 'w')), link: path.join(dir, 'J') };
    });
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
    for (const c of cases) {
        // The junction named alone, without /L: logged, not asserted.
        let before = state(c.w);
        const errors = runSequence([[c.link, '/grant', `*${ACCOUNT}:(OI)(CI)(M)`, '/Q']]);
        note(t, 'icacls-without-L', { kind: c.kind, refused: errors, witnessPathsChanged: changedPaths(before.dacl, state(c.w).dacl).length });
        // A path through the junction: the witness's own folder is changed.
        before = state(c.w);
        H.icacls([path.join(c.link, 'sub'), '/grant', `*${ACCOUNT}:(OI)(CI)(RX)`, '/Q']);
        assert.notStrictEqual(state(c.w).dacl, before.dacl, `a grant on a path through a ${c.kind} did not show in the witness`);
    }
});

test('icacls /save with /L reads the junction, not its target, and a path it cannot read is an error', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = KINDS.map((kind) => {
        const dir = path.join(root, kind);
        fs.mkdirSync(dir);
        return { kind, w: witness(path.join(dir, 'w')), link: path.join(dir, 'J') };
    });
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
    for (const c of cases) {
        const onTarget = H.saveDacl(c.w);
        const onLink = H.saveDacl(c.link, { link: true });
        const found = { target: explicitGrant(onTarget, FOREIGN, MASK_RX), link: explicitGrant(onLink, FOREIGN, MASK_RX) };
        note(t, 'save-L', { kind: c.kind, linkDacl: H.daclLines(onLink)[0], grantFoundBySid: found });
        assert.strictEqual(found.target, true, 'fixture: the witness carries the distinctive grant');
        assert.strictEqual(found.link, false, `/save /L on a ${c.kind} returned its target's access list`);
    }

    // A folder whose list the owner may not read (an owner-rights entry
    // without READ_CONTROL) also makes /save exit non-zero, but a user without
    // elevation cannot remove such a folder afterwards, so the test reads a
    // missing path only.
    let status = 0;
    try { H.saveDacl(path.join(root, 'missing'), { link: true }); } catch (e) { status = e.status; }
    note(t, 'save-unreadable', { exitStatus: status });
    assert.notStrictEqual(status, 0, 'a path icacls cannot read came back as an access list');
});

test('readdir marks directory reparse points as links, and lstat and realpath on them', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const w = witness(path.join(root, 'w'));
    const specs = [
        { kind: 'junction', link: path.join(root, 'junction'), target: w },
        { kind: 'volume', link: path.join(root, 'volume'), target: w },
        { kind: 'globalroot', link: path.join(root, 'globalroot'), target: w }
    ];
    makeLinks(specs);
    // A whole volume mounted on an empty folder: only read here, never
    // written to, removed or walked.
    const [mount] = H.mountPoints([{ kind: 'volumeRoot', link: path.join(root, 'volumeRoot'), target: w }]);
    assert.ok(mount.ok, `fixture: volume mount point not set (${mount.code})`);
    for (const name of ['junction', 'volume', 'globalroot', 'volumeRoot']) {
        const p = path.join(root, name);
        const e = entryOf(p);
        let real;
        try { real = fs.realpathSync.native(p); } catch (err) { real = `throws ${err.code}`; }
        const value = {
            direntLink: e.isSymbolicLink(), direntDir: e.isDirectory(),
            lstatLink: fs.lstatSync(p).isSymbolicLink(), realpath: real, lexical: p
        };
        note(t, `reparse-${name}`, value);
        if (name === 'volume' || name === 'globalroot') {
            assert.ok(real.startsWith('throws') || real.toLowerCase() !== p.toLowerCase(),
                `realpath.native of a ${name} junction reads as the junction's own path: a containment check by real path would pass it`);
        }
    }
});

test('a symbolic link to a file or to a folder reads as a link in readdir', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const w = witness(path.join(root, 'w'));
    const made = {};
    for (const [name, target, type] of [['fileLink', path.join(w, 'a.txt'), 'file'], ['dirLink', w, 'dir']]) {
        try {
            fs.symlinkSync(target, path.join(root, name), type);
            made[name] = true;
        } catch (e) {
            if (e.code !== 'EPERM') throw e;
            return requireRealFs(t, 'creating a symbolic link needs SeCreateSymbolicLinkPrivilege or developer mode');
        }
    }
    const file = entryOf(path.join(root, 'fileLink'));
    const dir = entryOf(path.join(root, 'dirLink'));
    note(t, 'symlink-file', { direntLink: file.isSymbolicLink(), direntFile: file.isFile() });
    note(t, 'symlink-dir', { direntLink: dir.isSymbolicLink(), direntDir: dir.isDirectory() });
    assert.strictEqual(file.isSymbolicLink(), true, 'readdir does not mark a file symbolic link: a copy by Dirent would follow it');
});

test('a mount point on a file is refused by NTFS, or reads as a link in readdir', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const target = path.join(root, 'target.txt');
    fs.writeFileSync(target, 't');
    const link = path.join(root, 'fileJunction');
    const [r] = H.mountPoints([{ kind: 'plain', link, target, file: true }]);
    const e = entryOf(link);
    note(t, 'file-junction', { set: r.ok, win32Error: r.code, direntLink: e.isSymbolicLink() });
    if (r.ok) assert.strictEqual(e.isSymbolicLink(), true, 'a file junction exists and readdir does not mark it');
    // 267, ERROR_DIRECTORY: NTFS takes a mount point on a folder only.
    else assert.strictEqual(r.code, 267, `setting a file junction failed for another reason: ${r.error}`);
});

test('unlink and rmdir of a junction remove the entry and never what it points to', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = [];
    for (const kind of KINDS) {
        for (const how of ['unlink', 'rmdir', 'unlink then rmdir']) {
            const dir = path.join(root, String(cases.length));
            fs.mkdirSync(dir);
            cases.push({ kind, how, w: witness(path.join(dir, 'w')), link: path.join(dir, 'J') });
        }
    }
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
    for (const c of cases) {
        const before = state(c.w);
        const tried = [];
        const calls = c.how === 'unlink' ? ['unlinkSync'] : c.how === 'rmdir' ? ['rmdirSync'] : ['unlinkSync', 'rmdirSync'];
        for (const call of calls) {
            try {
                fs[call](c.link);
                tried.push({ call, ok: true });
                break;
            } catch (e) {
                tried.push({ call, ok: false, code: e.code });
            }
        }
        const gone = !entryOf(c.link);
        note(t, 'remove-link', { kind: c.kind, how: c.how, tried, entryGone: gone });
        assert.deepStrictEqual(state(c.w), before, `${c.how} of a ${c.kind} touched the folder it points to`);
    }
});

test('rename moves a junction itself, and is refused while a process holds something inside the folder', async (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = KINDS.map((kind) => {
        const dir = path.join(root, kind);
        fs.mkdirSync(dir);
        return { kind, w: witness(path.join(dir, 'w')), link: path.join(dir, 'J'), to: path.join(dir, 'moved') };
    });
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
    for (const c of cases) {
        const before = state(c.w);
        fs.renameSync(c.link, c.to);
        const moved = entryOf(c.to);
        note(t, 'rename-link', { kind: c.kind, oldGone: !entryOf(c.link), newIsLink: !!moved && moved.isSymbolicLink() });
        assert.ok(!entryOf(c.link) && moved && moved.isSymbolicLink(), `rename of a ${c.kind} did not move the link itself`);
        assert.deepStrictEqual(state(c.w), before, `rename of a ${c.kind} touched the folder it points to`);
        assert.deepStrictEqual(fs.readdirSync(c.to).sort(), fs.readdirSync(c.w).sort(), 'the moved link still leads to its target');
    }

    const tryRename = (from, to) => {
        try { fs.renameSync(from, to); return { ok: true }; } catch (e) { return { ok: false, code: e.code }; }
    };
    const REFUSED = ['EBUSY', 'EPERM', 'EACCES'];

    // A process whose current folder is inside: the application's folder in
    // `releases`, as a site has it.
    const project = path.join(root, 'project');
    fs.mkdirSync(path.join(project, 'releases', 'v1'), { recursive: true });
    const holder = spawn(H.system32('PING.EXE'), ['-n', '60', '127.0.0.1'],
        { cwd: path.join(project, 'releases', 'v1'), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    t.after(() => { try { holder.kill(); } catch (_) { /* gone */ } });
    // Running, not just created: its first line of output comes after its
    // current folder is open.
    await new Promise((resolve, reject) => { holder.stdout.once('data', resolve); holder.once('error', reject); });
    const whileCwd = tryRename(project, `${project}-parked`);
    note(t, 'rename-while-cwd-inside', whileCwd);
    assert.ok(!whileCwd.ok && REFUSED.includes(whileCwd.code), `a folder renamed while a process runs inside it: ${JSON.stringify(whileCwd)}`);

    const killedAt = Date.now();
    const exited = new Promise((resolve) => holder.once('exit', () => resolve(Date.now() - killedAt)));
    holder.kill();
    let delay = null;
    while (Date.now() - killedAt < 10000) {
        if (tryRename(project, `${project}-parked`).ok) { delay = Date.now() - killedAt; break; }
        await new Promise((r) => setTimeout(r, 10));
    }
    note(t, 'rename-after-kill-ms', { exitAfterMs: await exited, renameAfterMs: delay });

    // A file held open by another process, shared for reading only, the way
    // a .NET or native program opens a file by default.
    const dir2 = path.join(root, 'held');
    fs.mkdirSync(dir2);
    const file = path.join(dir2, 'log.txt');
    fs.writeFileSync(file, 'x');
    const script = "$f = [IO.File]::Open($env:AEGIS_HELD_FILE, 'Open', 'Read', 'Read'); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep -Seconds 60";
    const ps = spawn(H.system32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script],
        { env: H.windowsPowerShellEnv({ AEGIS_HELD_FILE: file }), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    t.after(() => { try { ps.kill(); } catch (_) { /* gone */ } });
    await new Promise((resolve, reject) => {
        ps.stdout.on('data', (b) => { if (/held/.test(String(b))) resolve(); });
        ps.once('exit', () => reject(new Error('fixture: the holder exited before opening the file')));
    });
    const whileHeld = tryRename(dir2, `${dir2}-parked`);
    note(t, 'rename-while-file-held', whileHeld);
    assert.ok(!whileHeld.ok && REFUSED.includes(whileHeld.code), `a folder renamed while a file in it is open: ${JSON.stringify(whileHeld)}`);
    const psGone = new Promise((r) => ps.once('exit', r));
    ps.kill();
    await psGone;

    // The same with the file opened by Node, which shares delete: logged only.
    const dir3 = path.join(root, 'heldByNode');
    fs.mkdirSync(dir3);
    const fd = fs.openSync(path.join(dir3, 'log.txt'), 'w');
    const byNode = tryRename(dir3, `${dir3}-parked`);
    fs.closeSync(fd);
    note(t, 'rename-while-file-held-by-node', byNode);
});

test('a grant without /T on a folder holding a junction reaches its ordinary files and not the junction target', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = [];
    for (const kind of KINDS) {
        for (const how of ['grant', 'exact']) {
            const dir = path.join(root, String(cases.length));
            fs.mkdirSync(dir);
            const p = path.join(dir, 'P');
            fs.mkdirSync(path.join(p, 'plainSub'), { recursive: true });
            fs.writeFileSync(path.join(p, 'plain.txt'), 'p');
            fs.writeFileSync(path.join(p, 'plainSub', 'c.txt'), 'c');
            cases.push({ kind, how, p, w: witness(path.join(dir, 'w')), link: path.join(p, 'J'), dir });
        }
    }
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
    for (const c of cases) {
        const before = state(c.w);
        const seq = c.how === 'grant'
            ? [[c.p, '/grant', `*${ACCOUNT}:(OI)(CI)(M)`, '/Q', '/L']]
            : SEQUENCES['replace the access list exactly'](c.p);
        const errors = runSequence(seq);
        const file = H.saveDacl(path.join(c.p, 'plain.txt'));
        const nested = H.saveDacl(path.join(c.p, 'plainSub', 'c.txt'));
        const reached = {
            file: inheritedGrant(file, ACCOUNT, MASK_M),
            nested: inheritedGrant(nested, ACCOUNT, MASK_M),
            ownerRights: inheritedGrant(file, OWNER_RIGHTS, MASK_M)
        };
        const after = state(c.w);
        note(t, 'propagate', { kind: c.kind, how: c.how, refused: errors, reached, witnessUnchanged: after.dacl === before.dacl });
        assert.deepStrictEqual(errors, [], `icacls refused the ${c.how} on a populated folder`);
        assert.deepStrictEqual(after, before, `the ${c.how} on a folder holding a ${c.kind} changed the folder it points to`);
        assert.strictEqual(reached.file, true, 'an existing file did not inherit the grant');
        assert.strictEqual(reached.nested, true, 'a file in an existing subfolder did not inherit the grant');
        if (c.how === 'exact') assert.strictEqual(reached.ownerRights, true, 'an existing file was not recomputed from the replaced list');
    }
});

test('the profile prefix keeps the exit code and the output of the command after it', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const PREFIX = '(if not exist "%TEMP%\\" md "%TEMP%") & (if not exist "%APPDATA%\\" md "%APPDATA%")'
        + ' & (if not exist "%LOCALAPPDATA%\\" md "%LOCALAPPDATA%")';
    const commands = [
        ['cmd /c exit 3', 3, ''],
        ['cmd /c exit 0', 0, ''],
        ['echo x', 0, 'x\r\n'],
        ['cmd /c exit 0 && cmd /c exit 7', 7, '']
    ];
    let n = 0;
    for (const present of [true, false]) {
        for (const [command, status, stdout] of commands) {
            const home = path.join(root, String(n++));
            fs.mkdirSync(home);
            const dirs = { TEMP: path.join(home, 'Temp'), APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') };
            if (present) for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
            const env = {
                SystemRoot: process.env.SystemRoot, ComSpec: H.system32('cmd.exe'),
                PATH: path.dirname(H.system32('cmd.exe')), PATHEXT: process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD', ...dirs
            };
            const r = H.cmd(`${PREFIX} & ${command}`, { env });
            const made = Object.values(dirs).every((d) => fs.existsSync(d));
            note(t, 'profile-prefix', { present, command, status: r.status, stdout: r.stdout, stderr: r.stderr, foldersThere: made });
            assert.strictEqual(r.status, status, `"${command}" after the prefix (folders ${present ? 'present' : 'absent'})`);
            assert.strictEqual(r.stdout, stdout, `"${command}" after the prefix printed something else`);
            assert.strictEqual(r.stderr, '', 'the prefix wrote to the error stream');
            assert.ok(made, 'a missing profile folder was not made');
        }
    }
});

test('rd /s /q removes a tree holding junctions without entering them', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const wa = witness(path.join(root, 'wa'));
    const wb = witness(path.join(root, 'wb'));
    const tree = path.join(root, 'tree');
    fs.mkdirSync(path.join(tree, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'f.txt'), 'f');
    fs.writeFileSync(path.join(tree, 'sub', 'g.txt'), 'g');
    makeLinks([
        { kind: 'junction', link: path.join(tree, 'J1'), target: wa },
        { kind: 'volume', link: path.join(tree, 'sub', 'J2'), target: wb }
    ]);
    const before = { wa: state(wa), wb: state(wb) };
    const r = H.cmd(`rd /s /q "${tree}"`);
    const after = { wa: state(wa), wb: state(wb) };
    const gone = !entryOf(tree);
    note(t, 'rd-tree', { status: r.status, treeGone: gone, witnessesUnchanged: JSON.stringify(after) === JSON.stringify(before) });
    assert.deepStrictEqual(after, before, 'rd /s /q went through a junction');
    assert.ok(gone, 'rd /s /q left the tree');
});

test('icacls /T goes through a junction, with /L or not: logged, not asserted', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = [];
    for (const kind of KINDS) {
        for (const position of ['target', 'child']) {
            for (const withL of [true, false]) {
                const dir = path.join(root, String(cases.length));
                fs.mkdirSync(dir);
                const w = witness(path.join(dir, 'w'));
                let link = path.join(dir, 'J');
                let op = link;
                if (position === 'child') {
                    op = path.join(dir, 'P');
                    fs.mkdirSync(op);
                    link = path.join(op, 'J');
                }
                cases.push({ kind, position, withL, op, w, link });
            }
        }
    }
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
    for (const c of cases) {
        const before = state(c.w);
        const errors = runSequence([[c.op, '/grant', `*${ACCOUNT}:(OI)(CI)(RX)`, '/T', '/C', '/Q', ...(c.withL ? ['/L'] : [])]]);
        note(t, 'icacls-tree-follows-links', {
            kind: c.kind, position: c.position, withL: c.withL, refused: errors,
            witnessPathsChanged: changedPaths(before.dacl, state(c.w).dacl)
        });
    }
});

test('a grant on the folder alone reaches its entries by inheritance, a renamed one included, and no folder a link in it points to', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = [];
    for (const [right, mask] of [['RX', MASK_RX], ['M', MASK_M]]) {
        const dir = path.join(root, right);
        const p = path.join(dir, 'P');
        fs.mkdirSync(path.join(p, 'sub'), { recursive: true });
        fs.writeFileSync(path.join(p, 'plain.txt'), 'p');
        fs.writeFileSync(path.join(p, 'sub', 'c.txt'), 'c');
        // A folder made elsewhere and moved in, as a build output is renamed
        // into `releases`: it arrives with what its old parent gave it.
        const elsewhere = path.join(dir, 'elsewhere');
        fs.mkdirSync(path.join(elsewhere, 'moved', 'lib'), { recursive: true });
        fs.writeFileSync(path.join(elsewhere, 'moved', 'lib', 'x.js'), 'x');
        H.icacls([elsewhere, '/grant', `*${FOREIGN}:(OI)(CI)(M)`]);
        const links = ['junction', 'volume', 'globalroot']
            .map((kind) => ({ kind, link: path.join(p, kind), target: witness(path.join(dir, `w-${kind}`)) }));
        cases.push({ right, mask, dir, p, elsewhere, links });
    }
    makeLinks(cases.flatMap((c) => c.links));
    for (const c of cases) {
        const target = witness(path.join(c.dir, 'w-symlink'));
        const link = path.join(c.p, 'symlink');
        try {
            fs.symlinkSync(target, link, 'dir');
            c.links.push({ kind: 'symlink', link, target });
        } catch (e) {
            if (e.code !== 'EPERM') throw e;
            note(t, 'grant-root-symlink', { created: false, code: e.code });
            if (realFsRequired()) assert.fail('a folder symbolic link could not be made here (AEGIS_REQUIRE_REAL_FS=1)');
        }
    }
    for (const c of cases) {
        const before = c.links.map((l) => state(l.target));
        fs.renameSync(path.join(c.elsewhere, 'moved'), path.join(c.p, 'moved'));
        const errors = runSequence([grantOnFolder(c.p, ACCOUNT, c.right)]);
        const reached = {};
        for (const rel of ['plain.txt', 'sub', path.join('sub', 'c.txt'), 'moved', path.join('moved', 'lib', 'x.js')]) {
            reached[rel] = inheritedMasks(H.saveDacl(path.join(c.p, rel)), ACCOUNT);
        }
        const movedKeepsOldParent = inheritedMasks(H.saveDacl(path.join(c.p, 'moved', 'lib', 'x.js')), FOREIGN).length > 0;
        const changed = c.links.filter((l, i) => JSON.stringify(state(l.target)) !== JSON.stringify(before[i])).map((l) => l.kind);
        note(t, 'grant-root-only', {
            right: c.right, links: c.links.map((l) => l.kind), refused: errors, reached, movedKeepsOldParent, targetsChanged: changed
        });
        assert.deepStrictEqual(errors, [], `the ${c.right} grant on the folder alone was refused`);
        assert.deepStrictEqual(changed, [], `the ${c.right} grant on a folder changed what a link in it points to`);
        for (const [rel, masks] of Object.entries(reached)) {
            assert.deepStrictEqual(masks, [c.mask], `${rel} does not carry the ${c.right} grant by inheritance, and that alone`);
        }
    }
});

test('a grant on the real release, then on the junction naming it, reaches the release once and leaves it as it was', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const cases = KINDS.map((kind) => {
        const release = path.join(root, kind, 'releases', 'abc');
        fs.mkdirSync(path.join(release, 'lib'), { recursive: true });
        fs.writeFileSync(path.join(release, 'index.js'), 'i');
        fs.writeFileSync(path.join(release, 'lib', 'x.js'), 'x');
        return { kind, release, link: path.join(root, kind, 'current') };
    });
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.release })));
    for (const c of cases) {
        const onRelease = runSequence([grantOnFolder(c.release, ACCOUNT, 'RX')]);
        const lib = inheritedMasks(H.saveDacl(path.join(c.release, 'lib', 'x.js')), ACCOUNT);
        const before = state(c.release);
        const onLink = runSequence([grantOnFolder(c.link, ACCOUNT, 'RX')]);
        const unchanged = JSON.stringify(state(c.release)) === JSON.stringify(before);
        note(t, 'grant-root-junction-dir', { kind: c.kind, refused: [...onRelease, ...onLink], libMasks: lib, releaseUnchangedByLinkGrant: unchanged });
        assert.deepStrictEqual([...onRelease, ...onLink], [], 'a grant was refused');
        assert.deepStrictEqual(lib, [MASK_RX], 'a file in a subfolder of the release did not inherit read');
        assert.ok(unchanged, `the grant on a ${c.kind} naming the release changed the release`);
    }
});

test('a grant on a folder that is not there: the exit code, logged', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const missing = path.join(root, 'missing');
    for (const withC of [false, true]) {
        let status = 0;
        try { H.icacls([...grantOnFolder(missing, ACCOUNT, 'M'), ...(withC ? ['/C'] : [])]); } catch (e) { status = e.status; }
        note(t, 'grant-root-missing', { withC, exitStatus: status });
    }
});

test('a grant on the folder alone stops at a child whose inheritance was cut, and the exit code stays 0', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const OLD = ACCOUNT;
    const NEW = NEXT_ACCOUNT;
    const p = path.join(root, 'P');
    fs.mkdirSync(p);
    // A grant left by an earlier start, before anything is cut below it.
    H.icacls(grantOnFolder(p, OLD, 'M'));
    const cutR = path.join(p, 'cutR');
    fs.mkdirSync(path.join(cutR, 'in'), { recursive: true });
    fs.writeFileSync(path.join(cutR, 'f.txt'), 'f');
    fs.writeFileSync(path.join(cutR, 'in', 'g.txt'), 'g');
    H.icacls([cutR, '/inheritance:r', '/grant:r', `*${ME}:(OI)(CI)F`, `*${OLD}:(OI)(CI)M`, '/Q']);
    const cutD = path.join(p, 'cutD');
    fs.mkdirSync(cutD);
    fs.writeFileSync(path.join(cutD, 'f.txt'), 'f');
    H.icacls([cutD, '/inheritance:d', '/Q']);
    const cutFile = path.join(p, 'cutFile.txt');
    fs.writeFileSync(cutFile, 'c');
    H.icacls([cutFile, '/inheritance:r', '/grant:r', `*${ME}:F`, '/Q']);
    fs.mkdirSync(path.join(p, 'plain'));
    fs.writeFileSync(path.join(p, 'plain', 'h.txt'), 'h');
    const w = witness(path.join(root, 'w'));
    makeLinks([{ kind: 'junction', link: path.join(cutR, 'J'), target: w }]);

    const cut = ['cutR', path.join('cutR', 'f.txt'), path.join('cutR', 'in', 'g.txt'), 'cutD', path.join('cutD', 'f.txt'), 'cutFile.txt'];
    const read = (rel) => H.saveDacl(path.join(p, rel));
    const before = Object.fromEntries(cut.map((rel) => [rel, read(rel)]));
    const witnessBefore = state(w);

    const errors = runSequence([grantOnFolder(p, NEW, 'M')]);
    const plain = inheritedMasks(read(path.join('plain', 'h.txt')), NEW);
    const cutAfter = Object.fromEntries(cut.map((rel) => {
        const after = read(rel);
        return [rel, { next: mentions(after, NEW), oldBefore: mentions(before[rel], OLD), oldAfter: mentions(after, OLD) }];
    }));
    const witnessUnchanged = JSON.stringify(state(w)) === JSON.stringify(witnessBefore);
    note(t, 'inheritance-cut-grant', { refused: errors, plainMasks: plain, cut: cutAfter, witnessUnchanged });

    // A revocation on the folder alone, as a later fix would do it.
    const revoked = runSequence([[p, '/remove:g', `*${OLD}`, '/L', '/Q']]);
    const left = Object.fromEntries([path.join('plain', 'h.txt'), ...cut].map((rel) => [rel, mentions(read(rel), OLD)]));
    note(t, 'inheritance-cut-revoke', { refused: revoked, oldAccountLeft: left });

    assert.deepStrictEqual(errors, [], 'the grant on a folder holding a cut child exited non-zero');
    assert.deepStrictEqual(plain, [MASK_M], 'an ordinary file did not inherit the grant');
    assert.ok(witnessUnchanged, 'the grant went through a junction inside a cut child');
});

test('icacls /reset and /setowner with /T through a junction child: logged, not asserted', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const ops = [['reset', true], ['setowner', realFsRequired()]];
    const cases = [];
    for (const [op, run] of ops) {
        if (!run) { note(t, 'tree-op-follows-links', { op, measured: false, why: 'the current user owns the witness here: a change would not show' }); continue; }
        for (const kind of KINDS) {
            const dir = path.join(root, `${op}-${kind}`);
            const p = path.join(dir, 'P');
            fs.mkdirSync(p, { recursive: true });
            fs.writeFileSync(path.join(p, 'plain.txt'), 'p');
            const w = witness(path.join(dir, 'w'));
            // An explicit entry below the witness root, which a reset through the link would drop.
            H.icacls([path.join(w, 'sub'), '/grant', `*${FOREIGN}:(OI)(CI)(M)`, '/Q']);
            if (op === 'setowner') {
                // An elevated process creates entries owned by Administrators
                // already: hand each to the current user, one by one, so a
                // change of owner through the link would show.
                for (const rel of ['', 'a.txt', 'sub', path.join('sub', 'b.txt')]) {
                    H.icacls([path.join(w, rel), '/setowner', `*${ME}`, '/Q']);
                }
            }
            cases.push({ op, kind, p, w, link: path.join(p, 'J') });
        }
    }
    if (!cases.length) return;
    makeLinks(cases.map((c) => ({ kind: c.kind, link: c.link, target: c.w })));
    for (const c of cases) {
        const before = state(c.w);
        const ownersBefore = c.op === 'setowner' ? owners(c.w) : null;
        const args = c.op === 'reset'
            ? [path.join(c.p, '*'), '/reset', '/T', '/C', '/L', '/Q']
            : [c.p, '/setowner', `*${ADMINS}`, '/T', '/C', '/L', '/Q'];
        const errors = runSequence([args]);
        const value = { op: c.op, kind: c.kind, refused: errors, witnessPathsChanged: changedPaths(before.dacl, state(c.w).dacl) };
        if (ownersBefore) {
            value.witnessOwnersBefore = ownersBefore;
            value.witnessOwnersChanged = owners(c.w) !== ownersBefore;
        }
        note(t, 'tree-op-follows-links', value);
    }
});

/** Owner SID of the witness and each entry under it, read by Windows PowerShell 5.1. */
function owners(w) {
    const script = "Get-ChildItem -LiteralPath $env:AEGIS_OWNERS_OF -Recurse -Force | ForEach-Object { $_.FullName } | ForEach-Object { $_; (Get-Acl -LiteralPath $_).GetOwner([Security.Principal.SecurityIdentifier]).Value }; "
        + '$env:AEGIS_OWNERS_OF; (Get-Acl -LiteralPath $env:AEGIS_OWNERS_OF).GetOwner([Security.Principal.SecurityIdentifier]).Value';
    return execFileSync(H.system32('WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script],
        { encoding: 'utf8', windowsHide: true, env: H.windowsPowerShellEnv({ AEGIS_OWNERS_OF: w }) }).trim();
}
