/**
 * The routes behind the usage figures: the journey goal a project declares,
 * the day records the Performance pane reads, and the health and usage the
 * project list carries for each card. Same fake router as
 * `deployProjectPatch.test.js`.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-usage-routes-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';
process.env.AEGIS_DEPLOY_STATS_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const routes = require('../routes');
const projectStore = require('../projectStore');
const usageStore = require('../usageStore');
const usageService = require('../usageService');
const { emptyDay } = require('../usageStats');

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

const SLUG = 'acme';
function request(extra) {
    return Object.assign({
        body: {}, query: {}, params: {},
        tenant: { slug: SLUG }, tenantPaths: pathsFor(SLUG),
        user: { email: 'ops@acme.test', role: 'admin' },
        hostname: 'aegis.test', protocol: 'http', get: () => 'aegis.test'
    }, extra);
}
function plant(id, extra) {
    fs.mkdirSync(pathsFor(SLUG).deploy, { recursive: true });
    return projectStore.saveProject(pathsFor(SLUG), Object.assign({
        id, name: id, repoFullName: 'acme/site', branch: 'main', runtime: 'static', port: 3090
    }, extra || {}));
}
const patchGoal = (id, body) =>
    call('PATCH /api/deploy/projects/:id/settings', request({ params: { id }, body }));

test('a goal is stored, kept by a patch that does not name it, and cleared by null', async () => {
    plant('g1');
    const r = await patchGoal('g1', { goal: { method: 'GET', path: '/merci' } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(projectStore.getProject(pathsFor(SLUG), 'g1').goal, { method: 'GET', path: '/merci' });
    await patchGoal('g1', { dbFile: null });
    assert.deepEqual(projectStore.getProject(pathsFor(SLUG), 'g1').goal, { method: 'GET', path: '/merci' });
    await patchGoal('g1', { goal: null });
    assert.equal(projectStore.getProject(pathsFor(SLUG), 'g1').goal, null);
});

test('a bad goal is refused', async () => {
    plant('g2');
    for (const goal of [
        { method: 'GET', path: 'merci' },
        { method: 'GET', path: '/a*b' },
        { method: 'GET', path: '/a\u0007' },
        { method: 'PUT', path: '/merci' },
        { method: 'GET', path: '/' + 'x'.repeat(200) },
        'GET /merci'
    ]) {
        const r = await patchGoal('g2', { goal });
        assert.deepEqual([r.status, r.body.error], [400, 'bad_goal'], JSON.stringify(goal));
    }
});

test('stats returns the day records, never the fingerprints', async () => {
    plant('s1');
    const today = usageService.dateOf(Date.now());
    usageStore.writeDay(pathsFor(SLUG), 's1', Object.assign(emptyDay(today), { visitors: 3 }), ['secret-hash']);
    const r = await call('GET /api/deploy/projects/:id/stats', request({ params: { id: 's1' }, query: { days: '30' } }));
    assert.equal(r.status, 200);
    assert.equal(r.body.days.length, 1);
    assert.equal(r.body.days[0].visitors, 3);
    assert.ok(!JSON.stringify(r.body).includes('secret-hash'));
});

test('stats refuses another period and an unknown project', async () => {
    plant('s2');
    const bad = await call('GET /api/deploy/projects/:id/stats', request({ params: { id: 's2' }, query: { days: '7' } }));
    assert.deepEqual([bad.status, bad.body.error], [400, 'bad_days']);
    const none = await call('GET /api/deploy/projects/:id/stats', request({ params: { id: 'nope' }, query: { days: '30' } }));
    assert.equal(none.status, 404);
});

test('the project list carries health, usage and goal', async () => {
    plant('l1', { goal: { method: 'GET', path: '/fin' } });
    const r = await call('GET /api/deploy/projects', request());
    const p = r.body.projects.find((x) => x.id === 'l1');
    assert.ok('health' in p && 'usage' in p);
    assert.equal(p.health, null);
    assert.equal(p.usage, null);
    assert.deepEqual(p.goal, { method: 'GET', path: '/fin' });
});
