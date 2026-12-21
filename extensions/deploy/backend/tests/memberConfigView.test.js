/**
 * A member who is not an administrator sees a site and its state, never its
 * configuration.
 *
 * The configuration of a site is the people and groups allowed in, its TLS
 * files, the names of its variables, its build commands and what its builds
 * printed. These tests drive the mounted handlers with an administrator and a
 * member of one tenant, and an administrator of a second tenant, through the
 * role check core runs (`req.membership.role === role`).
 *
 * No express and no network, same shape as `deployGithubPerUserRoutes.test.js`.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-memberview-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const projectStore = require('../projectStore');
const siteServer = require('../siteServer');
const authMethods = require('../authMethods');
const runs = require('../runs');

siteServer.startSiteFor = () => null;

const routes = require('../routes');

console.log = () => {};
console.warn = () => {};

const TENANTS_ROOT = path.join(DATA_ROOT, 'tenants');
fs.mkdirSync(TENANTS_ROOT, { recursive: true });

function pathsFor(slug) {
    const root = path.join(TENANTS_ROOT, slug);
    return { root, deploy: path.join(root, 'deploy') };
}

// The role check core does: `req.membership.role === role`.
const table = new Map();
const add = (method) => (routePath, ...chain) => table.set(`${method} ${routePath}`, chain);
routes.register({ get: add('GET'), post: add('POST'), delete: add('DELETE'), put: add('PUT'), patch: add('PATCH') }, {
    requireRole: (role) => (req, res, next) => (req.membership && req.membership.role === role
        ? next()
        : res.status(403).json({ success: false, error: 'forbidden' })),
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
            json(body) { resolve({ status: this.statusCode, body }); return this; },
            send(body) { resolve({ status: this.statusCode, body }); return this; },
            end() { resolve({ status: this.statusCode, body: null }); return this; },
            set() { return this; },
            setHeader() {},
            type() { return this; },
            redirect(where) { resolve({ status: 302, body: where }); },
            sendFile() { resolve({ status: this.statusCode, body: null }); }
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

const USERS = {
    a1: { slug: 'alpha', email: 'a1@example.test', id: 21, role: 'admin' },
    m1: { slug: 'alpha', email: 'm1@example.test', id: 22, role: 'user' },
    b1: { slug: 'beta', email: 'b1@example.test', id: 31, role: 'admin' }
};

function request(who, { body = {}, query = {}, params = {}, role } = {}) {
    const u = USERS[who];
    const r = role || u.role;
    return {
        body, query, params,
        tenant: { slug: u.slug },
        tenantPaths: pathsFor(u.slug),
        user: { id: u.id, email: u.email, role: r },
        membership: { role: r },
        session: {},
        hostname: 'aegis.test',
        protocol: 'http',
        get: () => 'aegis.test'
    };
}

// What a member must never read. None of them overlaps an address a member
// may see in a deployment's `actor`.
const SENTINELS = [
    'zq-admitted-login', 'Zq Admitted', 'zq-admitted-group',
    'zq-site-cert.pem', 'zq-site-key.pem',
    'ZQ_FIRST_NAME', 'ZQ_SECOND_NAME',
    'zq-install-cmd', 'zq-build-cmd', 'zq-out', '/zq-goal-path',
    'zq-console-line', 'zq-stage-detail', 'zq-needed-tool'
];

// Exactly what a member reads of a project. A preview has no `previews`.
const MEMBER_KEYS = [
    'id', 'name', 'sourceVisible', 'repoFullName', 'branch', 'rootDir', 'configVisible',
    'lastSha', 'previousSha', 'deployedAt', 'lastError', 'failureCount', 'pollGaveUp',
    'history', 'port', 'url', 'hostname', 'hostUrl', 'routerPort', 'serving', 'protected',
    'tls', 'health', 'usage', 'envCount', 'releases', 'runtime', 'running',
    'relaunch', 'draining', 'pendingSha', 'pendingAt', 'parentId', 'hasPreview', 'previews'
].sort();
const MEMBER_PREVIEW_KEYS = MEMBER_KEYS.filter((k) => k !== 'previews');

function leaks(body) {
    const text = JSON.stringify(body);
    return SENTINELS.filter((s) => text.includes(s));
}

const RUN_IDS = {};

function seedRun(projectId, branch) {
    const run = runs.start({
        slug: 'alpha', tenantPaths: pathsFor('alpha'), projectId, projectName: projectId,
        branch, trigger: 'manual', actor: 'a1@example.test'
    });
    runs.log(run, 'zq-console-line');
    runs.stage(run, 'clone', 'done', 'zq-stage-detail');
    run.needs = { tools: ['zq-needed-tool'] };
    runs.finish(run, 'failed', 'needs_dependencies');
    RUN_IDS[projectId] = run.id;
}

test.before(async () => {
    const alpha = pathsFor('alpha');
    const certs = path.join(alpha.root, 'certs');
    projectStore.saveProject(alpha, {
        id: 'site-a', name: 'site-a', createdBy: 'a1@example.test',
        repoFullName: 'example/site-a', branch: 'main',
        auth: authMethods.record('ldap', ['zq-admitted-group'], {
            audience: 'listed',
            allowedUsers: [{ sid: 'S-1-5-21-1-2-3-1103', login: 'zq-admitted-login', name: 'Zq Admitted' }]
        }),
        tls: {
            enabled: true,
            certFile: path.join(certs, 'zq-site-cert.pem'),
            keyFile: path.join(certs, 'zq-site-key.pem'),
            generated: false
        },
        installCmd: 'zq-install-cmd', buildCmd: 'zq-build-cmd', outputDir: 'zq-out',
        goal: { method: 'GET', path: '/zq-goal-path' },
        port: 4101, lastSha: 'a'.repeat(40)
    });
    projectStore.saveProject(alpha, {
        id: 'site-a-preview', name: 'site-a-preview', parentId: 'site-a',
        createdBy: 'a1@example.test', repoFullName: 'example/site-a', branch: 'zq-other-branch',
        port: 4102
    });
    projectStore.saveProject(alpha, {
        id: 'site-m', name: 'site-m', createdBy: 'm1@example.test',
        repoFullName: 'example/site-m', branch: 'main',
        installCmd: 'zq-install-cmd', port: 4103
    });
    projectStore.saveProject(alpha, {
        id: 'site-m-preview', name: 'site-m-preview', parentId: 'site-m',
        createdBy: 'm1@example.test', repoFullName: 'example/site-m', branch: 'zq-preview-branch',
        port: 4104
    });
    projectStore.saveProject(pathsFor('beta'), {
        id: 'site-b', name: 'site-b', createdBy: 'b1@example.test',
        repoFullName: 'example/site-b', branch: 'main', port: 4201
    });

    const env = await call('PUT /api/deploy/projects/:id/env', request('a1', {
        params: { id: 'site-a' },
        body: { entries: [{ key: 'ZQ_FIRST_NAME', value: 'one' }, { key: 'ZQ_SECOND_NAME', value: 'two' }] }
    }));
    assert.strictEqual(env.status, 200, JSON.stringify(env.body));

    seedRun('site-m', 'main');
    seedRun('site-m-preview', 'zq-preview-branch');
    seedRun('site-a-preview', 'zq-other-branch');
});

test.after(() => fs.rmSync(DATA_ROOT, { recursive: true, force: true }));

function find(projects, id) {
    for (const p of projects) {
        if (p.id === id) return p;
        const hit = (p.previews || []).find((v) => v.id === id);
        if (hit) return hit;
    }
    return null;
}

test('a member lists a site and its state, and none of its configuration', async () => {
    const res = await call('GET /api/deploy/projects', request('m1'));
    assert.strictEqual(res.status, 200);

    const site = find(res.body.projects, 'site-a');
    assert.ok(site, 'the member still sees the site');
    assert.deepStrictEqual(Object.keys(site).sort(), MEMBER_KEYS);
    assert.deepStrictEqual(site.tls, { enabled: true });
    assert.strictEqual(site.configVisible, false);
    assert.strictEqual(site.protected, true);
    assert.strictEqual(site.envCount, 2, 'a count names no variable');

    const preview = find(res.body.projects, 'site-m-preview');
    assert.ok(preview, 'the creator still sees their own preview');
    assert.deepStrictEqual(Object.keys(preview).sort(), MEMBER_PREVIEW_KEYS);
    assert.strictEqual(preview.configVisible, false);

    assert.strictEqual(find(res.body.projects, 'site-a-preview'), null,
        'a preview of a source the member does not own stays unlisted');
    assert.deepStrictEqual(leaks(res.body), []);
});

test('an administrator of the same tenant reads the configuration', async () => {
    const admin = await call('GET /api/deploy/projects', request('a1'));
    assert.strictEqual(admin.status, 200);
    const site = find(admin.body.projects, 'site-a');
    assert.strictEqual(site.configVisible, true);
    assert.deepStrictEqual(site.allowedUsers.map((u) => [u.login, u.name]), [['zq-admitted-login', 'Zq Admitted']]);
    assert.deepStrictEqual(site.allowedGroups, ['zq-admitted-group']);
    assert.ok(site.tls.certFile.endsWith('zq-site-cert.pem'));
    assert.ok(site.tls.keyFile.endsWith('zq-site-key.pem'));
    assert.strictEqual(site.installCmd, 'zq-install-cmd');
    assert.strictEqual(site.buildCmd, 'zq-build-cmd');
    assert.strictEqual(site.outputDir, 'zq-out');
    assert.deepStrictEqual(site.goal, { method: 'GET', path: '/zq-goal-path' });

    const member = await call('GET /api/deploy/projects', request('m1'));
    assert.notDeepStrictEqual(member.body, admin.body, 'two users of one tenant, two answers');
});

test('the variable names are for administrators only', async () => {
    const member = await call('GET /api/deploy/projects/:id/env', request('m1', { params: { id: 'site-a' } }));
    assert.strictEqual(member.status, 403);
    assert.strictEqual(member.body.error, 'forbidden');
    assert.deepStrictEqual(leaks(member.body), []);

    const admin = await call('GET /api/deploy/projects/:id/env', request('a1', { params: { id: 'site-a' } }));
    assert.strictEqual(admin.status, 200);
    const names = JSON.stringify(admin.body.env);
    assert.ok(names.includes('ZQ_FIRST_NAME') && names.includes('ZQ_SECOND_NAME'), names);
});

test('the directory and the sign-in of every site are for administrators only', async () => {
    const member = await call('GET /api/deploy/auth', request('m1'));
    assert.strictEqual(member.status, 403);
    assert.strictEqual(member.body.error, 'forbidden');
    assert.ok(!('ldap' in member.body) && !('sites' in member.body));
    assert.deepStrictEqual(leaks(member.body), []);

    const admin = await call('GET /api/deploy/auth', request('a1'));
    assert.strictEqual(admin.status, 200);
    const site = admin.body.sites.find((s) => s.id === 'site-a');
    assert.ok(site, 'the administrator sees the protected site');
    assert.deepStrictEqual(site.allowedUsers.map((u) => u.login), ['zq-admitted-login']);
});

test('the creator of a project who is a member reads its runs without the console', async () => {
    const id = RUN_IDS['site-m'];
    const member = await call('GET /api/deploy/runs/:id', request('m1', { params: { id }, query: {} }));
    assert.strictEqual(member.status, 200);
    const run = member.body.run;
    assert.deepStrictEqual(run.lines, []);
    assert.ok(run.stages.length > 0);
    assert.ok(run.stages.every((s) => s.detail === null));
    assert.strictEqual(run.branch, null);
    assert.strictEqual(run.needs, null);
    assert.strictEqual(run.status, 'failed', 'the state of the run is still there');
    assert.strictEqual(run.error, 'needs_dependencies');
    assert.deepStrictEqual(leaks(member.body), []);

    // The same address as an administrator: the owner reads the console.
    const owner = await call('GET /api/deploy/runs/:id',
        request('m1', { params: { id }, query: {}, role: 'admin' }));
    assert.strictEqual(owner.status, 200);
    const text = JSON.stringify(owner.body.run);
    assert.ok(text.includes('zq-console-line'), text);
    assert.ok(text.includes('zq-stage-detail'), text);
    assert.ok(text.includes('zq-needed-tool'), text);

    // Their own preview: shown reduced, not hidden, since the list shows it.
    const preview = await call('GET /api/deploy/runs/:id',
        request('m1', { params: { id: RUN_IDS['site-m-preview'] }, query: {} }));
    assert.strictEqual(preview.status, 200);
    assert.deepStrictEqual(preview.body.run.lines, []);
    assert.strictEqual(preview.body.run.branch, null);
    assert.deepStrictEqual(leaks(preview.body), []);

    // A preview of someone else's source stays a 404.
    const foreign = await call('GET /api/deploy/runs/:id',
        request('m1', { params: { id: RUN_IDS['site-a-preview'] }, query: {} }));
    assert.strictEqual(foreign.status, 404);
    assert.strictEqual(foreign.body.error, 'unknown_run');

    const list = await call('GET /api/deploy/runs', request('m1', { query: {} }));
    assert.strictEqual(list.status, 200);
    const ids = list.body.runs.map((r) => r.id);
    assert.ok(ids.includes(RUN_IDS['site-m']));
    assert.ok(!ids.includes(RUN_IDS['site-a-preview']));
    assert.deepStrictEqual(leaks(list.body), []);
});

test('a member asking for the variables of a project that does not exist is refused, not told', async () => {
    for (const id of ['zq-missing', '..\\bad']) {
        const res = await call('GET /api/deploy/projects/:id/env', request('m1', { params: { id } }));
        assert.strictEqual(res.status, 403, id);
        assert.strictEqual(res.body.error, 'forbidden', id);
    }
});

test('an administrator of another tenant reads nothing of this one', async () => {
    const list = await call('GET /api/deploy/projects', request('b1'));
    assert.deepStrictEqual(list.body.projects.map((p) => p.id), ['site-b']);

    const env = await call('GET /api/deploy/projects/:id/env', request('b1', { params: { id: 'site-a' } }));
    assert.strictEqual(env.status, 404);
    assert.strictEqual(env.body.error, 'unknown_project');

    const auth = await call('GET /api/deploy/auth', request('b1'));
    assert.strictEqual(auth.status, 200);
    assert.ok(!auth.body.sites.some((s) => s.id === 'site-a'));
    assert.deepStrictEqual(leaks(auth.body), []);

    const run = await call('GET /api/deploy/runs/:id',
        request('b1', { params: { id: RUN_IDS['site-m'] }, query: {} }));
    assert.strictEqual(run.status, 404);
    assert.strictEqual(run.body.error, 'unknown_run');
});

// The reads a member keeps. Every other route `register` mounts is refused to
// them, so a route added later without a role check turns this red. The status
// is not one of them: it names the server's interfaces and build accounts.
const MEMBER_READS = [
    'GET /api/deploy/github/branches',
    'GET /api/deploy/projects',
    'GET /api/deploy/projects/:id/stats',
    'GET /api/deploy/runs/:id',
    'GET /api/deploy/runs',
    'GET /api/deploy/projects/:id/preview.png',
    'GET /api/deploy/projects/:id/icon'
];
// Outside a session, checked by its signature.
const NO_SESSION = ['POST /api/deploy/webhook'];

test('every other route refuses a member', async () => {
    for (const key of MEMBER_READS) assert.ok(table.has(key), `${key} is not mounted`);

    const open = [];
    for (const key of table.keys()) {
        if (MEMBER_READS.includes(key) || NO_SESSION.includes(key)) continue;
        if (key === 'GET /api/deploy/projects/:id/env' || key === 'GET /api/deploy/auth') continue;
        const res = await call(key, request('m1', {
            params: { id: 'site-a', file: 'x', key: 'X' }, body: {}, query: {}
        }));
        if (res.status !== 403) open.push(`${key} -> ${res.status}`);
    }
    assert.deepStrictEqual(open, []);
});

// Every administrator route on one project, read from what `register` mounts,
// so a route added later is checked without anyone listing it here.
const ADMIN_PROJECT_ROUTES = [...table.keys()].filter((key) =>
    key.split(' ')[1].startsWith('/api/deploy/projects/:id') && !MEMBER_READS.includes(key));

test('a member cannot tell a hidden preview from a visible one or from no project', async () => {
    assert.ok(ADMIN_PROJECT_ROUTES.length > 20, ADMIN_PROJECT_ROUTES.join('\n'));
    for (const key of [
        'GET /api/deploy/projects/:id/env',
        'PATCH /api/deploy/projects/:id/data/:file/rows',
        'GET /api/deploy/projects/:id/storage',
        'POST /api/deploy/projects/:id/egress',
        'GET /api/deploy/projects/:id/sessions'
    ]) assert.ok(ADMIN_PROJECT_ROUTES.includes(key), `${key} is not in the list`);

    // Hidden from m1, visible to m1, a well-formed id nobody has, a malformed one.
    const ids = ['site-a-preview', 'site-m-preview', 'site-a-zq-missing', '..\\bad'];
    const differ = [];
    for (const key of ADMIN_PROJECT_ROUTES) {
        const answers = [];
        for (const id of ids) {
            answers.push(await call(key, request('m1', {
                params: { id, file: 'x', key: 'X' }, body: {}, query: {}
            })));
        }
        const refused = JSON.stringify({ status: 403, body: { success: false, error: 'forbidden' } });
        if (answers.some((a) => JSON.stringify(a) !== refused)) {
            differ.push(`${key}: ${answers.map((a) => `${a.status} ${a.body && a.body.error}`).join(', ')}`);
        }
    }
    assert.deepStrictEqual(differ, []);
});

test('an administrator who does not own the source still finds its preview missing', async () => {
    const hidden = [];
    for (const key of ADMIN_PROJECT_ROUTES) {
        const res = await call(key, request('m1', {
            params: { id: 'site-a-preview', file: 'x', key: 'X' }, body: {}, query: {}, role: 'admin'
        }));
        if (res.status !== 404 || res.body.error !== 'unknown_project') hidden.push(`${key} -> ${res.status}`);
    }
    assert.deepStrictEqual(hidden, []);
    assert.ok(projectStore.getProject(pathsFor('alpha'), 'site-a-preview'), 'the preview is still there');
});

// The data routes answer 501 before they look at the project on a core that
// hands Deploy no database reader or writer, as this harness does. That order
// is for an older core and is not checked here.
const NEEDS_DATABASE = [
    'GET /api/deploy/projects/:id/data/:file',
    'GET /api/deploy/projects/:id/data/:file/rows',
    'PATCH /api/deploy/projects/:id/data/:file/rows',
    'POST /api/deploy/projects/:id/data/:file/rows',
    'DELETE /api/deploy/projects/:id/data/:file/rows',
    'GET /api/deploy/projects/:id/data/:file/migrations'
];

test('an administrator who does not own the source cannot tell its preview from no project', async () => {
    assert.ok(ADMIN_PROJECT_ROUTES.includes('GET /api/deploy/projects/:id/tls/certificate'));
    const differ = [];
    for (const key of ADMIN_PROJECT_ROUTES) {
        if (NEEDS_DATABASE.includes(key)) continue;
        const answers = [];
        for (const id of ['site-a-preview', 'site-a-zq-missing']) {
            answers.push(await call(key, request('m1', {
                params: { id, file: 'x', key: 'X' }, body: {}, query: {}, role: 'admin'
            })));
        }
        if (JSON.stringify(answers[0]) !== JSON.stringify(answers[1])) {
            differ.push(`${key}: ${answers.map((a) => `${a.status} ${a.body && a.body.error}`).join(', ')}`);
        }
    }
    assert.deepStrictEqual(differ, []);
    assert.ok(projectStore.getProject(pathsFor('alpha'), 'site-a-preview'), 'the preview is still there');
});

test('with Deploy turned off, a member cannot tell a hidden preview from no project', async () => {
    const reads = MEMBER_READS.filter((key) => key.split(' ')[1].startsWith('/api/deploy/projects/:id'));
    assert.strictEqual(reads.length, 3, reads.join('\n'));
    const before = process.env.AEGIS_DEPLOY_ENABLED;
    process.env.AEGIS_DEPLOY_ENABLED = '0';
    try {
        const differ = [];
        for (const key of reads) {
            const answers = [];
            for (const id of ['site-a-preview', 'site-m-preview', 'site-a-zq-missing']) {
                answers.push(await call(key, request('m1', { params: { id }, query: {} })));
            }
            if (answers.some((a) => JSON.stringify(a) !== JSON.stringify(answers[2]))) {
                differ.push(`${key}: ${answers.map((a) => `${a.status} ${a.body && a.body.error}`).join(', ')}`);
            }
        }
        assert.deepStrictEqual(differ, []);
    } finally {
        process.env.AEGIS_DEPLOY_ENABLED = before;
    }
});

test('an administrator cannot cancel a deployment of a preview they cannot see', async () => {
    const run = runs.start({
        slug: 'alpha', tenantPaths: pathsFor('alpha'), projectId: 'site-a-preview',
        projectName: 'site-a-preview', branch: 'zq-other-branch', trigger: 'manual', actor: 'a1@example.test'
    });
    try {
        const hidden = await call('POST /api/deploy/runs/:id/cancel',
            request('m1', { params: { id: run.id }, role: 'admin' }));
        const unknown = await call('POST /api/deploy/runs/:id/cancel',
            request('m1', { params: { id: 'zqmissingrun0001' }, role: 'admin' }));
        assert.deepStrictEqual(hidden, unknown);
        assert.deepStrictEqual(hidden, { status: 404, body: { success: false, error: 'unknown_run' } });
        assert.strictEqual(run.controller.signal.aborted, false, 'the deployment was cancelled');

        const owner = await call('POST /api/deploy/runs/:id/cancel',
            request('a1', { params: { id: run.id } }));
        assert.strictEqual(owner.status, 200, JSON.stringify(owner.body));
        assert.strictEqual(run.controller.signal.aborted, true);
    } finally {
        if (!run.endedAt) runs.finish(run, 'cancelled', 'cancelled');
    }
});
