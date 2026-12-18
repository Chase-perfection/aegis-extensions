/**
 * The routes that manage a site's program access tokens.
 *
 * What matters: only a tenant administrator reaches them, the secret appears in
 * the create answer and nowhere else, and the ledger records who did what
 * without the value. No express and no network: `register` is handed a
 * recording router, as authMethodRoute.test.js does.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-tokenroute-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const routes = require('../routes');
const projectStore = require('../projectStore');

const logged = [];
console.log = (...a) => logged.push(a.join(' '));
console.error = (...a) => logged.push(a.join(' '));

const TENANTS_ROOT = path.join(DATA_ROOT, 'tenants');
fs.mkdirSync(TENANTS_ROOT, { recursive: true });

function pathsFor(slug) {
    const root = path.join(TENANTS_ROOT, slug);
    return { root, deploy: path.join(root, 'deploy') };
}

const activity = [];
const table = new Map();
const add = (method) => (routePath, ...chain) => table.set(`${method} ${routePath}`, chain);
routes.register({ get: add('GET'), post: add('POST'), delete: add('DELETE'), put: add('PUT'), patch: add('PATCH') }, {
    requireRole: (role) => (req, res, next) => (req.user && req.user.role === role
        ? next() : res.status(403).json({ success: false, error: 'forbidden' })),
    pathsFor,
    tenantsRoot: () => TENANTS_ROOT,
    recordActivity: (req, type, key, meta) => activity.push({ type, key, meta })
});

function call(key, req) {
    const chain = table.get(key);
    assert.ok(chain, `${key} is not mounted`);
    return new Promise((resolve, reject) => {
        const res = {
            statusCode: 200,
            status(code) { this.statusCode = code; return this; },
            json(body) { resolve({ status: this.statusCode, body }); return this; }
        };
        let i = 0;
        const next = () => {
            const handler = chain[i++];
            if (!handler) return reject(new Error(`${key} answered nothing`));
            return Promise.resolve(handler(req, res, next)).catch(reject);
        };
        next();
    });
}

function request(params, body, role) {
    return {
        body, query: {}, params,
        tenant: { slug: 'acme' },
        tenantPaths: pathsFor('acme'),
        user: { email: 'ops@acme.test', role: role || 'admin' }
    };
}

const LIST = 'GET /api/deploy/projects/:id/access-tokens';
const CREATE = 'POST /api/deploy/projects/:id/access-tokens';
const REVOKE = 'DELETE /api/deploy/projects/:id/access-tokens/:tokenId';

projectStore.saveProject(pathsFor('acme'), { id: 'web', port: 3090, name: 'web' });

test('a user who is not a tenant administrator reaches none of the three', async () => {
    for (const [key, params] of [[LIST, { id: 'web' }], [CREATE, { id: 'web' }], [REVOKE, { id: 'web', tokenId: 'x' }]]) {
        const r = await call(key, request(params, { name: 'n', prefixes: ['/api/'] }, 'viewer'));
        assert.strictEqual(r.status, 403, key);
    }
});

test('an unknown project is 404', async () => {
    const r = await call(LIST, request({ id: 'nope' }));
    assert.strictEqual(r.status, 404);
});

test('create returns the secret once; list and revoke never do', async () => {
    const made = await call(CREATE, request({ id: 'web' }, { name: 'agent-1', prefixes: ['/api/agent/'] }));
    assert.strictEqual(made.status, 201);
    const secret = made.body.token.secret;
    assert.ok(secret);

    const bad = await call(CREATE, request({ id: 'web' }, { name: 'agent-2', prefixes: ['/__aegis/'] }));
    assert.deepStrictEqual([bad.status, bad.body.error], [400, 'bad_token_prefixes']);

    const listed = await call(LIST, request({ id: 'web' }));
    assert.strictEqual(listed.body.tokens.length, 1);
    assert.ok(!JSON.stringify(listed.body).includes(secret.slice(4)));
    assert.strictEqual(listed.body.tokens[0].verifier, undefined);

    const gone = await call(REVOKE, request({ id: 'web', tokenId: made.body.token.id }));
    assert.strictEqual(gone.status, 200);
    assert.ok(!JSON.stringify(gone.body).includes(secret.slice(4)));
    const again = await call(REVOKE, request({ id: 'web', tokenId: made.body.token.id }));
    assert.strictEqual(again.status, 404);

    assert.deepStrictEqual(activity.map((a) => a.key), ['deploy.token.create', 'deploy.token.revoke']);
    for (const text of [JSON.stringify(activity), logged.join('\n')]) {
        assert.ok(!text.includes(secret.slice(4)), 'the secret reached the ledger or a log line');
    }
});
