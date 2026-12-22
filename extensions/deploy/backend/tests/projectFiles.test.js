/**
 * Files in a project's data folder: the path rules, the upload limit, the
 * database guard, and the routes that put them behind a tenant administrator
 * and into the activity ledger.
 *
 * The routes are driven through a recording router, as authMethodRoute.test.js
 * does; an upload is a Readable carrying the headers a real request would.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-files-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';

const test = require('node:test');
const assert = require('node:assert');

const routes = require('../routes');
const projectStore = require('../projectStore');
const projectFiles = require('../projectFiles');
const runtime = require('../runtime');

console.log = () => {};
console.error = () => {};

const TENANTS_ROOT = path.join(DATA_ROOT, 'tenants');
fs.mkdirSync(TENANTS_ROOT, { recursive: true });
function pathsFor(slug) {
    const root = path.join(TENANTS_ROOT, slug);
    return { root, deploy: path.join(root, 'deploy') };
}
const TP = pathsFor('acme');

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

// After register: a project on disk at register time gets its site server started.
projectStore.saveProject(TP, { id: 'web', port: 3091, name: 'web' });
const DATA = projectStore.ensureDataDir(TP, 'web');

function call(key, req) {
    const chain = table.get(key);
    assert.ok(chain, `${key} is not mounted`);
    return new Promise((resolve, reject) => {
        const res = {
            statusCode: 200, headersSent: false, headers: {},
            status(code) { this.statusCode = code; return this; },
            setHeader(n, v) { this.headers[n] = v; },
            json(body) { this.headersSent = true; resolve({ status: this.statusCode, body, headers: this.headers }); return this; }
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

function request({ query, body, bytes, role, length }) {
    const req = bytes === undefined ? {} : Readable.from([bytes]);
    return Object.assign(req, {
        body, query: query || {}, params: { id: 'web' },
        headers: bytes === undefined ? {} : { 'content-length': String(length === undefined ? bytes.length : length), 'content-type': 'application/octet-stream' },
        tenant: { slug: 'acme' }, tenantPaths: TP,
        user: { email: 'ops@acme.test', role: role || 'admin' }
    });
}

const LIST = 'GET /api/deploy/projects/:id/files';
const PUT = 'PUT /api/deploy/projects/:id/files';
const DEL = 'DELETE /api/deploy/projects/:id/files';

test('paths stay inside data/: traversal, absolute, drive, stream and hidden names are refused', () => {
    for (const p of ['..', '../x', 'a/../b', '/etc/passwd', 'C:/x', 'C:', 'a\\b', 'x.txt:stream', '.hidden', 'a//b', 'a/', 'trailing.', 'a/b/c/d/e/f/g/h/i']) {
        assert.throws(() => projectFiles.segmentsOf(p), { code: 'bad_path' }, p);
    }
    assert.deepStrictEqual(projectFiles.segmentsOf('agent/print-agent 1.2.exe'), ['agent', 'print-agent 1.2.exe']);
    assert.deepStrictEqual(projectFiles.segmentsOf(''), []);
    assert.throws(() => projectFiles.segmentsOf(['a', 'b']), { code: 'bad_path' });
});

test('a link inside data/ is never followed', async (t) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-outside-'));
    const link = path.join(DATA, 'escape');
    try {
        fs.symlinkSync(outside, link, 'junction');
    } catch (e) {
        t.skip(`cannot create a junction here: ${e.code}`);
        return;
    }
    try {
        assert.throws(() => projectFiles.resolve(TP, 'web', 'escape/x.txt'), { code: 'bad_path' });
        await assert.rejects(projectFiles.list(TP, 'web', 'escape'), { code: 'bad_path' });
        assert.strictEqual((await projectFiles.list(TP, 'web', '')).entries.find((e) => e.name === 'escape').type, 'link');
    } finally {
        fs.rmSync(link, { recursive: false, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

test('upload into a new subfolder, list it, refuse an overwrite without replace, then replace', async () => {
    const bytes = Buffer.from('MZ fake executable');
    const up = await call(PUT, request({ query: { path: 'agent/print-agent.exe' }, bytes }));
    assert.strictEqual(up.status, 201, JSON.stringify(up.body));
    assert.strictEqual(up.body.file.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
    assert.strictEqual(fs.readFileSync(path.join(DATA, 'agent', 'print-agent.exe'), 'utf8'), 'MZ fake executable');

    const listed = await call(LIST, request({ query: { path: 'agent' } }));
    assert.deepStrictEqual(listed.body.entries.map((e) => [e.name, e.type, e.bytes]), [['print-agent.exe', 'file', bytes.length]]);
    const top = await call(LIST, request({ query: {} }));
    assert.strictEqual(top.body.entries[0].type, 'folder');

    const again = await call(PUT, request({ query: { path: 'agent/print-agent.exe' }, bytes: Buffer.from('v2') }));
    assert.deepStrictEqual([again.status, again.body.error], [409, 'file_exists']);
    const replaced = await call(PUT, request({ query: { path: 'agent/print-agent.exe', replace: '1' }, bytes: Buffer.from('v2') }));
    assert.strictEqual(replaced.status, 200);
    assert.strictEqual(replaced.body.file.replaced, true);
    assert.strictEqual(fs.readFileSync(path.join(DATA, 'agent', 'print-agent.exe'), 'utf8'), 'v2');
    assert.ok(!fs.readdirSync(path.join(DATA, 'agent')).some((n) => n.startsWith('.aegis-upload-')), 'no temporary file left');
});

test('a file over the tenant limit is refused before it is written, and while streaming', async () => {
    projectFiles.writeSettings(TP, { uploadLimitMb: 1 });
    try {
        const declared = await call(PUT, request({ query: { path: 'big.bin' }, bytes: Buffer.alloc(10), length: 2 * 1024 * 1024 }));
        assert.deepStrictEqual([declared.status, declared.body.error], [413, 'too_large']);
        const lying = await call(PUT, request({ query: { path: 'big.bin' }, bytes: Buffer.alloc(1024 * 1024 + 1), length: 10 }));
        assert.deepStrictEqual([lying.status, lying.body.error], [413, 'too_large']);
        assert.ok(!fs.existsSync(path.join(DATA, 'big.bin')));
        assert.ok(!fs.readdirSync(DATA).some((n) => n.startsWith('.aegis-upload-')));
    } finally {
        projectFiles.writeSettings(TP, { uploadLimitMb: projectFiles.DEFAULT_LIMIT_MB });
    }
    assert.throws(() => projectFiles.writeSettings(TP, { uploadLimitMb: 0 }), { code: 'bad_upload_limit' });
});

test('the database file cannot be replaced or deleted while the process runs', async (t) => {
    fs.writeFileSync(path.join(DATA, 'app.db'), 'sqlite');
    const real = runtime.isRunning;
    runtime.isRunning = () => true;
    t.after(() => { runtime.isRunning = real; });
    const put = await call(PUT, request({ query: { path: 'app.db', replace: '1' }, bytes: Buffer.from('x') }));
    assert.deepStrictEqual([put.status, put.body.error], [409, 'db_in_use']);
    const wal = await call(PUT, request({ query: { path: 'APP.DB-wal' }, bytes: Buffer.from('x') }));
    assert.deepStrictEqual([wal.status, wal.body.error], [409, 'db_in_use']);
    const del = await call(DEL, request({ query: { path: 'app.db' } }));
    assert.deepStrictEqual([del.status, del.body.error], [409, 'db_in_use']);
    runtime.isRunning = () => false;
    const ok = await call(DEL, request({ query: { path: 'app.db' } }));
    assert.strictEqual(ok.status, 200);
});

test('refused paths at the routes, and a user who is not a tenant administrator gets nothing', async () => {
    const bad = await call(PUT, request({ query: { path: '../escape.txt' }, bytes: Buffer.from('x') }));
    assert.deepStrictEqual([bad.status, bad.body.error], [400, 'bad_path']);
    assert.ok(!fs.existsSync(path.join(DATA, '..', 'escape.txt')));
    for (const key of [LIST, PUT, DEL, 'GET /api/deploy/projects/:id/files/download', 'GET /api/deploy/files/settings', 'PUT /api/deploy/files/settings']) {
        const r = await call(key, request({ query: { path: 'x' }, bytes: Buffer.from('x'), role: 'viewer' }));
        assert.strictEqual(r.status, 403, key);
    }
});

test('upload, replace and delete reach the ledger with the path, size and SHA-256', async () => {
    activity.length = 0;
    await call(PUT, request({ query: { path: 'seed/data.json' }, bytes: Buffer.from('{}') }));
    await call(PUT, request({ query: { path: 'seed/data.json', replace: '1' }, bytes: Buffer.from('[]') }));
    const del = await call(DEL, request({ query: { path: 'seed/data.json' } }));
    assert.strictEqual(del.status, 200);
    assert.deepStrictEqual(activity.map((a) => a.key), ['deploy.file.upload', 'deploy.file.replace', 'deploy.file.delete']);
    for (const a of activity) {
        assert.strictEqual(a.meta.path, 'seed/data.json');
        assert.match(a.meta.sha256, /^[0-9a-f]{64}$/);
        assert.strictEqual(a.meta.bytes, 2);
    }
});
