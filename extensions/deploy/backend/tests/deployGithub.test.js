/**
 * The App JWT and the registration manifest.
 *
 * Both are things you cannot check by reading: a JWT that GitHub rejects looks
 * fine on screen, and a permission set that is one word too wide reads exactly
 * like the correct one. The permission assertions are deliberately strict, so
 * widening the App's access has to be a deliberate edit to this file too.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const {
  appJwt, buildManifest, verifyAppCredentials, manifestAction, UNREACHABLE_HOOK,
  appNameFor, appSlugFor, appSettingsUrl
} = require('../github');

// Generated once per run rather than checked in: a private key in the test tree
// is the kind of file that gets copied somewhere real.
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });

function decodeSegment(seg) {
  return JSON.parse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
}

test('the App JWT verifies against the App public key', () => {
  const jwt = appJwt(12345, privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const [h, p, s] = jwt.split('.');
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${h}.${p}`);
  const sig = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  assert.strictEqual(verifier.verify(publicKey, sig), true);
});

test('the JWT header and claims are what GitHub expects', () => {
  const jwt = appJwt(12345, privateKey.export({ type: 'pkcs1', format: 'pem' }));
  const [h, p] = jwt.split('.');
  assert.deepStrictEqual(decodeSegment(h), { alg: 'RS256', typ: 'JWT' });

  const claims = decodeSegment(p);
  const now = Math.floor(Date.now() / 1000);
  assert.strictEqual(claims.iss, '12345', 'issuer must be the app id as a string');
  assert.ok(claims.iat <= now, 'iat is backdated so a fast clock is tolerated');
  assert.ok(claims.exp > now, 'token is still valid when issued');
  assert.ok(claims.exp - claims.iat <= 600, 'GitHub refuses a lifetime over 10 minutes');
});

test('the JWT is base64url with no padding', () => {
  const jwt = appJwt(1, privateKey.export({ type: 'pkcs1', format: 'pem' }));
  assert.ok(!jwt.includes('='), 'padding would break the token');
  assert.ok(!jwt.includes('+') && !jwt.includes('/'), 'standard base64 chars are not URL safe');
  assert.strictEqual(jwt.split('.').length, 3);
});

// The App can clone a client's private repositories. Every permission here is
// one the plan justified; anything else needs the same justification.
test('the manifest asks for read on contents and metadata, and nothing else', () => {
  const m = buildManifest({
    name: 'Aegis Deploy (acme)', baseUrl: 'https://aegis.example/t/acme',
    webhookUrl: 'https://aegis.example/t/acme/api/deploy/webhook',
    redirectUrl: 'https://aegis.example/t/acme/cb'
  });
  assert.deepStrictEqual(m.default_permissions, { contents: 'read', metadata: 'read' });
  assert.deepStrictEqual(m.default_events, ['push']);
  assert.strictEqual(m.public, false, 'the App must not be listed publicly');
});

// This test used to assert the opposite, and the belief behind it cost the
// product its one-click path. Two refused registrations had established that
// `{ url: localhost, active: false }` is rejected with "Hook url is not
// supported because it isn't reachable over the public Internet" and that
// dropping `hook_attributes` is rejected with "Hook url cannot be blank"; from
// those it was concluded that the manifest flow needs THIS host to be publicly
// reachable, and a LAN install was sent to a five-step manual form instead.
//
// The conclusion did not follow. GitHub checks the hook address is public. It
// does not check that it is yours, and `redirect_url` is followed by the
// operator's browser, not by GitHub. Measured against github.com on 2026-08-26:
// a manifest carrying a reserved public hook with `active: false` and a
// `http://192.168.x.x:3000` redirect was accepted, and the browser came back
// here carrying the code.
test('an install GitHub cannot reach still gets a manifest', () => {
  const m = buildManifest({
    name: 'Aegis Deploy (acme)', baseUrl: 'http://192.168.1.10:3000/t/acme',
    webhookUrl: null, redirectUrl: 'http://192.168.1.10:3000/t/acme/cb'
  });
  assert.strictEqual(m.hook_attributes.active, false, 'nothing may be delivered to a hook we do not own');
  assert.strictEqual(m.hook_attributes.url, UNREACHABLE_HOOK);
  assert.strictEqual(m.redirect_url, 'http://192.168.1.10:3000/t/acme/cb', 'the redirect stays on the LAN');
});

// RFC 2606 reserves example.com, so this address can never become somebody's.
// A placeholder on a domain that is merely unregistered today would be a
// delivery address for repository events waiting for its owner.
test('the placeholder hook is on a domain nobody can ever register', () => {
  assert.match(UNREACHABLE_HOOK, /^https:\/\/example\.com\//);
});

test('manifestAction targets the account that will own the App', () => {
  assert.strictEqual(manifestAction('', 'S'), 'https://github.com/settings/apps/new?state=S');
  assert.strictEqual(manifestAction('acme-corp', 'S'),
    'https://github.com/organizations/acme-corp/settings/apps/new?state=S');
});

// A `public: false` App installs only on the account that owns it, so this
// string decides whether an organisation's private repositories are reachable
// at all. It is refused rather than escaped.
test('manifestAction refuses anything that is not a GitHub login', () => {
  for (const bad of ['bad/login', '../x', 'a b', '-lead', 'trail-', '', 'x'.repeat(40)]) {
    if (bad === '') continue;   // empty means "my own account", tested above
    assert.strictEqual(manifestAction(bad, 'S'), null, bad);
  }
});

// App names are unique across github.com. A name built from the tenant slug
// alone was refused as "already taken" for every install after the first that
// had a tenant of that name. The install tag keeps a rerun on the same name and
// keeps every other install off it.
test('the App name is fixed per install and tenant, and its slug is the one GitHub derives', () => {
  assert.strictEqual(appNameFor('acme', '3f9a1c'), 'Aegis Deploy (acme-3f9a1c)');
  assert.strictEqual(appNameFor('acme', '3f9a1c'), appNameFor('acme', '3f9a1c'));
  assert.notStrictEqual(appNameFor('acme', '3f9a1c'), appNameFor('acme', '0b7e22'));
  assert.strictEqual(appSlugFor(appNameFor('acme', '3f9a1c')), 'aegis-deploy-acme-3f9a1c');
  assert.strictEqual(appSlugFor(appNameFor('acme-corp-2', '3f9a1c')), 'aegis-deploy-acme-corp-2-3f9a1c');
});

test('the App name fits the 34 characters GitHub allows and keeps the tag', () => {
  const long = 'a-very-long-tenant-slug-that-goes-on';
  const name = appNameFor(long, '3f9a1c');
  assert.ok(name.length <= 34, name);
  assert.ok(name.endsWith('-3f9a1c)'), name);
  // A cut that lands on a hyphen must not leave two in a row.
  assert.ok(!/--/.test(appNameFor('abcdefghijk-mnop', '3f9a1c')));
});

// Each user registers their own App, so two users of one tenant on one install
// need two names. The user suffix is never the part that gets cut.
test('the App name carries the user and still fits 34 characters', () => {
  assert.strictEqual(appNameFor('acme', 'k3f9', '12'), 'Aegis Deploy (acme-k3f9-u12)');
  assert.notStrictEqual(appNameFor('acme', 'k3f9', '12'), appNameFor('acme', 'k3f9', '13'));
  const name = appNameFor('a-very-long-tenant-slug-that-goes-on-and-on-and', 'k3f9', '123456');
  assert.ok(name.length <= 34, name);
  assert.ok(name.endsWith('-u123456)'), name);
  assert.strictEqual(appNameFor('acme', 'k3f9'), 'Aegis Deploy (acme-k3f9)');
});

test('appSettingsUrl opens the existing App under the account that owns it', () => {
  assert.strictEqual(appSettingsUrl('', 'aegis-deploy-acme'),
    'https://github.com/settings/apps/aegis-deploy-acme');
  assert.strictEqual(appSettingsUrl('acme-corp', 'aegis-deploy-acme'),
    'https://github.com/organizations/acme-corp/settings/apps/aegis-deploy-acme');
  for (const bad of ['bad/login', '../x', 'a b', '-lead']) {
    assert.strictEqual(appSettingsUrl(bad, 'aegis-deploy-acme'), null, bad);
  }
});

test('a reachable install gets an active hook', () => {
  const m = buildManifest({
    name: 'Aegis Deploy (acme)', baseUrl: 'https://aegis.example/t/acme',
    webhookUrl: 'https://aegis.example/t/acme/api/deploy/webhook',
    redirectUrl: 'https://aegis.example/t/acme/cb'
  });
  assert.deepStrictEqual(m.hook_attributes,
    { url: 'https://aegis.example/t/acme/api/deploy/webhook', active: true });
});

// Manual registration is the only route that works on an install GitHub cannot
// reach, which is every install on a private network. A pasted key is the
// failure mode, so the malformed cases must not reach the network at all.
test('verifyAppCredentials refuses a malformed key before calling GitHub', async () => {
  await assert.rejects(
    () => verifyAppCredentials('123456', 'not a pem at all'),
    (e) => !e.status,   // a crypto parse error, not an HTTP status from GitHub
    'a key Node cannot parse must fail locally'
  );
});

test('verifyAppCredentials refuses a key whose PEM body is corrupt', async () => {
  const broken = ['-----BEGIN RSA PRIVATE KEY-----', 'zzzz',
    '-----END RSA PRIVATE KEY-----', ''].join('\n');
  await assert.rejects(() => verifyAppCredentials('123456', broken), (e) => !e.status);
});

/* ------------------------------------------------------------------ */
/* listing the branches of a repository                                */
/* ------------------------------------------------------------------ */

const { listBranches } = require('../github');

/** Replaces global fetch for one call and gives back what was asked for. */
async function withFetch(pages, run) {
    const real = global.fetch;
    const seen = [];
    let i = 0;
    global.fetch = async (url, init) => {
        seen.push({ url: String(url), auth: (init.headers || {}).Authorization || null });
        const body = pages[i++] || [];
        return {
            ok: true,
            status: 200,
            headers: { get: () => null },
            text: async () => JSON.stringify(body)
        };
    };
    try {
        return { result: await run(), seen };
    } finally {
        global.fetch = real;
    }
}

test('listBranches maps the fields the picker shows and stops on a short page', async () => {
    const page = [
        { name: 'main', commit: { sha: 'a'.repeat(40) }, protected: true },
        { name: 'feature/x', commit: { sha: 'b'.repeat(40) }, protected: false }
    ];
    const { result, seen } = await withFetch([page], () => listBranches(null, null, 'acme/site'));

    assert.deepEqual(result, [
        { name: 'main', sha: 'a'.repeat(40), protected: true },
        { name: 'feature/x', sha: 'b'.repeat(40), protected: false }
    ]);
    assert.equal(seen.length, 1, 'a page shorter than 100 ends the loop');
    assert.match(seen[0].url, /\/repos\/acme\/site\/branches\?per_page=100&page=1$/);
});

test('a public repository is listed with no credential at all', async () => {
    const { seen } = await withFetch([[]], () => listBranches(null, null, 'acme/site'));
    assert.equal(seen[0].auth, null, 'no installation means no Authorization header');
});

test('listBranches pages on and stops at the cap rather than looping', async () => {
    const full = Array.from({ length: 100 }, (_, n) => ({ name: 'b' + n, commit: { sha: 'c'.repeat(40) } }));
    // Six full pages offered, five read: the cap is what stops a repository
    // with thousands of branches from holding the request open.
    const { result, seen } = await withFetch([full, full, full, full, full, full],
        () => listBranches(null, null, 'acme/site'));

    assert.equal(seen.length, 5);
    assert.equal(result.length, 500);
});

/* ------------------------------------------------------------------ */
/* Installation tokens are cached per App, never per installation id. */

const { installationToken, forgetInstallationToken } = require('../github');

test('a token another App minted for an installation is never handed to a second App', async () => {
    const key = privateKey.export({ type: 'pkcs1', format: 'pem' });
    const appA = { appId: 1001, privateKey: key };
    const appB = { appId: 2002, privateKey: key };
    const expires = new Date(Date.now() + 3600 * 1000).toISOString();

    const first = await withFetch([{ token: 'token-of-a', expires_at: expires }],
        () => installationToken(appA, 777));
    assert.strictEqual(first.result, 'token-of-a');

    // B asks for the same installation id: the cache must not answer, GitHub
    // must be asked with B's own JWT, and B gets only what B's App was given.
    const second = await withFetch([{ token: 'token-of-b', expires_at: expires }],
        () => installationToken(appB, '777'));
    assert.strictEqual(second.seen.length, 1, 'B mints through GitHub instead of reading the cache');
    assert.strictEqual(second.result, 'token-of-b');

    // A still reads its own cached token, with no call.
    const again = await withFetch([], () => installationToken(appA, 777));
    assert.strictEqual(again.seen.length, 0);
    assert.strictEqual(again.result, 'token-of-a');

    forgetInstallationToken(777);
    const afterForget = await withFetch([{ token: 'token-of-a-2', expires_at: expires }],
        () => installationToken(appA, 777));
    assert.strictEqual(afterForget.seen.length, 1, 'forgetting without an App drops every App\'s token for it');
    forgetInstallationToken(777);
});
