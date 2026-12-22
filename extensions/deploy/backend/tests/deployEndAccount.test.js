'use strict';

// Nothing may run as a restricted account while the backend reads what it
// wrote or lends it to another project. The script itself runs for real in
// deploySandboxIntegration.test.js, on the runner.

const test = require('node:test');
require('../build/hostChecks').setReader(() => '');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { endAccount, settleAccounts, setRunner } = require('../build/endAccount');
const { buildInSandbox } = require('../build/builder');
const { createPool } = require('../build/accountPool');
const { probeAll } = require('../build/sandboxProbe');

const WIN = { platform: 'win32', log: () => { } };
test.afterEach(() => setRunner(null));

test('nothing left: resolves with how many were ended, and logs them', async () => {
    const lines = [];
    setRunner(async (a) => { assert.strictEqual(a, 'acct'); return 'left 0 0 0 ended 2\r\n'; });
    assert.strictEqual(await endAccount('acct', { platform: 'win32', log: (l) => lines.push(l) }), 2);
    assert.match(lines.join(''), /acct: ended 2/);
});

for (const left of ['1 0 0', '0 1 0', '0 0 1']) {
    test(`something left (${left}) is a fault of the account`, async () => {
        setRunner(async () => `left ${left} ended 3`);
        await assert.rejects(endAccount('acct', WIN), (e) => e.code === 'sandbox_unavailable' && e.sandboxStart === true && !e.hostFault);
    });
}

test('an account that does not exist is a fault of the account', async () => {
    setRunner(async () => { throw Object.assign(new Error('x'), { code: 3, output: 'H\\acct does not exist' }); });
    await assert.rejects(endAccount('acct', WIN), (e) => e.sandboxStart === true);
});

test('a check that did not run, or answered anything else, is a fault of the host and never passes', async () => {
    for (const r of [async () => { throw Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }); }, async () => '', async () => 'left 0 0 ended 0']) {
        setRunner(r);
        await assert.rejects(endAccount('acct', WIN), (e) => e.code === 'sandbox_unavailable' && e.hostFault === true && !e.sandboxStart);
    }
});

function buildWith(t, endAccountStub, steps, over = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-end-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const staging = path.join(root, 'staging');
    fs.mkdirSync(staging);
    const pool = over.pool || createPool(['a', 'b']);
    return {
        pool,
        run: () => buildInSandbox({
            pool, workspaceRoot: path.join(root, 'ws'), staging, installCmd: '', buildCmd: 'x', outputDir: 'dist', timeoutMs: 1000,
            endAccount: endAccountStub,
            runLauncher: async ({ workspace }) => {
                steps.push('build');
                fs.mkdirSync(path.join(workspace, 'dist'));
            }
        })
    };
}

test('a build ends what runs as its account before it starts and before its output is read', async (t) => {
    const steps = [];
    const { run } = buildWith(t, async (a) => { steps.push(`end ${a}`); }, steps);
    await run();
    assert.deepStrictEqual(steps, ['end a', 'build', 'end a']);
});

test('an account that cannot be quieted after a build: its output is not used, another account builds', async (t) => {
    const steps = [];
    let calls = 0;
    const { run, pool } = buildWith(t, async (a) => {
        steps.push(`end ${a}`);
        if (a === 'a' && ++calls === 2) throw Object.assign(new Error('still there'), { code: 'sandbox_unavailable', sandboxStart: true });
    }, steps);
    const out = await run();
    assert.strictEqual(path.basename(path.dirname(out)), 'b');
    assert.strictEqual(pool.health().find((h) => h.account === 'a').ok, false);
});

test('a host that cannot check fails the build, with no account taken out and nothing run', async (t) => {
    const steps = [];
    const { run, pool } = buildWith(t, async () => { throw Object.assign(new Error('no'), { code: 'sandbox_unavailable', hostFault: true }); }, steps);
    await assert.rejects(run(), (e) => e.code === 'sandbox_unavailable');
    assert.deepStrictEqual(steps, []);
    assert.deepStrictEqual(pool.health().map((h) => h.ok), [null, null]);
});

test('the probe ends what runs as each account first, and takes out one it cannot quiet', async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-end-probe-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const steps = [];
    const pool = createPool(['a', 'b']);
    const rows = await probeAll({
        pool, workspaceRoot: root, runLauncher: async ({ account }) => { steps.push(`run ${account}`); },
        endAccount: async (a) => {
            steps.push(`end ${a}`);
            if (a === 'b') throw Object.assign(new Error('still there'), { sandboxStart: true });
        }
    });
    assert.deepStrictEqual(steps, ['end a', 'run a', 'end b']);
    assert.deepStrictEqual(rows.map((r) => r.ok), [true, false]);
});

test('site accounts are checked once, all of them, before the first site starts', async () => {
    setRunner(null);
    const asked = [];
    const end = async (a) => { asked.push(a); };
    await Promise.all([settleAccounts('run-a', ['run-a', 'run-b'], { end }), settleAccounts('run-b', ['run-a', 'run-b'], { end })]);
    await settleAccounts('RUN-A', ['run-a', 'run-b'], { end });
    assert.deepStrictEqual(asked.sort(), ['run-a', 'run-b'], 'a later check would end the sites');
});

test('a site account that cannot be quieted refuses its own sites only, and is asked again', async () => {
    setRunner(null);
    let broken = true;
    const end = async (a) => { if (a === 'run-b' && broken) throw new Error('still there'); };
    await settleAccounts('run-a', ['run-a', 'run-b'], { end });
    await assert.rejects(settleAccounts('run-b', ['run-a', 'run-b'], { end }), (e) => e.code === 'runtime_acl_failed');
    broken = false;
    await settleAccounts('run-b', ['run-a', 'run-b'], { end });
});
