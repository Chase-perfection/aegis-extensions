/**
 * A GitHub App registration belongs to one user of one tenant.
 *
 * A manifest-created App is private to the GitHub account that created it, so a
 * single App per tenant meant the second admin read the first admin's
 * repositories. These tests pin the store boundary that closes it: a user's App
 * is invisible to every other user, the tenant-level App registered before this
 * change stays readable as the legacy record, and it can be adopted once.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

/** A fresh data root per test, so no case can read what another wrote. */
function withStore(fn) {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-ghuser-'));
    const oldRoot = process.env.AEGIS_DATA_ROOT;
    process.env.AEGIS_DATA_ROOT = tempDir;
    delete require.cache[require.resolve('../machineStore')];
    const machineStore = require('../machineStore');
    try {
        return fn(machineStore, tempDir);
    } finally {
        process.env.AEGIS_DATA_ROOT = oldRoot;
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

const KEY_A = '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----';
const KEY_B = '-----BEGIN RSA PRIVATE KEY-----\nBBBB\n-----END RSA PRIVATE KEY-----';
const KEY_L = '-----BEGIN RSA PRIVATE KEY-----\nLLLL\n-----END RSA PRIVATE KEY-----';

test('a user App is readable only by the user that registered it', () => {
    withStore((store) => {
        store.saveUserGitHubApp('acme', '12', { appId: 111, slug: 'app-a', privateKey: KEY_A, webhookSecret: 'wh-a' });

        const mine = store.getUserGitHubApp('acme', '12');
        assert.strictEqual(mine.appId, 111);
        assert.strictEqual(mine.privateKey, KEY_A);
        assert.strictEqual(mine.webhookSecret, 'wh-a');
        assert.strictEqual(mine.userId, '12');

        assert.strictEqual(store.getUserGitHubApp('acme', '13'), null, 'another user must not see it');
        assert.strictEqual(store.getUserGitHubApp('other', '12'), null, 'another tenant must not see it');
        assert.strictEqual(store.getGitHubApp('acme'), null, 'it is not the tenant App');
    });
});

test('a user id the store will not key is refused', () => {
    withStore((store) => {
        for (const bad of ['__proto__', '1a', '', undefined, null]) {
            assert.strictEqual(store.getUserGitHubApp('acme', bad), null, `get ${String(bad)}`);
            assert.throws(() => store.saveUserGitHubApp('acme', bad, { appId: 1, privateKey: KEY_A }), `save ${String(bad)}`);
        }
        assert.strictEqual(store.getUserGitHubApp('acme', 12), null);
        store.saveUserGitHubApp('acme', 12, { appId: 1, privateKey: KEY_A });
        assert.strictEqual(store.getUserGitHubApp('acme', '12').appId, 1, 'a numeric id keys like its string');
    });
});

test('listTenantGitHubApps returns the user Apps, then the legacy one', () => {
    withStore((store) => {
        assert.deepStrictEqual(store.listTenantGitHubApps('acme'), []);
        store.saveGitHubApp('acme', { appId: 900, privateKey: KEY_L });
        store.saveUserGitHubApp('acme', '12', { appId: 111, privateKey: KEY_A });
        store.saveUserGitHubApp('acme', '13', { appId: 222, privateKey: KEY_B });
        store.saveUserGitHubApp('globex', '12', { appId: 333, privateKey: KEY_B });

        assert.deepStrictEqual(store.listTenantGitHubApps('acme').map((a) => a.appId), [111, 222, 900]);
        assert.deepStrictEqual(store.listTenantGitHubApps('globex').map((a) => a.appId), [333]);
    });
});

test('adoptLegacyGitHubApp moves the legacy record to the user once', () => {
    withStore((store) => {
        store.saveGitHubApp('acme', { appId: 900, privateKey: KEY_L, webhookSecret: 'wh-l' });

        assert.strictEqual(store.adoptLegacyGitHubApp('acme', '12'), true);
        assert.strictEqual(store.getGitHubApp('acme'), null, 'the legacy record is gone');
        const adopted = store.getUserGitHubApp('acme', '12');
        assert.strictEqual(adopted.appId, 900);
        assert.strictEqual(adopted.privateKey, KEY_L);
        assert.strictEqual(adopted.webhookSecret, 'wh-l');

        assert.strictEqual(store.adoptLegacyGitHubApp('acme', '12'), false, 'nothing left to move');
        assert.strictEqual(store.adoptLegacyGitHubApp('acme', '__proto__'), false);
    });
});

test('adoptLegacyGitHubApp leaves the record alone when the user already has an App', () => {
    withStore((store) => {
        store.saveGitHubApp('acme', { appId: 900, privateKey: KEY_L });
        store.saveUserGitHubApp('acme', '12', { appId: 111, privateKey: KEY_A });

        assert.strictEqual(store.adoptLegacyGitHubApp('acme', '12'), false);
        assert.strictEqual(store.getGitHubApp('acme').appId, 900);
        assert.strictEqual(store.getUserGitHubApp('acme', '12').appId, 111);
    });
});

test('clearUserGitHubApp forgets one user and keeps where the App lives', () => {
    withStore((store) => {
        store.saveUserGitHubApp('acme', '12', { appId: 111, slug: 'app-a', htmlUrl: 'https://example.test/a', privateKey: KEY_A });
        store.saveUserGitHubApp('acme', '13', { appId: 222, privateKey: KEY_B });

        assert.strictEqual(store.clearUserGitHubApp('acme', '12'), true);
        assert.strictEqual(store.getUserGitHubApp('acme', '12'), null);
        assert.strictEqual(store.getUserGitHubApp('acme', '13').appId, 222, 'the other user keeps theirs');

        const gone = store.forgottenUserGitHubApp('acme', '12');
        assert.strictEqual(gone.appId, 111);
        assert.strictEqual(gone.slug, 'app-a');
        assert.strictEqual(gone.privateKey, undefined, 'no secret is kept');
        assert.strictEqual(store.forgottenUserGitHubApp('acme', '13'), null);
        assert.strictEqual(store.clearUserGitHubApp('acme', '12'), false);

        store.saveUserGitHubApp('acme', '12', { appId: 444, privateKey: KEY_A });
        assert.strictEqual(store.forgottenUserGitHubApp('acme', '12'), null, 'registering again clears the memory');
    });
});

test('publicStatus reports the user App and the legacy one without a secret', () => {
    withStore((store) => {
        store.saveGitHubApp('acme', { appId: 900, slug: 'legacy', privateKey: KEY_L });
        store.saveUserGitHubApp('acme', '12', { appId: 111, slug: 'app-a', privateKey: KEY_A });

        const mine = store.publicStatus('acme', '12');
        assert.strictEqual(mine.github.connected, true);
        assert.strictEqual(mine.github.appId, 111);
        assert.deepStrictEqual(mine.legacyGitHub, { appId: 900, slug: 'legacy' });

        const other = store.publicStatus('acme', '13');
        assert.strictEqual(other.github.connected, false);
        assert.deepStrictEqual(other.legacyGitHub, { appId: 900, slug: 'legacy' });
        assert.ok(!JSON.stringify(mine).includes('AAAA'));
    });
});

test('appForProject picks the creator App, or the legacy App for an unstamped project', () => {
    withStore((store) => {
        store.saveGitHubApp('acme', { appId: 900, privateKey: KEY_L });
        store.saveUserGitHubApp('acme', '12', { appId: 111, privateKey: KEY_A });

        assert.strictEqual(store.appForProject('acme', { githubUserId: '12' }).appId, 111);
        assert.strictEqual(store.appForProject('acme', {}).appId, 900);
        assert.strictEqual(store.appForProject('acme', { githubUserId: '13' }), null,
            'a stamped project never falls back to the legacy App');
    });
});
