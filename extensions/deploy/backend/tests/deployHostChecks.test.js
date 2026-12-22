'use strict';

// Windows Developer Mode lets any account link to a file: a host that has it
// runs no site and no build, and no build account is blamed for it.

const test = require('node:test');
const assert = require('node:assert');
const hostChecks = require('../build/hostChecks');
const { createPool } = require('../build/accountPool');

const ON = '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock\r\n    AllowDevelopmentWithoutDevLicense    REG_DWORD    0x1\r\n';
const OFF = ON.replace('0x1', '0x0');

test('Developer Mode is read from its registry value, and a registry that cannot be read counts as on', (t) => {
    t.after(() => hostChecks.setReader(null));
    const cases = [[ON, true], [OFF, false], ['', false]];
    for (const [out, on] of cases) {
        hostChecks.setReader(() => out);
        assert.strictEqual(hostChecks.developerModeOn({ platform: 'win32' }), on, JSON.stringify(out));
    }
    hostChecks.setReader(() => { throw new Error('Access is denied.'); });
    assert.strictEqual(hostChecks.developerModeOn({ platform: 'win32' }), true);
    hostChecks.setReader(() => ON);
    assert.strictEqual(hostChecks.developerModeOn({ platform: 'linux' }), false);
});

test('with Developer Mode on, a build is refused before any account is taken, and none is taken out of service', async (t) => {
    if (process.platform !== 'win32') return t.skip('Windows only');
    t.after(() => hostChecks.setReader(null));
    hostChecks.setReader(() => ON);
    const pool = createPool(['acct-a']);
    let borrowed = false;
    const borrow = pool.borrow;
    pool.borrow = (...a) => { borrowed = true; return borrow(...a); };
    await assert.rejects(require('../build/builder').buildInSandbox({ pool, installCmd: '', buildCmd: 'npm run build' }),
        (e) => e.hostFault === true && !e.sandboxStart && /Developer Mode/.test(e.message));
    assert.strictEqual(borrowed, false);
    assert.deepStrictEqual(hostChecks.withHostFault(pool.health()).map((r) => r.ok), [false]);
    assert.deepStrictEqual(pool.health().map((r) => r.ok), [null], 'the account was taken out of service');
});

test('with Developer Mode on, a site is not started and the probe borrows no account', async (t) => {
    if (process.platform !== 'win32') return t.skip('Windows only');
    t.after(() => hostChecks.setReader(null));
    hostChecks.setReader(() => ON);
    await assert.rejects(require('../runtime').spawnSandboxed({ dir: 'C:\\x', account: 'site-01', startCmd: 'node a.js', port: 4100 }),
        (e) => e.hostFault === true && e.code === 'runtime_acl_failed');
    const pool = createPool(['acct-a']);
    const r = await require('../build/sandboxProbe').probeAll({ pool, workspaceRoot: 'C:\\never', runLauncher: async () => { throw new Error('ran'); } });
    assert.deepStrictEqual(r.map((x) => x.ok), [false]);
    assert.deepStrictEqual(pool.health().map((x) => x.ok), [null]);
});
