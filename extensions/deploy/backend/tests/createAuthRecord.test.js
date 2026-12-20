/**
 * A create whose branch names an authentication method stores that method.
 *
 * The route used to refuse it with `auth_requires_tls`, since a new project
 * has no TLS yet; that made such a repository impossible to import, so the
 * record is now stored and `siteAuth.gate` keeps the site closed (503
 * `site_not_tls`) until TLS is on. This file proves the record reaches the
 * store without a real clone: `deployService.deployNow` and
 * `siteServer.startSiteFor` are replaced BEFORE `routes` is required, because
 * routes destructures both at load.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-create-auth-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const projectStore = require('../projectStore');
const deployService = require('../deployService');
const siteServer = require('../siteServer');
const authMethods = require('../authMethods');
const runs = require('../runs');

// The deploy step: what a successful first deployment leaves behind is the
// record, written by deployNow. No clone, no build, no listener. `onDeploy`
// lets a test add to that record what a real deployment could have put there.
const deployed = [];
let onDeploy = (project) => project;
deployService.deployNow = async ({ tenantPaths, project }) => {
    deployed.push(project);
    projectStore.saveProject(tenantPaths,
        onDeploy(Object.assign({}, project, { lastSha: 'a'.repeat(40) })));
    return { deployed: true };
};
siteServer.startSiteFor = () => null;

const github = require('../github');
github.listRootEntries = async () => [];
// Creation now checks that a repository no installation covers is public.
github.publicRepoInfo = async () => ({ defaultBranch: 'main', private: false });
// No manifest unless a test declares one: nothing here reaches GitHub.
github.readRepoFile = async () => null;

const routes = require('../routes');

console.log = () => { };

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

test('a create whose manifest names ldap stores the method, with nobody allowed yet', async () => {
    const real = github.readRepoFile;
    github.readRepoFile = async (app, installationId, repo, file) =>
        file === 'aegis.deploy.json' ? JSON.stringify({ auth: 'ldap' }) : null;
    try {
        const answer = await call('POST /api/deploy/projects', {
            body: { runId: 'createauthrecord1', repoUrl: 'https://github.com/acme/site', branch: 'main' },
            query: {},
            params: {},
            tenant: { slug: 'acme' },
            tenantPaths: pathsFor('acme'),
            user: { email: 'ops@acme.test', role: 'admin' },
            hostname: 'aegis.test',
            protocol: 'http',
            get: () => 'aegis.test'
        });
        assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
        assert.strictEqual(deployed.length, 1, 'the deploy step ran once');
        const stored = projectStore.getProject(pathsFor('acme'), answer.body.project.id);
        assert.ok(stored && stored.auth, 'the auth record reached the store');
        assert.strictEqual(stored.auth.method, 'ldap');
        assert.deepStrictEqual(stored.auth.allowedGroups, [], 'the branch names the method, never who may enter');
    } finally {
        github.readRepoFile = real;
    }
});

/* ------------------------------------------------------------------ */
/* what the create answer carries, and what it refuses                 */
/* ------------------------------------------------------------------ */

const CREATE = 'POST /api/deploy/projects';

function create(slug, body) {
    return call(CREATE, {
        body,
        query: {},
        params: {},
        tenant: { slug },
        tenantPaths: pathsFor(slug),
        user: { id: 7, email: 'ops@acme.test', role: 'admin' },
        hostname: 'aegis.test',
        protocol: 'http',
        get: () => 'aegis.test'
    });
}

/** Declares `text` as the branch's aegis.deploy.json for the length of `fn`. */
async function withManifest(text, fn) {
    const real = github.readRepoFile;
    github.readRepoFile = async (app, installationId, repo, file) =>
        file === 'aegis.deploy.json' ? text : null;
    try {
        return await fn();
    } finally {
        github.readRepoFile = real;
    }
}

/**
 * A refused create leaves nothing: no record, no project folder, no deployment,
 * and a run closed on the refusal rather than one left recording.
 *
 * `runs.get` reads the in-memory map, which `finish` does not empty, so a
 * finished run is read back here the way the console polls it.
 */
async function assertNothingLeft(slug, runId, deployedBefore, reason) {
    const list = await call('GET /api/deploy/projects', {
        body: {}, query: {}, params: {},
        tenant: { slug }, tenantPaths: pathsFor(slug),
        user: { id: 7, email: 'ops@acme.test', role: 'admin' },
        hostname: 'aegis.test', protocol: 'http', get: () => 'aegis.test'
    });
    assert.strictEqual(list.status, 200);
    assert.deepStrictEqual(list.body.projects, [], 'a project was written');
    const sites = path.dirname(projectStore.projectDir(pathsFor(slug), 'x'));
    assert.ok(!fs.existsSync(sites) || fs.readdirSync(sites).length === 0, 'a project folder was created');
    assert.strictEqual(deployed.length, deployedBefore, 'the deploy step ran');
    const run = runs.get(slug, runId);
    assert.ok(run, 'the run cannot be read back');
    assert.strictEqual(run.status, 'failed');
    assert.strictEqual(run.error, reason);
}

test('the create answer is the project view, not the record', async () => {
    onDeploy = (project) => Object.assign(project, { env: [{ key: 'K', value: 'zq-env-secret' }] });
    try {
        const answer = await create('view', {
            runId: 'createview-0001', repoUrl: 'https://github.com/acme/view-site', branch: 'main', auth: 'ldap'
        });
        assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
        const project = answer.body.project;
        for (const key of ['env', 'githubUserId', 'installationId', 'auth']) {
            assert.ok(!(key in project), `the answer carries the record field ${key}`);
        }
        for (const key of ['id', 'name', 'url']) {
            assert.ok(project[key], `the answer has no ${key}`);
        }
        assert.ok(!JSON.stringify(answer.body).includes('zq-env-secret'), 'the answer carries an environment value');
    } finally {
        onDeploy = (project) => project;
    }
});

test('an unknown method sent in the request is refused', async () => {
    const before = deployed.length;
    const answer = await create('refused', {
        runId: 'createrefused-0001', repoUrl: 'https://github.com/acme/refused-site', branch: 'main', auth: 'inexistante'
    });
    assert.strictEqual(answer.status, 400, JSON.stringify(answer.body));
    assert.strictEqual(answer.body.success, false);
    assert.strictEqual(answer.body.error, 'bad_auth_method');
    await assertNothingLeft('refused', answer.body.runId, before, 'bad_auth_method');
});

test('a sent method that is not a plain string is refused, never replaced', async () => {
    // The manifest names a method the build knows, so a value the route took
    // for empty would be filled from it and the create would pass.
    await withManifest(JSON.stringify({ auth: 'ldap' }), async () => {
        const values = [['ldap'], { method: 'ldap' }, 'LDAP', ' '];
        for (let i = 0; i < values.length; i++) {
            const slug = `shape${i}`;
            const before = deployed.length;
            const answer = await create(slug, {
                runId: `createshape-000${i}`, repoUrl: `https://github.com/acme/shape-${i}`, branch: 'main', auth: values[i]
            });
            const shown = JSON.stringify(values[i]);
            assert.strictEqual(answer.status, 400, `${shown}: ${JSON.stringify(answer.body)}`);
            assert.strictEqual(answer.body.error, 'bad_auth_method', shown);
            await assertNothingLeft(slug, answer.body.runId, before, 'bad_auth_method');
        }
    });
});

test('an unknown method in aegis.deploy.json is refused with its code', async () => {
    const cases = [['manifestword', '{"auth":"inexistante"}'], ['manifestnumber', '{"auth":5}']];
    for (const [slug, text] of cases) {
        const before = deployed.length;
        const answer = await withManifest(text, () => create(slug, {
            runId: `create${slug}`, repoUrl: `https://github.com/acme/${slug}`, branch: 'main'
        }));
        assert.strictEqual(answer.status, 400, `${text}: ${JSON.stringify(answer.body)}`);
        assert.strictEqual(answer.body.success, false);
        assert.strictEqual(answer.body.error, 'bad_deploy_manifest', text);
        assert.ok(String(answer.body.detail).includes('auth'), `${text}: detail ${answer.body.detail}`);
        await assertNothingLeft(slug, answer.body.runId, before, 'bad_deploy_manifest');
        assert.strictEqual(answer.body.code, 'bad_auth_method', text);
    }
});

test('every known method is still accepted at creation', async () => {
    const methods = Array.from(new Set(['none', 'ldap'].concat(authMethods.METHODS)));
    for (const method of methods) {
        const answer = await create('known', {
            runId: `createknown-${method}`, repoUrl: `https://github.com/acme/known-${method}`, branch: 'main', auth: method
        });
        assert.strictEqual(answer.status, 200, `${method}: ${JSON.stringify(answer.body)}`);
        const stored = projectStore.getProject(pathsFor('known'), answer.body.project.id);
        assert.strictEqual(stored.auth.method, method);
    }
});
