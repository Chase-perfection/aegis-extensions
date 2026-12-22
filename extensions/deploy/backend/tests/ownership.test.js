/**
 * Two administrators of one tenant, and the line between a project's source
 * and the site it runs.
 *
 * Alice connected the project. Bob administers the same tenant. Bob runs the
 * site (environment, settings, data, redeploy) and never sees or moves the
 * source: the repository, its branches, its previews and the clone log.
 *
 * Same harness as branchRoute.test.js: no express, no network. `requireRole`
 * is stubbed open, so every refusal asserted here comes from the handler chain
 * itself and not from the role check.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-ownership-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const routes = require('../routes');
const projectStore = require('../projectStore');
const runs = require('../runs');
const ownership = require('../ownership');

console.log = () => { };
console.warn = () => { };

const TENANTS_ROOT = path.join(DATA_ROOT, 'tenants');
fs.mkdirSync(TENANTS_ROOT, { recursive: true });

function pathsFor(slug) {
    const root = path.join(TENANTS_ROOT, slug);
    return { root, deploy: path.join(root, 'deploy') };
}

function collect() {
    const table = new Map();
    const add = (method) => (routePath, ...chain) => table.set(`${method} ${routePath}`, chain);
    const router = {
        get: add('GET'), post: add('POST'), delete: add('DELETE'), put: add('PUT'),
        patch: add('PATCH')
    };
    routes.register(router, {
        requireRole: () => (req, res, next) => next(),
        pathsFor,
        tenantsRoot: () => TENANTS_ROOT
    });
    return table;
}

const table = collect();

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

const ALICE = { email: 'alice@example.test', role: 'admin' };
const BOB = { email: 'bob@example.test', role: 'admin' };

function as(user, extra) {
    return Object.assign({
        body: {},
        query: {},
        params: {},
        tenant: { slug: 'acme' },
        tenantPaths: pathsFor('acme'),
        user,
        hostname: 'aegis.test',
        protocol: 'http',
        get: () => 'aegis.test'
    }, extra || {});
}

// Strings that appear nowhere but in Alice's source, so finding one in a
// response Bob received is a leak whatever field carried it.
const REPO = 'alice-org/zq-private-source';
const BRANCH = 'zq-secret-branch';
const PREVIEW_BRANCH = 'zq-preview-branch';

projectStore.saveProject(pathsFor('acme'), {
    id: 'site', name: 'site', repoFullName: REPO, branch: BRANCH,
    rootDir: 'zq-root-dir', installationId: null, port: 3101,
    lastSha: 'a'.repeat(40), createdBy: 'Alice@Example.test '
});
projectStore.saveProject(pathsFor('acme'), {
    id: 'site-zq-preview-branch', name: `site · ${PREVIEW_BRANCH}`, parentId: 'site',
    repoFullName: REPO, branch: PREVIEW_BRANCH, installationId: null, port: 3102,
    createdBy: 'alice@example.test'
});
projectStore.saveProject(pathsFor('acme'), {
    id: 'old', name: 'old', repoFullName: 'someone/legacy', branch: 'main',
    installationId: null, port: 3103
});

const run = runs.start({
    slug: 'acme', tenantPaths: pathsFor('acme'), projectId: 'site', projectName: 'site',
    branch: BRANCH, trigger: 'manual', actor: ALICE.email
});
runs.log(run, `Cloning https://github.com/${REPO}.git at ${BRANCH}`);
runs.stage(run, 'clone', 'running', `git clone --branch ${BRANCH} https://github.com/${REPO}.git`);
const previewRun = runs.start({
    slug: 'acme', tenantPaths: pathsFor('acme'), projectId: 'site-zq-preview-branch',
    projectName: `site · ${PREVIEW_BRANCH}`, branch: PREVIEW_BRANCH, trigger: 'manual', actor: ALICE.email
});

function assertNoLeak(body, where) {
    const text = JSON.stringify(body);
    for (const secret of [REPO, BRANCH, PREVIEW_BRANCH, 'zq-root-dir', 'zq-private']) {
        assert.ok(!text.includes(secret), `${where} shows ${secret} to someone who is not its owner`);
    }
}

/* ------------------------------------------------------------------ */
/* the rule                                                            */
/* ------------------------------------------------------------------ */

test('the creator is matched without regard to case or surrounding spaces', () => {
    assert.equal(ownership.canSeePrivate({ email: ' ALICE@example.test' }, { id: 'x', createdBy: 'alice@EXAMPLE.test ' }), true);
    assert.equal(ownership.canSeePrivate({ email: 'bob@example.test', role: 'admin' }, { id: 'x', createdBy: 'alice@example.test' }), false);
});

test('a user with no email is never the owner, even of a legacy record', () => {
    assert.equal(ownership.canSeePrivate({ role: 'admin' }, { id: 'x', createdBy: 'alice@example.test' }), false);
    assert.equal(ownership.canSeePrivate({ email: '', role: 'admin' }, { id: 'y' }), false);
    assert.equal(ownership.canSeePrivate(null, { id: 'z' }), false);
});

test('a preview belongs to the creator of its parent, not to whoever opened it', () => {
    const parent = { id: 'p', createdBy: 'alice@example.test' };
    const preview = { id: 'p-x', parentId: 'p', createdBy: 'bob@example.test' };
    const parentOf = (id) => (id === 'p' ? parent : null);
    assert.equal(ownership.canSeePrivate(BOB, preview, parentOf), false);
    assert.equal(ownership.canSeePrivate(ALICE, preview, parentOf), true);
});

test('a record with no creator stays open to administrators and closed to members', () => {
    assert.equal(ownership.canSeePrivate({ email: 'c@example.test', role: 'admin' }, { id: 'legacy' }), true);
    assert.equal(ownership.canSeePrivate({ email: 'm@example.test', role: 'member' }, { id: 'legacy' }), false);
});

/* ------------------------------------------------------------------ */
/* what Bob reads                                                      */
/* ------------------------------------------------------------------ */

test('the project list hides the source and the previews from another administrator', async () => {
    const answer = await call('GET /api/deploy/projects', as(BOB));
    assert.equal(answer.status, 200);
    const site = answer.body.projects.find((p) => p.id === 'site');
    assert.equal(site.sourceVisible, false);
    assert.equal(site.repoFullName, null);
    assert.equal(site.branch, null);
    assert.equal(site.rootDir, null);
    assert.deepEqual(site.previews, []);
    assert.equal(site.port, 3101, 'the running side is still there');
    assertNoLeak(answer.body, 'GET /api/deploy/projects');
});

test('the project list shows the creator everything', async () => {
    const answer = await call('GET /api/deploy/projects', as(ALICE));
    const site = answer.body.projects.find((p) => p.id === 'site');
    assert.equal(site.sourceVisible, true);
    assert.equal(site.repoFullName, REPO);
    assert.equal(site.branch, BRANCH);
    assert.equal(site.previews.length, 1);
});

test('the runs show Bob no branch and no clone log, and no preview run at all', async () => {
    const list = await call('GET /api/deploy/runs', as(BOB));
    assert.equal(list.status, 200);
    assert.ok(list.body.runs.some((r) => r.id === run.id), 'the run of the site is listed');
    assert.ok(!list.body.runs.some((r) => r.id === previewRun.id), 'the preview run is not');
    assertNoLeak(list.body, 'GET /api/deploy/runs');

    const one = await call('GET /api/deploy/runs/:id', as(BOB, { params: { id: run.id } }));
    assert.equal(one.status, 200);
    assert.deepEqual(one.body.run.lines, []);
    assertNoLeak(one.body, 'GET /api/deploy/runs/:id');

    const hidden = await call('GET /api/deploy/runs/:id', as(BOB, { params: { id: previewRun.id } }));
    assert.equal(hidden.status, 404);

    const mine = await call('GET /api/deploy/runs/:id', as(ALICE, { params: { id: run.id } }));
    assert.equal(mine.body.run.branch, BRANCH);
    assert.ok(mine.body.run.lines.length > 0);
});

test('a preview Bob does not own answers as if it did not exist', async () => {
    const answer = await call('GET /api/deploy/projects/:id/stats',
        as(BOB, { params: { id: 'site-zq-preview-branch' }, query: { days: '30' } }));
    assert.equal(answer.status, 404);
    assert.equal(answer.body.error, 'unknown_project');
});

/* ------------------------------------------------------------------ */
/* what Bob may not do                                                 */
/* ------------------------------------------------------------------ */

test('another administrator cannot move the project to another branch', async () => {
    const answer = await call('POST /api/deploy/projects/:id/branch',
        as(BOB, { params: { id: 'site' }, body: { branch: 'next' } }));
    assert.equal(answer.status, 403);
    assert.equal(answer.body.error, 'private_to_owner');
    assert.equal(projectStore.getProject(pathsFor('acme'), 'site').branch, BRANCH);
});

test('another administrator cannot open a preview of a branch', async () => {
    const answer = await call('POST /api/deploy/projects/:id/previews',
        as(BOB, { params: { id: 'site' }, body: { branch: 'next' } }));
    assert.equal(answer.status, 403);
    assert.equal(answer.body.error, 'private_to_owner');
});

test('the branches of a repository another person tracks read as unreachable', async () => {
    const answer = await call('GET /api/deploy/github/branches',
        as(BOB, { query: { repo: `https://github.com/${REPO.toUpperCase()}` } }));
    assert.equal(answer.status, 404);
    assert.equal(answer.body.error, 'needs_install');
    assertNoLeak(answer.body, 'GET /api/deploy/github/branches');
});

test('a preview of another person’s source is unreachable by every project route', async () => {
    const id = 'site-zq-preview-branch';
    for (const [key, extra] of [
        ['GET /api/deploy/projects/:id/env', {}],
        ['PUT /api/deploy/projects/:id/env', { body: { key: 'A', value: 'b' } }],
        ['PATCH /api/deploy/projects/:id/settings', { body: { installCmd: 'x' } }],
        ['DELETE /api/deploy/projects/:id', {}],
        ['POST /api/deploy/projects/:id/redeploy', {}],
        ['POST /api/deploy/projects/:id/promote', { body: { sha: 'a'.repeat(40) } }],
        ['GET /api/deploy/projects/:id/sessions', {}]
    ]) {
        const answer = await call(key, as(BOB, Object.assign({ params: { id } }, extra)));
        assert.equal(answer.status, 404, `${key} reached the preview`);
        assert.equal(answer.body.error, 'unknown_project');
    }
    assert.ok(projectStore.getProject(pathsFor('acme'), id), 'the preview is still there');
    const mine = await call('GET /api/deploy/projects/:id/env', as(ALICE, { params: { id } }));
    assert.equal(mine.status, 200);
});

test('only the owner changes where in the repository the site is built from', async () => {
    const answer = await call('PATCH /api/deploy/projects/:id/settings',
        as(BOB, { params: { id: 'site' }, body: { rootDir: 'elsewhere' } }));
    assert.equal(answer.status, 403);
    assert.equal(answer.body.error, 'private_to_owner');
    assert.equal(projectStore.getProject(pathsFor('acme'), 'site').rootDir, 'zq-root-dir');
});

test('only the owner changes what is built and served from the clone', async () => {
    for (const body of [{ buildCmd: 'cp -r . out' }, { outputDir: '.' }, { installCmd: 'x' }, { startCmd: 'node x' }]) {
        const answer = await call('PATCH /api/deploy/projects/:id/settings',
            as(BOB, { params: { id: 'site' }, body }));
        assert.equal(answer.status, 403, JSON.stringify(body));
        assert.equal(answer.body.error, 'private_to_owner');
    }
    const site = projectStore.getProject(pathsFor('acme'), 'site');
    assert.notEqual(site.outputDir, '.');
    assert.notEqual(site.buildCmd, 'cp -r . out');
    const goal = await call('PATCH /api/deploy/projects/:id/settings',
        as(BOB, { params: { id: 'site' }, body: { goal: null } }));
    assert.equal(goal.status, 200, 'the rest of the settings stay shared');
});

test('the sign-in pane and the sessions list name no preview to another administrator', async () => {
    const auth = await call('GET /api/deploy/auth', as(BOB));
    assert.equal(auth.status, 200);
    assertNoLeak(auth.body, 'GET /api/deploy/auth');
    const sessions = await call('GET /api/deploy/projects/:id/sessions', as(BOB, { params: { id: 'site' } }));
    assert.equal(sessions.status, 200);
    assertNoLeak(sessions.body, 'GET /api/deploy/projects/:id/sessions');
});

test('closing the sessions of a site leaves the previews of another person alone', async () => {
    const siteAuth = require('../siteAuth');
    const real = siteAuth.dropSessionsFor;
    const touched = [];
    siteAuth.dropSessionsFor = (slug, id) => { touched.push(id); return 0; };
    try {
        const bob = await call('DELETE /api/deploy/projects/:id/sessions', as(BOB, { params: { id: 'site' } }));
        assert.equal(bob.status, 200);
        assert.deepEqual(touched, ['site']);
        touched.length = 0;
        await call('DELETE /api/deploy/projects/:id/sessions', as(ALICE, { params: { id: 'site' } }));
        assert.ok(touched.includes('site-zq-preview-branch'), 'the owner closes her previews too');
    } finally {
        siteAuth.dropSessionsFor = real;
    }
});

/* ------------------------------------------------------------------ */
/* what stays shared                                                   */
/* ------------------------------------------------------------------ */

test('running the site stays open to another administrator', async () => {
    const answer = await call('GET /api/deploy/projects/:id/env', as(BOB, { params: { id: 'site' } }));
    assert.equal(answer.status, 200);
});

test('a legacy project keeps its source open to administrators', async () => {
    const answer = await call('GET /api/deploy/projects', as(BOB));
    const old = answer.body.projects.find((p) => p.id === 'old');
    assert.equal(old.sourceVisible, true);
    assert.equal(old.repoFullName, 'someone/legacy');
});

/* ------------------------------------------------------------------ */
/* every route is on one side of the line                              */
/* ------------------------------------------------------------------ */

// A route added later lands in none of these and fails here, which is the
// moment to decide which side it is on.
const SOURCE = new Set([
    'GET /api/deploy/github/repos',
    'GET /api/deploy/github/branches',
    'POST /api/deploy/projects/:id/branch',
    'POST /api/deploy/projects/:id/previews',
    'GET /api/deploy/projects',          // redacts per project
    'GET /api/deploy/runs',              // redacts per run
    'GET /api/deploy/runs/:id'           // redacts, or 404 for a preview
]);
const SITE = new Set([
    'GET /api/deploy/projects/:id/stats',
    'POST /api/deploy/projects',
    'DELETE /api/deploy/projects/:id',
    'POST /api/deploy/projects/:id/redeploy',
    'POST /api/deploy/runs/:id/cancel',
    'POST /api/deploy/projects/:id/settings',
    'PATCH /api/deploy/projects/:id/settings',
    'GET /api/deploy/projects/:id/preview.png',
    'GET /api/deploy/projects/:id/icon',
    'GET /api/deploy/projects/:id/data',
    'GET /api/deploy/projects/:id/data/:file',
    'GET /api/deploy/projects/:id/data/:file/rows',
    'PATCH /api/deploy/projects/:id/data/:file/rows',
    'POST /api/deploy/projects/:id/data/:file/rows',
    'DELETE /api/deploy/projects/:id/data/:file/rows',
    'GET /api/deploy/projects/:id/data/:file/migrations',
    'GET /api/deploy/projects/:id/env',
    'PUT /api/deploy/projects/:id/env',
    'DELETE /api/deploy/projects/:id/env/:key',
    'POST /api/deploy/projects/:id/promote',
    'POST /api/deploy/projects/:id/tls',
    'GET /api/deploy/projects/:id/tls/certificate',
    'POST /api/deploy/projects/:id/auth',
    'GET /api/deploy/projects/:id/sessions',
    'DELETE /api/deploy/projects/:id/sessions',
    'GET /api/deploy/projects/:id/storage',
    'POST /api/deploy/projects/:id/storage/check',
    'POST /api/deploy/projects/:id/storage/preview',
    'POST /api/deploy/projects/:id/storage/switch',
    'GET /api/deploy/projects/:id/storage/summary',
    'POST /api/deploy/projects/:id/egress',
    'DELETE /api/deploy/projects/:id/egress',
    'GET /api/deploy/projects/:id/access-tokens',
    'POST /api/deploy/projects/:id/access-tokens',
    'DELETE /api/deploy/projects/:id/access-tokens/:tokenId',
    'GET /api/deploy/projects/:id/files',
    'GET /api/deploy/projects/:id/files/download',
    'PUT /api/deploy/projects/:id/files',
    'DELETE /api/deploy/projects/:id/files'
]);
const TENANT = new Set([
    'POST /api/deploy/webhook',
    'GET /api/deploy/status',
    'POST /api/deploy/sandbox/probe',
    'POST /api/deploy/network',
    'POST /api/deploy/github/app/register-start',
    'GET /api/deploy/github/app/existing',
    'POST /api/deploy/github/app/manual',
    'GET /api/deploy/github/app/register-callback',
    'DELETE /api/deploy/github/app',
    'GET /api/deploy/github/installations',
    'GET /api/deploy/ca',
    'POST /api/deploy/ca/distribution',
    'POST /api/deploy/ca/rotate',
    'GET /api/deploy/auth',
    'GET /api/deploy/auth/suggest',
    'POST /api/deploy/auth',
    'DELETE /api/deploy/auth',
    'GET /api/deploy/auth/users',
    'POST /api/deploy/auth/test',
    'POST /api/deploy/auth/certificate',
    'POST /api/deploy/auth/trust',
    'DELETE /api/deploy/auth/trust',
    'GET /api/deploy/files/settings',
    'PUT /api/deploy/files/settings'
]);

test('every route is declared on the source side, the site side or the tenant side', () => {
    const unclassified = [...table.keys()]
        .filter((k) => !SOURCE.has(k) && !SITE.has(k) && !TENANT.has(k));
    assert.deepEqual(unclassified, [], 'decide which side these routes are on, in ownership.test.js');
});
