'use strict';

/**
 * A file an administrator uploads, fetched from the site by a program with a
 * token: the upload over a real HTTP connection, the site on its real HTTPS
 * listener with its generated certificate, the application a real server that
 * reads `data/`. Then two changes of version, and the file is still there.
 *
 * AEGIS_TEST_UPLOAD_MB sizes the upload, for a run by hand.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DATA_ROOT = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-live-')));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { once } = require('events');

require('../firewall').ensureFor = async () => { };
const runtime = require('../runtime');
const siteServer = require('../siteServer');
const cloner = require('../cloner');
const projectStore = require('../projectStore');
const authStore = require('../authStore');
const routes = require('../routes');

const logged = [];
for (const k of ['log', 'warn', 'error']) console[k] = (...a) => logged.push(a.join(' '));

const MB = Number(process.env.AEGIS_TEST_UPLOAD_MB) || 32;
const TENANTS = path.join(DATA_ROOT, 'tenants');
fs.mkdirSync(TENANTS, { recursive: true });
const pathsFor = (slug) => ({ root: path.join(TENANTS, slug), deploy: path.join(TENANTS, slug, 'deploy') });
const TP = pathsFor('acme');

const table = new Map();
const add = (m) => (p, ...chain) => table.set(`${m} ${p}`, chain);
routes.register({ get: add('GET'), post: add('POST'), delete: add('DELETE'), put: add('PUT'), patch: add('PATCH') }, {
    requireRole: () => (req, res, next) => next(), pathsFor, tenantsRoot: () => TENANTS, recordActivity: () => { }
});

/** The dashboard's side: the real handlers on a real socket. */
function dashboard() {
    return http.createServer(async (req, res) => {
        const url = new URL(req.url, 'http://x');
        res.status = (c) => { res.statusCode = c; return res; };
        res.json = (b) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(b)); return res; };
        Object.assign(req, { query: Object.fromEntries(url.searchParams), params: { id: 'web', tokenId: url.pathname.split('/')[6] }, tenant: { slug: 'acme' }, tenantPaths: TP, user: { email: 'ops@acme.test', role: 'admin' } });
        if (/json/.test(req.headers['content-type'] || '')) {
            const parts = [];
            for await (const c of req) parts.push(c);
            req.body = JSON.parse(Buffer.concat(parts).toString() || '{}');
        }
        const chain = table.get(`${req.method} ${url.pathname.replace('/web', '/:id').replace(/(access-tokens\/).+/, '$1:tokenId')}`);
        let i = 0;
        const next = () => chain[i++](req, res, next);
        next();
    });
}

/** `{ status, headers, sha256, bytes, text }`; the body is hashed, not kept beyond its first 4 KB. */
function ask(mod, options, body) {
    return new Promise((resolve, reject) => {
        const req = mod.request(options, (res) => {
            const hash = crypto.createHash('sha256');
            let bytes = 0;
            let text = '';
            res.on('data', (c) => { hash.update(c); bytes += c.length; if (text.length < 4096) text += c.toString('latin1'); });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, sha256: hash.digest('hex'), bytes, text }));
            res.on('error', reject);
        });
        req.on('error', reject);
        if (typeof body === 'function') body(req); else req.end(body);
    });
}

test('an upload is served to a program at once, and after a deployment and a rollback', async (t) => {
    const seen = [];
    const app = http.createServer((req, res) => {
        seen.push(req.headers);
        const file = path.join(projectStore.dataDir(TP, 'web'), 'agent', path.basename(req.url));
        fs.createReadStream(file).on('error', () => { res.writeHead(404); res.end(); }).pipe(res);
    }).listen(0, '127.0.0.1');
    const desk = dashboard().listen(0, '127.0.0.1');
    await Promise.all([once(app, 'listening'), once(desk, 'listening')]);
    runtime.targetForRequest = () => ({ port: app.address().port, proxyKey: 'k' });

    const free = http.createServer().listen(0);
    await once(free, 'listening');
    const port = free.address().port;
    await new Promise((d) => free.close(d));
    const project = { id: 'web', name: 'web', port, runtime: 'node', auth: { method: 'ldap', enabled: true, allowedGroups: [] } };
    projectStore.saveProject(TP, project);
    authStore.writeConfig(TP, { url: 'ldap://dc01.corp.local:389', baseDn: 'DC=corp,DC=local', bindDn: 'CN=svc,DC=corp,DC=local', bindPassword: 'service-secret' });
    const site = siteServer.startSiteFor({ slug: 'acme', tenantPaths: TP, project });
    assert.ok(site, logged.join('\n'));
    if (!site.listening) await once(site, 'listening');
    t.after(() => { for (const s of [app, desk, site]) { s.closeAllConnections(); s.close(); } });

    const api = (method, p, headers, body) => ask(http, { host: '127.0.0.1', port: desk.address().port, method, path: `/api/deploy/projects/web/${p}`, headers }, body);
    const made = JSON.parse((await api('POST', 'access-tokens', { 'content-type': 'application/json' },
        JSON.stringify({ name: 'label-agent-1', prefixes: ['/agent/'] }))).text);
    assert.ok(made.success, JSON.stringify(made));
    const secret = made.secret || made.token.secret;
    // The generated certificate is what a client on the network would trust;
    // here only the connection matters.
    const program = (p, token, extra) => ask(https, { host: '127.0.0.1', port, path: p, rejectUnauthorized: false, headers: Object.assign(token ? { authorization: `Bearer ${token}` } : {}, extra) });

    const chunk = crypto.randomBytes(1024 * 1024);
    const hash = crypto.createHash('sha256');
    for (let i = 0; i < MB; i++) hash.update(chunk);
    const sha256 = hash.digest('hex');
    if (MB > 200) require('../projectFiles').writeSettings(TP, { uploadLimitMb: 4096 });
    const up = await api('PUT', 'files?path=agent/print-agent.exe', { 'content-type': 'application/octet-stream', 'content-length': MB * chunk.length }, async (req) => {
        for (let i = 0; i < MB; i++) if (!req.write(chunk)) await once(req, 'drain');
        req.end();
    });
    assert.strictEqual(up.status, 201, up.text);
    assert.strictEqual(JSON.parse(up.text).file.sha256, sha256);

    const served = async () => {
        const got = await program('/agent/print-agent.exe', secret, { 'x-aegis-client': 'forged' });
        assert.deepStrictEqual([got.status, got.bytes, got.sha256], [200, MB * chunk.length, sha256]);
    };
    await served();
    assert.strictEqual(seen[0]['x-aegis-client'], 'label-agent-1');
    assert.strictEqual(seen[0].authorization, undefined);

    const down = await api('GET', 'files/download?path=agent/print-agent.exe');
    assert.deepStrictEqual([down.status, down.sha256], [200, sha256]);

    // Cancelled while the copy is made: nothing stays behind.
    const projectDir = projectStore.projectDir(TP, 'web');
    const cut = http.get({ host: '127.0.0.1', port: desk.address().port, path: '/api/deploy/projects/web/files/download?path=agent/print-agent.exe' });
    cut.on('error', () => { });
    while (!fs.readdirSync(path.join(projectDir, 'transfers')).length) await new Promise((d) => setTimeout(d, 10));
    cut.destroy();
    const empty = async () => {
        for (let i = 0; i < 300 && fs.readdirSync(path.join(projectDir, 'transfers')).length; i++) await new Promise((d) => setTimeout(d, 100));
        assert.deepStrictEqual(fs.readdirSync(path.join(projectDir, 'transfers')), []);
    };
    await empty();

    const before = seen.length;
    const other = await program('/admin', secret);
    assert.deepStrictEqual([other.status, other.headers.location], [401, undefined]);
    const browser = await program('/agent/print-agent.exe');
    assert.notStrictEqual(browser.status, 200, 'without a token the sign-in still stands');
    assert.strictEqual(seen.length, before, 'nothing refused reached the application');

    // A deployment then a promotion back, as cloner.js does both.
    const currentDir = projectStore.currentDir(TP, 'web');
    for (const [sha, currentSha] of [['aaaaaaa', null], ['bbbbbbb', 'aaaaaaa']]) {
        const built = path.join(projectDir, `built-${sha}`);
        fs.mkdirSync(built);
        fs.writeFileSync(path.join(built, 'version.txt'), sha);
        cloner.publish({ served: built, currentDir, projectDir, currentSha });
        await served();
    }
    cloner.promote({ projectDir, currentDir, sha: 'aaaaaaa', currentSha: 'bbbbbbb' });
    assert.strictEqual(fs.readFileSync(path.join(currentDir, 'version.txt'), 'utf8'), 'aaaaaaa');
    await served();

    const id = made.id || made.token.id;
    assert.strictEqual((await api('DELETE', `access-tokens/${id}`)).status === 404, false);
    assert.strictEqual((await program('/agent/print-agent.exe', secret)).status, 401, 'revoked at the next request');
    assert.ok(!logged.join('\n').includes(secret.slice(4)), 'the token value reached the log');
    await empty();
});
