'use strict';

/**
 * Builds happen under the data root, wherever an administrator put it, and
 * what an account left in the place they happened in before is cleared before
 * it builds again.
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

require('../build/hostChecks').setReader(() => '');
const buildRoot = require('../build/buildRoot');
const builder = require('../build/builder');
const { createPool } = require('../build/accountPool');
const { probeAll } = require('../build/sandboxProbe');
const H = require('./helpers/reparse');

const SETUP = path.join(__dirname, '..', 'build', 'setup');
const windows = { skip: process.platform !== 'win32' };

function tmp(t) {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-root-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function withEnv(t, vars) {
    for (const [k, v] of Object.entries(vars)) {
        const had = process.env[k];
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
        t.after(() => { if (had === undefined) delete process.env[k]; else process.env[k] = had; });
    }
}

/** Plays the account's emptying with the real command; anything else is `next`. */
function asTheAccount(emptied, next = async () => { }) {
    return async (o) => {
        const env = o.buildEnv || {};
        const dirs = Object.keys(env).filter((k) => /^AEGIS_EMPTY_\d+$/.test(k)).map((k) => env[k]);
        if (!dirs.length) return next(o);
        for (const d of dirs) emptied.push([o.account, d]);
        const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-account-cwd-'));
        try {
            H.cmd(o.buildCmd, { cwd, env: Object.assign({}, process.env, env) });
        } finally {
            fs.rmdirSync(cwd);
        }
    };
}

function formerWith(t, account) {
    const former = path.join(tmp(t), 'deploy-build');
    for (const suffix of ['', '.home', '.cache']) {
        fs.mkdirSync(path.join(former, account + suffix, 'deep'), { recursive: true });
        fs.writeFileSync(path.join(former, account + suffix, 'deep', 'source.txt'), 'another project');
    }
    fs.mkdirSync(path.join(former, `${account}.logs`));
    return former;
}

test('builds follow the data root, and an explicit folder wins', (t) => {
    const root = tmp(t);
    withEnv(t, { AEGIS_DATA_ROOT: root, AEGIS_BUILD_WORKSPACE_ROOT: undefined });
    assert.strictEqual(buildRoot.workspaceRoot(), path.join(root, 'deploy-build'));
    process.env.AEGIS_BUILD_WORKSPACE_ROOT = path.join(root, 'chosen');
    assert.strictEqual(buildRoot.workspaceRoot(), path.join(root, 'chosen'));
});

test('the old place is named only when builds left it', windows, (t) => {
    const base = tmp(t);
    const old = path.join(base, 'Aegis');
    withEnv(t, { ProgramData: base, AEGIS_DATA_ROOT: undefined, AEGIS_BUILD_WORKSPACE_ROOT: undefined });
    assert.strictEqual(buildRoot.formerRoot(), null, 'the default root');
    process.env.AEGIS_DATA_ROOT = old.toUpperCase();
    assert.strictEqual(buildRoot.formerRoot(), null, 'the default root, in another case');
    process.env.AEGIS_DATA_ROOT = path.join(base, 'moved');
    assert.strictEqual(buildRoot.formerRoot(), path.join(old, 'deploy-build'));

    // A junction to the default root is the default root: clearing it as an
    // old place would remove the folders in use.
    fs.mkdirSync(old);
    fs.symlinkSync(old, path.join(base, 'linked'), 'junction');
    process.env.AEGIS_DATA_ROOT = path.join(base, 'linked');
    assert.strictEqual(buildRoot.formerRoot(), null, 'a junction to the default root');
});

test('a build clears what its account left in the old place, before anything runs', windows, async (t) => {
    const former = formerWith(t, 'acct-a');
    fs.mkdirSync(path.join(former, 'acct-b'));
    const root = path.join(tmp(t), 'deploy-build');
    const staging = tmp(t);
    fs.writeFileSync(path.join(staging, 'index.html'), 'ok');
    const emptied = [];
    let atBuild = null;
    await builder.buildInSandbox({
        pool: createPool(['acct-a']), workspaceRoot: root, formerRoot: former, staging,
        installCmd: '', buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
        runLauncher: asTheAccount(emptied, async () => { atBuild = fs.readdirSync(former).sort(); })
    });
    assert.deepStrictEqual(atBuild, ['acct-a.logs', 'acct-b'], 'the build started with the old folders still there');
    assert.ok(emptied.length && emptied.every(([who]) => who === 'acct-a'), 'emptied by the account, not by the backend');
});

test('the check at boot clears the old place too', windows, async (t) => {
    const former = formerWith(t, 'acct-a');
    const [r] = await probeAll({
        pool: createPool(['acct-a']), workspaceRoot: path.join(tmp(t), 'deploy-build'), formerRoot: former,
        runLauncher: asTheAccount([])
    });
    assert.strictEqual(r.ok, true, r.error);
    assert.deepStrictEqual(fs.readdirSync(former), ['acct-a.logs']);
});

test('an account that cannot clear the old place does not build', async (t) => {
    const former = formerWith(t, 'acct-a');
    const pool = createPool(['acct-a']);
    const commands = [];
    const [r] = await probeAll({
        pool, workspaceRoot: path.join(tmp(t), 'deploy-build'), formerRoot: former,
        runLauncher: async (o) => { commands.push(o.buildCmd); }
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.error.includes(former), `the message names the folder: ${r.error}`);
    assert.strictEqual(pool.health()[0].ok, false);
    assert.ok(!commands.includes('exit 0'), 'the account went on to its check');
});

test('a link in the old place is neither followed nor emptied', windows, async (t) => {
    const outside = tmp(t);
    fs.writeFileSync(path.join(outside, 'kept.txt'), 'x');
    const former = path.join(tmp(t), 'deploy-build');
    fs.mkdirSync(former);
    fs.symlinkSync(outside, path.join(former, 'acct-a'), 'junction');
    const emptied = [];
    await builder.clearFormerRoot(former, 'acct-a', { launch: asTheAccount(emptied), logDir: tmp(t) });
    assert.deepStrictEqual(emptied, []);
    assert.deepStrictEqual(fs.readdirSync(outside), ['kept.txt']);
});

/** Runs one function of a setup script, taken from its source, in Windows PowerShell. */
function runFunction(script, name, env) {
    const text = fs.readFileSync(path.join(SETUP, script), 'utf8').replace(/\r\n/g, '\n');
    const m = text.match(new RegExp(`^function ${name} \\{\\n[\\s\\S]*?\\n\\}`, 'm'));
    assert.ok(m, `${name} is in ${script}`);
    const full = Object.assign({}, process.env, env);
    for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
    return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `${m[0]}\n${name}`], { env: full, encoding: 'utf8' })
        .split(/\r?\n/).filter(Boolean);
}

test('the setup script prepares the folder the backend builds in', windows, (t) => {
    const base = tmp(t);
    const cases = [
        { AEGIS_DATA_ROOT: undefined, AEGIS_BUILD_WORKSPACE_ROOT: undefined },
        { AEGIS_DATA_ROOT: path.join(base, 'moved'), AEGIS_BUILD_WORKSPACE_ROOT: undefined },
        { AEGIS_DATA_ROOT: path.join(base, 'moved'), AEGIS_BUILD_WORKSPACE_ROOT: path.join(base, 'chosen') }
    ];
    for (const env of cases) {
        withEnv(t, env);
        assert.deepStrictEqual(runFunction('Create-BuildAccounts.ps1', 'Get-BuildWorkspaceRoot', env), [buildRoot.workspaceRoot()]);
    }
});

test('deleting Deploy removes the build folder of both places, once each', windows, (t) => {
    const base = tmp(t);
    const old = path.join(base, 'Aegis', 'deploy-build');
    const folders = (root) => runFunction('Provision.ps1', 'Get-BuildFolder', { ProgramData: base, AEGIS_DATA_ROOT: root });
    assert.deepStrictEqual(folders(path.join(base, 'moved')), [old, path.join(base, 'moved', 'deploy-build')]);
    assert.deepStrictEqual(folders(path.join(base, 'Aegis')), [old]);
    assert.deepStrictEqual(folders(undefined), [old]);
});
