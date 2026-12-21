/**
 * What `DELETE /api/deploy/projects/:id` answers when a file of the project is
 * in use: 409 `project_busy`, the project kept, and the next try goes through.
 *
 * Two administrators of the same tenant: removing a project is an
 * administrator's act on the tenant's sites, whoever created it
 * (ownership.js), so the second one's retry is the case that has to work.
 *
 * Same harness as branchResponse.test.js: no express, no network.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-delete-route-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const projectStore = require('../projectStore');
const siteServer = require('../siteServer');
const previews = require('../previews');

siteServer.startSiteFor = () => null;
const routes = require('../routes');

console.log = () => { };
console.warn = () => { };

const TENANTS_ROOT = path.join(DATA_ROOT, 'tenants');
fs.mkdirSync(TENANTS_ROOT, { recursive: true });

function pathsFor(slug) {
    const root = path.join(TENANTS_ROOT, slug);
    return { root, deploy: path.join(root, 'deploy') };
}

const table = new Map();
const add = (method) => (routePath, ...chain) => table.set(`${method} ${routePath}`, chain);
routes.register({ get: add('GET'), post: add('POST'), delete: add('DELETE'), put: add('PUT'), patch: add('PATCH') }, {
    requireRole: () => (req, res, next) => next(),
    pathsFor,
    tenantsRoot: () => TENANTS_ROOT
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
        try {
            next();
        } catch (e) {
            reject(e);
        }
    });
}

test.after(() => fs.rmSync(DATA_ROOT, { recursive: true, force: true }));

const OWNER = { id: 42, email: 'owner@example.test', role: 'admin' };
const OTHER = { id: 43, email: 'other@example.test', role: 'admin' };

function as(user) {
    return {
        body: {}, query: {}, params: { id: 'site' },
        tenant: { slug: 'acme' }, tenantPaths: pathsFor('acme'), user,
        hostname: 'aegis.test', protocol: 'http', get: () => 'aegis.test'
    };
}

test('a project in use answers 409 project_busy and is kept; the next try by another administrator removes it', async (t) => {
    projectStore.saveProject(pathsFor('acme'), { id: 'site', name: 'site', port: 3201, createdBy: OWNER.email });
    const real = previews.remove;
    t.after(() => { previews.remove = real; });
    previews.remove = () => { throw Object.assign(new Error('in use'), { code: 'project_busy', status: 409 }); };

    const refused = await call('DELETE /api/deploy/projects/:id', as(OWNER));
    assert.strictEqual(refused.status, 409);
    assert.deepStrictEqual(refused.body, { success: false, error: 'project_busy' });
    assert.ok(projectStore.getProject(pathsFor('acme'), 'site'), 'the project went with the refusal');

    previews.remove = ({ tenantPaths, projectId }) => projectStore.deleteProject(tenantPaths, projectId, { purge: () => { } });
    const done = await call('DELETE /api/deploy/projects/:id', as(OTHER));
    assert.strictEqual(done.status, 200);
    assert.strictEqual(done.body.success, true);
    assert.strictEqual(projectStore.getProject(pathsFor('acme'), 'site'), null);
});

test('any other failure of the delete is not dressed up as busy', async (t) => {
    projectStore.saveProject(pathsFor('acme'), { id: 'site', name: 'site', port: 3201, createdBy: OWNER.email });
    const real = previews.remove;
    t.after(() => { previews.remove = real; });
    previews.remove = () => { throw new Error('disk on fire'); };
    await assert.rejects(call('DELETE /api/deploy/projects/:id', as(OWNER)), /disk on fire/);
});
