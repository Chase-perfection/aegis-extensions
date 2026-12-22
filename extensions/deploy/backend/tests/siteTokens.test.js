'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tokens = require('../siteTokens');

function fixture(fn) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-site-tokens-'));
    try { fn({ root }); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

test('prefix matching observes path boundaries', () => {
    assert.equal(tokens.matchesPrefix('/api/agent/printers', '/api/agent/'), true);
    assert.equal(tokens.matchesPrefix('/api/agent', '/api/agent/'), true);
    assert.equal(tokens.matchesPrefix('/api/agent', '/api/agent'), true);
    assert.equal(tokens.matchesPrefix('/api/agents', '/api/agent/'), false);
    assert.equal(tokens.matchesPrefix('/other', '/api/agent/'), false);
});

test('a request path a server could read two ways matches nothing', () => {
    for (const p of ['/api/agent/../admin', '/api/agent/./x', '/api/agent//x', '/api/agent/%2e%2e/admin',
        '/api/agent/%2F..', '/api/agent\\..\\admin', '/api/agent/%5c', 'api/agent/x']) {
        assert.equal(tokens.matchesPrefix(p, '/api/agent/'), false, p);
    }
});

test('prefix validation rejects traversal, ambiguity and the guard prefix', () => {
    for (const value of ['/api/../admin', '/api//agent/', '/api/%2fadmin', 'api/agent', '/', '/api/?x=1',
        '/__aegis/', '/__aegis', '/__AEGIS/login', '/./api', '']) {
        assert.equal(tokens.validPrefix(value), false, value);
    }
    assert.equal(tokens.validPrefix('/api/agent/'), true);
    assert.equal(tokens.validPrefix('/__aegisx/'), true);
    assert.equal(tokens.normalizePrefixes(['/a/', '/a/']), null, 'duplicates are refused');
    assert.equal(tokens.normalizePrefixes([]), null);
});

test('create checks its input and refuses a duplicate active name', () => fixture(({ root }) => {
    const tp = { root };
    assert.deepEqual(tokens.create(tp, 'web', { name: '', prefixes: ['/api/'] }), { error: 'bad_token_name' });
    assert.deepEqual(tokens.create(tp, 'web', { name: 'a\nb', prefixes: ['/api/'] }), { error: 'bad_token_name' });
    assert.deepEqual(tokens.create(tp, 'web', { name: 'ok', prefixes: ['/'] }), { error: 'bad_token_prefixes' });
    assert.deepEqual(tokens.create(tp, 'web', { name: 'ok', prefixes: ['/api/'], expiresAt: '2000-01-01' }), { error: 'bad_token_expiry' });
    assert.deepEqual(tokens.create(tp, 'web', { name: 'ok', prefixes: ['/api/'], expiresAt: 12 }), { error: 'bad_token_expiry' });
    assert.ok(tokens.create(tp, 'web', { name: 'ok', prefixes: ['/api/'] }).secret);
    assert.deepEqual(tokens.create(tp, 'web', { name: 'ok', prefixes: ['/api/'] }), { error: 'token_name_taken' });
}));

test('create stores only the verifier; list, auth and immediate revoke', () => fixture(({ root }) => {
    const tp = { root };
    const created = tokens.create(tp, 'web', { name: 'printer 1', prefixes: ['/api/agent/'] }, 'admin@corp.local');
    assert.match(created.secret, tokens.TOKEN_RE);
    assert.equal(created.verifier, undefined);
    const file = path.join(root, 'deploy', 'sites', 'web', 'site-access-tokens.json');
    assert.equal(fs.readFileSync(file, 'utf8').includes(created.secret), false);
    const listed = tokens.list(tp, 'web')[0];
    assert.equal(listed.verifier, undefined);
    assert.equal(listed.secret, undefined);
    assert.equal(listed.createdBy, 'admin@corp.local');
    assert.deepEqual(tokens.authenticate(tp, 'web', created.secret, '/api/agent/printers', '10.0.0.5'), { matched: true, ok: true, name: 'printer 1' });
    assert.equal(tokens.list(tp, 'web')[0].lastUsedAddress, '10.0.0.5');
    assert.deepEqual(tokens.authenticate(tp, 'web', created.secret, '/api/agents', '10.0.0.5'), { matched: true, ok: false, reason: 'path' });
    assert.deepEqual(tokens.authenticate(tp, 'web', `aeg_${'B'.repeat(43)}`, '/api/agent/x', '10.0.0.5'), { matched: false });
    assert.equal(tokens.revoke(tp, 'web', 'not-an-id'), null);
    assert.equal(tokens.revoke(tp, 'web', created.id).name, 'printer 1');
    assert.equal(tokens.revoke(tp, 'web', created.id), null, 'revoking twice finds nothing active');
    assert.deepEqual(tokens.authenticate(tp, 'web', created.secret, '/api/agent/printers', '10.0.0.5'), { matched: true, ok: false, reason: 'revoked' });
    assert.ok(tokens.create(tp, 'web', { name: 'printer 1', prefixes: ['/api/agent/'] }).secret, 'a revoked name can be reused');
}));
