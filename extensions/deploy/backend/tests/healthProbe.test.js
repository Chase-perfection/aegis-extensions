/**
 * The health probe: Deploy asks its own listener for `/` and calls the site up
 * when the answer is below 500. A protected site that redirects to its sign-in
 * page is up; a proxy with no process behind it (502) is not.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const net = require('net');

const { probe, PROBE_HEADER } = require('../healthProbe');

function serve(handler) {
    return new Promise((resolve) => {
        const server = http.createServer(handler);
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

for (const [status, ok] of [[200, true], [302, true], [401, true], [503, false], [502, false]]) {
    test(`status ${status} reads as ${ok ? 'up' : 'down'}`, async () => {
        const server = await serve((req, res) => { res.statusCode = status; res.end('x'); });
        const r = await probe({ port: server.address().port, secure: false, secret: 's' });
        server.close();
        assert.equal(r.ok, ok);
        assert.equal(r.status, status);
    });
}

test('sends the secret header on GET /', async () => {
    let seen = null;
    const server = await serve((req, res) => { seen = [req.method, req.url, req.headers[PROBE_HEADER]]; res.end(); });
    await probe({ port: server.address().port, secure: false, secret: 'abc' });
    server.close();
    assert.deepEqual(seen, ['GET', '/', 'abc']);
});

test('a server that never answers times out as down', async () => {
    const server = await serve(() => { /* never answers */ });
    const r = await probe({ port: server.address().port, secure: false, secret: 's', timeoutMs: 200 });
    server.closeAllConnections();
    server.close();
    assert.equal(r.ok, false);
    assert.equal(r.status, null);
    assert.ok(r.ms >= 190, String(r.ms));
});

test('a closed port is down and never rejects', async () => {
    const port = await new Promise((resolve) => {
        const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    const r = await probe({ port, secure: false, secret: 's', timeoutMs: 1000 });
    assert.equal(r.ok, false);
});
