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
