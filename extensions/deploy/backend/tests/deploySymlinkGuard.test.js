'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { assertNoSymlinks } = require('../build/symlinkGuard');

test('assertNoSymlinks refuses a directory containing a real symlink', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-guard-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        fs.symlinkSync(outside, path.join(dir, 'evil'), 'junction');
        assert.throws(() => assertNoSymlinks(dir), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

test('assertNoSymlinks refuses a nested symlink in a subdirectory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-nested-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        const subdir = path.join(dir, 'subdir');
        fs.mkdirSync(subdir);
        fs.symlinkSync(outside, path.join(subdir, 'evil'), 'junction');
        assert.throws(() => assertNoSymlinks(dir), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

// A build can make its output folder itself a junction (`mklink /J dist
// C:\ProgramData\Aegis` needs no privilege). Walking the folder's entries
// follows the junction and finds nothing to refuse.
test('assertNoSymlinks refuses a directory that is itself a junction', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-root-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        fs.writeFileSync(path.join(outside, 'machine.key'), 'secret');
        const dist = path.join(dir, 'dist');
        fs.symlinkSync(outside, dist, 'junction');
        assert.throws(() => assertNoSymlinks(dist), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

// `outputDir: a/b` where `a` is the junction: `b` is a plain folder seen
// through it, so only its real location gives it away.
test('assertNoSymlinks refuses a directory reached through a junction out of its boundary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-through-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        fs.mkdirSync(path.join(outside, 'b'));
        fs.symlinkSync(outside, path.join(dir, 'a'), 'junction');
        const built = path.join(dir, 'a', 'b');
        assert.throws(() => assertNoSymlinks(built, { within: dir }), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

test('assertNoSymlinks accepts a plain directory inside its boundary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-within-'));
    try {
        fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'a', 'b', 'index.html'), '<h1>ok</h1>');
        assert.doesNotThrow(() => assertNoSymlinks(path.join(dir, 'a', 'b'), { within: dir }));
        assert.doesNotThrow(() => assertNoSymlinks(dir, { within: dir }));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('assertNoSymlinks accepts a directory with no symlinks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-guard-clean-'));
    try {
        fs.writeFileSync(path.join(dir, 'index.html'), '<h1>ok</h1>');
        assert.doesNotThrow(() => assertNoSymlinks(dir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('assertNoSymlinks accepts nested directories with no symlinks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-nested-clean-'));
    try {
        const subdir = path.join(dir, 'subdir');
        fs.mkdirSync(subdir);
        fs.writeFileSync(path.join(dir, 'index.html'), '<h1>ok</h1>');
        fs.writeFileSync(path.join(subdir, 'page.html'), '<h1>page</h1>');
        assert.doesNotThrow(() => assertNoSymlinks(dir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

/*
 * The guard every walk of Deploy goes through: entries decided by directory
 * entry, folders checked by real path before they are read, links removed and
 * never followed. Real folders and real links on this host, no elevation.
 */

const { requireRealFs } = require('./helpers/realFs');
const H = require('./helpers/reparse');
const guard = require('../build/symlinkGuard');

const WIN = process.platform === 'win32';
const USERS = 'S-1-5-32-545';

function scratch(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-guard-'));
    t.after(() => H.removeNoFollow(root));
    return root;
}

function witness(dir) {
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'b');
    return dir;
}

/** Entries and access lists of a witness, to compare before and after. */
function state(w) {
    const list = (d, base) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
        const p = path.join(d, e.name);
        return [path.relative(base, p)].concat(e.isDirectory() && !e.isSymbolicLink() ? list(p, base) : []);
    });
    return { files: list(w, w).sort(), dacl: H.saveDacl(w, { tree: true }) };
}

/** Turns the empty folder `x` into a link to `target`, of `kind`. */
function turnIntoLink(kind, x, target) {
    if (kind === 'junction') {
        fs.rmdirSync(x);
        H.junction(x, target);
        return;
    }
    const [m] = H.mountPoints([{ kind, link: x, target }]);
    assert.ok(m.ok, `fixture: mount point ${x} not set (${m.code}): ${m.error}`);
}

test('removeTree refuses to run without saying why no account can write the tree', async (t) => {
    const root = scratch(t);
    const tree = path.join(root, 'tree');
    fs.mkdirSync(tree);
    fs.writeFileSync(path.join(tree, 'f.txt'), 'f');
    await assert.rejects(guard.removeTree(tree), TypeError);
    await assert.rejects(guard.removeTree(tree, { why: 'other' }), TypeError);
    assert.ok(fs.existsSync(path.join(tree, 'f.txt')), 'a refused call removed something');
});

for (const kind of ['junction', 'volume']) {
    test(`a folder that becomes a ${kind} just before the walk enters it is removed as a link, never entered`, async (t) => {
        if (!WIN) return requireRealFs(t, 'Windows only');
        const root = scratch(t);
        const w = witness(path.join(root, 'w'));
        const tree = path.join(root, 'tree');
        const x = path.join(tree, 'x');
        fs.mkdirSync(x, { recursive: true });
        fs.writeFileSync(path.join(tree, 'f.txt'), 'f');
        const before = state(w);
        const seen = [];
        const result = await guard.removeTree(tree, {
            why: 'system-only',
            beforeDescend: (p) => { seen.push(p); if (p === x) turnIntoLink(kind, x, w); }
        });
        assert.deepStrictEqual(seen, [x]);
        assert.deepStrictEqual(state(w), before, `the walk went through the ${kind}`);
        assert.strictEqual(fs.existsSync(tree), false, `left: ${JSON.stringify(result.left)}`);
    });

    test(`assertNoSymlinks refuses a folder that becomes a ${kind} just before it is read`, (t) => {
        if (!WIN) return requireRealFs(t, 'Windows only');
        const root = scratch(t);
        const w = witness(path.join(root, 'w'));
        const tree = path.join(root, 'tree');
        const x = path.join(tree, 'x');
        fs.mkdirSync(x, { recursive: true });
        assert.throws(() => guard.assertNoSymlinks(tree, { beforeDescend: (p) => { if (p === x) turnIntoLink(kind, x, w); } }),
            (e) => e.code === 'unsafe_symlink');
    });
}

test('removeTree removes a volume junction already in the tree, alone', async (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const w = witness(path.join(root, 'w'));
    const tree = path.join(root, 'tree');
    fs.mkdirSync(path.join(tree, 'deep', 'er'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'deep', 'er', 'g.txt'), 'g');
    const [m] = H.mountPoints([{ kind: 'volume', link: path.join(tree, 'deep', 'J'), target: w }]);
    assert.ok(m.ok, `fixture: ${m.error}`);
    const before = state(w);
    const result = await guard.removeTree(tree, { why: 'job-ended' });
    assert.deepStrictEqual(result.left, []);
    assert.strictEqual(fs.existsSync(tree), false);
    assert.deepStrictEqual(state(w), before, 'removeTree went through a volume junction');
});

test('removeTree removes a read-only file and reports what it could not remove', async (t) => {
    const root = scratch(t);
    const tree = path.join(root, 'tree');
    fs.mkdirSync(path.join(tree, 'objects'), { recursive: true });
    fs.writeFileSync(path.join(tree, 'objects', 'pack'), 'p');
    fs.chmodSync(path.join(tree, 'objects', 'pack'), 0o444);
    assert.deepStrictEqual((await guard.removeTree(tree, { why: 'system-only' })).left, []);
    assert.strictEqual(fs.existsSync(tree), false);
    // What is not there is not an error.
    assert.deepStrictEqual((await guard.removeTree(tree, { why: 'system-only' })).left, []);
});

test('removeLink never removes a real folder with something in it', (t) => {
    const root = scratch(t);
    const dir = path.join(root, 'full');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'f.txt'), 'f');
    assert.throws(() => guard.removeLink(dir));
    assert.ok(fs.existsSync(path.join(dir, 'f.txt')));
});

test('makeSystemDir refuses a link it cannot remove', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const w = witness(path.join(root, 'w'));
    const parent = path.join(root, 'parent');
    fs.mkdirSync(parent);
    const link = path.join(parent, 'run-logs');
    H.junction(link, w);
    const me = H.currentSid();
    // Neither the link nor its parent lets this user delete it.
    H.icacls([link, '/deny', `*${me}:(DE)`, '/L']);
    H.icacls([parent, '/deny', `*${me}:(DC)`]);
    try {
        assert.throws(() => guard.makeSystemDir(link), (e) => e.code === 'unsafe_symlink');
    } finally {
        H.icacls([parent, '/remove:d', `*${me}`]);
        H.icacls([link, '/remove:d', `*${me}`, '/L']);
    }
    assert.ok(fs.readdirSync(path.join(w, 'sub')).includes('b.txt'), 'the witness was touched');
});

test('assertNoSymlinks reads each folder once and resolves it once, at any width', (t) => {
    const root = scratch(t);
    const tree = path.join(root, 'tree');
    fs.mkdirSync(tree);
    for (let i = 0; i < 2000; i++) fs.mkdirSync(path.join(tree, `d${i}`));
    const real = fs.realpathSync.native;
    const readdir = fs.readdirSync;
    let resolved = 0;
    const reads = new Map();
    fs.realpathSync.native = function (p, ...rest) { resolved += 1; return real.call(this, p, ...rest); };
    fs.readdirSync = function (p, ...rest) { reads.set(p, (reads.get(p) || 0) + 1); return readdir.call(this, p, ...rest); };
    try {
        guard.assertNoSymlinks(tree);
    } finally {
        fs.realpathSync.native = real;
        fs.readdirSync = readdir;
    }
    // The root and its parent, then one per folder.
    assert.ok(resolved <= 2000 + 3, `${resolved} real paths resolved for 2000 folders`);
    assert.ok([...reads.values()].every((n) => n <= 2), `a folder was read again: ${JSON.stringify([...reads].filter(([, n]) => n > 2))}`);
});

test('isPlainDir holds for an ordinary folder under a root that is itself a junction', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const realRoot = path.join(root, 'real');
    fs.mkdirSync(path.join(realRoot, 'sites', 'a'), { recursive: true });
    const linkedRoot = path.join(root, 'linked');
    H.junction(linkedRoot, realRoot);
    assert.strictEqual(guard.isPlainDir(path.join(linkedRoot, 'sites', 'a')), true);
    assert.strictEqual(guard.isPlainDir(path.join(linkedRoot, 'sites')), true);
    assert.strictEqual(guard.isPlainDir(linkedRoot), false, 'the junction itself is not a plain folder');
});

test('entryIsLink reads a volume junction as a link, where lstat does not', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const w = witness(path.join(root, 'w'));
    const link = path.join(root, 'J');
    const [m] = H.mountPoints([{ kind: 'volume', link, target: w }]);
    assert.ok(m.ok, `fixture: ${m.error}`);
    assert.strictEqual(guard.entryIsLink(link), true);
    assert.strictEqual(guard.isLink(link), true);
    assert.strictEqual(guard.isPlainDir(link), false);
    assert.strictEqual(guard.entryIsLink(path.join(root, 'absent')), false);
});

test('makeSystemDir gives a folder that is already there its exact access list again', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const dir = path.join(root, 'run-logs');
    guard.makeSystemDir(dir);
    H.icacls([dir, '/grant', `*${USERS}:(OI)(CI)M`]);
    assert.match(H.saveDacl(dir), /;BU\)/, 'fixture: the Users entry is there');
    guard.makeSystemDir(dir);
    const [line] = H.daclLines(H.saveDacl(dir));
    assert.doesNotMatch(line, /;BU\)/, 'the entry added to a folder already there survived');
    assert.match(line, /^D:P/, 'inheritance is cut');
});

test('makeSystemDir replaces a link with a folder of its own, and leaves what it pointed to', (t) => {
    if (!WIN) return requireRealFs(t, 'Windows only');
    const root = scratch(t);
    const w = witness(path.join(root, 'w'));
    const dir = path.join(root, 'run-logs');
    H.junction(dir, w);
    const before = state(w);
    guard.makeSystemDir(dir);
    assert.strictEqual(guard.isPlainDir(dir), true);
    assert.deepStrictEqual(fs.readdirSync(dir), []);
    assert.deepStrictEqual(state(w), before);
});
