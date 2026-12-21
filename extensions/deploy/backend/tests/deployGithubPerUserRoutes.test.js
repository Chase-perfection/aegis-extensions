/**
 * The routes read GitHub through the signed-in user's own App.
 *
 * Two admins of one tenant used to share one App, and a manifest-created App is
 * private to the account that made it, so the second admin listed and deployed
 * the first one's private repositories. These tests drive the mounted handlers
 * with two admins and a member, and a stubbed GitHub where an installation
 * answers only to the App that owns it, the way GitHub's token mint does.
 *
 * No express and no network, same shape as `deployGithubDisconnect.test.js`.
 * Every test uses a tenant of its own, so none reads what another stored.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-ghperuser-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const projectStore = require('../projectStore');
const deployService = require('../deployService');
const siteServer = require('../siteServer');

// What a deployment would have used, recorded instead of cloned.
const deployed = [];
deployService.deployNow = async ({ tenantPaths, project, app }) => {
    deployed.push({ projectId: project.id, appId: app ? app.appId : null });
    projectStore.saveProject(tenantPaths, Object.assign({}, project, { lastSha: 'a'.repeat(40) }));
    return { deployed: true };
};
siteServer.startSiteFor = () => null;

const github = require('../github');
const machineStore = require('../machineStore');

// Installation 1001 belongs to the App 111 (user A), 2002 to the App 222 (user B).
const OWNER_OF = { 1001: '111', 2002: '222' };
const REPOS = { 1001: ['acme/private-a'], 2002: ['acme/private-b'] };
const notFound = () => Object.assign(new Error('Not Found'), { status: 404 });

github.installationToken = async (app, id) => {
    if (String(OWNER_OF[id]) !== String(app.appId)) throw notFound();
    return 'token';
};
github.listInstallations = async (app) =>
    Object.keys(OWNER_OF).filter((id) => OWNER_OF[id] === String(app.appId)).map((id) => ({ id: Number(id) }));
github.listRepos = async (app, id) => {
    await github.installationToken(app, id);
    return REPOS[id].map((fullName) => ({ fullName }));
};
github.installationForRepo = async (app, repo) => {
    const hit = Object.keys(REPOS).find((id) => REPOS[id].includes(repo) && OWNER_OF[id] === String(app.appId));
    return hit ? Number(hit) : null;
};
github.publicRepoInfo = async (repo) => {
    if (repo === 'acme/open') return { defaultBranch: 'main', private: false };
    throw notFound();
};
github.readRepoFile = async () => null;
github.listRootEntries = async () => [];
github.verifyAppCredentials = async (appId) => ({
    appId, slug: `app-${appId}`, htmlUrl: `https://example.test/apps/${appId}`, owner: { login: 'someone', org: false }
});

const routes = require('../routes');

// Kept, so the webhook tests can tell a verified push from a rejected one.
const logged = [];
console.log = (...a) => { logged.push(a.join(' ')); };
console.warn = (...a) => { logged.push(a.join(' ')); };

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

const USERS = {
    a: { id: 12, email: 'ana@acme.test', role: 'admin' },
    b: { id: 13, email: 'ben@acme.test', role: 'admin' },
    m: { id: 14, email: 'mia@acme.test', role: 'member' }
};

function request(slug, who, { body = {}, query = {}, params = {} } = {}) {
    const user = USERS[who];
    return {
        body, query, params,
        tenant: { slug },
        tenantPaths: pathsFor(slug),
        user,
        membership: { role: user.role },
        session: {},
        hostname: 'aegis.test',
        protocol: 'http',
        get: () => 'aegis.test'
    };
}

const KEY = '-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----';

/** Both admins connected, each with their own App. */
function connectBoth(slug) {
    machineStore.saveUserGitHubApp(slug, '12', { appId: '111', slug: 'app-111', privateKey: KEY });
    machineStore.saveUserGitHubApp(slug, '13', { appId: '222', slug: 'app-222', privateKey: KEY });
}

test.after(() => fs.rmSync(DATA_ROOT, { recursive: true, force: true }));

test('user B asking for an installation of user A gets an error, never A\'s repositories', async () => {
    connectBoth('t-foreign');

    const mine = await call('GET /api/deploy/github/repos',
        request('t-foreign', 'a', { query: { installation_id: '1001' } }));
    assert.strictEqual(mine.status, 200);
    assert.deepStrictEqual(mine.body.repos.map((r) => r.fullName), ['acme/private-a']);

    const foreign = await call('GET /api/deploy/github/repos',
        request('t-foreign', 'b', { query: { installation_id: '1001' } }));
    assert.notStrictEqual(foreign.status, 200);
    assert.strictEqual(foreign.body.success, false);
    assert.ok(!('repos' in foreign.body), 'a list came back for an installation B does not own');

    const list = await call('GET /api/deploy/github/installations', request('t-foreign', 'b'));
    assert.deepStrictEqual(list.body.installations.map((i) => i.id), [2002], 'only B\'s own installation');
});

test('the installation and repository lists are admin only', async () => {
    connectBoth('t-member');
    const installs = await call('GET /api/deploy/github/installations', request('t-member', 'm'));
    assert.strictEqual(installs.status, 403);
    const repos = await call('GET /api/deploy/github/repos',
        request('t-member', 'm', { query: { installation_id: '1001' } }));
    assert.strictEqual(repos.status, 403);
});

test('a user with no App of their own is told to connect, not given the tenant legacy App', async () => {
    machineStore.saveGitHubApp('t-legacy-only', { appId: '900', privateKey: KEY });
    const res = await call('GET /api/deploy/github/installations', request('t-legacy-only', 'a'));
    assert.strictEqual(res.status, 409);
    assert.strictEqual(res.body.error, 'github_not_connected');
});

test('B pasting the URL of a repository only A\'s App can read is refused, with no fallback', async () => {
    connectBoth('t-paste');
    const before = deployed.length;
    const res = await call('POST /api/deploy/projects', request('t-paste', 'b', {
        body: { runId: 'pasteprivatea0001', repoUrl: 'https://github.com/acme/private-a', branch: 'main' }
    }));
    assert.strictEqual(res.status, 403);
    assert.strictEqual(res.body.error, 'repo_not_accessible');
    assert.strictEqual(deployed.length, before, 'nothing was deployed');
    assert.deepStrictEqual(projectStore.listProjects(pathsFor('t-paste')), []);

    // The same refusal when the tenant also holds a legacy App that could read it.
    machineStore.saveGitHubApp('t-paste', { appId: '111', privateKey: KEY });
    const again = await call('POST /api/deploy/projects', request('t-paste', 'b', {
        body: { runId: 'pasteprivatea0002', repoUrl: 'https://github.com/acme/private-a', branch: 'main' }
    }));
    assert.strictEqual(again.body.error, 'repo_not_accessible');
});

test('A creates a project from their own App and it records whose App that was', async () => {
    connectBoth('t-create');
    const res = await call('POST /api/deploy/projects', request('t-create', 'a', {
        body: { runId: 'createownprivate01', repoUrl: 'https://github.com/acme/private-a', branch: 'main' }
    }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const stored = projectStore.getProject(pathsFor('t-create'), res.body.project.id);
    assert.strictEqual(stored.githubUserId, '12');
    assert.strictEqual(stored.installationId, 1001);
    assert.strictEqual(deployed[deployed.length - 1].appId, '111', 'cloned with A\'s App');
});

test('a public repository needs no App and still records its creator', async () => {
    const res = await call('POST /api/deploy/projects', request('t-public', 'b', {
        body: { runId: 'createpublicrepo01', repoUrl: 'https://github.com/acme/open', branch: 'main' }
    }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    const stored = projectStore.getProject(pathsFor('t-public'), res.body.project.id);
    // Stamped so the project never falls back to the legacy App: if the
    // repository turns private later, only its creator's App may read it.
    assert.strictEqual(stored.githubUserId, String(USERS.b.id));
    assert.strictEqual(stored.installationId, null);
});

test('the status is the signed-in user\'s own connection, and names the legacy App without a key', async () => {
    machineStore.saveGitHubApp('t-status', { appId: '900', slug: 'old-app', privateKey: KEY });
    machineStore.saveUserGitHubApp('t-status', '12', { appId: '111', slug: 'app-111', privateKey: KEY });

    const a = await call('GET /api/deploy/status', request('t-status', 'a'));
    assert.strictEqual(a.body.github.connected, true);
    assert.strictEqual(a.body.github.appId, '111');
    const b = await call('GET /api/deploy/status', request('t-status', 'b'));
    assert.strictEqual(b.body.github.connected, false);
    assert.deepStrictEqual(b.body.legacyGitHub, { appId: '900', slug: 'old-app' });
    assert.ok(!JSON.stringify(b.body).includes('PRIVATE KEY'));
});

// The status names the server's network interfaces and the state of its build
// accounts: host facts, for whoever administers the tenant.
test('a member of the tenant is refused the status the way the other admin routes refuse them', async () => {
    const status = await call('GET /api/deploy/status', request('t-status-m', 'm'));
    const probe = await call('POST /api/deploy/sandbox/probe', request('t-status-m', 'm'));
    assert.strictEqual(probe.status, 403);
    assert.deepStrictEqual(status, probe);
    assert.ok(!JSON.stringify(status.body).includes('interfaces'));
});

test('an administrator of the same tenant still gets the whole status', async () => {
    const res = await call('GET /api/deploy/status', request('t-status-m', 'a'));
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.success, true);
    assert.deepStrictEqual(Object.keys(res.body).sort(), [
        'capabilities', 'detection', 'enabled', 'github', 'legacyGitHub', 'network',
        'publicBaseUrl', 'sandbox', 'success', 'webhookUrl'
    ]);
    assert.deepStrictEqual(Object.keys(res.body.network).sort(),
        ['interfaces', 'managed', 'pinned', 'scope', 'supported']);
    assert.ok(Array.isArray(res.body.sandbox));
    assert.strictEqual(res.body.enabled, true);
});

test('with Deploy switched off, an administrator still reads the status that says so', async () => {
    const saved = process.env.AEGIS_DEPLOY_ENABLED;
    process.env.AEGIS_DEPLOY_ENABLED = '0';
    try {
        const res = await call('GET /api/deploy/status', request('t-status-m', 'a'));
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.enabled, false);
    } finally {
        process.env.AEGIS_DEPLOY_ENABLED = saved;
    }
});

test('registering by hand and disconnecting touch only the signed-in user\'s App', async () => {
    machineStore.saveUserGitHubApp('t-own', '12', { appId: '111', privateKey: KEY });

    // A already has one; B does not, and is not blocked by A's.
    const refused = await call('POST /api/deploy/github/app/manual',
        request('t-own', 'a', { body: { appId: '111', privateKey: KEY } }));
    assert.strictEqual(refused.status, 409);
    const ok = await call('POST /api/deploy/github/app/manual',
        request('t-own', 'b', { body: { appId: '222', privateKey: KEY } }));
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

    const gone = await call('DELETE /api/deploy/github/app', request('t-own', 'b'));
    assert.strictEqual(gone.body.forgotten, true);
    assert.ok(machineStore.getUserGitHubApp('t-own', '12'), 'A kept theirs');
    assert.strictEqual(machineStore.getUserGitHubApp('t-own', '13'), null);
});

test('registering the legacy App id with a valid key adopts it and its projects', async () => {
    const slug = 't-adopt';
    machineStore.saveGitHubApp(slug, { appId: '900', privateKey: KEY, webhookSecret: 'wh-legacy' });
    fs.mkdirSync(pathsFor(slug).deploy, { recursive: true });
    projectStore.saveProject(pathsFor(slug), { id: 'old-site', name: 'Old', repoFullName: 'acme/old', branch: 'main', installationId: 7 });
    projectStore.saveProject(pathsFor(slug), { id: 'new-site', name: 'New', repoFullName: 'acme/new', branch: 'main', installationId: 8, githubUserId: '13' });

    const res = await call('POST /api/deploy/github/app/manual',
        request(slug, 'a', { body: { appId: '900', privateKey: KEY } }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    assert.strictEqual(machineStore.getGitHubApp(slug), null, 'the legacy record moved');
    const mine = machineStore.getUserGitHubApp(slug, '12');
    assert.strictEqual(mine.appId, '900');
    assert.strictEqual(mine.webhookSecret, 'wh-legacy', 'the webhook secret survives the adoption');
    assert.strictEqual(projectStore.getProject(pathsFor(slug), 'old-site').githubUserId, '12');
    assert.strictEqual(projectStore.getProject(pathsFor(slug), 'new-site').githubUserId, '13',
        'a project that already has an owner is not taken over');
});

test('registering a different App id leaves the legacy App and its projects alone', async () => {
    const slug = 't-noadopt';
    machineStore.saveGitHubApp(slug, { appId: '900', privateKey: KEY });
    fs.mkdirSync(pathsFor(slug).deploy, { recursive: true });
    projectStore.saveProject(pathsFor(slug), { id: 'old-site', name: 'Old', repoFullName: 'acme/old', branch: 'main', installationId: 7 });

    const res = await call('POST /api/deploy/github/app/manual',
        request(slug, 'b', { body: { appId: '222', privateKey: KEY } }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));

    assert.strictEqual(machineStore.getGitHubApp(slug).appId, '900');
    assert.strictEqual(machineStore.getUserGitHubApp(slug, '13').appId, '222');
    assert.strictEqual(projectStore.getProject(pathsFor(slug), 'old-site').githubUserId, undefined);
});

// --- Background paths and projects shared inside the tenant -------------------

/** A project record as creation would leave it, owned by `owner` (a user id) or by nobody. */
function seedProject(slug, id, owner, repo) {
    fs.mkdirSync(pathsFor(slug).deploy, { recursive: true });
    const record = { id, name: id, repoFullName: repo || 'acme/private-a', branch: 'main', installationId: 1001, port: 3090 };
    if (owner) record.githubUserId = owner;
    projectStore.saveProject(pathsFor(slug), record);
}

test('a redeploy by user B still uses the App of the project\'s creator, never B\'s', async () => {
    const slug = 't-redeploy';
    connectBoth(slug);
    seedProject(slug, 'site-a', '12');

    const res = await call('POST /api/deploy/projects/:id/redeploy',
        request(slug, 'b', { params: { id: 'site-a' } }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(deployed[deployed.length - 1].appId, '111', 'A\'s App, not B\'s 222');
});

test('a project without an owner keeps deploying with the legacy tenant App', async () => {
    const slug = 't-redeploy-legacy';
    machineStore.saveGitHubApp(slug, { appId: '900', privateKey: KEY });
    machineStore.saveUserGitHubApp(slug, '13', { appId: '222', privateKey: KEY });
    seedProject(slug, 'old-site', null);

    const res = await call('POST /api/deploy/projects/:id/redeploy',
        request(slug, 'b', { params: { id: 'old-site' } }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(deployed[deployed.length - 1].appId, '900');
});

test('a project whose creator disconnected is refused rather than deployed with someone else\'s App', async () => {
    const slug = 't-redeploy-gone';
    machineStore.saveUserGitHubApp(slug, '13', { appId: '222', privateKey: KEY });
    seedProject(slug, 'site-a', '12');
    const before = deployed.length;

    const res = await call('POST /api/deploy/projects/:id/redeploy',
        request(slug, 'b', { params: { id: 'site-a' } }));
    assert.strictEqual(res.status, 409);
    assert.strictEqual(res.body.error, 'github_not_connected');
    assert.strictEqual(deployed.length, before);
});

test('projects stay shared: admin B edits the environment and the protection of A\'s project', async () => {
    const slug = 't-shared';
    connectBoth(slug);
    seedProject(slug, 'site-a', '12');

    const env = await call('PUT /api/deploy/projects/:id/env', request(slug, 'b', {
        params: { id: 'site-a' }, body: { entries: [{ key: 'GREETING', value: 'hello' }] }
    }));
    assert.strictEqual(env.status, 200, JSON.stringify(env.body));

    const auth = await call('POST /api/deploy/projects/:id/auth', request(slug, 'b', {
        params: { id: 'site-a' }, body: { method: 'none' }
    }));
    assert.strictEqual(auth.status, 200, JSON.stringify(auth.body));

    const stored = projectStore.getProject(pathsFor(slug), 'site-a');
    assert.strictEqual(stored.githubUserId, '12', 'editing it does not change whose App it uses');
    assert.ok(stored.env, 'the variable was stored');

    // A member still cannot.
    const member = await call('PUT /api/deploy/projects/:id/env', request(slug, 'm', {
        params: { id: 'site-a' }, body: { entries: [{ key: 'GREETING', value: 'x' }] }
    }));
    assert.strictEqual(member.status, 403);
});

test('a preview carries the owner of its parent', async () => {
    const slug = 't-preview';
    connectBoth(slug);
    seedProject(slug, 'site-a', '12');

    const res = await call('POST /api/deploy/projects/:id/previews', request(slug, 'b', {
        params: { id: 'site-a' }, body: { branch: 'feature-x', runId: 'previewownerrun01' }
    }));
    assert.strictEqual(res.status, 200, JSON.stringify(res.body));
    assert.strictEqual(deployed[deployed.length - 1].appId, '111');
    const preview = projectStore.listProjects(pathsFor(slug)).find((p) => p.parentId === 'site-a');
    assert.strictEqual(preview.githubUserId, '12');
});

test('the poller resolves the App per project', async () => {
    const slug = 't-poll';
    connectBoth(slug);
    machineStore.saveGitHubApp(slug, { appId: '900', privateKey: KEY });
    seedProject(slug, 'site-a', '12', 'acme/poll-only');
    seedProject(slug, 'site-b', '13', 'acme/poll-only');
    seedProject(slug, 'site-old', null, 'acme/poll-only');

    const seen = {};
    const real = github.branchHead;
    github.branchHead = async (app, installationId, repo, branch) => {
        seen[repo + '#' + installationId + '#' + (app ? app.appId : 'none')] = true;
        return { sha: null, etag: null, moved: false };
    };
    const poller = require('../poller');
    try {
        await poller.sweep({ pathsFor, tenantsRoot: () => TENANTS_ROOT });
    } finally {
        github.branchHead = real;
    }
    const apps = Object.keys(seen).filter((k) => k.startsWith('acme/poll-only#')).map((k) => k.split('#')[2]).sort();
    assert.deepStrictEqual(apps, ['111', '222', '900'], JSON.stringify(seen));
});

// --- The webhook ----------------------------------------------------------------

function webhook(slug, secret, delivery) {
    const body = { ref: 'refs/heads/main', after: 'c'.repeat(40), repository: { full_name: 'acme/site' } };
    const raw = Buffer.from(JSON.stringify(body));
    const headers = {
        'x-github-event': 'push',
        'x-github-delivery': delivery,
        'x-hub-signature-256': secret
            ? 'sha256=' + require('crypto').createHmac('sha256', secret).update(raw).digest('hex')
            : undefined
    };
    const hooks = new Map();
    routes.registerPublic({ post: (p, ...chain) => hooks.set(p, chain) },
        { resolver: (q, s, n) => n(), moduleGate: (q, s, n) => n() });
    const chain = hooks.get('/api/deploy/webhook');
    return new Promise((resolve) => {
        const res = { status(c) { this.code = c; return this; }, json() { resolve(this.code); } };
        const req = {
            tenant: { slug }, rawBody: raw, body, get: (h) => headers[h.toLowerCase()]
        };
        let i = 0;
        const next = () => chain[i++](req, res, next);
        next();
    });
}

test('a webhook signed with user B\'s secret is verified, one signed with no known secret is dropped', async () => {
    const slug = 't-hook';
    machineStore.saveUserGitHubApp(slug, '12', { appId: '111', privateKey: KEY, webhookSecret: 'secret-a' });
    machineStore.saveUserGitHubApp(slug, '13', { appId: '222', privateKey: KEY, webhookSecret: 'secret-b' });
    machineStore.saveGitHubApp(slug, { appId: '900', privateKey: KEY, webhookSecret: 'secret-legacy' });

    for (const [secret, id] of [['secret-b', 'delivery-b'], ['secret-a', 'delivery-a'], ['secret-legacy', 'delivery-l']]) {
        logged.length = 0;
        assert.strictEqual(await webhook(slug, secret, id), 202);
        assert.ok(logged.some((l) => l.includes('verified push acme/site@main')), `${secret} was not verified`);
    }

    logged.length = 0;
    assert.strictEqual(await webhook(slug, 'secret-unknown', 'delivery-x'), 202, 'the answer never says why');
    assert.ok(!logged.some((l) => l.includes('verified push')), 'an unknown secret must not be acted on');
    assert.ok(logged.some((l) => l.includes('signature rejected')));

    logged.length = 0;
    assert.strictEqual(await webhook(slug, null, 'delivery-y'), 202);
    assert.ok(!logged.some((l) => l.includes('verified push')));
});

test('a tenant with no App secret answers 202 and does nothing', async () => {
    logged.length = 0;
    assert.strictEqual(await webhook('t-hook-none', 'anything', 'delivery-z'), 202);
    assert.ok(!logged.some((l) => l.includes('verified push')));
});
