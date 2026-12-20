/**
 * What `POST /api/deploy/projects/:id/branch` answers, to its owner and to
 * another administrator of the same tenant.
 *
 * The owner gets the project as `GET /api/deploy/projects` shows it, never the
 * stored record: the record carries the environment values, the GitHub user and
 * installation it is read with, and the authentication record, none of which a
 * browser needs. Another administrator gets the bare refusal and nothing about
 * the source.
 *
 * Same harness as ownership.test.js: no express, no network. The deploy step,
 * the listener and the branch lookup are replaced BEFORE `routes` is required,
 * because routes destructures the first two at load.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-branch-response-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const projectStore = require('../projectStore');
const deployService = require('../deployService');
const siteServer = require('../siteServer');
const authMethods = require('../authMethods');

deployService.deployNow = async ({ tenantPaths, project }) => {
    projectStore.saveProject(tenantPaths, Object.assign({}, project, { lastSha: 'b'.repeat(40) }));
    return { deployed: true };
};
siteServer.startSiteFor = () => null;

const github = require('../github');
github.branchHead = async () => 'c'.repeat(40);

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
        next();
    });
}

test.after(() => fs.rmSync(DATA_ROOT, { recursive: true, force: true }));

const OWNER = { id: 42, email: 'owner@example.test', role: 'admin' };
const OTHER = { id: 43, email: 'other@example.test', role: 'admin' };

const REPO = 'acme/zq-owned-source';
const FIRST_BRANCH = 'zq-first-branch';
const ENV_VALUE = 'zq-env-secret';

projectStore.saveProject(pathsFor('acme'), {
    id: 'site', name: 'site', repoFullName: REPO, branch: FIRST_BRANCH,
    // No installation: the route then needs no App, and the 409
    // `github_not_connected` cannot answer in place of the one under test.
    installationId: null,
    githubUserId: '42',
    env: [{ key: 'K', value: ENV_VALUE }],
    auth: authMethods.record('ldap', [], {}),
    port: 3201,
    lastSha: 'a'.repeat(40),
    createdBy: OWNER.email
});

function as(user, body) {
    return {
        body: body || {},
        query: {},
        params: { id: 'site' },
        tenant: { slug: 'acme' },
        tenantPaths: pathsFor('acme'),
        user,
        hostname: 'aegis.test',
        protocol: 'http',
        get: () => 'aegis.test'
    };
}

test('another administrator still cannot move the branch, and learns nothing', async () => {
    const answer = await call('POST /api/deploy/projects/:id/branch',
        as(OTHER, { branch: 'next', runId: 'branchresponse-other' }));
    assert.strictEqual(answer.status, 403, JSON.stringify(answer.body));
    assert.strictEqual(answer.body.error, 'private_to_owner');
    assert.deepStrictEqual(Object.keys(answer.body).sort(), ['error', 'success']);
    const text = JSON.stringify(answer.body);
    for (const secret of [REPO, FIRST_BRANCH, ENV_VALUE]) {
        assert.ok(!text.includes(secret), `the refusal shows ${secret}`);
    }
    assert.strictEqual(projectStore.getProject(pathsFor('acme'), 'site').branch, FIRST_BRANCH);
});

test('the owner moves the branch and gets the project view back', async () => {
    const answer = await call('POST /api/deploy/projects/:id/branch',
        as(OWNER, { branch: 'next', runId: 'branchresponse-owner' }));
    assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
    assert.strictEqual(answer.body.branch, 'next');
    const project = answer.body.project;
    assert.ok(project, 'the answer carries the project');
    assert.strictEqual(project.repoFullName, REPO, 'the owner still sees the source');
    assert.strictEqual(project.branch, 'next');
    for (const key of ['id', 'name', 'url']) {
        assert.ok(key in project, `the answer lacks ${key}`);
    }
    for (const key of ['githubUserId', 'installationId', 'env', 'auth']) {
        assert.ok(!(key in project), `the answer carries the record field ${key}`);
    }
    assert.ok(!JSON.stringify(answer.body).includes(ENV_VALUE), 'the answer carries an environment value');
});
