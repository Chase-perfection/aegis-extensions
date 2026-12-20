/**
 * The member view of a project and of a run, and the role probe it hangs on.
 *
 * Both views are allow lists: a field added later to the full view stays
 * closed to members until someone adds it here on purpose.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');

const memberView = require('../memberView');

const refuse = (res) => res.status(403).json({ success: false, error: 'forbidden' });

test('the probe says admin only when the role check calls next with nothing', () => {
    const passes = memberView.adminCheck(() => (req, res, next) => next());
    assert.strictEqual(passes({}), true);

    const refuses = memberView.adminCheck(() => (req, res) => refuse(res));
    assert.strictEqual(refuses({}), false);

    const throws = memberView.adminCheck(() => () => { throw new Error('boom'); });
    assert.strictEqual(throws({}), false);

    const withError = memberView.adminCheck(() => (req, res, next) => next(new Error('nope')));
    assert.strictEqual(withError({}), false);

    const skipsRoute = memberView.adminCheck(() => (req, res, next) => next('route'));
    assert.strictEqual(skipsRoute({}), false);

    let later = null;
    const deferred = memberView.adminCheck(() => (req, res, next) => { later = next; });
    assert.strictEqual(deferred({}), false);
    later();
    assert.strictEqual(deferred({}), false, 'a late next() does not count');

    const rejects = memberView.adminCheck(() => async () => { throw new Error('async'); });
    assert.strictEqual(rejects({}), false);

    assert.strictEqual(memberView.adminCheck(undefined)({}), false);
});

test('the probe asks for the admin role and never writes to the real response', () => {
    const asked = [];
    const check = memberView.adminCheck((role) => {
        asked.push(role);
        return (req, res, next) => (req.role === role ? next() : refuse(res));
    });
    assert.deepStrictEqual(asked, ['admin']);
    assert.strictEqual(check({ role: 'admin' }), true);
    assert.strictEqual(check({ role: 'user' }), false);
});

test('the member view of a project keeps the allow list and nothing else', () => {
    const full = {
        id: 'site-x', name: 'site-x', sourceVisible: false, configVisible: true,
        repoFullName: null, branch: null, rootDir: null,
        installCmd: 'zq-install', buildCmd: 'zq-build', outputDir: 'zq-out', startCmd: 'zq-start',
        allowedUsers: [{ login: 'zq-person' }], allowedGroups: ['zq-group'], audience: 'listed',
        authMethod: 'ldap', goal: { method: 'GET', path: '/zq-goal' }, needs: { tools: ['zq'] },
        notices: [], noticeDefaults: {}, spaFallback: true, storageMode: 'local', egress: null,
        tls: { enabled: true, certFile: 'zq-cert', keyFile: 'zq-key', generated: false, problem: 'zq-problem' },
        zqFieldAddedLater: 'zq-later',
        protected: true, envCount: 3, url: 'http://site', port: 4000
    };
    const view = memberView.memberProjectView(full);
    assert.strictEqual(view.configVisible, false);
    assert.deepStrictEqual(view.tls, { enabled: true });
    assert.strictEqual(view.protected, true);
    assert.strictEqual(view.envCount, 3);
    assert.ok(!('previews' in view), 'a key absent from the full view is not added');
    assert.ok(!('goal' in view));
    assert.ok(!JSON.stringify(view).includes('zq'), JSON.stringify(view));
    assert.strictEqual(full.tls.certFile, 'zq-cert', 'the full view is not changed');

    assert.deepStrictEqual(memberView.memberProjectView({ id: 'y', tls: { enabled: 'yes' } }).tls, { enabled: false });
    assert.ok(!memberView.MEMBER_PROJECT_KEYS.includes('goal'));
});

test('the member view of a run keeps its state and drops the console', () => {
    const run = {
        id: 'r1', projectId: 'site-x', projectName: 'zq-run-name', branch: 'zq-branch',
        sha: 'abc', trigger: 'manual', actor: 'a1@example.test', status: 'failed',
        error: 'build_failed', needs: { tools: ['zq-tool'] }, startedAt: 1, endedAt: 2,
        stages: [{ key: 'clone', status: 'done', startedAt: 1, endedAt: 2, detail: 'zq-detail', zqExtra: 'zq' }],
        resync: false, lines: [{ n: 1, text: 'zq-line' }], cursor: 1,
        zqFieldAddedLater: 'zq-later'
    };
    const view = memberView.memberRunView(run, 'site-x');
    assert.deepStrictEqual(view, {
        id: 'r1', projectId: 'site-x', projectName: 'site-x', branch: null,
        sha: 'abc', trigger: 'manual', actor: 'a1@example.test', status: 'failed',
        error: 'build_failed', needs: null, startedAt: 1, endedAt: 2,
        stages: [{ key: 'clone', status: 'done', startedAt: 1, endedAt: 2, detail: null }],
        resync: false, lines: [], cursor: 1
    });
    assert.strictEqual(memberView.memberRunView(run, null).projectName, null);
    assert.deepStrictEqual(memberView.memberRunView({ id: 'r2' }, null).stages, []);
});
