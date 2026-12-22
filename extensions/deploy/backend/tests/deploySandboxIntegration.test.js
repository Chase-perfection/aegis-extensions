'use strict';

/**
 * The sandbox for real: a local account made by Create-BuildAccounts.ps1, the
 * workspace ACL, the deny-logon rights and the stored password all as setup
 * leaves them, and run-sandboxed-build.ps1 starting the build as that account.
 *
 * Every other builder test stubs the launcher, which is how a build that failed
 * on every host after its first ("Accès refusé", 2026-09-29) shipped green.
 *
 * CI only. It creates a local account and firewall rules and edits the local
 * security policy, which is fine on a runner thrown away after the job and not
 * on anyone's workstation. test.yml sets AEGIS_SANDBOX_IT; GitHub sets CI.
 */

const test = require('node:test');

// The CI runner has Windows Developer Mode on, which the host check refuses;
// that refusal has its own tests (deployHostChecks.test.js).
require('../build/hostChecks').setReader(() => '');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

function whyNot() {
    if (process.platform !== 'win32') return 'Windows only: the sandbox is a local account and a Job Object';
    if (process.env.CI !== 'true' || process.env.AEGIS_SANDBOX_IT !== '1') {
        return 'CI only (CI=true, AEGIS_SANDBOX_IT=1): it creates a local account and edits the security policy';
    }
    try {
        execFileSync('net', ['session'], { stdio: 'ignore' });
    } catch {
        return 'needs an elevated process to create the account';
    }
    return false;
}

const skip = whyNot();
const SETUP = path.join(__dirname, '..', 'build', 'setup', 'Create-BuildAccounts.ps1');
const suffix = crypto.randomBytes(3).toString('hex');
const account = `aegis-it-${suffix}`;
const dataRoot = skip ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-it-data-'));
const workspaceRoot = skip ? null : path.join(process.env.ProgramData, `aegis-it-${suffix}`);

// Set before machineStore is required: setup's own `node -e` inherits it, so
// the password lands in this temp store and not in the runner's ProgramData.
if (!skip) process.env.AEGIS_DATA_ROOT = dataRoot;

function pwsh(args) {
    return execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
}

function staging() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-it-staging-'));
    fs.writeFileSync(path.join(dir, 'build.cmd'),
        '@echo off\r\nmkdir dist\r\n>dist\\index.html echo ok\r\n'
        + 'echo step-child-cmd\r\ncmd /d /c exit 7\r\necho step-child-cmd-exit=%errorlevel%\r\n'
        + 'echo step-whoami\r\nwhoami>dist\\who.txt\r\necho step-whoami-exit=%errorlevel%\r\n'
        + '>dist\\home.txt echo %USERPROFILE%\r\n'
        + 'echo step-node\r\nnode --version\r\necho step-node-exit=%errorlevel%\r\n'
        + 'if defined PSExecutionPolicyPreference echo POLICY-LEAK\r\n'
        + 'echo built-by-sandbox\r\n');
    return dir;
}

test('the real sandbox', { skip, timeout: 600000 }, async (t) => {
    const { buildInSandbox, scopeWorkspace } = require('../build/builder');
    const { runLauncher } = require('../build/launcher');
    const { endAccount } = require('../build/endAccount');
    const { createPool } = require('../build/accountPool');
    const machineStore = require('../machineStore');

    pwsh(['-File', SETUP, '-AccountNames', account, '-WorkspaceRoot', workspaceRoot]);
    t.after(() => {
        try {
            pwsh(['-Command', `Remove-LocalUser -Name '${account}' -ErrorAction SilentlyContinue; `
                + `Get-NetFirewallRule -DisplayName 'AegisBuild-${account}-*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule`]);
        } catch { /* the runner is discarded anyway */ }
        fs.rmSync(workspaceRoot, { recursive: true, force: true });
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });
    assert.ok(machineStore.getBuildAccountSecret(account), 'setup stored the password where the launcher reads it');

    // The console is where the logs arrive now: they are read from
    // `<account>.logs`, beside the workspace, and removed after the build.
    let consoleLog = '';
    const report = { stage() { }, log(s) { consoleLog += s; } };
    const build = (pool, over = {}) => {
        consoleLog = '';
        return buildInSandbox(Object.assign({
            pool, workspaceRoot, staging: staging(),
            // Chained, because a quoting mistake in the sandbox's command line
            // turned `a && b` into the name of a program, and wrote no log.
            installCmd: '', buildCmd: 'build.cmd && echo chained-after-build', outputDir: 'dist',
            timeoutMs: 60000, runLauncher, scopeWorkspace, endAccount, report
        }, over)).catch((e) => {
            // The log is the only witness of where a build stopped.
            e.message += `\nconsole:\n${consoleLog}`;
            throw e;
        });
    };

    await t.test('builds as the account, twice in a row', async () => {
        // Twice because the second is the one that failed: the first build
        // used to delete the folder setup had scoped, and make it again without.
        for (const run of [1, 2]) {
            const out = await build(createPool([account]));
            const log = consoleLog;
            assert.deepStrictEqual(fs.readdirSync(`${path.dirname(out)}.logs`), [], 'the logs outlived the build');
            assert.ok(!fs.readdirSync(path.dirname(out)).some((n) => /\.log$/.test(n)), 'a log was written in the workspace');
            const who = fs.readFileSync(path.join(out, 'who.txt'), 'utf8').trim().toLowerCase();
            assert.ok(who.endsWith(`\\${account}`), `run ${run} ran as "${who}", not as ${account}. build.log:\n${log}`);
            assert.match(log, /built-by-sandbox/, 'what the build printed reaches build.log');
            assert.match(log, /^v\d+\./m, `node resolves on the build's PATH and PATHEXT. build.log:\n${log}`);
            assert.doesNotMatch(log, /POLICY-LEAK/, "pwsh's -ExecutionPolicy Bypass must not reach the build");
            const home = fs.readFileSync(path.join(out, 'home.txt'), 'utf8').trim();
            assert.strictEqual(home.toLowerCase(), `${path.dirname(out)}.home`.toLowerCase(),
                "the build's profile is its own home beside the workspace, not the backend's");
            assert.match(log, /chained-after-build/, 'the whole && chain ran, as one command line');
        }
    });

    // A server whose builds moved to its data root: what the account wrote in
    // the old place is its own, with the list setup gave it, and goes before
    // the next build runs.
    await t.test('a build that moved clears the old place as the account', async () => {
        const moved = path.join(process.env.ProgramData, `aegis-it-moved-${suffix}`);
        t.after(() => fs.rmSync(moved, { recursive: true, force: true }));
        assert.ok(fs.existsSync(path.join(workspaceRoot, account, 'dist', 'who.txt')), 'the last build left nothing to clear');
        const out = await build(createPool([account]), { workspaceRoot: moved, formerRoot: workspaceRoot });
        assert.ok(out.toLowerCase().startsWith(moved.toLowerCase()), out);
        assert.deepStrictEqual(fs.readdirSync(workspaceRoot).filter((n) => n.startsWith(account)), [`${account}.logs`]);
        // Back to where the other checks build.
        pwsh(['-File', SETUP, '-AccountNames', account, '-WorkspaceRoot', workspaceRoot]);
    });

    // The runtime launcher, which no test had ever run for real: it shipped on
    // Process.Start with a password and failed on every host with "Accès
    // refusé" (2026-09-30) while the stubbed tests stayed green. The folder is
    // under ProgramData and owned by the runner, as a published site is by the
    // backend: the account reaches it only through runtime.js's own grants.
    await t.test('serves a project as the account, through run-sandboxed-server.ps1', async (st) => {
        const runtime = require('../runtime');
        const site = path.join(process.env.ProgramData, `aegis-it-run-${suffix}`);
        const current = path.join(site, 'current');
        fs.mkdirSync(current, { recursive: true });
        // Made before the start, as projectStore.ensureDataDir does: the right
        // is set on the folder itself, and a folder that is not there stops it.
        fs.mkdirSync(path.join(site, 'data'));
        // Windows frees the folder a little after the process that ran in it.
        st.after(() => fs.rmSync(site, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
        // whoami and not os.userInfo(): the latter asks Windows for the
        // account's profile folder, and a batch logon loads no profile, so
        // libuv answers ENOMEM. The build test identifies the account the same way.
        fs.writeFileSync(path.join(current, 'server.js'), [
            "const who = require('child_process').execSync('whoami').toString().trim();",
            "require('http').createServer((q, r) => r.end(JSON.stringify({",
            "  user: who.split('\\\\').pop(), temp: process.env.TEMP, key: process.env.AEGIS_PROXY_KEY",
            "}))).listen(Number(process.env.PORT), process.env.HOST, () => console.log('listening-as-sandbox'));"
        ].join('\n'));

        let out = '';
        const port = 3290;
        const child = await runtime.startProcess({
            dir: current, account, startCmd: 'node server.js', port, env: {},
            dataDir: path.join(site, 'data'), proxyKey: 'it-proxy-key',
            report: { stage() { }, log(s) { out += s; } }
        }).catch((e) => { e.message += `\nlauncher output:\n${out}`; throw e; });
        try {
            const body = await new Promise((resolve, reject) => {
                require('http').get({ host: '127.0.0.1', port, path: '/' }, (res) => {
                    let data = '';
                    res.on('data', (c) => { data += c; });
                    res.on('end', () => resolve(JSON.parse(data)));
                }).on('error', reject);
            });
            assert.strictEqual(body.user.toLowerCase(), account.toLowerCase(), `served as ${body.user}. output:\n${out}`);
            assert.strictEqual(body.key, 'it-proxy-key');
            assert.strictEqual(body.temp.toLowerCase(),
                path.join(runtime.homeDirFor(current, port), 'Temp').toLowerCase(),
                "the process's TEMP is its own home, not the backend's");
            // The log is copied out while the process runs, not at its end.
            const deadline = Date.now() + 5000;
            while (!/listening-as-sandbox/.test(out) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
            assert.match(out, /listening-as-sandbox/, 'what the application printed reaches the deployment console');
        } finally {
            const gone = new Promise((r) => child.once('exit', r));
            child.kill();
            await gone;
        }
        // Killing the launcher takes the application with it (the Job Object).
        assert.strictEqual(await runtime.health(port, 1000), false, 'the application outlived its launcher');
    });

    // The rights are set on the release, the home and the data folders
    // alone, and reach what they already hold by inheritance only: a module
    // in a subfolder of the release, and a file written in data before the
    // start, must both be usable by the account.
    await t.test('serves a release whose files were there before the start, and writes its data, with rights set on the folders alone', async (st) => {
        const runtime = require('../runtime');
        const site = path.join(process.env.ProgramData, `aegis-it-rel-${suffix}`);
        const release = path.join(site, 'releases', 'abc123');
        const data = path.join(site, 'data');
        fs.mkdirSync(path.join(release, 'lib'), { recursive: true });
        fs.mkdirSync(data, { recursive: true });
        // Windows frees the folder a little after the process that ran in it.
        st.after(() => fs.rmSync(site, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
        fs.writeFileSync(path.join(release, 'lib', 'x.js'), "module.exports = 'lib-loaded';\n");
        fs.writeFileSync(path.join(release, 'server.js'), [
            "const fs = require('fs');",
            "const path = require('path');",
            "const lib = require('./lib/x.js');",
            "const seed = path.join(process.env.AEGIS_DATA_DIR, 'seed.txt');",
            "const before = fs.readFileSync(seed, 'utf8');",
            "fs.appendFileSync(seed, '-by-site');",
            "require('http').createServer((q, r) => r.end(JSON.stringify({ lib, before })))",
            "  .listen(Number(process.env.PORT), process.env.HOST, () => console.log('listening-as-sandbox'));"
        ].join('\n'));
        fs.writeFileSync(path.join(data, 'seed.txt'), 'seed');

        let out = '';
        const port = 3291;
        const child = await runtime.startProcess({
            dir: release, account, startCmd: 'node server.js', port, env: {},
            dataDir: data, proxyKey: 'it-proxy-key',
            report: { stage() { }, log(s) { out += s; } }
        }).catch((e) => { e.message += `\nlauncher output:\n${out}`; throw e; });
        try {
            const body = await new Promise((resolve, reject) => {
                require('http').get({ host: '127.0.0.1', port, path: '/' }, (res) => {
                    let text = '';
                    res.on('data', (c) => { text += c; });
                    res.on('end', () => resolve(JSON.parse(text)));
                }).on('error', reject);
            });
            assert.deepStrictEqual(body, { lib: 'lib-loaded', before: 'seed' }, `output:\n${out}`);
            assert.strictEqual(fs.readFileSync(path.join(data, 'seed.txt'), 'utf8'), 'seed-by-site',
                'the application could not add to a file that was in data before the start');
        } finally {
            const gone = new Promise((r) => child.once('exit', r));
            child.kill();
            await gone;
        }
    });

    // The build account has Modify, not full control, and OWNER RIGHTS takes
    // the owner's access-list right away: a build cannot open its workspace,
    // nor a file it just made, to anyone else.
    await t.test('a build cannot open its folders to another account, and the next build finds only the four principals', async () => {
        await assert.rejects(build(createPool([account]), { installCmd: 'icacls %CD% /grant *S-1-1-0:(OI)(CI)F' }),
            (e) => e.code === 'build_failed', 'icacls on the workspace succeeded as the build account');
        await assert.rejects(build(createPool([account]), { installCmd: 'echo x>made.txt && icacls made.txt /grant *S-1-1-0:F' }),
            (e) => e.code === 'build_failed', 'icacls on a file the build made succeeded');
        await build(createPool([account]));
        const keyAcl = require('../keyAcl');
        const ancestorAcl = require('../ancestorAcl');
        const sid = await ancestorAcl.accountSid(account);
        for (const dir of [path.join(workspaceRoot, account), path.join(workspaceRoot, `${account}.home`), path.join(workspaceRoot, `${account}.cache`)]) {
            const sids = keyAcl.daclEntries(dir).map((e) => e.sid).sort();
            assert.deepStrictEqual(sids, ['S-1-3-4', 'S-1-5-18', 'S-1-5-32-544', sid].sort(), `${dir}: ${JSON.stringify(keyAcl.daclEntries(dir))}`);
        }
    });

    // What a build leaves in its folders is emptied by the account itself at
    // the next build, a junction to a folder it cannot write included: the
    // junction goes and what it names stays. Its package caches are kept.
    await t.test('a junction a build leaves is removed by the account at the next build, and the caches stay', async (st) => {
        const H = require('./helpers/reparse');
        const base = path.join(process.env.ProgramData, `aegis-it-links-${suffix}`);
        const witness = path.join(base, 'witness');
        fs.mkdirSync(path.join(witness, 'sub'), { recursive: true });
        fs.writeFileSync(path.join(witness, 'sub', 'keep.txt'), 'k');
        st.after(() => H.removeNoFollow(base));
        const before = H.saveDacl(witness, { tree: true });
        await build(createPool([account]), {
            buildCmd: `mklink /J left "${witness}" && mklink /J "%TEMP%\\left" "${witness}" && md "%npm_config_cache%" && echo c>"%npm_config_cache%\\m.txt" && build.cmd`
        });
        const workspace = path.join(workspaceRoot, account);
        assert.ok(fs.existsSync(path.join(workspace, 'left')), 'the build could not leave its junction');
        await build(createPool([account]), { buildCmd: '(if not exist "%npm_config_cache%\\m.txt" exit 9) && build.cmd' });
        assert.ok(!fs.existsSync(path.join(workspace, 'left')), 'the junction in the workspace was left');
        assert.ok(!fs.existsSync(path.join(`${workspace}.home`, 'Temp', 'left')), 'the junction in the profile was left');
        assert.ok(fs.existsSync(path.join(witness, 'sub', 'keep.txt')), 'the emptying went through a junction');
        assert.strictEqual(H.saveDacl(witness, { tree: true }), before);
        assert.ok(fs.existsSync(path.join(`${workspace}.cache`, 'npm', 'm.txt')), 'the caches were emptied');
    });

    // The profile folders are the account's to make again: the backend no
    // longer makes them for it, as SYSTEM, in a folder the account writes.
    await t.test('a build that deletes its TEMP still has one for its next command', async () => {
        await build(createPool([account]), { installCmd: 'rd /s /q "%TEMP%"', buildCmd: 'echo x>"%TEMP%\\t.txt" && build.cmd' });
    });

    await t.test('a build whose command changes no error level succeeds and writes its line', async () => {
        const out = await build(createPool([account]), { buildCmd: 'echo no-build-here', outputDir: '' });
        assert.ok(out);
        assert.match(consoleLog, /no-build-here/);
    });

    // Removing a folder as the account that wrote it, as a deleted project
    // does: `rd /s /q` removes a junction it meets and leaves what it names.
    await t.test('runAsAccount removes a folder as the account and leaves a witness behind a junction', async (st) => {
        const { runAsAccount } = require('../build/launcher');
        const H = require('./helpers/reparse');
        const base = path.join(process.env.ProgramData, `aegis-it-purge-${suffix}`);
        const target = path.join(base, 'data');
        const witness = path.join(base, 'witness');
        fs.mkdirSync(path.join(target, 'sub'), { recursive: true });
        fs.mkdirSync(witness);
        fs.writeFileSync(path.join(witness, 'keep.txt'), 'k');
        fs.writeFileSync(path.join(target, 'sub', 'f.txt'), 'f');
        st.after(() => H.removeNoFollow(base));
        const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
        const sid = await require('../ancestorAcl').accountSid(account);
        execFileSync(icacls, [target, '/grant', `*${sid}:(OI)(CI)(M)`, '/L', '/Q']);
        H.junction(path.join(target, 'sub', 'J'), witness);
        const before = H.saveDacl(witness, { tree: true });
        await runAsAccount({ account, target, logDir: path.join(base, 'purge-logs') });
        assert.strictEqual(fs.existsSync(target), false, 'the account could not remove its folder');
        assert.ok(fs.existsSync(path.join(witness, 'keep.txt')), 'rd went through the junction');
        assert.strictEqual(H.saveDacl(witness, { tree: true }), before);
        assert.deepStrictEqual(fs.readdirSync(path.join(base, 'purge-logs')), []);
    });

    /** How many processes run as the account, counted apart from the code under test. */
    const alive = () => pwsh(['-Command', '(Get-Process -IncludeUserName).UserName'])
        .split(/\r?\n/).filter((name) => name.trim().toLowerCase().endsWith(`\\${account}`)).length;

    // A build that starts a process through WMI, outside its Job. Whether it
    // lives is a fact of the log; that nothing is left of it is the test. A
    // scheduled task and a BITS transfer were tried too: Windows denies both
    // to the account.
    await t.test('what a build starts outside its Job is ended before its output is read', async (st) => {
        const dir = staging();
        fs.writeFileSync(path.join(dir, 'build.cmd'), [
            '@echo off', 'mkdir dist', '>dist\\index.html echo ok',
            'powershell -NoProfile -Command "(Invoke-CimMethod Win32_Process -MethodName Create -Arguments @{CommandLine=\'ping -n 600 127.0.0.1\'}).ReturnValue"',
            'echo wmi-exit=%errorlevel%',
            'exit /b 0'
        ].join('\r\n'));
        // Without the check first, so the log says what escapes at all.
        await build(createPool([account]), { staging: dir, buildCmd: 'build.cmd', endAccount: undefined });
        st.diagnostic(`[sandbox-fact] outside the job: ${JSON.stringify(consoleLog.split(/\r?\n/).filter((l) => l.trim()))}`);
        st.diagnostic(`[sandbox-fact] processes left after the build: ${alive()}`);
        const ended = await endAccount(account, { log: (l) => st.diagnostic(l) });
        const at = Date.now();
        assert.strictEqual(await endAccount(account), 0, 'found something again');
        st.diagnostic(`[sandbox-fact] a check that finds nothing: ${Date.now() - at} ms`);
        st.diagnostic(`[sandbox-fact] ended: ${ended}`);
        assert.strictEqual(alive(), 0);
        await build(createPool([account]), { staging: dir, buildCmd: 'build.cmd' });
        assert.strictEqual(alive(), 0, 'something of the build outlived it');
        await assert.rejects(endAccount('aegis-no-such'), (e) => e.sandboxStart === true && !e.hostFault);
    });

    // The check itself, on something alive: a scheduled task that runs as the
    // account, made by the administrator since the account may not make one,
    // so its process is in no Job of Deploy's.
    await t.test('a task of the account and the process it started are ended', async (st) => {
        const name = `aegis-it-${suffix}`;
        st.after(() => { try { execFileSync('schtasks', ['/delete', '/tn', name, '/f'], { stdio: 'ignore' }); } catch { /* ended by the check */ } });
        execFileSync('schtasks', ['/create', '/tn', name, '/sc', 'once', '/st', '23:59', '/tr', 'ping -n 600 127.0.0.1',
            '/ru', account, '/rp', machineStore.getBuildAccountSecret(account), '/f'], { stdio: 'ignore' });
        execFileSync('schtasks', ['/run', '/tn', name], { stdio: 'ignore' });
        // The first logon of the account by the scheduler takes some fifteen seconds.
        const until = Date.now() + 60000;
        while (!alive() && Date.now() < until) await new Promise((r) => setTimeout(r, 500));
        assert.ok(alive() >= 1, 'the task started nothing: this test would prove nothing');
        const ended = await endAccount(account, { log: (l) => st.diagnostic(l) });
        assert.ok(ended >= 2, `ended ${ended}, not the task and its process`);
        assert.strictEqual(alive(), 0);
        assert.throws(() => execFileSync('schtasks', ['/query', '/tn', name], { stdio: 'ignore' }), 'the task is still there');
    });

    // A data folder made before the keep file, pinned at a cold start: the
    // site account itself moves every entry, a link as a link, and moves them
    // back when one of them will not go.
    await t.test('a legacy data folder is moved by the site account into a pinned one, and back when an entry stays', async (st) => {
        const runtime = require('../runtime');
        const projectStore = require('../projectStore');
        const H = require('./helpers/reparse');
        const icacls = path.join(process.env.SystemRoot, 'System32', 'icacls.exe');
        const site = path.join(process.env.ProgramData, `aegis-it-pin-${suffix}`);
        const data = path.join(site, 'data');
        const witness = path.join(site, 'witness');
        st.after(() => H.removeNoFollow(site));
        fs.mkdirSync(path.join(data, 'uploads'), { recursive: true });
        fs.mkdirSync(witness);
        fs.writeFileSync(path.join(witness, 'other.txt'), 'other');
        fs.writeFileSync(path.join(data, 'app.db'), 'db');
        fs.writeFileSync(path.join(data, 'uploads', 'a.png'), 'png');
        fs.writeFileSync(path.join(data, 'my file.txt'), 'space');
        fs.writeFileSync(path.join(data, '.hidden'), 'h');
        execFileSync('attrib', ['+h', '+r', path.join(data, '.hidden')]);
        fs.writeFileSync(path.join(data, '.aegis-keep'), 'the account wrote this');
        H.junction(path.join(data, 'link'), witness);
        const witnessDacl = H.saveDacl(witness, { tree: true });
        // As c1 left it: the account has Modify on data.
        await runtime.grantData(data, account);

        const lines = [];
        const out = await projectStore.pinLegacyData({
            dataDir: data, account, grant: runtime.grantData, log: (l) => lines.push(l),
            move: (o) => require('../build/launcher').moveAsAccount(Object.assign({ logDir: path.join(site, 'pin-logs') }, o))
        });
        assert.strictEqual(out, 'pinned', lines.join('\n'));
        assert.strictEqual(projectStore.isPinnedDir(data), true);
        assert.deepStrictEqual(fs.readdirSync(data).sort(), ['.aegis-keep', '.hidden', 'app.db', 'link', 'my file.txt', 'uploads']);
        assert.strictEqual(fs.readFileSync(path.join(data, '.aegis-keep'), 'utf8'), '', 'the keep file is the one SYSTEM made');
        assert.strictEqual(fs.readFileSync(path.join(data, 'uploads', 'a.png'), 'utf8'), 'png');
        assert.strictEqual(fs.readFileSync(path.join(data, 'my file.txt'), 'utf8'), 'space');
        assert.ok(fs.lstatSync(path.join(data, 'link')).isSymbolicLink(), 'the junction was moved as a junction');
        assert.deepStrictEqual(fs.readdirSync(witness), ['other.txt']);
        assert.strictEqual(H.saveDacl(witness, { tree: true }), witnessDacl);
        assert.deepStrictEqual(fs.readdirSync(site).filter((n) => n.startsWith('data.legacy-')), []);

        // A second project, one file its account may not delete: moved back.
        const data2 = path.join(site, 'p2', 'data');
        fs.mkdirSync(path.join(data2, 'uploads'), { recursive: true });
        fs.writeFileSync(path.join(data2, 'stuck.db'), 's');
        fs.writeFileSync(path.join(data2, 'uploads', 'b.png'), 'b');
        await runtime.grantData(data2, account);
        const sid = await require('../ancestorAcl').accountSid(account);
        execFileSync(icacls, [path.join(data2, 'stuck.db'), '/deny', `*${sid}:(D)`, '/Q']);
        const out2 = await projectStore.pinLegacyData({
            dataDir: data2, account, grant: runtime.grantData, log: (l) => lines.push(l),
            move: (o) => require('../build/launcher').moveAsAccount(Object.assign({ logDir: path.join(site, 'p2', 'pin-logs') }, o))
        });
        assert.strictEqual(out2, 'cancelled', lines.join('\n'));
        assert.strictEqual(projectStore.isPinnedDir(data2), false);
        assert.deepStrictEqual(fs.readdirSync(data2).sort(), ['stuck.db', 'uploads'], 'everything put back');
        assert.strictEqual(fs.readFileSync(path.join(data2, 'uploads', 'b.png'), 'utf8'), 'b');
        assert.deepStrictEqual(fs.readdirSync(path.join(site, 'p2')).filter((n) => n.startsWith('data.legacy-')), []);
        assert.ok(lines.some((l) => l.includes('stuck.db')), lines.join('\n'));

        // A deleted project with a pinned data folder leaves nothing behind.
        const parked = path.join(site, '.deleted-' + 'c'.repeat(32));
        const data3 = path.join(parked, 'data');
        fs.mkdirSync(parked);
        assert.strictEqual(await projectStore.pinLegacyData({ dataDir: data3, account, grant: runtime.grantData, move: async () => { } }), 'pinned');
        fs.writeFileSync(path.join(data3, 'app.db'), 'db');
        const aside = path.join(parked, 'data.legacy-' + 'd'.repeat(32));
        fs.mkdirSync(aside);
        fs.writeFileSync(path.join(aside, 'old.db'), 'old');
        await runtime.grantData(aside, account);
        assert.deepStrictEqual(await projectStore.purgeParked(parked, { accounts: () => [account] }), { removed: true });
        assert.strictEqual(fs.existsSync(parked), false);
    });

    // What makes taking back a folder's entry not enough: the account owns what
    // it wrote there, and reaches it by its full path.
    await t.test('an account released from a project no longer opens a file it wrote there', async (st) => {
        const runtime = require('../runtime');
        const projectStore = require('../projectStore');
        const siteAccounts = require('../siteAccounts');
        const H = require('./helpers/reparse');
        const site = path.join(process.env.ProgramData, `aegis-it-left-${suffix}`);
        const data = path.join(site, 'data');
        const logs = path.join(site, 'it-logs');
        st.after(() => H.removeNoFollow(site));
        // Closed like the data root of an install: ProgramData lets every local
        // user read, and gives whoever creates a file full control of it.
        require('../build/symlinkGuard').makeSystemDir(site);
        fs.mkdirSync(logs);
        await projectStore.pinLegacyData({ dataDir: data, account, grant: runtime.grantData, move: async () => { } });
        const as = (buildCmd) => runLauncher({
            workspace: path.join(process.env.SystemRoot, 'System32'), account, installCmd: '', buildCmd, timeoutMs: 60000,
            buildEnv: { IT_FILE: path.join(data, 'own.txt') }, installLog: path.join(logs, 'i.log'), buildLog: path.join(logs, 'b.log')
        }).then(() => true, (e) => { if (e.sandboxStart) throw e; return false; });
        assert.ok(await as('echo secret>"%IT_FILE%"'), 'the account could not write its data');
        const sid = await require('../ancestorAcl').accountSid(account);
        execFileSync('icacls', [data, '/remove', `*${sid}`, '/L', '/Q']);
        assert.strictEqual(await as('type "%IT_FILE%"'), false);

        await runtime.grantData(data, account);
        // A folder and a file it closed to everyone but itself.
        assert.ok(await as(`mkdir "%IT_FILE%.d\\in" && echo l>"%IT_FILE%.d\\in\\l.txt" && icacls "%IT_FILE%.d\\in\\l.txt" /inheritance:r /grant "${account}:F" `
            + `&& icacls "%IT_FILE%.d" /inheritance:r /grant "${account}:(OI)(CI)F" "*S-1-3-4:(RA)"`), 'the account could not close its own folder');
        // With the folder's entry gone, what taking it back does not reach.
        execFileSync('icacls', [data, '/remove', `*${sid}`, '/L', '/Q']);
        const probe = (name) => as(`powershell -NoProfile -Command "try { [void][IO.File]::ReadAllText($env:IT_FILE + '${name}') } catch { exit 9 }"`);
        const own = `powershell -NoProfile -Command "try { $p = $env:IT_FILE; $a = [IO.File]::GetAccessControl($p); $a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User, 'FullControl', 'Allow')); [IO.File]::SetAccessControl($p, $a); [void][IO.File]::ReadAllText($p) } catch { exit 9 }"`;
        assert.strictEqual(await probe('.d\\in\\l.txt'), true, 'a file it kept for itself: closed already, this test would prove nothing');
        assert.strictEqual(await as(own), true, 'a file it owns: closed already, this test would prove nothing');
        await siteAccounts.release(site, sid);
        assert.strictEqual(await probe('.d\\in\\l.txt'), false);
        assert.strictEqual(await as(own), false);
        assert.strictEqual(await as('type "%IT_FILE%.d\\in\\l.txt"'), false, 'it still reads what it had closed');
        assert.strictEqual(await as(`icacls "%IT_FILE%.d\\in\\l.txt" /grant "${account}:F"`), false, 'it still owns what it had closed');
        assert.strictEqual(await as('type "%IT_FILE%"'), false, 'it still reads the file');
        assert.strictEqual(await as(`icacls "%IT_FILE%" /grant "${account}:F"`), false, 'it still owns the file');
        assert.strictEqual(await as('echo x>"%IT_FILE%.new"'), false, 'it still writes in the folder');
        assert.strictEqual(fs.readFileSync(path.join(data, 'own.txt'), 'utf8').trim(), 'secret');
        // The next account of the project, this one again here, works on it.
        await runtime.grantData(data, account);
        assert.ok(await as('echo more>>"%IT_FILE%"'), 'the next account cannot write what the last one left');
    });

    await t.test('a wrong stored password fails as the sandbox, names the Windows error, and takes the slot out', async () => {
        const good = machineStore.getBuildAccountSecret(account);
        machineStore.saveBuildAccountSecret(account, `Wrong-${crypto.randomBytes(8).toString('hex')}-9!`);
        try {
            const pool = createPool([account]);
            await assert.rejects(build(pool), (e) => e.code === 'sandbox_unavailable' && /1326/.test(e.message));
            assert.strictEqual(pool.health()[0].ok, false);
        } finally {
            machineStore.saveBuildAccountSecret(account, good);
        }
    });
});
