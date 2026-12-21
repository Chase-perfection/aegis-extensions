/**
 * When the machine key cannot be locked down (`key_acl_failed`), the error
 * message names the key's folder and the access entries left on it. That is
 * for the server log, not for a tenant admin: the answer says
 * `secrets_unavailable` and carries no `detail`.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const { reasonFor } = require('../deployService');

const routes = fs.readFileSync(path.join(__dirname, '..', 'routes.js'), 'utf8');
const service = fs.readFileSync(path.join(__dirname, '..', 'deployService.js'), 'utf8');

test('a key that cannot be locked down is reported as secrets_unavailable', () => {
    assert.strictEqual(reasonFor({ code: 'key_acl_failed', message: 'cannot restrict C:\\x: BUILTIN\\Users' }), 'secrets_unavailable');
});

test('deployment answers build their detail through clientDetail, which drops it for secrets_unavailable', () => {
    const at = routes.indexOf('function clientDetail(e)');
    assert.ok(at > 0, 'clientDetail is missing');
    const end = routes.indexOf('\n}', at);
    const body = routes.slice(at, end);
    const rest = routes.slice(0, at) + routes.slice(end);
    assert.doesNotMatch(rest, /e\.detail \|\| e\.message/, 'a route still answers e.detail || e.message directly');
    assert.match(body, /secrets_unavailable/);
});

test('saving variables refuses with secrets_unavailable and no detail when the key is unusable', () => {
    const start = routes.indexOf('projectEnv.setMany(project, entries)');
    assert.ok(start > 0);
    const handler = routes.slice(start, routes.indexOf('\n        }', routes.indexOf('catch (e)', start)));
    assert.match(handler, /key_acl_failed/);
    assert.match(handler, /error: 'secrets_unavailable' \}/);
});

test('the run console gets a fixed line, not the key path, for secrets_unavailable', () => {
    assert.match(service, /reason === 'secrets_unavailable'\s*\?\s*SECRETS_UNAVAILABLE_LINE/);
});
