/**
 * A site served by a process comes back without anybody clicking Deploy.
 *
 * The two ways it used to stay down: it could not start with the backend, its
 * database not being up yet, and it stopped later on its own.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { EventEmitter } = require('events');

process.env.AEGIS_RUNTIME_PORT_BASE = process.env.AEGIS_TEST_RUNTIME_PORT_BASE || '47400';
process.env.AEGIS_DEPLOY_RUNTIME = '1';
process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a,run-b';

const runtime = require('../runtime');
const projectStore = require('../projectStore');
const deployService = require('../deployService');
const keeper = require('../keepRunning');

/** A process that answers, until `crash` or `kill`. */
function fakeProcess(port) {
    const child = new EventEmitter();
    const server = http.createServer((req, res) => res.end('ok'));
    server.listen(port, '127.0.0.1');
    const end = (code) => { server.closeAllConnections(); server.close(() => child.emit('exit', code, null)); };
    child.kill = () => { end(null); return true; };
    child.crash = () => new Promise((resolve) => { child.once('exit', resolve); end(1); });
    return child;
}

function dead() {
    const child = new EventEmitter();
    child.kill = () => true;
    setImmediate(() => child.emit('exit', 1, null));
    return child;
}

/** One tenant with the given projects, a clock, and a start that can be told to fail. */
function lab(t, projects) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'keep-running-'));
    const pathsFor = (slug) => ({ root: path.join(root, slug), data: path.join(root, slug, 'data') });
    fs.mkdirSync(pathsFor('acme').data, { recursive: true });
    const tenantPaths = pathsFor('acme');
    for (const p of projects) projectStore.saveProject(tenantPaths, p);

    const state = { now: 1_000_000, broken: false, starts: 0, child: null };
    const sweep = () => Promise.all(keeper.sweep({
        pathsFor, tenantsRoot: () => root,
        now: () => state.now,
        start: ({ slug, project }) => {
            state.starts++;
            return runtime.restart({
                slug, project, dir: '.', startCmd: 'x', drainMs: 0,
                spawn: async ({ port }) => (state.child = state.broken ? dead() : fakeProcess(port))
            });
        }
    }));
    t.after(() => {
        for (const p of projects) runtime.stop('acme', p.id);
        keeper._tries.clear();
        fs.rmSync(root, { recursive: true, force: true });
    });
    return { state, sweep, tenantPaths };
}

const site = (over) => Object.assign({
    id: 'app', name: 'app', repoFullName: 'o/r', branch: 'main', port: 3090, runtime: 'node', startCmd: 'x', lastSha: 'abcdef1'
}, over);

test('a site that could not start at boot is started again once it can', async (t) => {
    const { state, sweep } = lab(t, [site()]);
    state.broken = true;
    await sweep();
    assert.strictEqual(runtime.isRunning('acme', 'app'), false);
    assert.strictEqual(keeper.statusOf('acme', 'app').attempts, 1);

    state.broken = false;
    await sweep();
    assert.strictEqual(state.starts, 1, 'it did not wait before trying again');
    state.now += keeper.RETRY_MS[0];
    await sweep();
    assert.strictEqual(runtime.isRunning('acme', 'app'), true);
});

test('a site that stops by itself is started again', async (t) => {
    const { state, sweep } = lab(t, [site()]);
    await sweep();
    await state.child.crash();
    assert.strictEqual(runtime.isRunning('acme', 'app'), false, 'a dead process is still called running');
    state.now += keeper.RETRY_MS[0];
    await sweep();
    assert.strictEqual(state.starts, 2);
    assert.strictEqual(runtime.isRunning('acme', 'app'), true);
});

test('the wait grows, never ends, and starts over once the site held', async (t) => {
    const { state, sweep } = lab(t, [site()]);
    state.broken = true;
    const longest = keeper.RETRY_MS[keeper.RETRY_MS.length - 1];
    for (let i = 0; i < 10; i++) { await sweep(); state.now += longest; }
    assert.strictEqual(state.starts, 10);

    state.broken = false;
    await sweep();
    state.now = Date.now() + keeper.STABLE_MS;
    await sweep();
    assert.strictEqual(keeper.statusOf('acme', 'app').attempts, 0);
});

test('nothing is started that should not run, or that a deployment is holding', async (t) => {
    const { state, sweep } = lab(t, [
        site({ id: 'files', runtime: 'static', port: 3091 }),
        site({ id: 'never', port: 3092, lastSha: null }),
        site()
    ]);
    await deployService.exclusive('acme', 'app', sweep);
    assert.strictEqual(state.starts, 0);
    await sweep();
    assert.strictEqual(state.starts, 1);
});

test('a stop reaches a process that has not answered yet', async () => {
    const project = site({ id: 'slow', port: 3093 });
    let child;
    const start = runtime.restart({
        slug: 'acme', project, dir: '.', startCmd: 'x',
        spawn: async () => {
            child = new EventEmitter();
            child.kill = () => { child.killed = true; setImmediate(() => child.emit('exit', null, 'SIGTERM')); return true; };
            return child;
        }
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    runtime.stop('acme', 'slow');
    await assert.rejects(start);
    assert.strictEqual(child.killed, true);
    assert.strictEqual(runtime.isRunning('acme', 'slow'), false);
});

test('two starts of one project take turns instead of the same port', async (t) => {
    const project = site({ id: 'twice', port: 3094 });
    t.after(() => runtime.stop('acme', 'twice'));
    const go = () => runtime.restart({
        slug: 'acme', project, dir: '.', startCmd: 'x', drainMs: 0, spawn: async ({ port }) => fakeProcess(port)
    });
    const [a, b] = await Promise.all([go(), go()]);
    assert.notStrictEqual(a.port, b.port);
    assert.strictEqual(runtime.targetFor('acme', 'twice'), b.port);
});
