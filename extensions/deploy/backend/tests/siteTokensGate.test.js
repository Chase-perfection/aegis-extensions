/**
 * Program access tokens at the gate and through the proxy.
 *
 * `siteTokens.test.js` owns the store. These tests answer the questions of the
 * acceptance list: does a token on an allowed prefix reach the application,
 * named by `X-Aegis-Client`, and is everything else refused before anything is
 * proxied. The proxy half starts a real listener, as deployProxyIdentity does,
 * because what Node sends is only observable from the receiving end.
 *
 * `AEGIS_DATA_ROOT` is set before anything is required, so `machineStore`
 * keeps its key in a temporary folder instead of C:\ProgramData\Aegis.
 */

'use strict';

const os = require('os');
const fs = require('fs');
const path = require('path');

const DATA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-deploy-tokens-'));
process.env.AEGIS_DATA_ROOT = DATA_ROOT;

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { Readable, Writable } = require('stream');

const siteAuth = require('../siteAuth');
const siteTokens = require('../siteTokens');
const authStore = require('../authStore');
const projectStore = require('../projectStore');
const siteServer = require('../siteServer');

const logged = [];
console.log = (...a) => logged.push(a.join(' '));
console.warn = (...a) => logged.push(a.join(' '));
console.error = (...a) => logged.push(a.join(' '));

const GOOD_CONFIG = {
    url: 'ldap://dc01.corp.local:389',
    baseDn: 'DC=corp,DC=local',
    bindDn: 'CN=svc,DC=corp,DC=local',
    bindPassword: 'service-secret'
};

function seed(slug, projectId) {
    const tenantPaths = { root: fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-tenant-')) };
    projectStore.saveProject(tenantPaths, { id: projectId, port: 3081, name: projectId, auth: { enabled: true, allowedGroups: [] } });
    authStore.writeConfig(tenantPaths, GOOD_CONFIG);
    siteAuth.invalidate(slug, projectId);
    siteAuth.dropFailures(slug, projectId);
    return tenantPaths;
}

function ctxFor(slug, tenantPaths, projectId) {
    return { slug, tenantPaths, project: { id: projectId, name: projectId }, runtime: 'node', root: DATA_ROOT };
}

function fakeReq(method, url, o = {}) {
    const req = Readable.from([]);
    req.method = method;
    req.url = url;
    req.headers = Object.assign({}, o.headers);
    req.socket = { remoteAddress: o.ip || '10.0.0.1' };
    if (o.secure !== false) req.socket.encrypted = true;
    return req;
}

function fakeRes() {
    const res = { statusCode: 0, headers: {}, body: '', headersSent: false };
    res.writeHead = (status, headers) => { res.statusCode = status; Object.assign(res.headers, headers || {}); res.headersSent = true; };
    res.setHeader = (n, v) => { res.headers[n] = v; };
    res.end = (chunk) => { if (chunk) res.body += String(chunk); };
    return res;
}

function bearer(secret) { return { authorization: `Bearer ${secret}` }; }

function newToken(tenantPaths, projectId, extra) {
    const made = siteTokens.create(tenantPaths, projectId,
        Object.assign({ name: 'label-agent-1', prefixes: ['/api/agent/'] }, extra), 'admin@corp.local');
    assert.ok(made.secret, JSON.stringify(made));
    return made;
}

test('a token on an allowed prefix passes the gate and names the client on req', () => {
    const tp = seed('tok-a', 'site');
    const made = newToken(tp, 'site');
    const req = fakeReq('POST', '/api/agent/printers', { headers: bearer(made.secret) });
    const res = fakeRes();
    assert.strictEqual(siteAuth.gate(req, res, ctxFor('tok-a', tp, 'site')), false);
    assert.strictEqual(res.statusCode, 0, 'nothing was answered by the gate');
    assert.strictEqual(req.aegisClient, 'label-agent-1');
});

test('the same token elsewhere is 401, never a redirect, and the login path is closed to it', () => {
    const tp = seed('tok-b', 'site');
    const made = newToken(tp, 'site');
    for (const url of ['/', '/api/agents', '/admin', '/__aegis/login', '/__aegis/whoami', '/api/agent/../admin', '/api/agent/%2e%2e/admin']) {
        const req = fakeReq('GET', url, { headers: bearer(made.secret) });
        const res = fakeRes();
        assert.strictEqual(siteAuth.gate(req, res, ctxFor('tok-b', tp, 'site')), true, url);
        assert.strictEqual(res.statusCode, 401, url);
        assert.strictEqual(res.headers.Location, undefined, url);
        assert.strictEqual(req.aegisClient, undefined, url);
        assert.ok(!String(res.headers['Set-Cookie'] || '').includes('aegis_site_'), `${url}: no session cookie`);
    }
});

test('revoked and expired tokens fail on the next request', () => {
    const tp = seed('tok-c', 'site');
    const made = newToken(tp, 'site');
    const ok = fakeRes();
    assert.strictEqual(siteAuth.gate(fakeReq('GET', '/api/agent/jobs', { headers: bearer(made.secret) }), ok, ctxFor('tok-c', tp, 'site')), false);
    assert.ok(siteTokens.revoke(tp, 'site', made.id));
    const res = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/jobs', { headers: bearer(made.secret) }), res, ctxFor('tok-c', tp, 'site'));
    assert.strictEqual(res.statusCode, 401);

    const later = newToken(tp, 'site', { name: 'short-lived', expiresAt: new Date(Date.now() + 60000).toISOString() });
    const file = path.join(projectStore.projectDir(tp, 'site'), 'site-access-tokens.json');
    const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    rows.find((r) => r.id === later.id).expiresAt = new Date(Date.now() - 1000).toISOString();
    fs.writeFileSync(file, JSON.stringify(rows));
    const expired = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/jobs', { headers: bearer(later.secret) }), expired, ctxFor('tok-c', tp, 'site'));
    assert.strictEqual(expired.statusCode, 401);
});

test('plain HTTP with a token is refused as site_not_tls before the token is read', () => {
    const tp = seed('tok-d', 'site');
    const made = newToken(tp, 'site');
    const res = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/jobs', { headers: bearer(made.secret), secure: false }), res, ctxFor('tok-d', tp, 'site'));
    assert.strictEqual(res.statusCode, 503);
    assert.match(res.body, /TLS|HTTPS/i);
    assert.strictEqual(siteTokens.list(tp, 'site')[0].lastUsedAt, null, 'the token was not consulted');
});

test('a forwarded-proto header from loopback does not make a clear request secure', () => {
    const tp = seed('tok-e', 'site');
    const made = newToken(tp, 'site');
    const res = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/jobs', {
        headers: Object.assign({ 'x-forwarded-proto': 'https' }, bearer(made.secret)), secure: false, ip: '127.0.0.1'
    }), res, ctxFor('tok-e', tp, 'site'));
    assert.strictEqual(res.statusCode, 503);
});

test('repeated bad tokens lock the address; a wrong path with a good token does not', () => {
    const tp = seed('tok-f', 'site');
    const made = newToken(tp, 'site');
    for (let i = 0; i < 8; i++) {
        siteAuth.gate(fakeReq('GET', '/admin', { headers: bearer(made.secret), ip: '10.0.0.7' }), fakeRes(), ctxFor('tok-f', tp, 'site'));
    }
    const still = fakeRes();
    assert.strictEqual(siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: bearer(made.secret), ip: '10.0.0.7' }), still, ctxFor('tok-f', tp, 'site')), false);

    const wrong = `aeg_${'A'.repeat(43)}`;
    for (let i = 0; i < 5; i++) {
        siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: bearer(wrong), ip: '10.0.0.8' }), fakeRes(), ctxFor('tok-f', tp, 'site'));
    }
    const locked = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: bearer(made.secret), ip: '10.0.0.8' }), locked, ctxFor('tok-f', tp, 'site'));
    assert.strictEqual(locked.statusCode, 429);
    assert.ok(Number(locked.headers['Retry-After']) > 0);
    siteAuth.dropFailures('tok-f', 'site');
});

test('an agent with a revoked token, and people mistyping passwords, lock nobody else out', () => {
    const tp = seed('tok-m', 'site');
    const ctx = ctxFor('tok-m', tp, 'site');
    const old = newToken(tp, 'site', { name: 'old-agent' });
    const good = newToken(tp, 'site', { name: 'good-agent' });
    siteTokens.revoke(tp, 'site', old.id);
    const before = logged.length;
    for (let i = 0; i < 12; i++) {
        const res = fakeRes();
        siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: bearer(old.secret), ip: '10.0.0.11' }), res, ctx);
        assert.strictEqual(res.statusCode, 401);
    }
    assert.strictEqual(logged.slice(before).filter((l) => l.includes('revoked')).length, 1, 'one line, not one a poll');
    assert.strictEqual(siteAuth._lockRemaining('tok-m', 'site', '10.0.0.11'), 0, 'the sign-in form stays open');

    for (let i = 0; i < 5; i++) siteAuth._noteFailure('tok-m', 'site', '10.0.0.11');
    assert.ok(siteAuth._lockRemaining('tok-m', 'site', '10.0.0.11') > 0);
    assert.strictEqual(siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: bearer(good.secret), ip: '10.0.0.11' }), fakeRes(), ctx), false);
});

test('a token file that cannot be read is never written over', () => {
    const tp = seed('tok-n', 'site');
    const made = newToken(tp, 'site');
    const file = path.join(projectStore.projectDir(tp, 'site'), 'site-access-tokens.json');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.slice(0, -5));
    assert.throws(() => siteTokens.create(tp, 'site', { name: 'other', prefixes: ['/x'] }, 'a'));
    const res = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: bearer(made.secret) }), res, ctxFor('tok-n', tp, 'site'));
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), text.slice(0, -5));
});

test('a token of one project does not open another', () => {
    const tp = seed('tok-g', 'one');
    projectStore.saveProject(tp, { id: 'two', port: 3082, name: 'two', auth: { enabled: true, allowedGroups: [] } });
    const made = newToken(tp, 'one');
    const res = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: bearer(made.secret) }), res, ctxFor('tok-g', tp, 'two'));
    assert.strictEqual(res.statusCode, 401);
});

test('a request without a token still goes to the login form', () => {
    const tp = seed('tok-h', 'site');
    newToken(tp, 'site');
    const res = fakeRes();
    siteAuth.gate(fakeReq('GET', '/api/agent/x'), res, ctxFor('tok-h', tp, 'site'));
    assert.strictEqual(res.statusCode, 302);
    assert.match(res.headers.Location, /__aegis\/login/);
});

/** A session opened by the login form, with the directory's answer given. */
async function signIn(tp, slug, projectId) {
    const names = siteAuth.cookieNames(slug, projectId);
    const cookie = (res, name) => [].concat(res.headers['Set-Cookie'] || []).find((l) => l.startsWith(`${name}=`)).slice(name.length + 1).split(';')[0];
    const form = fakeRes();
    await siteAuth.gate(fakeReq('GET', '/__aegis/login'), form, ctxFor(slug, tp, projectId));
    const csrf = cookie(form, names.csrf);
    const post = Object.assign(Readable.from([Buffer.from(new URLSearchParams({ csrf, username: 'jdoe', password: 'x', next: '/' }).toString())]), {
        method: 'POST', url: '/__aegis/login', socket: { remoteAddress: '10.0.0.1', encrypted: true },
        headers: { cookie: `${names.csrf}=${csrf}`, 'content-type': 'application/x-www-form-urlencoded' }
    });
    const res = fakeRes();
    siteAuth._setVerifier(() => ({ ok: true, displayName: 'J Doe', dn: 'CN=J Doe,DC=corp,DC=local', groups: [] }));
    try { await siteAuth.gate(post, res, ctxFor(slug, tp, projectId)); } finally { siteAuth._setVerifier(null); }
    return cookie(res, names.session);
}

test('a signed-in browser keeps the bearer values of its own application', async () => {
    const tp = seed('tok-k', 'site');
    const made = newToken(tp, 'site');
    const cookies = siteAuth.cookieNames('tok-k', 'site');
    const id = await signIn(tp, 'tok-k', 'site');
    const own = { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.own.value', cookie: `${cookies.session}=${id}` };
    const req = fakeReq('GET', '/api/orders', { headers: own });
    assert.strictEqual(await siteAuth.gate(req, fakeRes(), ctxFor('tok-k', tp, 'site')), false, 'the session decides, as without the header');
    assert.strictEqual(req.aegisClient, undefined);

    const both = fakeReq('GET', '/api/orders', { headers: Object.assign({}, own, bearer(made.secret)) });
    const refused = fakeRes();
    siteAuth.gate(both, refused, ctxFor('tok-k', tp, 'site'));
    assert.strictEqual(refused.statusCode, 401, 'a program token never rides on a session');
});

test('a bearer value that is no token is 401 without a session, and never locks the address', () => {
    const tp = seed('tok-l', 'site');
    const made = newToken(tp, 'site');
    for (let i = 0; i < 12; i++) {
        const res = fakeRes();
        siteAuth.gate(fakeReq('GET', '/api/agent/x', { headers: { authorization: 'Bearer own-app-jwt' }, ip: '10.0.0.9' }), res, ctxFor('tok-l', tp, 'site'));
        assert.strictEqual(res.statusCode, 401);
        assert.strictEqual(res.headers.Location, undefined);
    }
    const good = fakeReq('GET', '/api/agent/x', { headers: bearer(made.secret), ip: '10.0.0.9' });
    assert.strictEqual(siteAuth.gate(good, fakeRes(), ctxFor('tok-l', tp, 'site')), false);
});

function upstream() {
    return new Promise((resolve) => {
        let seen = null;
        const srv = http.createServer((req, res) => { seen = req.headers; res.writeHead(200); res.end('ok'); });
        srv.listen(0, '127.0.0.1', () => resolve({ port: srv.address().port, seen: () => seen, close: () => new Promise((d) => srv.close(d)) }));
    });
}

function proxied(req, port, ctx) {
    return new Promise((resolve, reject) => {
        const res = new Writable({ write(c, e, cb) { cb(); } });
        res.headersSent = false;
        res.writeHead = function (status) { res.statusCode = status; res.headersSent = true; };
        res.on('finish', () => resolve(res));
        res.on('error', reject);
        siteServer.proxyTo(req, res, { port, proxyKey: 'k' }, ctx);
    });
}

test('the proxy sets X-Aegis-Client from the token and drops a forged one', async (t) => {
    const tp = seed('tok-i', 'site');
    const made = newToken(tp, 'site');
    const app = await upstream();
    t.after(() => app.close());
    const ctx = ctxFor('tok-i', tp, 'site');
    const req = fakeReq('GET', '/api/agent/jobs', { headers: Object.assign({ 'x-aegis-client': 'someone-else', 'x-aegis-user': 'administrator' }, bearer(made.secret)) });
    assert.strictEqual(siteAuth.gate(req, fakeRes(), ctx), false);
    await proxied(req, app.port, ctx);
    assert.strictEqual(app.seen()['x-aegis-client'], 'label-agent-1');
    assert.strictEqual(app.seen()['x-aegis-user'], undefined);
    assert.strictEqual(app.seen().authorization, undefined, 'the application never sees the value');

    const browser = fakeReq('GET', '/', { headers: { 'x-aegis-client': 'forged' } });
    await proxied(browser, app.port, ctx);
    assert.strictEqual(app.seen()['x-aegis-client'], undefined, 'a client cannot claim to be a program');

    // A site whose protection was turned off, and an agent still sending its token.
    await proxied(fakeReq('GET', '/', { headers: bearer(made.secret) }), app.port, ctx);
    assert.strictEqual(app.seen().authorization, undefined);
    await proxied(fakeReq('GET', '/', { headers: { authorization: 'Bearer own-app-value' } }), app.port, ctx);
    assert.strictEqual(app.seen().authorization, 'Bearer own-app-value');
});

test('no token value is written to a log line, an error or the token file', () => {
    const tp = seed('tok-j', 'site');
    const made = newToken(tp, 'site');
    const ctx = ctxFor('tok-j', tp, 'site');
    const answers = [];
    for (const url of ['/api/agent/a', '/nope', '/__aegis/login']) {
        const res = fakeRes();
        siteAuth.gate(fakeReq('GET', url, { headers: bearer(made.secret) }), res, ctx);
        answers.push(res.body);
    }
    siteAuth.gate(fakeReq('GET', '/x', { headers: bearer(made.secret.slice(0, -1) + 'Z') }), fakeRes(), ctx);
    const file = fs.readFileSync(path.join(projectStore.projectDir(tp, 'site'), 'site-access-tokens.json'), 'utf8');
    for (const text of [logged.join('\n'), answers.join('\n'), file, JSON.stringify(siteTokens.list(tp, 'site'))]) {
        assert.ok(!text.includes(made.secret.slice(4)), 'the secret leaked');
    }
});
