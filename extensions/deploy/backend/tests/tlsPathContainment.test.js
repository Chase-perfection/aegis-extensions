/**
 * A certificate or key named for a site lives under the folder of the site's
 * own tenant, and nowhere else.
 *
 * The service that reads these files runs as LocalSystem, so a path stored in
 * one tenant's record is the one way that tenant could have the service read the
 * key of another tenant and serve it as its own site's identity. Every case
 * below is that attempt in some shape, made by an administrator of `alpha`
 * against files of `beta`, plus the cases that must keep working.
 *
 * Driven through the routes and the site server rather than through the
 * function that decides, so that this file fails on behaviour, not on a module
 * that does not exist yet. `tlsPath.test.js` tests the function itself.
 *
 * Every refusal is made on a project with no port: a refusal that does not
 * happen must not open a real listener with the key of `beta`.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');
const { execFileSync } = require('child_process');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-tlsconfine-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;
process.env.AEGIS_DEPLOY_ENABLED = '1';
process.env.AEGIS_DEPLOY_POLL_MS = '0';
// A router certificate would let a site count as served securely without its
// own TLS, and the protection route would then skip the path this file tests.
delete process.env.AEGIS_SITES_ROUTER_CERT;
delete process.env.AEGIS_SITES_ROUTER_KEY;

const test = require('node:test');
const assert = require('node:assert');

const routes = require('../routes');
const projectStore = require('../projectStore');
const siteServer = require('../siteServer');
const runtime = require('../runtime');
const ssc = require('../selfSignedCert');
const keyAcl = require('../keyAcl');
const github = require('../github');
github.readRepoFile = async () => null;
github.listRootEntries = async () => [];

// Kept, not dropped: the refusal line of the site server is part of what is
// tested, and it must name no path.
const errors = [];
console.log = () => { };
console.warn = () => { };
console.error = (...args) => { errors.push(args.join(' ')); };

const WIN = process.platform === 'win32';
const TENANTS_ROOT = path.join(DATA_ROOT, 'tenants');
fs.mkdirSync(TENANTS_ROOT, { recursive: true });

function pathsFor(slug) {
    const root = path.join(TENANTS_ROOT, slug);
    return { root, deploy: path.join(root, 'deploy') };
}

const ALPHA = pathsFor('alpha');
const BETA = pathsFor('beta');
fs.mkdirSync(ALPHA.root, { recursive: true });
fs.mkdirSync(BETA.root, { recursive: true });

function collect() {
    const table = new Map();
    const add = (method) => (routePath, ...chain) => table.set(`${method} ${routePath}`, chain);
    const router = {
        get: add('GET'), post: add('POST'), delete: add('DELETE'), put: add('PUT'),
        patch: add('PATCH')
    };
    routes.register(router, {
        requireRole: (role) => (req, res, next) => (req.user && req.user.role === role
            ? next()
            : res.status(403).json({ success: false, error: 'forbidden' })),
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
            headers: {},
            status(code) { this.statusCode = code; return this; },
            set(name, value) { this.headers[name] = value; return this; },
            json(body) { resolve({ status: this.statusCode, body }); return this; },
            send(body) { resolve({ status: this.statusCode, body }); return this; }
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

function request(slug, id, body, role) {
    return {
        body,
        query: {},
        params: { id },
        tenant: { slug },
        tenantPaths: pathsFor(slug),
        user: { email: 'admin@example.test', role: role || 'admin' },
        hostname: 'aegis.test',
        protocol: 'http',
        get: () => 'aegis.test'
    };
}

const TLS_ROUTE = 'POST /api/deploy/projects/:id/tls';
const AUTH_ROUTE = 'POST /api/deploy/projects/:id/auth';
const CERT_ROUTE = 'GET /api/deploy/projects/:id/tls/certificate';

const postTls = (id, body, slug, role) => call(TLS_ROUTE, request(slug || 'alpha', id, body, role));

/* ------------------------------------------------------------------ */
/* fixtures                                                            */
/* ------------------------------------------------------------------ */

// The generated certificate and key of `beta`: the files the attack is after.
const betaSite = { id: 'b-site' };
ssc.ensureFor(BETA, betaSite, { want: true, protectKey: () => { } });
const BETA_CERT = betaSite.tls.certFile;
const BETA_KEY = betaSite.tls.keyFile;
const BETA_CERTS = path.dirname(BETA_KEY);

// A certificate of `alpha`'s own, where the documentation says to put one.
const OWN_DIR = path.join(ALPHA.root, 'deploy', 'own');
const OWN_PAIR = ssc.generate(ssc.hostNames(), ssc.generateCa());
fs.mkdirSync(OWN_DIR, { recursive: true });
const OWN_CERT = path.join(OWN_DIR, 'site.pem');
const OWN_KEY = path.join(OWN_DIR, 'site.key');
fs.writeFileSync(OWN_CERT, OWN_PAIR.cert);
fs.writeFileSync(OWN_KEY, OWN_PAIR.key);

function storeBytes(tenantPaths) {
    return fs.readFileSync(path.join(tenantPaths.root, 'deploy', 'projects.json'));
}

/** A project of `alpha` with no port: nothing listens, the record is what is tested. */
function makeIdle(id, tls, extra) {
    const record = Object.assign({ id, name: id, repoUrl: `https://github.com/example/${id}` }, extra);
    if (tls) record.tls = tls;
    projectStore.saveProject(ALPHA, record);
    return id;
}

/** Status, code, and `projects.json` byte for byte as it was. */
function assertRefused(answer, code, before) {
    assert.strictEqual(answer.status, 400, `expected 400 ${code}, got ${answer.status} ${JSON.stringify(answer.body)}`);
    assert.strictEqual(answer.body.error, code);
    assert.ok(storeBytes(ALPHA).equals(before), 'nothing may be written on a refusal');
}

function junction(target, link) {
    fs.symlinkSync(target, link, 'junction');
}

function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.on('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

function listening(server, ms) {
    return new Promise((resolve) => {
        if (server.listening) return resolve();
        const timer = setTimeout(resolve, ms || 3000);
        server.once('listening', () => { clearTimeout(timer); resolve(); });
    });
}

function fetchPort(client, port, extra) {
    return new Promise((resolve) => {
        const req = client.request(Object.assign({
            host: '127.0.0.1', port, path: '/', agent: false, headers: { connection: 'close' }
        }, extra || {}), (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ ok: true, status: res.statusCode, body: Buffer.concat(chunks) }));
        });
        req.setTimeout(3000, () => req.destroy(new Error('timeout')));
        req.on('error', (e) => resolve({ ok: false, error: e.code || e.message }));
        req.end();
    });
}

/**
 * Every call to `keyAcl.protect`, by the real path it was given. Passed through
 * to the real one unless `protectFails` is set: a key restricted on this
 * machine must still be readable by the account that runs the tests.
 */
const realProtect = keyAcl.protect;
const protectCalls = [];
let protectFails = false;
keyAcl.protect = (file, o) => {
    protectCalls.push(file);
    if (protectFails) {
        throw Object.assign(new Error(`icacls failed on ${file}`), { code: 'key_acl_failed' });
    }
    return realProtect(file, o);
};
function sameFile(a, b) {
    const norm = (p) => (WIN ? fs.realpathSync.native(p).toLowerCase() : fs.realpathSync.native(p));
    try {
        return norm(a) === norm(b);
    } catch (_) {
        return false;
    }
}
const protectedNow = (file) => protectCalls.filter((f) => sameFile(f, file)).length;

const getHttp = (port) => fetchPort(http, port);
const getHttps = (port) => fetchPort(https, port, { rejectUnauthorized: false });

/* ------------------------------------------------------------------ */
/* the route that stores a path                                        */
/* ------------------------------------------------------------------ */

test('T1: the generated key of another tenant is refused', async () => {
    const id = makeIdle('t1');
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: BETA_KEY });
    assertRefused(answer, 'key_path_outside_tenant', before);
});

test('T2: climbing out of the tenant folder with .. is refused', async () => {
    const id = makeIdle('t2');
    const before = storeBytes(ALPHA);
    // Joined by hand: path.join would fold the `..` away before the route saw it.
    const keyFile = [ALPHA.root, 'deploy', '..', '..', 'beta', 'deploy', 'certs', 'b-site.key'].join(path.sep);
    const answer = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile });
    assertRefused(answer, 'key_path_outside_tenant', before);
});

test('T3: a neighbouring folder whose name starts like the tenant is refused', async () => {
    const id = makeIdle('t3');
    const dir = path.join(TENANTS_ROOT, 'alpha2');
    fs.mkdirSync(dir, { recursive: true });
    const certFile = path.join(dir, 'x.pem');
    fs.copyFileSync(OWN_CERT, certFile);
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile, keyFile: OWN_KEY });
    assertRefused(answer, 'cert_path_outside_tenant', before);
});

test('T4: a file outside every tenant is refused, and so is one that does not exist', async () => {
    const id = makeIdle('t4');
    const stray = path.join(DATA_ROOT, 'stray.pem');
    fs.copyFileSync(OWN_CERT, stray);
    const before = storeBytes(ALPHA);
    const present = await postTls(id, { enabled: true, certFile: stray, keyFile: OWN_KEY });
    assertRefused(present, 'cert_path_outside_tenant', before);
    const absent = await postTls(id, { enabled: true, certFile: path.join(DATA_ROOT, 'absent.pem'), keyFile: OWN_KEY });
    assertRefused(absent, 'cert_path_outside_tenant', before);
    assert.deepStrictEqual(absent.body, present.body, 'the answer must not tell whether the file exists');
});

test('T5: a junction under the tenant folder that leads to another tenant is refused', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const id = makeIdle('t5');
    const link = path.join(ALPHA.root, 'deploy', 'lnk');
    junction(BETA_CERTS, link);
    const before = storeBytes(ALPHA);
    const present = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: path.join(link, 'b-site.key') });
    assertRefused(present, 'key_path_outside_tenant', before);
    const absent = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: path.join(link, 'absent.key') });
    assertRefused(absent, 'key_path_outside_tenant', before);
    assert.deepStrictEqual(absent.body, present.body, 'the junction must not tell whether the file exists');
});

test('T6: a file symlink under the tenant folder that leads to another tenant is refused', async (t) => {
    const id = makeIdle('t6');
    const link = path.join(OWN_DIR, 'k.key');
    try {
        fs.symlinkSync(BETA_KEY, link, 'file');
    } catch (e) {
        if (e.code === 'EPERM') return t.skip('symlink needs a privilege: EPERM');
        throw e;
    }
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: link });
    assertRefused(answer, 'key_path_outside_tenant', before);
});

test('T7: a UNC path to another tenant is refused for being outside, not for being UNC', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const id = makeIdle('t7');
    const unc = `\\\\localhost\\${BETA_KEY[0]}$${BETA_KEY.slice(2)}`;
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: unc });
    assertRefused(answer, 'key_path_outside_tenant', before);
});

test('T8: device prefixes and reserved device names are refused as malformed', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const id = makeIdle('t8');
    const bare = ALPHA.root.replace(/^[\\/]+/, '');
    const cases = [
        `\\\\?\\${ALPHA.root}\\x.pem`,
        `\\\\.\\${ALPHA.root}\\x.pem`,
        `\\/?\\${bare}\\x.pem`,
        `/\\.\\${bare}\\x.pem`,
        path.join(OWN_DIR, 'COM1.pem'),
        path.join(ALPHA.root, 'deploy', 'NUL', 'x.pem'),
        path.join(OWN_DIR, 'con .txt'),
        path.join(OWN_DIR, 'CONOUT$')
    ];
    const before = storeBytes(ALPHA);
    for (const certFile of cases) {
        const answer = await postTls(id, { enabled: true, certFile, keyFile: OWN_KEY });
        assert.strictEqual(answer.status, 400, `${certFile}: got ${answer.status}`);
        assert.strictEqual(answer.body.error, 'bad_cert_path', certFile);
        assert.ok(storeBytes(ALPHA).equals(before), certFile);
    }
});

test('T9: a path relative to a drive is refused as malformed', async () => {
    const id = makeIdle('t9');
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: 'C:x.pem', keyFile: OWN_KEY });
    assertRefused(answer, 'bad_cert_path', before);
});

test('T10: an alternate data stream is refused as malformed', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const id = makeIdle('t10');
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: `${OWN_CERT}:flux`, keyFile: OWN_KEY });
    assertRefused(answer, 'bad_cert_path', before);
});

test('T11: the short name of a folder of the tenant is accepted', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const id = makeIdle('t11');
    const dir = path.join(ALPHA.root, 'deploy', 'own-certificates');
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(OWN_CERT, path.join(dir, 'site.pem'));
    fs.copyFileSync(OWN_KEY, path.join(dir, 'site.key'));
    // Asked of the volume at run time: whether a short name exists, and what it
    // is, depends on the volume. Only the last component is kept, so the rest of
    // the path stays the form the tenant folder is known by.
    const out = execFileSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${dir}") do @echo %~sI"`],
        { windowsVerbatimArguments: true, encoding: 'utf8' }).trim();
    const short = path.basename(out);
    if (!short || short.toLowerCase() === path.basename(dir).toLowerCase()) {
        return t.skip('this volume gives no short names');
    }
    const shortDir = path.join(path.dirname(dir), short);
    const answer = await postTls(id, {
        enabled: true, certFile: path.join(shortDir, 'site.pem'), keyFile: path.join(shortDir, 'site.key')
    });
    assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
    assert.strictEqual(projectStore.getProject(ALPHA, id).tls.certFile, path.join(shortDir, 'site.pem'));
});

test('T12: case and slashes do not matter inside the tenant, and do not open another', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const id = makeIdle('t12');
    const shout = (p) => p.toUpperCase().replace(/\\/g, '/');
    const ok = await postTls(id, { enabled: true, certFile: shout(OWN_CERT), keyFile: shout(OWN_KEY) });
    assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));

    const before = storeBytes(ALPHA);
    const refused = await postTls(id, { enabled: true, certFile: shout(OWN_CERT), keyFile: shout(BETA_KEY) });
    assertRefused(refused, 'key_path_outside_tenant', before);
});

test('T13: a certificate of the tenant\'s own is accepted and served over https', async (t) => {
    const port = await freePort();
    const id = makeIdle('t13', null, { port, notices: { inject: false } });
    t.after(() => siteServer.stopSiteFor('alpha', id));
    const current = projectStore.currentDir(ALPHA, id);
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, 'index.html'), 'own certificate');

    const answer = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
    const secure = await getHttps(port);
    assert.strictEqual(secure.ok, true, `expected https to answer, got ${secure.error}`);
    assert.strictEqual(secure.body.toString('utf8'), 'own certificate');
});

test('A6: switching on with a certificate that is not there is refused before anything is saved', async () => {
    const id = makeIdle('a6');
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: path.join(OWN_DIR, 'absent.pem'), keyFile: OWN_KEY });
    assertRefused(answer, 'tls_cert_unreadable', before);
});

test('T24: switching on with one of the two paths left out is refused as malformed', async () => {
    const id = makeIdle('t24');
    const before = storeBytes(ALPHA);
    const noKey = await postTls(id, { enabled: true, certFile: OWN_CERT });
    assertRefused(noKey, 'bad_key_path', before);
    const blankKey = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: '  ' });
    assertRefused(blankKey, 'bad_key_path', before);
    const noCert = await postTls(id, { enabled: true, keyFile: OWN_KEY });
    assertRefused(noCert, 'bad_cert_path', before);
});

test('the download hands out a certificate of the tenant\'s own', async () => {
    const id = makeIdle('dl', { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    const answer = await call(CERT_ROUTE, request('alpha', id));
    assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
    const sent = new (require('crypto').X509Certificate)(answer.body);
    assert.strictEqual(sent.fingerprint256, new (require('crypto').X509Certificate)(OWN_PAIR.cert).fingerprint256);
    assert.ok(!String(answer.body).includes('PRIVATE KEY'));
});

test('T14: switching off with a path of another tenant is refused, not quietly replaced', async () => {
    const id = makeIdle('t14', { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: false, certFile: BETA_CERT, keyFile: OWN_KEY });
    assertRefused(answer, 'cert_path_outside_tenant', before);
});

test('T19: switching off with a certificate that is not there yet, inside the tenant, is accepted', async () => {
    const id = makeIdle('t19', { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    const certFile = path.join(OWN_DIR, 'absent.pem');
    const answer = await postTls(id, { enabled: false, certFile, keyFile: OWN_KEY });
    assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
    assert.deepStrictEqual(projectStore.getProject(ALPHA, id).tls, { enabled: false, certFile, keyFile: OWN_KEY });
});

test('T20: switching off through a junction to another tenant is refused, missing file or not', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const link = path.join(ALPHA.root, 'deploy', 'lnk2');
    junction(BETA_CERTS, link);

    const a = makeIdle('t20a', { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    let before = storeBytes(ALPHA);
    const viaJunction = await postTls(a, { enabled: false, certFile: path.join(link, 'absent.pem'), keyFile: OWN_KEY });
    assertRefused(viaJunction, 'cert_path_outside_tenant', before);

    // A certificate missing inside the tenant must not hide a key that leaves it.
    const b = makeIdle('t20b', { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    before = storeBytes(ALPHA);
    const masked = await postTls(b, {
        enabled: false, certFile: path.join(OWN_DIR, 'absent.pem'), keyFile: path.join(link, 'b-site.key')
    });
    assertRefused(masked, 'key_path_outside_tenant', before);
});

test('T21: a hard link under the tenant folder to the key of another tenant is refused', async (t) => {
    const id = makeIdle('t21');
    const link = path.join(OWN_DIR, 'h.key');
    try {
        if (!fs.existsSync(link)) fs.linkSync(BETA_KEY, link);
    } catch (e) {
        return t.skip(`this volume made no hard link: ${e.code}`);
    }
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: link });
    assertRefused(answer, 'key_path_outside_tenant', before);
});

test('T21b: an oversized certificate does not hide a key that is a hard link to another tenant', async (t) => {
    const link = path.join(OWN_DIR, 'h.key');
    try {
        if (!fs.existsSync(link)) fs.linkSync(BETA_KEY, link);
    } catch (e) {
        return t.skip(`this volume made no hard link: ${e.code}`);
    }
    const big = path.join(OWN_DIR, 'big.pem');
    fs.writeFileSync(big, Buffer.alloc(1024 * 1024 + 1, 0x41));

    const id = makeIdle('t21b');
    let before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: big, keyFile: link });
    assertRefused(answer, 'key_path_outside_tenant', before);

    // And through the protection route, which switches a stored pair back on.
    const off = makeIdle('t21c', { enabled: false, certFile: big, keyFile: link });
    before = storeBytes(ALPHA);
    const auth = await call(AUTH_ROUTE, request('alpha', off, { method: 'ldap', allowedGroups: ['Ops'] }));
    assertRefused(auth, 'tls_path_outside_tenant', before);
});

test('T22: a file in a folder the site\'s own process can write is refused', async () => {
    const id = makeIdle('t22');
    const dataDir = projectStore.dataDir(ALPHA, 'p1');
    const homeDir = runtime.homeDirFor(projectStore.currentDir(ALPHA, 'p1'), 3001);
    for (const dir of [dataDir, homeDir]) {
        fs.mkdirSync(dir, { recursive: true });
        fs.copyFileSync(OWN_CERT, path.join(dir, 'own.pem'));
        fs.copyFileSync(OWN_KEY, path.join(dir, 'own.key'));
        const before = storeBytes(ALPHA);
        const answer = await postTls(id, {
            enabled: true, certFile: path.join(dir, 'own.pem'), keyFile: OWN_KEY
        });
        assertRefused(answer, 'cert_path_outside_tenant', before);
    }
});

test('T23: a junction to a folder the site\'s own process can write is refused', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const id = makeIdle('t23');
    const dataDir = projectStore.dataDir(ALPHA, 'p1');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.copyFileSync(OWN_CERT, path.join(dataDir, 'own.pem'));
    const link = path.join(ALPHA.root, 'deploy', 'lnk3');
    junction(dataDir, link);
    const before = storeBytes(ALPHA);
    const answer = await postTls(id, { enabled: true, certFile: path.join(link, 'own.pem'), keyFile: OWN_KEY });
    assertRefused(answer, 'cert_path_outside_tenant', before);
});

/* ------------------------------------------------------------------ */
/* the protection route                                                */
/* ------------------------------------------------------------------ */

test('A13: protecting a site whose stored pair is another tenant\'s is refused before anything is saved', async () => {
    const id = makeIdle('a13', { enabled: false, certFile: BETA_CERT, keyFile: BETA_KEY });
    const before = storeBytes(ALPHA);
    const answer = await call(AUTH_ROUTE, request('alpha', id, { method: 'ldap', allowedGroups: ['Ops'] }));
    assertRefused(answer, 'tls_path_outside_tenant', before);
});

/* ------------------------------------------------------------------ */
/* reading: sites already stored, and the download                     */
/* ------------------------------------------------------------------ */

const A8 = (id) => `[Deploy] alpha: ${id} HTTPS certificate outside the tenant folder, site not started`;

test('T15: a stored pair of another tenant keeps the site down, the rest of the tenant up', async (t) => {
    // (a) HTTPS on, with the pair of `beta`.
    const portA = await freePort();
    makeIdle('t15a', { enabled: true, certFile: BETA_CERT, keyFile: BETA_KEY }, { port: portA });
    t.after(() => siteServer.stopSiteFor('alpha', 't15a'));
    // (b) protected, HTTPS switched off on the same pair: switching it back on
    // at start-up must not be the way round the check.
    const portB = await freePort();
    makeIdle('t15b', { enabled: false, certFile: BETA_CERT, keyFile: BETA_KEY },
        { port: portB, auth: { method: 'ldap', enabled: true, allowedGroups: ['Ops'] } });
    t.after(() => siteServer.stopSiteFor('alpha', 't15b'));
    // (c) a plain site of the same tenant.
    const portC = await freePort();
    makeIdle('t15c', null, { port: portC, notices: { inject: false } });
    t.after(() => siteServer.stopSiteFor('alpha', 't15c'));
    const current = projectStore.currentDir(ALPHA, 't15c');
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, 'index.html'), 'still served');

    for (const [id, port] of [['t15a', portA], ['t15b', portB]]) {
        const before = storeBytes(ALPHA);
        errors.length = 0;
        const server = siteServer.startSiteFor({
            slug: 'alpha', tenantPaths: ALPHA, project: projectStore.getProject(ALPHA, id)
        });
        assert.strictEqual(server, null, `${id} must not start`);
        assert.strictEqual(errors.filter((l) => l === A8(id)).length, 1, `${id}: ${JSON.stringify(errors)}`);
        assert.ok(errors.every((l) => !l.includes(BETA.root) && !l.includes('b-site')),
            `no path in the log: ${JSON.stringify(errors)}`);
        assert.ok(storeBytes(ALPHA).equals(before), `${id}: the record is left as it was`);
        assert.strictEqual((await getHttp(port)).ok, false, `${id}: nothing in clear`);
        assert.strictEqual((await getHttps(port)).ok, false, `${id}: nothing encrypted`);
    }

    const plain = siteServer.startSiteFor({
        slug: 'alpha', tenantPaths: ALPHA, project: projectStore.getProject(ALPHA, 't15c')
    });
    assert.ok(plain, 'another site of the same tenant starts');
    await listening(plain);
    assert.strictEqual(siteServer.isServing('alpha', 't15c'), true);
    const served = await getHttp(portC);
    assert.strictEqual(served.ok, true, `expected the plain site to answer, got ${served.error}`);
    assert.strictEqual(served.body.toString('utf8'), 'still served');

    const download = await call(CERT_ROUTE, request('alpha', 't15a'));
    assert.strictEqual(download.status, 404);
    assert.strictEqual(download.body.error, 'no_certificate');
});

/* ------------------------------------------------------------------ */
/* roles                                                               */
/* ------------------------------------------------------------------ */

test('T16: a member is refused, and an admin of another tenant does not find the site', async () => {
    const id = makeIdle('t16', { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    const before = storeBytes(ALPHA);

    const member = await postTls(id, { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY }, 'alpha', 'user');
    assert.strictEqual(member.status, 403);

    const other = await postTls(id, { enabled: false, certFile: '', keyFile: '' }, 'beta');
    assert.strictEqual(other.status, 404);
    assert.strictEqual(other.body.error, 'unknown_project');

    const download = await call(CERT_ROUTE, request('beta', id));
    assert.strictEqual(download.status, 404);
    assert.ok(storeBytes(ALPHA).equals(before));
});

/* ------------------------------------------------------------------ */
/* the key of the tenant's own, once accepted                          */
/* ------------------------------------------------------------------ */

/** A pair of `alpha`'s own in a folder of its own, written fresh: it inherits the folder's ACL. */
function ownPair(name) {
    const dir = path.join(ALPHA.root, 'deploy', name);
    fs.mkdirSync(dir, { recursive: true });
    const certFile = path.join(dir, 'site.pem');
    const keyFile = path.join(dir, 'site.key');
    fs.writeFileSync(certFile, OWN_PAIR.cert);
    fs.writeFileSync(keyFile, OWN_PAIR.key);
    return { dir, certFile, keyFile };
}

test('a key of the tenant\'s own is restricted to the service when it is saved', async () => {
    const own = ownPair('own-acl');

    protectCalls.length = 0;
    const on = await postTls(makeIdle('acl-on'), { enabled: true, certFile: own.certFile, keyFile: own.keyFile });
    assert.strictEqual(on.status, 200, JSON.stringify(on.body));
    assert.strictEqual(protectedNow(own.keyFile), 1, 'the key is restricted once');
    assert.strictEqual(protectedNow(own.certFile), 0, 'a certificate is public and left as it is');
    if (WIN) {
        // `(I)` marks an entry inherited from the folder. None may be left on
        // the key.
        const acl = execFileSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [own.keyFile], { encoding: 'utf8' });
        assert.ok(!acl.includes('(I)'), `the key still inherits: ${acl}`);
    }

    // Saved with HTTPS off: named, so restricted all the same.
    const again = ownPair('own-acl-off');
    protectCalls.length = 0;
    const off = await postTls(makeIdle('acl-off'), { enabled: false, certFile: again.certFile, keyFile: again.keyFile });
    assert.strictEqual(off.status, 200, JSON.stringify(off.body));
    assert.strictEqual(protectedNow(again.keyFile), 1);

    // A key not there yet: accepted with HTTPS off, and nothing to restrict.
    protectCalls.length = 0;
    const missing = await postTls(makeIdle('acl-missing'), {
        enabled: false, certFile: again.certFile, keyFile: path.join(again.dir, 'absent.key')
    });
    assert.strictEqual(missing.status, 200, JSON.stringify(missing.body));
    assert.strictEqual(protectCalls.length, 0);
});

test('the protection route restricts a stored key of the tenant\'s own when it switches HTTPS on', async () => {
    const own = ownPair('own-acl-auth');
    const id = makeIdle('acl-auth', { enabled: false, certFile: own.certFile, keyFile: own.keyFile });
    protectCalls.length = 0;
    await call(AUTH_ROUTE, request('alpha', id, { method: 'ldap', allowedGroups: ['Ops'] }));
    assert.strictEqual(protectedNow(own.keyFile), 1);
});

test('a key that cannot be restricted is refused, and nothing is saved', async (t) => {
    protectFails = true;
    t.after(() => { protectFails = false; });
    const own = ownPair('own-acl-fail');
    errors.length = 0;

    let id = makeIdle('acl-fail-on');
    let before = storeBytes(ALPHA);
    assertRefused(await postTls(id, { enabled: true, certFile: own.certFile, keyFile: own.keyFile }),
        'tls_key_protect_failed', before);

    id = makeIdle('acl-fail-off');
    before = storeBytes(ALPHA);
    assertRefused(await postTls(id, { enabled: false, certFile: own.certFile, keyFile: own.keyFile }),
        'tls_key_protect_failed', before);

    id = makeIdle('acl-fail-auth', { enabled: false, certFile: own.certFile, keyFile: own.keyFile });
    before = storeBytes(ALPHA);
    assertRefused(await call(AUTH_ROUTE, request('alpha', id, { method: 'ldap', allowedGroups: ['Ops'] })),
        'tls_key_protect_failed', before);

    assert.ok(errors.every((l) => !l.includes(own.dir)), `no path in the log: ${JSON.stringify(errors)}`);
});

test('a protected site whose own key cannot be restricted stays down at start, in clear as in TLS', async (t) => {
    protectFails = true;
    t.after(() => { protectFails = false; });
    const own = ownPair('own-acl-start');
    const port = await freePort();
    const id = makeIdle('acl-start', { enabled: false, certFile: own.certFile, keyFile: own.keyFile },
        { port, auth: { method: 'ldap', enabled: true, allowedGroups: ['Ops'] }, notices: { inject: false } });
    t.after(() => siteServer.stopSiteFor('alpha', id));
    const current = projectStore.currentDir(ALPHA, id);
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, 'index.html'), 'must not be served');

    const before = storeBytes(ALPHA);
    errors.length = 0;
    const server = siteServer.startSiteFor({ slug: 'alpha', tenantPaths: ALPHA, project: projectStore.getProject(ALPHA, id) });
    assert.strictEqual(server, null, 'the site must not start');
    assert.ok(storeBytes(ALPHA).equals(before), 'the record is left as it was');
    assert.ok(errors.some((l) => l.includes(id)), JSON.stringify(errors));
    assert.ok(errors.every((l) => !l.includes(own.dir)), `no path in the log: ${JSON.stringify(errors)}`);
    assert.strictEqual((await getHttp(port)).ok, false, 'nothing in clear');
    assert.strictEqual((await getHttps(port)).ok, false, 'nothing encrypted');
});

test('a key refused for its place is never restricted', async () => {
    protectCalls.length = 0;
    await postTls(makeIdle('acl-beta'), { enabled: true, certFile: OWN_CERT, keyFile: BETA_KEY });
    await postTls(makeIdle('acl-beta-off'), { enabled: false, certFile: OWN_CERT, keyFile: BETA_KEY });
    const link = path.join(OWN_DIR, 'h.key');
    if (fs.existsSync(link)) {
        await postTls(makeIdle('acl-link'), { enabled: true, certFile: OWN_CERT, keyFile: link });
        await postTls(makeIdle('acl-link-off'), { enabled: false, certFile: OWN_CERT, keyFile: link });
    }
    assert.strictEqual(protectedNow(BETA_KEY), 0, 'the ACL of another tenant\'s key is never rewritten');
});

/* ------------------------------------------------------------------ */
/* a generated pair someone else linked to                             */
/* ------------------------------------------------------------------ */

test('a hard link set on a generated pair does not survive saving HTTPS with both fields empty', async (t) => {
    const id = makeIdle('relink');
    const first = await postTls(id, { enabled: true });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    const { certFile, keyFile } = projectStore.getProject(ALPHA, id).tls;
    const oldCert = fs.readFileSync(certFile);
    const oldKey = fs.readFileSync(keyFile);

    // Where a site of another tenant writes: its own data folder.
    const trap = projectStore.dataDir(BETA, 'p9');
    fs.mkdirSync(trap, { recursive: true });
    try {
        fs.linkSync(certFile, path.join(trap, 'c.crt'));
        fs.linkSync(keyFile, path.join(trap, 'k.key'));
    } catch (e) {
        return t.skip(`this volume made no hard link: ${e.code}`);
    }

    const again = await postTls(id, { enabled: true });
    assert.strictEqual(again.status, 200, JSON.stringify(again.body));
    const tls = projectStore.getProject(ALPHA, id).tls;
    assert.strictEqual(tls.generated, true);
    for (const f of [tls.certFile, tls.keyFile]) {
        assert.strictEqual(fs.statSync(f).nlink, 1, `${path.basename(f)} has one name again`);
    }
    assert.ok(!fs.readFileSync(tls.keyFile).equals(oldKey), 'a new key is made');
    assert.ok(fs.readFileSync(path.join(trap, 'k.key')).equals(oldKey), 'the link keeps the old key only');
    assert.ok(fs.readFileSync(path.join(trap, 'c.crt')).equals(oldCert), 'the link keeps the old certificate only');
});

/* ------------------------------------------------------------------ */
/* names Windows would rewrite, and links that lead nowhere            */
/* ------------------------------------------------------------------ */

test('a path component ending in a dot or a space is refused as malformed', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const cases = [
        path.join(ALPHA.root, 'deploy', 'sites.', 'p1', 'data', 'absent.pem'),
        path.join(ALPHA.root, 'deploy', 'own ', 'site.pem'),
        path.join(OWN_DIR, '...', 'site.pem')
    ];
    for (const enabled of [true, false]) {
        const id = makeIdle(`dots-${enabled}`);
        for (const certFile of cases) {
            const before = storeBytes(ALPHA);
            const answer = await postTls(id, { enabled, certFile, keyFile: OWN_KEY });
            assert.strictEqual(answer.status, 400, `${enabled} ${certFile}: got ${answer.status} ${JSON.stringify(answer.body)}`);
            assert.strictEqual(answer.body.error, 'bad_cert_path', certFile);
            assert.ok(storeBytes(ALPHA).equals(before), certFile);
        }
    }
});

test('a junction that leads nowhere, named as the file itself, is refused as outside', async (t) => {
    if (!WIN) return t.skip('win32 path semantics');
    const link = path.join(OWN_DIR, 'dangling.key');
    junction(path.join(BETA.root, 'deploy', 'not-there'), link);
    const id = makeIdle('dangling', { enabled: true, certFile: OWN_CERT, keyFile: OWN_KEY });
    for (const enabled of [false, true]) {
        const before = storeBytes(ALPHA);
        const answer = await postTls(id, { enabled, certFile: OWN_CERT, keyFile: link });
        assertRefused(answer, 'key_path_outside_tenant', before);
    }
});

/* ------------------------------------------------------------------ */
/* every start of a site                                               */
/* ------------------------------------------------------------------ */

/** A site of `alpha` with a port and a page, started through the site server. */
async function startedSite(t, id, tls, extra) {
    const port = await freePort();
    makeIdle(id, tls, Object.assign({ port, notices: { inject: false } }, extra));
    t.after(() => siteServer.stopSiteFor('alpha', id));
    const current = projectStore.currentDir(ALPHA, id);
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, 'index.html'), `site ${id}`);
    const server = siteServer.startSiteFor({ slug: 'alpha', tenantPaths: ALPHA, project: projectStore.getProject(ALPHA, id) });
    if (server) await listening(server);
    return { port, server };
}

test('a key of the tenant\'s own is restricted again every time its site starts', async (t) => {
    // Written after it was saved, as a renewal does, or saved before keys were
    // restricted: either way the file on disk inherits the folder's ACL.
    const own = ownPair('own-acl-restart');
    protectCalls.length = 0;
    const { port, server } = await startedSite(t, 'acl-restart', { enabled: true, certFile: own.certFile, keyFile: own.keyFile });
    assert.ok(server, 'the site starts');
    assert.strictEqual(protectedNow(own.keyFile), 1, 'the key is restricted at start');
    assert.strictEqual(protectedNow(own.certFile), 0);
    const secure = await getHttps(port);
    assert.strictEqual(secure.ok, true, `expected https to answer, got ${secure.error}`);
    if (WIN) {
        const acl = execFileSync(path.join(process.env.SystemRoot, 'System32', 'icacls.exe'), [own.keyFile], { encoding: 'utf8' });
        assert.ok(!acl.includes('(I)'), `the key still inherits: ${acl}`);
    }
});

test('a site whose own key cannot be restricted at start stays down, protected or not', async (t) => {
    protectFails = true;
    t.after(() => { protectFails = false; });
    const own = ownPair('own-acl-restart-fail');
    const tls = { enabled: true, certFile: own.certFile, keyFile: own.keyFile };
    for (const [id, extra] of [
        ['acl-restart-fail-gated', { auth: { method: 'ldap', enabled: true, allowedGroups: ['Ops'] } }],
        ['acl-restart-fail-open', {}]
    ]) {
        errors.length = 0;
        const { port, server } = await startedSite(t, id, tls, extra);
        assert.strictEqual(server, null, `${id} must not start`);
        assert.ok(errors.some((l) => l.includes(id)), JSON.stringify(errors));
        assert.ok(errors.every((l) => !l.includes(own.dir)), `no path in the log: ${JSON.stringify(errors)}`);
        assert.strictEqual((await getHttp(port)).ok, false, `${id}: nothing in clear`);
        assert.strictEqual((await getHttps(port)).ok, false, `${id}: nothing encrypted`);
    }
});

test('a generated pair that gained a hard link is made again when its site starts', async (t) => {
    const id = 'relink-start';
    makeIdle(id);
    const first = await postTls(id, { enabled: true });
    assert.strictEqual(first.status, 200, JSON.stringify(first.body));
    const { certFile, keyFile } = projectStore.getProject(ALPHA, id).tls;
    const oldKey = fs.readFileSync(keyFile);
    const trap = projectStore.dataDir(BETA, 'p8');
    fs.mkdirSync(trap, { recursive: true });
    try {
        fs.linkSync(certFile, path.join(trap, 'c.crt'));
        fs.linkSync(keyFile, path.join(trap, 'k.key'));
    } catch (e) {
        return t.skip(`this volume made no hard link: ${e.code}`);
    }

    const port = await freePort();
    const record = Object.assign(projectStore.getProject(ALPHA, id), { port, notices: { inject: false } });
    projectStore.saveProject(ALPHA, record);
    t.after(() => siteServer.stopSiteFor('alpha', id));
    const current = projectStore.currentDir(ALPHA, id);
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, 'index.html'), 'made again');
    const server = siteServer.startSiteFor({ slug: 'alpha', tenantPaths: ALPHA, project: projectStore.getProject(ALPHA, id) });
    assert.ok(server, 'the site starts on a new pair');
    await listening(server);
    const tls = projectStore.getProject(ALPHA, id).tls;
    assert.deepStrictEqual([tls.certFile, tls.keyFile, tls.generated], [certFile, keyFile, true]);
    for (const f of [certFile, keyFile]) assert.strictEqual(fs.statSync(f).nlink, 1, path.basename(f));
    assert.ok(!fs.readFileSync(keyFile).equals(oldKey), 'a new key is made');
    assert.ok(fs.readFileSync(path.join(trap, 'k.key')).equals(oldKey), 'the link keeps the old key only');
    const secure = await getHttps(port);
    assert.strictEqual(secure.ok, true, `expected https to answer, got ${secure.error}`);
});

/* ------------------------------------------------------------------ */
/* what is restricted, and when                                        */
/* ------------------------------------------------------------------ */

test('a file named as the key that is not a private key is never restricted', async () => {
    const dir = path.join(ALPHA.root, 'deploy', 'own-notkey');
    fs.mkdirSync(dir, { recursive: true });
    const notKey = path.join(dir, 'settings.key');
    fs.writeFileSync(notKey, '{"not":"a key"}');
    protectCalls.length = 0;
    const off = await postTls(makeIdle('notkey-off'), { enabled: false, certFile: OWN_CERT, keyFile: notKey });
    assert.strictEqual(off.status, 200, JSON.stringify(off.body));
    const on = await postTls(makeIdle('notkey-on'), { enabled: true, certFile: OWN_CERT, keyFile: notKey });
    assert.strictEqual(on.status, 400, JSON.stringify(on.body));
    assert.strictEqual(on.body.error, 'tls_cert_unreadable');
    assert.strictEqual(protectedNow(notKey), 0);
});

test('switching off with no path sent restricts the key the record already names', async () => {
    const own = ownPair('own-acl-off-stored');
    const id = makeIdle('acl-off-stored', { enabled: true, certFile: own.certFile, keyFile: own.keyFile });
    protectCalls.length = 0;
    const off = await postTls(id, { enabled: false });
    assert.strictEqual(off.status, 200, JSON.stringify(off.body));
    assert.strictEqual(protectedNow(own.keyFile), 1);

    // A stored key refused for its place is left alone, and switching off still works.
    const legacy = makeIdle('acl-off-legacy', { enabled: true, certFile: BETA_CERT, keyFile: BETA_KEY });
    protectCalls.length = 0;
    const legacyOff = await postTls(legacy, { enabled: false });
    assert.strictEqual(legacyOff.status, 200, JSON.stringify(legacyOff.body));
    assert.strictEqual(protectedNow(BETA_KEY), 0);
});

test('a protected site whose certificate cannot be made stays down, never in clear', async (t) => {
    protectFails = true;
    t.after(() => { protectFails = false; });
    // A tenant of its own: no authority yet, so making one fails as well.
    const GAMMA = pathsFor('gamma');
    fs.mkdirSync(GAMMA.root, { recursive: true });
    const port = await freePort();
    const id = 'gen-fail';
    projectStore.saveProject(GAMMA, {
        id, name: id, repoUrl: 'https://github.com/example/x', port, notices: { inject: false },
        auth: { method: 'ldap', enabled: true, allowedGroups: ['Ops'] }
    });
    t.after(() => siteServer.stopSiteFor('gamma', id));
    const current = projectStore.currentDir(GAMMA, id);
    fs.mkdirSync(current, { recursive: true });
    fs.writeFileSync(path.join(current, 'index.html'), 'must not be served');
    errors.length = 0;
    const server = siteServer.startSiteFor({ slug: 'gamma', tenantPaths: GAMMA, project: projectStore.getProject(GAMMA, id) });
    assert.strictEqual(server, null, 'the site must not start');
    assert.ok(errors.some((l) => l.includes(id)), JSON.stringify(errors));
    assert.strictEqual((await getHttp(port)).ok, false, 'nothing in clear');
    assert.strictEqual((await getHttps(port)).ok, false, 'nothing encrypted');
});
