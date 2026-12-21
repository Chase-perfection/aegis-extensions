'use strict';

/**
 * The launcher settles only once pwsh has exited.
 *
 * Whatever the backend does next with the account's folders (empty them,
 * hand the account to the next build) is safe only when nothing of the
 * account runs: pwsh holds the Job Object, and the Job's processes die when
 * pwsh does. A promise settled on the abort signal, before pwsh exited, let
 * the backend walk a folder the cancelled build was still writing.
 *
 * pwsh is replaced by a fake child: the callback of execFile and the child's
 * `exit` arrive in a chosen order and delay.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const launcher = require('../build/launcher');

const secretFor = () => 'not-a-real-password';

/**
 * An execFile whose callback comes `callbackAfter` ms after the call with
 * `err`, and whose child exits `exitAfter` ms after it. `pid: undefined` is a
 * pwsh that never started.
 */
function fakeExecFile({ err = null, stdout = 'OK\n', callbackAfter = 0, exitAfter = 200, pid = 4242 } = {}) {
    const seen = { exited: false, calls: [] };
    const execFile = (file, args, options, cb) => {
        seen.calls.push({ file, args, options });
        const child = new EventEmitter();
        child.pid = pid;
        setTimeout(() => cb(err, err ? '' : stdout, err ? 'boom' : ''), callbackAfter);
        if (pid !== undefined) setTimeout(() => { seen.exited = true; child.emit('exit', err ? 1 : 0, null); }, exitAfter);
        return child;
    };
    return { execFile, seen };
}

const OPTS = {
    workspace: 'C:\\ws\\acct', account: 'acct', installCmd: '', buildCmd: 'build', timeoutMs: 1000,
    installLog: 'C:\\logs\\0-install.log', buildLog: 'C:\\logs\\0-build.log'
};

test('a cancelled build settles only after pwsh has exited', async () => {
    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
    const { execFile, seen } = fakeExecFile({ err: abort, callbackAfter: 0, exitAfter: 200 });
    await assert.rejects(launcher.runLauncher(OPTS, { execFile, secretFor }), (e) => {
        assert.strictEqual(seen.exited, true, 'settled while pwsh was still running');
        return e.code === 'ABORT_ERR';
    });
});

test('a build that succeeds settles after the exit too, whichever comes first', async () => {
    for (const [callbackAfter, exitAfter] of [[0, 200], [200, 0]]) {
        const { execFile, seen } = fakeExecFile({ callbackAfter, exitAfter });
        const out = await launcher.runLauncher(OPTS, { execFile, secretFor });
        assert.strictEqual(out, 'OK\n');
        assert.strictEqual(seen.exited, true);
    }
});

test('a build that fails settles after the exit, with the script output', async () => {
    const failed = Object.assign(new Error('Command failed'), { code: 1 });
    const { execFile, seen } = fakeExecFile({ err: failed, callbackAfter: 0, exitAfter: 200 });
    await assert.rejects(launcher.runLauncher(OPTS, { execFile, secretFor }), (e) => {
        assert.strictEqual(seen.exited, true);
        return e.output === 'boom';
    });
});

test('a pwsh that never started settles on the callback, there is no exit to wait for', async () => {
    const missing = Object.assign(new Error('spawn pwsh ENOENT'), { code: 'ENOENT' });
    const { execFile } = fakeExecFile({ err: missing, pid: undefined });
    await assert.rejects(launcher.runLauncher(OPTS, { execFile, secretFor }), (e) => e.code === 'ENOENT');
});

test('the log files are passed to the script when given, and are no part of the workspace', async () => {
    const { execFile, seen } = fakeExecFile({ exitAfter: 0 });
    await launcher.runLauncher(Object.assign({}, OPTS, { installLog: 'C:\\logs\\1-install.log', buildLog: 'C:\\logs\\1-build.log' }), { execFile, secretFor });
    const args = seen.calls[0].args;
    assert.strictEqual(args[args.indexOf('-InstallLog') + 1], 'C:\\logs\\1-install.log');
    assert.strictEqual(args[args.indexOf('-BuildLog') + 1], 'C:\\logs\\1-build.log');
});

test('runAsAccount removes a folder under the account, with a fixed command and the path out of the command line', async (t) => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-purge-logs-'));
    t.after(() => fs.rmSync(logDir, { recursive: true, force: true }));
    const target = 'C:\\data\\tenants\\t1\\deploy\\sites\\.deleted-0123\\data';
    const launched = [];
    await launcher.runAsAccount({ account: 'site-01', target, logDir }, {
        makeDir: () => { },
        launch: async (o) => {
            launched.push(o);
            fs.writeFileSync(o.buildLog, 'removed');
        }
    });
    assert.strictEqual(launched.length, 1);
    const o = launched[0];
    assert.strictEqual(o.account, 'site-01');
    assert.strictEqual(o.installCmd, '');
    assert.strictEqual(o.buildCmd, 'rd /s /q "%AEGIS_PURGE_TARGET%"');
    assert.deepStrictEqual(o.buildEnv, { AEGIS_PURGE_TARGET: target });
    assert.strictEqual(o.homeDir, undefined, 'no profile');
    assert.strictEqual(o.workspace.toLowerCase(), path.join(process.env.SystemRoot || 'C:\\Windows', 'System32').toLowerCase(),
        'the account runs outside the folder it removes');
    assert.ok(!JSON.stringify([o.workspace, o.installCmd, o.buildCmd]).includes('deleted-0123'), 'the target is not on the command line');
    assert.strictEqual(path.dirname(o.buildLog), logDir);
    assert.strictEqual(o.timeoutMs, 120000);
    assert.deepStrictEqual(fs.readdirSync(logDir), [], 'the logs are removed once read');
});

test('runAsAccount names what the command printed when it fails, and still removes its logs', async (t) => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-purge-logs-'));
    t.after(() => fs.rmSync(logDir, { recursive: true, force: true }));
    await assert.rejects(launcher.runAsAccount({ account: 'site-01', target: 'C:\\x', logDir }, {
        makeDir: () => { },
        launch: async (o) => {
            fs.writeFileSync(o.buildLog, 'Access is denied.');
            throw Object.assign(new Error('Command failed'), { code: 1, output: 'command exited 2' });
        }
    }), (e) => /Access is denied/.test(e.output));
    assert.deepStrictEqual(fs.readdirSync(logDir), []);
});

// pwsh opens the logs as SYSTEM: a caller that names none would have it
// choose a place, and every place it chose was one the account writes.
test('a launch without its two log paths is refused before pwsh starts', async () => {
    const { execFile, seen } = fakeExecFile({ callbackAfter: 0, exitAfter: 0 });
    for (const missing of ['installLog', 'buildLog']) {
        const opts = Object.assign({}, OPTS);
        delete opts[missing];
        await assert.rejects(launcher.runLauncher(opts, { execFile, secretFor }), new RegExp(missing));
    }
    assert.strictEqual(seen.calls.length, 0, 'pwsh was started');
});

/*
 * Emptying a build account's folders as the account, the folders themselves
 * kept: the backend never walks a tree the account wrote.
 */

const { requireRealFs } = require('./helpers/realFs');
const H = require('./helpers/reparse');

test('emptyFolders empties folders as the account in one logon, with a fixed command and the paths out of the command line', async (t) => {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-empty-logs-'));
    t.after(() => fs.rmSync(logDir, { recursive: true, force: true }));
    // Full paths of this host: the check runs wherever the tests do.
    const buildRoot = path.join(os.tmpdir(), 'deploy-build');
    const dirs = [path.join(buildRoot, 'aegis-build-01'), path.join(buildRoot, 'aegis-build-01.home')];
    const launched = [];
    await launcher.emptyFolders({ account: 'aegis-build-01', dirs, logDir }, {
        makeDir: () => { },
        launch: async (o) => { launched.push(o); fs.writeFileSync(o.buildLog, 'x'); }
    });
    assert.strictEqual(launched.length, 1);
    const o = launched[0];
    assert.strictEqual(o.account, 'aegis-build-01');
    assert.strictEqual(o.installCmd, '');
    assert.strictEqual(o.buildCmd, '(cd /d "%AEGIS_EMPTY_1%" && rd /s /q .) & (cd /d "%AEGIS_EMPTY_2%" && rd /s /q .)');
    assert.deepStrictEqual(o.buildEnv, { AEGIS_EMPTY_1: dirs[0], AEGIS_EMPTY_2: dirs[1] });
    assert.strictEqual(o.homeDir, undefined, 'no profile');
    assert.strictEqual(o.workspace.toLowerCase(), path.join(process.env.SystemRoot || 'C:\\Windows', 'System32').toLowerCase());
    assert.ok(!JSON.stringify([o.workspace, o.installCmd, o.buildCmd]).includes('deploy-build'), 'a folder is on the command line');
    assert.deepStrictEqual(fs.readdirSync(logDir), [], 'the logs are removed once read');
});

// `rd /s /q .` run from inside a folder that is not where it should be would
// empty that folder instead: only a full path below a parent is taken.
test('emptyFolders refuses a folder that is not a full path below a parent, before any logon', async () => {
    for (const bad of [[], ['relative\\ws'], ['C:\\'], ['C:\\ws', '']]) {
        let launched = false;
        await assert.rejects(launcher.emptyFolders({ account: 'a', dirs: bad, logDir: 'C:\\logs' }, {
            makeDir: () => { }, launch: async () => { launched = true; }
        }), TypeError, JSON.stringify(bad));
        assert.strictEqual(launched, false);
    }
});

// The command itself, run by this machine's cmd.exe under the current user:
// the folder is kept and emptied of everything, hidden and read-only files
// included; a junction or a mount point in it is removed and what it names
// left whole; a folder that is not there makes the command touch nothing.
test('the emptying command keeps the folder, empties it, never enters a link, and touches nothing when the folder is missing', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-empty-cmd-'));
    t.after(() => H.removeNoFollow(base));
    const witness = (name) => {
        const w = path.join(base, name);
        fs.mkdirSync(path.join(w, 'sub'), { recursive: true });
        fs.writeFileSync(path.join(w, 'sub', 'keep.txt'), 'k');
        return w;
    };
    const w1 = witness('w1');
    const w2 = witness('w2');
    const a = path.join(base, 'a');
    fs.mkdirSync(path.join(a, 'sub', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(a, 'f.txt'), 'f');
    fs.writeFileSync(path.join(a, 'sub', 'deep', 'g.txt'), 'g');
    fs.writeFileSync(path.join(a, 'ro.txt'), 'r');
    H.cmd(`attrib +r +h +s "${path.join(a, 'ro.txt')}"`);
    H.junction(path.join(a, 'classic'), w1);
    const [set] = H.mountPoints([{ kind: 'volume', link: path.join(a, 'sub', 'vol'), target: w2 }]);
    assert.ok(set.ok, set.error);
    const b = path.join(base, 'b');
    fs.mkdirSync(b);
    fs.writeFileSync(path.join(b, 'h.txt'), 'h');
    const cwd = path.join(base, 'cwd');
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, 'mine.txt'), 'm');
    const run = (env) => {
        let cmdline = null;
        return launcher.emptyFolders({ account: 'x', dirs: Object.values(env), logDir: base }, {
            makeDir: () => { },
            launch: async (o) => { cmdline = o.buildCmd; H.cmd(o.buildCmd, { cwd, env: Object.assign({}, process.env, o.buildEnv) }); }
        }).then(() => cmdline);
    };
    const before = path.join(base, 'acl');
    fs.mkdirSync(before);
    const acl1 = H.saveDacl(w1, { tree: true, into: before });
    const acl2 = H.saveDacl(w2, { tree: true, into: before });
    await run({ a, b });
    assert.deepStrictEqual(fs.readdirSync(a), [], 'something was left');
    assert.deepStrictEqual(fs.readdirSync(b), [], 'the second folder was not emptied');
    assert.ok(fs.existsSync(path.join(w1, 'sub', 'keep.txt')) && fs.existsSync(path.join(w2, 'sub', 'keep.txt')), 'the command went through a link');
    assert.strictEqual(H.saveDacl(w1, { tree: true, into: before }), acl1);
    assert.strictEqual(H.saveDacl(w2, { tree: true, into: before }), acl2);
    fs.writeFileSync(path.join(b, 'h.txt'), 'h');
    await run({ missing: path.join(base, 'absent'), b });
    assert.deepStrictEqual(fs.readdirSync(cwd), ['mine.txt'], 'a missing folder made the command empty where it ran');
    assert.deepStrictEqual(fs.readdirSync(b), [], 'a missing first folder stopped the second');
});

/**
 * A pwsh that can be asked to stop: ending its stdin makes it exit after
 * `stdinExitAfter` ms (or never, with `exitOnStdinEnd: false`), as the script
 * does once it has ended its Job and seen it empty. `kill` is the hard stop.
 */
function stoppableExecFile({ exitOnStdinEnd = true, stdinExitAfter = 50, exitCode = 1 } = {}) {
    const seen = { stdinEnded: false, killed: false, calls: [] };
    const execFile = (file, args, options, cb) => {
        seen.calls.push({ file, args, options });
        const child = new EventEmitter();
        child.pid = 4243;
        let done = false;
        const finish = (code) => {
            if (done) return;
            done = true;
            cb(Object.assign(new Error('Command failed'), { code }), '', 'command cancelled');
            child.emit('exit', code, null);
        };
        child.stdin = { end: () => { seen.stdinEnded = true; if (exitOnStdinEnd) setTimeout(() => finish(exitCode), stdinExitAfter); } };
        child.kill = () => { seen.killed = true; finish(null); };
        return child;
    };
    return { execFile, seen };
}

// Killing pwsh while it starts the build's process leaves that process
// suspended, outside any Job, for good: Node never kills pwsh to stop a build.
test('a cancel asks pwsh to stop through its stdin, and does not kill it', async () => {
    const { execFile, seen } = stoppableExecFile();
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 20);
    await assert.rejects(launcher.runLauncher(Object.assign({}, OPTS, { signal: ctl.signal }), { execFile, secretFor }),
        (e) => e.code === 'ABORT_ERR' && /command cancelled/.test(e.output));
    assert.strictEqual(seen.stdinEnded, true, 'pwsh was not asked to stop');
    assert.strictEqual(seen.killed, false, 'pwsh was killed');
    assert.strictEqual(seen.calls[0].options.signal, undefined, 'execFile would kill pwsh on the abort');
    assert.strictEqual(seen.calls[0].options.timeout, undefined, 'execFile would kill pwsh on its timeout');
});

test('a pwsh that does not stop when asked is killed after the grace period', async () => {
    const { execFile, seen } = stoppableExecFile({ exitOnStdinEnd: false });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 20);
    await assert.rejects(launcher.runLauncher(Object.assign({}, OPTS, { signal: ctl.signal }), { execFile, secretFor, graceMs: 100 }),
        (e) => e.code === 'ABORT_ERR');
    assert.strictEqual(seen.stdinEnded, true);
    assert.strictEqual(seen.killed, true);
});

test('the launcher bound stops pwsh through its stdin too', async () => {
    const { execFile, seen } = stoppableExecFile();
    await assert.rejects(launcher.runLauncher(OPTS, { execFile, secretFor, stopAfterMs: 30 }), (e) => e.timedOut === true);
    assert.strictEqual(seen.stdinEnded, true);
    assert.strictEqual(seen.killed, false);
});

// Exit 4: the Job was ended but processes of the account still ran 30 s
// later. The slot is out of service and nothing of the account is walked.
test('processes left running after the Job is ended take the slot out of service', async () => {
    const left = Object.assign(new Error('Command failed'), { code: launcher.ACCOUNT_NOT_QUIET_EXIT });
    const { execFile } = fakeExecFile({ err: left, callbackAfter: 0, exitAfter: 10 });
    assert.strictEqual(launcher.ACCOUNT_NOT_QUIET_EXIT, 4);
    await assert.rejects(launcher.runLauncher(OPTS, { execFile, secretFor }),
        (e) => e.sandboxStart === true && e.accountNotQuiet === true);
});
