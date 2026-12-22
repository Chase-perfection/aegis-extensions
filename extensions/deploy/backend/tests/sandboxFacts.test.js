'use strict';

/**
 * What the sandbox does with a real restricted account, measured on the CI
 * runner. The backend walks and empties an account's folders as SYSTEM only
 * once no process of that account runs; these are the facts that rule rests
 * on. Each value read is printed as one `[sandbox-fact]` line.
 *
 * - When the launcher settles (success, failure, timeout, cancel), no process
 *   of the account is left, even one the build started in the background.
 * - A Node process that ran a build and was killed leaves no process of the
 *   account behind either (the Job dies with pwsh).
 * - How long after a site's launcher is killed its project folder can be
 *   renamed: logged, it decides how a deletion waits.
 *
 * CI only, like deploySandboxIntegration.test.js: it creates a local account
 * and edits the security policy. test.yml sets AEGIS_SANDBOX_IT.
 */

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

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
const account = `aegis-fx-${suffix}`;
const dataRoot = skip ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-fx-data-'));
const workspaceRoot = skip ? null : path.join(process.env.ProgramData, `aegis-fx-${suffix}`);

// Before machineStore is required: setup's own `node -e` stores the password here.
if (!skip) process.env.AEGIS_DATA_ROOT = dataRoot;

function note(t, key, value) {
    t.diagnostic(`[sandbox-fact] ${key}: ${JSON.stringify(value)}`);
}

function pwsh(args) {
    return execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180000 });
}

/** Processes running as the account, by tasklist (CSV rows start with a quote). */
function processesOf(name) {
    const tasklist = path.join(process.env.SystemRoot, 'System32', 'tasklist.exe');
    const rows = new Set();
    for (const who of [name, `${os.hostname()}\\${name}`]) {
        const out = execFileSync(tasklist, ['/fo', 'csv', '/nh', '/fi', `USERNAME eq ${who}`], { encoding: 'utf8', windowsHide: true });
        for (const line of out.split(/\r?\n/)) if (line.startsWith('"')) rows.add(line);
    }
    return [...rows];
}

const BACKGROUND = 'start /b ping -n 600 127.0.0.1 >nul';

test('sandbox facts', { skip, timeout: 600000 }, async (t) => {
    const { runLauncher } = require('../build/launcher');
    // F12: a runner with Developer Mode on would refuse every build and site.
    note(t, 'developer-mode', require('../build/hostChecks').developerModeOn());
    // Read, then set aside: the refusal has its own tests (deployHostChecks.test.js).
    require('../build/hostChecks').setReader(() => '');
    pwsh(['-File', SETUP, '-AccountNames', account, '-WorkspaceRoot', workspaceRoot]);
    t.after(() => {
        try {
            pwsh(['-Command', `Remove-LocalUser -Name '${account}' -ErrorAction SilentlyContinue; `
                + `Get-NetFirewallRule -DisplayName 'AegisBuild-${account}-*' -ErrorAction SilentlyContinue | Remove-NetFirewallRule`]);
        } catch { /* the runner is discarded anyway */ }
        fs.rmSync(workspaceRoot, { recursive: true, force: true });
        fs.rmSync(dataRoot, { recursive: true, force: true });
    });
    const workspace = path.join(workspaceRoot, account);
    const logs = fs.mkdtempSync(path.join(dataRoot, 'logs-'));
    const launch = (over) => runLauncher(Object.assign({
        workspace, account, installCmd: '', buildCmd: '', timeoutMs: 60000,
        installLog: path.join(logs, `${crypto.randomBytes(4).toString('hex')}-install.log`),
        buildLog: path.join(logs, `${crypto.randomBytes(4).toString('hex')}-build.log`)
    }, over));

    await t.test('when the launcher settles, no process of the account is left', async (st) => {
        const cases = [
            { name: 'success', over: { installCmd: BACKGROUND, buildCmd: 'echo built' } },
            { name: 'failure', over: { installCmd: `${BACKGROUND} & exit 1` } },
            { name: 'timeout', over: { installCmd: 'ping -n 600 127.0.0.1 >nul', timeoutMs: 3000 } },
            // Several moments, so one falls while pwsh is still starting the
            // process: a pwsh killed there left it suspended, outside any Job.
            ...[300, 900, 1500, 2000, 2600, 3500, 5000].map((ms) => (
                { name: `cancel@${ms}`, over: { installCmd: `${BACKGROUND} & ping -n 600 127.0.0.1 >nul` }, cancelAfter: ms }))
        ];
        for (const c of cases) {
            const over = Object.assign({}, c.over);
            let ctl = null;
            if (c.cancelAfter) {
                ctl = new AbortController();
                over.signal = ctl.signal;
                setTimeout(() => ctl.abort(), c.cancelAfter);
            }
            let outcome;
            try {
                await launch(over);
                outcome = 'resolved';
            } catch (e) {
                outcome = `rejected ${e.code}`;
            }
            const left = processesOf(account);
            note(st, 'settled-with-no-process', { case: c.name, outcome, left });
            assert.deepStrictEqual(left, [], `${c.name}: processes of the account outlived the launcher`);
            // An install and a build: two commands, two starts (one job each).
            if (c.name === 'success') assert.strictEqual(outcome, 'resolved', 'a build with an install command did not start its build command');
        }
    });

    await t.test('a backend killed during a build leaves no process of the account', async (st) => {
        const child = spawn(process.execPath, ['-e', [
            "const { runLauncher } = require(process.argv[1]);",
            "runLauncher(JSON.parse(process.argv[2])).catch(() => {});"
        ].join('\n'), require.resolve('../build/launcher'), JSON.stringify({
            workspace, account, installCmd: `${BACKGROUND} & ping -n 600 127.0.0.1 >nul`, buildCmd: '', timeoutMs: 60000,
            installLog: path.join(logs, 'killed-install.log'), buildLog: path.join(logs, 'killed-build.log')
        })], { env: process.env, stdio: 'ignore' });
        const deadline = Date.now() + 30000;
        while (processesOf(account).length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
        const during = processesOf(account).length;
        const gone = new Promise((r) => child.once('exit', r));
        child.kill();
        await gone;
        // Node's own child (pwsh) is not killed with it: give it the time a
        // service stop would, then look.
        const after = Date.now() + 15000;
        while (processesOf(account).length && Date.now() < after) await new Promise((r) => setTimeout(r, 250));
        const left = processesOf(account);
        note(st, 'killed-backend', { during, left });
        assert.ok(during > 0, 'fixture: the build never started as the account');
        assert.deepStrictEqual(left, [], 'processes of the account outlived the backend that started them');
    });

    await t.test('how soon a killed site lets its project folder be renamed: logged', async (st) => {
        const runtime = require('../runtime');
        const site = path.join(process.env.ProgramData, `aegis-fx-site-${suffix}`);
        const release = path.join(site, 'releases', 'abc');
        fs.mkdirSync(release, { recursive: true });
        fs.mkdirSync(path.join(site, 'data'));
        fs.writeFileSync(path.join(release, 'server.js'),
            "require('http').createServer((q, r) => r.end('ok')).listen(Number(process.env.PORT), process.env.HOST);");
        st.after(() => fs.rmSync(site, { recursive: true, force: true }));
        const child = await runtime.startProcess({
            dir: release, account, startCmd: 'node server.js', port: 3292, env: {}, dataDir: path.join(site, 'data'), proxyKey: 'k'
        });
        const t0 = Date.now();
        const exited = new Promise((r) => child.once('exit', () => r(Date.now() - t0)));
        child.kill();
        let renamedAfter = null;
        const moved = `${site}-moved`;
        while (Date.now() - t0 < 10000) {
            try {
                fs.renameSync(site, moved);
                renamedAfter = Date.now() - t0;
                fs.renameSync(moved, site);
                break;
            } catch (_) {
                await new Promise((r) => setTimeout(r, 10));
            }
        }
        note(st, 'site-rename-after-kill-ms', { exitAfterMs: await exited, renameAfterMs: renamedAfter });
    });
});
