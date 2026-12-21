/**
 * The usage service end to end on a real static listener: requests through
 * `siteServer.handle()` become a day file on the tick, the probe is never a
 * visitor, previews are not measured, and a deleted project forgets everything.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-usage-svc-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';
process.env.AEGIS_DEPLOY_STATS_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const projectStore = require('../projectStore');
const siteServer = require('../siteServer');
const previews = require('../previews');
const usageService = require('../usageService');
const usageStore = require('../usageStore');
const { PROBE_HEADER } = require('../healthProbe');

console.log = () => { };

const TENANTS_ROOT = path.join(DATA_ROOT, 'tenants');
function pathsFor(slug) {
    const root = path.join(TENANTS_ROOT, slug);
    return { root, deploy: path.join(root, 'deploy') };
}
const deps = {
    pathsFor,
    tenantsRoot: () => TENANTS_ROOT,
    portOf: (p) => p.port,
    securePort: () => false,
    isBusy: () => false
};

function freePort() {
    return new Promise((resolve) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
}

/**
 * The answers the server has not let go of yet. The client holds the whole
 * body before the static path's read stream reaches the end of the file, so a
 * tick run as soon as `get` resolves could read the day before the server is
 * done with the request. `get` waits for the server side too.
 */
const answering = new Set();
const observe = usageService.observe;
usageService.observe = function (ctx, req, res, navigation) {
    observe.call(this, ctx, req, res, navigation);
    const done = new Promise((resolve) => { res.once('finish', resolve); res.once('close', resolve); });
    answering.add(done);
    done.then(() => answering.delete(done));
};

/**
 * The files the static path is still reading. The client has the whole body
 * once the Content-Length is in, before the server's read stream has closed
 * its file, and that is true of the health probe in `tick` too. Windows will
 * not move a folder with a file open in it, so a delete right after waits for
 * these to close first, as a user's second click would come after them.
 */
const reading = new Set();
const createReadStream = fs.createReadStream;
fs.createReadStream = function (...args) {
    const stream = createReadStream.apply(this, args);
    const closed = new Promise((resolve) => stream.once('close', resolve));
    reading.add(closed);
    closed.then(() => reading.delete(closed));
    return stream;
};
const settled = () => Promise.all([...reading]);

function get(port, headers, urlPath) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: urlPath || '/', headers, agent: false }, (res) => {
            res.resume();
            res.on('end', () => Promise.all([...answering]).then(() => resolve(res.statusCode)));
        }).on('error', reject);
    });
}

const BROWSER = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Firefox/133.0', accept: 'text/html' };
const today = (now) => usageService.dateOf(now);

async function site(slug, id, extra) {
    const tenantPaths = pathsFor(slug);
    const port = await freePort();
    const project = Object.assign({ id, name: id, port, lastSha: 'a'.repeat(40), notices: { inject: false } }, extra);
    projectStore.saveProject(tenantPaths, project);
    const current = projectStore.currentDir(tenantPaths, id);
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, 'index.html'), '<!doctype html><title>x</title>');
    siteServer.startSiteFor({ slug, tenantPaths, project });
    return { tenantPaths, project, port };
}

test('visits through handle() reach the day file on the tick; the probe is not a visitor', async (t) => {
    const { tenantPaths, port } = await site('t1', 'alpha');
    t.after(() => siteServer.stopSiteFor('t1', 'alpha'));
    await usageService.tick(deps);
    const touchedBefore = siteServer.lastTouch('t1', 'alpha');
    assert.equal(await get(port, { [PROBE_HEADER]: usageService.probeSecret() }), 200);
    assert.equal(siteServer.lastTouch('t1', 'alpha'), touchedBefore, 'a probe must not count as activity');
    await get(port, BROWSER);
    await get(port, BROWSER);
    await usageService.tick(deps);
    const day = usageStore.readDay(tenantPaths, 'alpha', today(Date.now()));
    assert.deepEqual([day.pageViews, day.visitors, day.visits, day.bounces], [2, 1, 1, 0]);
    assert.equal(day.probes.ok, 2);
    assert.equal(usageService.healthFor('t1', 'alpha').ok, true);
    assert.equal(usageService.usageFor('t1', 'alpha').verdict, 'new');
});

test('a page the visitor received in full counts even when the connection closes before the server ends the answer', async (t) => {
    const { tenantPaths, project } = await site('t10', 'kappa');
    t.after(() => siteServer.stopSiteFor('t10', 'kappa'));
    await usageService.tick(deps);
    // What the static path does while its read stream waits for the end of
    // the file: every byte announced is out, `end()` is not called yet, and a
    // client that does not keep the connection hangs up. `/whole` ends.
    const page = '<!doctype html><title>x</title>';
    const closed = [];
    const early = http.createServer((req, res) => {
        usageService.observe({ slug: 't10', project }, req, res, true);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(page) });
        if (req.url === '/whole') return res.end(page);
        closed.push(new Promise((resolve) => res.once('close', resolve)));
        res.write(page);
    });
    await new Promise((r) => early.listen(0, '127.0.0.1', r));
    t.after(() => early.close());
    await get(early.address().port, BROWSER, '/whole');
    await get(early.address().port, BROWSER, '/cut');
    await Promise.all(closed);
    assert.equal(closed.length, 1);
    await usageService.tick(deps);
    const day = usageStore.readDay(tenantPaths, 'kappa', today(Date.now()));
    // One person: the address is still known once the connection is gone.
    assert.deepEqual([day.pageViews, day.visitors, day.visits, day.bounces], [2, 1, 1, 0]);
});

test('a preview gets no stats', async (t) => {
    const { tenantPaths, port } = await site('t2', 'beta-pr', { parentId: 'beta' });
    t.after(() => siteServer.stopSiteFor('t2', 'beta-pr'));
    await usageService.tick(deps);
    await get(port, BROWSER);
    await usageService.tick(deps);
    assert.equal(fs.existsSync(usageStore.statsDir(tenantPaths, 'beta-pr')), false);
    assert.equal(usageService.usageFor('t2', 'beta-pr'), null);
});

test('a busy project is not probed', async (t) => {
    const { tenantPaths } = await site('t3', 'gamma');
    t.after(() => siteServer.stopSiteFor('t3', 'gamma'));
    await usageService.tick(Object.assign({}, deps, { isBusy: () => true }));
    const day = usageStore.readDay(tenantPaths, 'gamma', today(Date.now()));
    assert.deepEqual(day.probes, { ok: 0, fail: 0 });
});

test('removing a project forgets its usage; the same id starts from zero', async () => {
    const { tenantPaths, port } = await site('t4', 'delta');
    await usageService.tick(deps);
    await get(port, BROWSER);
    await usageService.tick(deps);
    await settled();
    previews.remove({ slug: 't4', tenantPaths, projectId: 'delta' });
    assert.equal(usageService.usageFor('t4', 'delta'), null);
    assert.equal(usageService.healthFor('t4', 'delta'), null);
    assert.equal(fs.existsSync(usageStore.statsDir(tenantPaths, 'delta')), false);
    const again = await site('t4', 'delta');
    await usageService.tick(deps);
    const day = usageStore.readDay(again.tenantPaths, 'delta', today(Date.now()));
    assert.equal(day.visitors, 0);
    siteServer.stopSiteFor('t4', 'delta');
});

test('a truncated day file at load restarts the day', async (t) => {
    const { tenantPaths } = await site('t5', 'eps');
    t.after(() => siteServer.stopSiteFor('t5', 'eps'));
    const dir = path.join(usageStore.statsDir(tenantPaths, 'eps'), 'days');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, today(Date.now()) + '.json'), '{"date":');
    await usageService.tick(deps);
    assert.equal(usageStore.readDay(tenantPaths, 'eps', today(Date.now())).probes.ok, 1);
});

test('the next day starts fresh and yesterday\'s visitor returns', async (t) => {
    const { tenantPaths, port } = await site('t6', 'zeta');
    t.after(() => siteServer.stopSiteFor('t6', 'zeta'));
    await usageService.tick(deps);
    await get(port, BROWSER);
    await usageService.tick(deps);
    const tomorrow = Date.now() + 86400e3;
    await usageService.tick(deps, tomorrow);
    assert.equal(usageStore.readDay(tenantPaths, 'zeta', today(Date.now())).visitors, 1);
    await get(port, BROWSER);
    await usageService.tick(deps, tomorrow);
    const day = usageStore.readDay(tenantPaths, 'zeta', today(tomorrow));
    assert.deepEqual([day.visitors, day.returningVisitors], [1, 1]);
});

test('an HTML answer to a request that is not a page navigation is not a page view', async (t) => {
    const { tenantPaths, port } = await site('t7', 'eta');
    t.after(() => siteServer.stopSiteFor('t7', 'eta'));
    await usageService.tick(deps);
    await get(port, Object.assign({}, BROWSER, { accept: 'image/avif,image/*', 'sec-fetch-dest': 'image' }));
    await usageService.tick(deps);
    assert.equal(usageStore.readDay(tenantPaths, 'eta', today(Date.now())).pageViews, 0);
});

test('a project removed while its tick waits on the probe gets no stats folder back', async (t) => {
    const { tenantPaths } = await site('t8', 'theta');
    t.after(() => siteServer.stopSiteFor('t8', 'theta'));
    await usageService.tick(deps);
    // A listener that answers late, so the tick is still waiting when the
    // project is removed.
    const slow = http.createServer((req, res) => setTimeout(() => res.end('ok'), 400));
    await new Promise((r) => slow.listen(0, '127.0.0.1', r));
    t.after(() => slow.close());
    const slowDeps = Object.assign({}, deps, { portOf: () => slow.address().port });
    const running = usageService.tick(slowDeps);
    await new Promise((r) => setTimeout(r, 100));
    await settled();
    previews.remove({ slug: 't8', tenantPaths, projectId: 'theta' });
    await running;
    assert.equal(fs.existsSync(usageStore.statsDir(tenantPaths, 'theta')), false);
    assert.equal(usageService.usageFor('t8', 'theta'), null);
});

test('the probe secret never reaches the application behind the proxy', async (t) => {
    let seen = null;
    const app = http.createServer((req, res) => { seen = req.headers; res.end('ok'); });
    await new Promise((r) => app.listen(0, '127.0.0.1', r));
    t.after(() => app.close());
    const front = http.createServer((req, res) =>
        siteServer.proxyTo(req, res, app.address().port, { slug: 't9', project: { id: 'iota' } }));
    await new Promise((r) => front.listen(0, '127.0.0.1', r));
    t.after(() => front.close());
    await get(front.address().port, { [PROBE_HEADER]: usageService.probeSecret() });
    assert.ok(seen, 'the request reached the application');
    assert.equal(seen[PROBE_HEADER], undefined);
});
