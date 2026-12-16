/**
 * A deployment refused before it started says why, in its own console.
 *
 * "Deploy latest commit" on a project whose previous version still served its
 * visitors ended in 0.0 s as "Failed", and its console read "Waiting for
 * output." with nothing else. The refusal was right; saying nothing was not.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');

const runtime = require('../runtime');
const runs = require('../runs');
const { deployNow } = require('../deployService');

function text(run) {
    return runs.snapshot(run, 0).lines.map((l) => l.text).join('\n');
}

test('a deployment queued behind a draining version says so in its console', async (t) => {
    const real = runtime.isDraining;
    runtime.isDraining = () => true;
    t.after(() => { runtime.isDraining = real; });

    // pendingSha already holds the head, so the record is not rewritten and
    // no tenant folder is needed.
    const project = { id: 'app', runtime: 'node', pendingSha: 'abc1234', pendingAt: Date.now() };
    const run = runs.start({ slug: 'refusal', projectId: 'app', trigger: 'manual' });

    const result = await deployNow({ slug: 'refusal', project, run, headSha: 'abc1234' });

    assert.deepStrictEqual(result, { deployed: false, reason: 'queued' });
    assert.match(text(run), /previous version is still serving/);
    assert.match(text(run), /Deploy now/);
});

test('a forced deployment is not queued', async (t) => {
    const real = runtime.isDraining;
    let asked = false;
    runtime.isDraining = () => { asked = true; return true; };
    t.after(() => { runtime.isDraining = real; });

    const project = { id: 'app2', runtime: 'node' };
    const run = runs.start({ slug: 'refusal', projectId: 'app2', trigger: 'manual' });
    // No app, no tenant: the forced path goes on to the clone and fails there,
    // which is past the point under test.
    await deployNow({ slug: 'refusal', project, run, force: true }).catch(() => {});
    assert.strictEqual(asked, false, 'force skips the draining check');
    assert.doesNotMatch(text(run), /previous version is still serving/);
});
