/**
 * The node runtime: the internal ports, the account it holds, and the flip.
 *
 * This is the one part of Deploy that leaves a process running on the audit
 * server, so the tests are about the two things that decide whether that is
 * safe to operate. The port arithmetic, because two projects handed the same
 * internal port would serve each other's application. And the flip, because a
 * new version that does not answer must leave the old one exactly where it was:
 * a deployment that fails is normal, a deployment that fails and takes the site
 * down with it is not.
 *
 * No pwsh, no restricted account and no real application here. `restart` takes
 * the spawner, and these tests pass one that starts a plain `http` server, which
 * is what the proxy sees anyway.
 */

'use strict';

const test = require('node:test');

// The CI runner has Windows Developer Mode on, which the host check refuses;
// that refusal has its own tests (deployHostChecks.test.js).
require('../build/hostChecks').setReader(() => '');
// What still runs as an account is asked to the machine (deployEndAccount.test.js).
require('../build/endAccount').setRunner(async () => 'left 0 0 0 ended 0');
// Whose rights are taken back from which project: deploySiteAccounts.test.js.
require('../siteAccounts').claim = async () => { };
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const childProcess = require('child_process');
const { EventEmitter } = require('events');

// A range of its own: the default base (3200) is a real Aegis's, and a
// development machine running one -- or anything else on 3200 -- made the
// listeners below fail with EADDRINUSE, which read as a broken runtime.
process.env.AEGIS_RUNTIME_PORT_BASE = process.env.AEGIS_TEST_RUNTIME_PORT_BASE || '47200';

const machineStore = require('../machineStore');
const runtime = require('../runtime');

/**
 * A stand-in for the sandboxed pwsh: a real listener on the port it was given,
 * with `kill` closing it. `answers: false` starts nothing, which is how a
 * start command that crashes on boot looks from here.
 */
function fakeSpawn({ answers = true, body = 'ok' } = {}) {
    return ({ port }) => {
        const child = new EventEmitter();
        if (!answers) {
            // Nothing listening, and the process is gone: `restart` must not
            // wait the full health timeout for it.
            setImmediate(() => child.emit('exit', 1, null));
            child.kill = () => true;
            return child;
        }
        const server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end(`${body} ${port}`);
        });
        server.listen(port, '127.0.0.1');
        child.kill = () => { server.close(); return true; };
        child.server = server;
        return child;
    };
}

function get(port) {
    return new Promise((resolve, reject) => {
        http.get({ host: '127.0.0.1', port, path: '/' }, (res) => {
            let text = '';
            res.on('data', (b) => { text += b; });
            res.on('end', () => resolve(text));
        }).on('error', reject);
    });
}

test('the runtime is off unless the host says otherwise, twice', () => {
    const before = [process.env.AEGIS_DEPLOY_RUNTIME, process.env.AEGIS_RUNTIME_ACCOUNTS];
    try {
        delete process.env.AEGIS_DEPLOY_RUNTIME;
        process.env.AEGIS_RUNTIME_ACCOUNTS = 'aegis-run-01';
        assert.strictEqual(runtime.isEnabled(), false, 'enabled without the host flag');

        process.env.AEGIS_DEPLOY_RUNTIME = '1';
        process.env.AEGIS_RUNTIME_ACCOUNTS = '';
        assert.strictEqual(runtime.isEnabled(), false, 'enabled with no accounts');

        process.env.AEGIS_RUNTIME_ACCOUNTS = 'aegis-run-01, aegis-run-02';
        assert.strictEqual(runtime.isEnabled(), true);
        assert.deepStrictEqual(runtime.accounts(), ['aegis-run-01', 'aegis-run-02']);
    } finally {
        if (before[0] === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME;
        else process.env.AEGIS_DEPLOY_RUNTIME = before[0];
        if (before[1] === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS;
        else process.env.AEGIS_RUNTIME_ACCOUNTS = before[1];
    }
});

test('two internal ports per site, and no two sites share one', () => {
    const base = runtime.runtimeBase();
    assert.strictEqual(runtime.portFor(3081, 0, 3081, 100), base);
    assert.strictEqual(runtime.portFor(3081, 1, 3081, 100), base + 1);
    assert.strictEqual(runtime.portFor(3082, 0, 3081, 100), base + 2);

    const seen = new Set();
    for (let sitePort = 3081; sitePort < 3181; sitePort++) {
        for (const slot of [0, 1]) {
            const port = runtime.portFor(sitePort, slot, 3081, 100);
            assert.strictEqual(seen.has(port), false, `${port} handed out twice`);
            seen.add(port);
        }
    }
    assert.strictEqual(seen.size, 200);
});

test('a site port outside the range has no internal port', () => {
    assert.throws(() => runtime.portFor(80, 0, 3081, 100), { code: 'bad_site_port' });
    assert.throws(() => runtime.portFor(3181, 0, 3081, 100), { code: 'bad_site_port' });
});

test('an account is held for the project until it is stopped, then reused', async () => {
    const before = [process.env.AEGIS_DEPLOY_RUNTIME, process.env.AEGIS_RUNTIME_ACCOUNTS];
    process.env.AEGIS_DEPLOY_RUNTIME = '1';
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a,run-b';
    const spawn = fakeSpawn();

    try {
        await runtime.restart({
            slug: 'acme', project: { id: 'one', port: 3081 }, dir: '.', startCmd: 'x',
            spawn, drainMs: 0
        });
        await runtime.restart({
            slug: 'acme', project: { id: 'two', port: 3082 }, dir: '.', startCmd: 'x',
            spawn, drainMs: 0
        });

        assert.throws(() => runtime.accountFor('acme', 'three'), { code: 'no_runtime_account' });

        // The same project asking again keeps the account it already holds,
        // which is what makes a redeploy possible on a full install.
        assert.strictEqual(runtime.accountFor('acme', 'one'), 'run-a');

        runtime.stop('acme', 'one');
        assert.strictEqual(runtime.accountFor('acme', 'three'), 'run-a');
    } finally {
        runtime.stop('acme', 'one');
        runtime.stop('acme', 'two');
        if (before[0] === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME;
        else process.env.AEGIS_DEPLOY_RUNTIME = before[0];
        if (before[1] === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS;
        else process.env.AEGIS_RUNTIME_ACCOUNTS = before[1];
    }
});

test('a new version takes over on the other slot, and the old one is dropped', async () => {
    const before = [process.env.AEGIS_DEPLOY_RUNTIME, process.env.AEGIS_RUNTIME_ACCOUNTS];
    process.env.AEGIS_DEPLOY_RUNTIME = '1';
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a';
    const project = { id: 'app', port: 3090 };

    try {
        const first = await runtime.restart({
            slug: 'acme', project, dir: '.', startCmd: 'x',
            spawn: fakeSpawn({ body: 'v1' }), drainMs: 0
        });
        assert.strictEqual(runtime.targetFor('acme', 'app'), first.port);
        const firstTarget = runtime.targetForRequest('acme', 'app');
        assert.strictEqual(firstTarget.port, first.port);
        assert.match(firstTarget.proxyKey, /^[A-Za-z0-9_-]{43}$/);
        assert.ok((await get(first.port)).startsWith('v1'));

        const second = await runtime.restart({
            slug: 'acme', project, dir: '.', startCmd: 'x',
            spawn: fakeSpawn({ body: 'v2' }), drainMs: 0
        });
        assert.notStrictEqual(second.port, first.port, 'the new version took the port in use');
        assert.strictEqual(second.slot, 1);
        assert.strictEqual(runtime.targetFor('acme', 'app'), second.port);
        const secondTarget = runtime.targetForRequest('acme', 'app');
        assert.strictEqual(secondTarget.port, second.port);
        assert.notStrictEqual(secondTarget.proxyKey, firstTarget.proxyKey);
        assert.ok((await get(second.port)).startsWith('v2'));

        // Third time it comes back to the first slot, so the two ports are all
        // this project ever uses.
        const third = await runtime.restart({
            slug: 'acme', project, dir: '.', startCmd: 'x',
            spawn: fakeSpawn({ body: 'v3' }), drainMs: 0
        });
        assert.strictEqual(third.port, first.port);
    } finally {
        runtime.stop('acme', 'app');
        if (before[0] === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME;
        else process.env.AEGIS_DEPLOY_RUNTIME = before[0];
        if (before[1] === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS;
        else process.env.AEGIS_RUNTIME_ACCOUNTS = before[1];
    }
});

test('no permission change walks a site tree while the backend waits', () => {
    // A site holds tens of thousands of files. A synchronous `icacls /T` on one
    // froze Aegis for 34 s at boot and its database connection was dropped.
    // keyAcl.js is the exception: it walks the secrets folder, a few files.
    const root = path.join(__dirname, '..');
    const sources = fs.readdirSync(root, { recursive: true }).map(String)
        .filter((f) => f.endsWith('.js') && !f.startsWith('tests') && path.basename(f) !== 'keyAcl.js');
    assert.ok(sources.includes('runtime.js'));
    const blocking = /(?:execFileSync|spawnSync)\(\s*['"]icacls[^;]*['"]\/T['"]/;
    assert.match("execFileSync('icacls', [dir, '/T'])", blocking);
    for (const f of sources) {
        assert.doesNotMatch(fs.readFileSync(path.join(root, f), 'utf8'), blocking, `${f} blocks the backend`);
    }
});

test('two projects starting together never share an account', async () => {
    const before = [process.env.AEGIS_DEPLOY_RUNTIME, process.env.AEGIS_RUNTIME_ACCOUNTS];
    process.env.AEGIS_DEPLOY_RUNTIME = '1';
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a,run-b';
    const opened = {};
    const start = (id, port, spawn) => runtime.restart({
        slug: 'acme', project: { id, port }, dir: '.', startCmd: 'x', spawn, drainMs: 0,
        prepare: async (account) => { opened[id] = account; }
    });

    try {
        // What a boot does: every project at once, before any of them answers.
        await Promise.all([
            start('one', 3092, fakeSpawn({ body: 'one' })),
            start('two', 3093, fakeSpawn({ body: 'two' }))
        ]);
        assert.deepStrictEqual(Object.values(opened).sort(), ['run-a', 'run-b'],
            'the second start rewrote the firewall path of the first');
        assert.strictEqual(runtime.accountFor('acme', 'one'), opened.one);

        // A start that failed gives its account back.
        runtime.stop('acme', 'two');
        await assert.rejects(() => start('two', 3093, fakeSpawn({ answers: false })));
        assert.strictEqual(runtime.accountFor('acme', 'three'), opened.two);
    } finally {
        runtime.stop('acme', 'one');
        runtime.stop('acme', 'two');
        if (before[0] === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME;
        else process.env.AEGIS_DEPLOY_RUNTIME = before[0];
        if (before[1] === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS;
        else process.env.AEGIS_RUNTIME_ACCOUNTS = before[1];
    }
});

test('a version that never answers leaves the running one serving', async () => {
    const before = [process.env.AEGIS_DEPLOY_RUNTIME, process.env.AEGIS_RUNTIME_ACCOUNTS];
    process.env.AEGIS_DEPLOY_RUNTIME = '1';
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a';
    const project = { id: 'app2', port: 3091 };

    try {
        const good = await runtime.restart({
            slug: 'acme', project, dir: '.', startCmd: 'x',
            spawn: fakeSpawn({ body: 'live' }), drainMs: 0
        });
        const goodTarget = runtime.targetForRequest('acme', 'app2');

        await assert.rejects(() => runtime.restart({
            slug: 'acme', project, dir: '.', startCmd: 'boom',
            spawn: fakeSpawn({ answers: false }), drainMs: 0
        }), (e) => e.code === 'start_failed' || e.code === 'unhealthy');

        assert.strictEqual(runtime.targetFor('acme', 'app2'), good.port, 'the proxy was moved anyway');
        assert.deepStrictEqual(runtime.targetForRequest('acme', 'app2'), goodTarget,
            'the proxy port and key must remain on the old process together');
        assert.ok((await get(good.port)).startsWith('live'));
    } finally {
        runtime.stop('acme', 'app2');
        if (before[0] === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME;
        else process.env.AEGIS_DEPLOY_RUNTIME = before[0];
        if (before[1] === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS;
        else process.env.AEGIS_RUNTIME_ACCOUNTS = before[1];
    }
});

test('restart refuses outright when the host has not enabled the runtime', async () => {
    const before = process.env.AEGIS_DEPLOY_RUNTIME;
    delete process.env.AEGIS_DEPLOY_RUNTIME;
    try {
        await assert.rejects(() => runtime.restart({
            slug: 'acme', project: { id: 'x', port: 3081 }, dir: '.', startCmd: 'x', spawn: fakeSpawn()
        }), { code: 'runtime_disabled' });
    } finally {
        if (before === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME;
        else process.env.AEGIS_DEPLOY_RUNTIME = before;
    }
});

test('health says no for a port with nothing behind it', async () => {
    assert.strictEqual(await runtime.health(3099, 300), false);
});

test('stop removes the proxy port and key together', async () => {
    const before = [process.env.AEGIS_DEPLOY_RUNTIME, process.env.AEGIS_RUNTIME_ACCOUNTS];
    process.env.AEGIS_DEPLOY_RUNTIME = '1';
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a';
    try {
        await runtime.restart({
            slug: 'stop-key', project: { id: 'app', port: 3092 }, dir: '.', startCmd: 'x',
            spawn: fakeSpawn(), drainMs: 0
        });
        assert.ok(runtime.targetForRequest('stop-key', 'app'));
        runtime.stop('stop-key', 'app');
        assert.strictEqual(runtime.targetFor('stop-key', 'app'), null);
        assert.strictEqual(runtime.targetForRequest('stop-key', 'app'), null);
    } finally {
        runtime.stop('stop-key', 'app');
        if (before[0] === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME;
        else process.env.AEGIS_DEPLOY_RUNTIME = before[0];
        if (before[1] === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS;
        else process.env.AEGIS_RUNTIME_ACCOUNTS = before[1];
    }
});

// The rights of the last project are taken back before this one's are given,
// and never while a version of it still runs.
test('a cold start settles whose account it is before it grants anything, a push does not', { skip: process.platform !== 'win32' && 'icacls runs on Windows only' }, async (t) => {
    const siteAccounts = require('../siteAccounts');
    const before = siteAccounts.claim;
    t.after(() => { siteAccounts.claim = before; });
    const rec = recordedGrants(t);
    const list = process.env.AEGIS_RUNTIME_ACCOUNTS;
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a,run-b';
    t.after(() => { if (list === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS; else process.env.AEGIS_RUNTIME_ACCOUNTS = list; });
    const claims = [];
    siteAccounts.claim = async (...args) => { claims.push([...args, rec.calls.length]); };
    const start = (keepPorts) => rec.runtime.spawnSandboxed({
        dir: rec.release, account: 'run-a', startCmd: 'node server.js', port: 3203, env: {}, dataDir: rec.data, proxyKey: 'k', keepPorts
    });
    await start([]);
    assert.deepStrictEqual(claims, [['run-a', rec.site, ['run-a', 'run-b'], 0]]);
    await start([3202]);
    assert.strictEqual(claims.length, 1, 'taken back under a running version');
    siteAccounts.claim = async () => { throw Object.assign(new Error('no'), { code: 'runtime_acl_failed' }); };
    rec.calls.length = 0;
    rec.spawned = false;
    await assert.rejects(start([]), (e) => e.code === 'runtime_acl_failed');
    assert.deepStrictEqual([rec.calls, rec.spawned], [[], false]);
});

test('a project starts as the account that holds it, not the first free one', async (t) => {
    const siteAccounts = require('../siteAccounts');
    const before = siteAccounts.choose;
    t.after(() => { siteAccounts.choose = before; });
    const asked = [];
    siteAccounts.choose = (free, dir) => { asked.push([free, dir]); return 'run-b'; };
    const list = process.env.AEGIS_RUNTIME_ACCOUNTS;
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a,run-b';
    t.after(() => { if (list === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS; else process.env.AEGIS_RUNTIME_ACCOUNTS = list; });
    assert.strictEqual(runtime.accountFor('acme', 'sticky', 'X:\\p'), 'run-b');
    assert.deepStrictEqual(asked, [[['run-a', 'run-b'], 'X:\\p']]);
});

test('the proxy key reaches only the child JSON environment and cannot be overridden', async (t) => {
    const originalSpawn = childProcess.spawn;
    const originalExecFile = childProcess.execFile;
    const originalSecret = machineStore.getBuildAccountSecret;
    let launch = null;

    childProcess.spawn = (file, args, options) => {
        launch = { file, args, options };
        return new EventEmitter();
    };
    // The ACL grants: icacls, asynchronous so a large release does not hold
    // the backend. Answered at once here.
    childProcess.execFile = (file, args, options, cb) => { setImmediate(() => cb(null)); };
    machineStore.getBuildAccountSecret = () => 'account-password';
    const hostTools = require('../build/hostTools');
    const realToolDirs = hostTools.toolDirs;
    hostTools.toolDirs = () => ['D:\\Py313'];
    t.after(() => { hostTools.toolDirs = realToolDirs; });
    delete require.cache[require.resolve('../runtime')];
    const isolatedRuntime = require('../runtime');
    t.after(() => {
        childProcess.spawn = originalSpawn;
        childProcess.execFile = originalExecFile;
        machineStore.getBuildAccountSecret = originalSecret;
        delete require.cache[require.resolve('../runtime')];
    });

    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-runtime-'));
    t.after(() => fs.rmSync(site, { recursive: true, force: true }));
    const current = path.join(site, 'current');
    fs.mkdirSync(current);

    const proxyKey = 'server-generated-proxy-key';
    await isolatedRuntime.spawnSandboxed({
        dir: current, account: 'run-a', startCmd: 'node server.js', port: 3200,
        env: { AEGIS_PROXY_KEY: 'forged-project-value', PUBLIC_SETTING: 'visible', PYTHONPATH: 'D:\\extra' },
        proxyKey
    });

    const childJson = JSON.parse(launch.options.env.AEGIS_BUILD_ENV_JSON);
    assert.strictEqual(childJson.AEGIS_PROXY_KEY, proxyKey);
    assert.strictEqual(childJson.PUBLIC_SETTING, 'visible');
    // `pip install --target .` lands at the site root, and `python sub/app.py`
    // does not put the root on sys.path by itself.
    assert.strictEqual(childJson.PYTHONPATH, current + path.delimiter + 'D:\\extra');
    assert.strictEqual(launch.options.env.AEGIS_PROXY_KEY, undefined);
    assert.ok(!launch.args.includes(proxyKey));
    assert.ok(launch.options.env.Path.startsWith('D:\\Py313;'), launch.options.env.Path);
    assert.strictEqual(launch.options.env.PATH, undefined);

    // A writable home per slot, beside `current/` and never inside it.
    const home = launch.args[launch.args.indexOf('-HomeDir') + 1];
    assert.strictEqual(home, path.join(site, 'run-home', '3200'));
    assert.ok(fs.statSync(home).isDirectory());
    assert.strictEqual(launch.options.maxBuffer, undefined, 'a server logs forever: no buffer cap may kill it');
});

// The data root is the operator's choice and may be a junction, or reach the
// process under a short (8.3) name: the served release is resolved, and must
// still read as under it.
for (const [how, viaJunction] of [['', false], [', the data root being a junction', true]]) {
    test(`before the grants and the start, each parent of its folders under the data root, the served release included, is crossed by the account SID${how}`, { skip: process.platform !== 'win32' && 'icacls runs on Windows only' }, async (t) => {
        const originalSpawn = childProcess.spawn;
        const originalExecFile = childProcess.execFile;
        const originalSecret = machineStore.getBuildAccountSecret;
        const originalRoot = process.env.AEGIS_DATA_ROOT;
        const made = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-data-root-'));
        const root = viaJunction ? `${made}-link` : made;
        if (viaJunction) fs.symlinkSync(made, root, 'junction');
        const sid = 'S-1-5-21-100-200-300-1001';
        const order = [];

        childProcess.spawn = () => { order.push(['spawn']); return new EventEmitter(); };
        childProcess.execFile = (file, args, options, cb) => {
            if (/powershell\.exe$/i.test(file)) {
                order.push(['sid', options.env.AEGIS_SID_NAME]);
                setImmediate(() => cb(null, `${sid}\r\n`, ''));
            } else {
                order.push(['icacls', args]);
                setImmediate(() => cb(null, '', ''));
            }
        };
        machineStore.getBuildAccountSecret = () => 'account-password';
        process.env.AEGIS_DATA_ROOT = root;
        delete require.cache[require.resolve('../runtime')];
        delete require.cache[require.resolve('../ancestorAcl')];
        const isolatedRuntime = require('../runtime');
        t.after(() => {
            childProcess.spawn = originalSpawn;
            childProcess.execFile = originalExecFile;
            machineStore.getBuildAccountSecret = originalSecret;
            if (originalRoot === undefined) delete process.env.AEGIS_DATA_ROOT;
            else process.env.AEGIS_DATA_ROOT = originalRoot;
            delete require.cache[require.resolve('../runtime')];
            delete require.cache[require.resolve('../ancestorAcl')];
            if (viaJunction) fs.rmSync(root);
            fs.rmSync(made, { recursive: true, force: true });
        });

        // `current` as a publish leaves it: a junction onto the release it serves,
        // whose own parent Node walks when it resolves a module.
        const site = path.join(root, 'tenants', 'alpha', 'deploy', 'sites', 'shop');
        const release = path.join(site, 'releases', 'abc123');
        const current = path.join(site, 'current');
        const data = path.join(site, 'data');
        fs.mkdirSync(release, { recursive: true });
        fs.mkdirSync(data, { recursive: true });
        fs.symlinkSync(release, current, 'junction');

        await isolatedRuntime.spawnSandboxed({
            dir: current, account: 'run-a', startCmd: 'node server.js', port: 3201, env: {}, dataDir: data, proxyKey: 'k'
        });

        const traverse = order.filter((o) => o[0] === 'icacls' && o[1].some((a) => a.endsWith(':(X,RA,S)')));
        assert.deepStrictEqual(traverse.map((o) => o[1][0]), [
            root,
            path.join(root, 'tenants'),
            path.join(root, 'tenants', 'alpha'),
            path.join(root, 'tenants', 'alpha', 'deploy'),
            path.join(root, 'tenants', 'alpha', 'deploy', 'sites'),
            site,
            path.join(site, 'releases'),
            path.join(site, 'run-home')
        ]);
        for (const o of traverse) assert.strictEqual(o[1][2], `*${sid}:(X,RA,S)`);
        const lastTraverse = order.lastIndexOf(traverse[traverse.length - 1]);
        const firstGrant = order.findIndex((o) => o[0] === 'icacls' && o[1].some((a) => /\(OI\)\(CI\)/.test(a)));
        assert.ok(firstGrant > lastTraverse, 'the parents are crossed before the folders are granted');
        assert.strictEqual(order[order.length - 1][0], 'spawn', 'and before the process starts');
        assert.deepStrictEqual(order.filter((o) => o[0] === 'sid'), [['sid', 'run-a']]);
    });
}

for (const [name, linkAt] of [['a release', 'release'], ['current', 'current']]) {
    test(`${name} that points into another tenant: no entry on that tenant's folders, and the site does not start`, { skip: process.platform !== 'win32' && 'junctions and icacls are Windows only' }, async (t) => {
        const originalSpawn = childProcess.spawn;
        const originalExecFile = childProcess.execFile;
        const originalSecret = machineStore.getBuildAccountSecret;
        const originalRoot = process.env.AEGIS_DATA_ROOT;
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-data-root-'));
        const calls = [];
        let spawned = false;

        childProcess.spawn = () => { spawned = true; return new EventEmitter(); };
        childProcess.execFile = (file, args, options, cb) => {
            calls.push([file, args]);
            const out = /powershell\.exe$/i.test(file) ? 'S-1-5-21-100-200-300-1001\r\n' : '';
            setImmediate(() => cb(null, out, ''));
        };
        machineStore.getBuildAccountSecret = () => 'account-password';
        const warned = t.mock.method(console, 'warn', () => {});
        process.env.AEGIS_DATA_ROOT = root;
        delete require.cache[require.resolve('../runtime')];
        delete require.cache[require.resolve('../ancestorAcl')];
        const isolatedRuntime = require('../runtime');
        t.after(() => {
            childProcess.spawn = originalSpawn;
            childProcess.execFile = originalExecFile;
            machineStore.getBuildAccountSecret = originalSecret;
            if (originalRoot === undefined) delete process.env.AEGIS_DATA_ROOT;
            else process.env.AEGIS_DATA_ROOT = originalRoot;
            delete require.cache[require.resolve('../runtime')];
            delete require.cache[require.resolve('../ancestorAcl')];
            fs.rmSync(root, { recursive: true, force: true });
        });

        // The other tenant's release, and a link to it in this site's own tree.
        const foreign = path.join(root, 'tenants', 'beta', 'deploy', 'sites', 'x', 'releases', 'y');
        fs.mkdirSync(foreign, { recursive: true });
        const site = path.join(root, 'tenants', 'alpha', 'deploy', 'sites', 'shop');
        const data = path.join(site, 'data');
        fs.mkdirSync(path.join(site, 'releases'), { recursive: true });
        fs.mkdirSync(data, { recursive: true });
        let dir;
        if (linkAt === 'release') {
            dir = path.join(site, 'releases', 'abc123');
            fs.symlinkSync(foreign, dir, 'junction');
        } else {
            dir = path.join(site, 'current');
            fs.symlinkSync(foreign, dir, 'junction');
        }

        await assert.rejects(
            isolatedRuntime.spawnSandboxed({
                dir, account: 'run-a', startCmd: 'node server.js', port: 3202, env: {}, dataDir: data, proxyKey: 'k'
            }),
            (e) => e.code === 'runtime_acl_failed');

        const beta = path.join(root, 'tenants', 'beta').toLowerCase();
        const touched = calls.filter(([, args]) => args.some((a) => String(a).toLowerCase().startsWith(beta)));
        assert.deepStrictEqual(touched, [], 'nothing is written on the other tenant');
        assert.strictEqual(calls.filter(([file]) => /icacls/i.test(file)).length, 0, 'nothing is written at all');
        assert.strictEqual(spawned, false, 'the site does not start');
        assert.ok(warned.mock.calls.some((c) => String(c.arguments[0]).includes(dir)), 'a log line names the folder');
    });
}

/**
 * runtime.js under a data root of its own, with icacls and the SID lookup
 * intercepted. Returns the module, the site's folders and every icacls call.
 * `fail(args)` true makes that call exit non-zero, as icacls does.
 */
function recordedGrants(t, { fail = () => false, onCall = () => { } } = {}) {
    const originalSpawn = childProcess.spawn;
    const originalExecFile = childProcess.execFile;
    const originalSecret = machineStore.getBuildAccountSecret;
    const originalRoot = process.env.AEGIS_DATA_ROOT;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-data-root-'));
    const rec = { calls: [], spawned: false };

    childProcess.spawn = (file, args) => { rec.spawned = true; rec.spawnArgs = args; return new EventEmitter(); };
    childProcess.execFile = (file, args, options, cb) => {
        if (/powershell\.exe$/i.test(file)) return setImmediate(() => cb(null, 'S-1-5-21-100-200-300-1001\r\n', ''));
        onCall(args);
        rec.calls.push(args);
        const err = fail(args) ? Object.assign(new Error('icacls exited with 2'), { code: 2 }) : null;
        setImmediate(() => cb(err, '', ''));
    };
    machineStore.getBuildAccountSecret = () => 'account-password';
    process.env.AEGIS_DATA_ROOT = root;
    delete require.cache[require.resolve('../runtime')];
    delete require.cache[require.resolve('../ancestorAcl')];
    rec.runtime = require('../runtime');
    t.after(() => {
        childProcess.spawn = originalSpawn;
        childProcess.execFile = originalExecFile;
        machineStore.getBuildAccountSecret = originalSecret;
        if (originalRoot === undefined) delete process.env.AEGIS_DATA_ROOT;
        else process.env.AEGIS_DATA_ROOT = originalRoot;
        delete require.cache[require.resolve('../runtime')];
        delete require.cache[require.resolve('../ancestorAcl')];
        fs.rmSync(root, { recursive: true, force: true });
    });

    rec.site = path.join(root, 'tenants', 'alpha', 'deploy', 'sites', 'shop');
    rec.release = path.join(rec.site, 'releases', 'abc');
    rec.data = path.join(rec.site, 'data');
    fs.mkdirSync(rec.release, { recursive: true });
    fs.mkdirSync(rec.data, { recursive: true });
    // Pinned, as every data folder made since the keep file: a legacy one
    // is moved first (pinBeforeStart, tested on its own).
    fs.writeFileSync(path.join(rec.data, '.aegis-keep'), '');
    fs.writeFileSync(path.join(rec.site, 'data.pin.json'), JSON.stringify({ ino: String(fs.lstatSync(rec.data, { bigint: true }).ino), attempts: 0 }));
    // The grants proper, told from the traverse entries on the parents.
    rec.grants = () => rec.calls.filter((args) => args.some((a) => /\(OI\)\(CI\)/.test(a)));
    return rec;
}

const WINDOWS_ONLY = { skip: process.platform !== 'win32' && 'icacls runs on Windows only' };

test("a site's rights are set on its release, its home and its data alone, never down their trees", WINDOWS_ONLY, async (t) => {
    const rec = recordedGrants(t);
    await rec.runtime.spawnSandboxed({
        dir: rec.release, account: 'run-a', startCmd: 'node server.js', port: 3203, env: {}, dataDir: rec.data, proxyKey: 'k'
    });
    const home = path.join(rec.site, 'run-home', '3203');
    assert.deepStrictEqual(rec.grants(), [
        [rec.release, '/grant', 'run-a:(OI)(CI)(RX)', '/L', '/Q'],
        [home, '/grant', 'run-a:(OI)(CI)(M)', '/L', '/Q'],
        [rec.data, '/grant', 'run-a:(OI)(CI)(M)', '/L', '/Q']
    ]);
    const walking = rec.calls.filter((args) => args.some((a) => a === '/T' || a === '/C'));
    assert.deepStrictEqual(walking, [], 'no icacls call walks a tree or hides a failure');
    assert.strictEqual(rec.spawned, true);
});

test('served through `current`, the release it leads to is granted first, then `current` itself', WINDOWS_ONLY, async (t) => {
    const rec = recordedGrants(t);
    const current = path.join(rec.site, 'current');
    fs.symlinkSync(rec.release, current, 'junction');
    await rec.runtime.spawnSandboxed({
        dir: current, account: 'run-a', startCmd: 'node server.js', port: 3204, env: {}, dataDir: rec.data, proxyKey: 'k'
    });
    const read = rec.grants().filter((args) => args[2].endsWith('(RX)'));
    assert.deepStrictEqual(read, [
        [rec.release, '/grant', 'run-a:(OI)(CI)(RX)', '/L', '/Q'],
        [current, '/grant', 'run-a:(OI)(CI)(RX)', '/L', '/Q']
    ]);
    const walking = rec.calls.filter((args) => args.some((a) => a === '/T' || a === '/C'));
    assert.deepStrictEqual(walking, [], 'no icacls call walks a tree or hides a failure');
});

test('a grant icacls refuses on the data folder stops the start', WINDOWS_ONLY, async (t) => {
    const rec = recordedGrants(t, { fail: (args) => args[0] === rec.data && /\(OI\)\(CI\)/.test(args[2]) });
    await assert.rejects(rec.runtime.spawnSandboxed({
        dir: rec.release, account: 'run-a', startCmd: 'node server.js', port: 3205, env: {}, dataDir: rec.data, proxyKey: 'k'
    }), (e) => e.code === 'runtime_acl_failed');
    assert.strictEqual(rec.spawned, false, 'the site does not start without its data right');
});

test('no icacls call in the runtime walks a tree', () => {
    // `/T` goes through a junction a site placed in a folder it writes, `/L`
    // or not, and writes the site's right on whatever it points to.
    const source = fs.readFileSync(path.join(__dirname, '..', 'runtime.js'), 'utf8');
    assert.doesNotMatch(source, /['"]\/T['"]/);
});

/*
 * The run log, the profile folders and a stop that can be awaited.
 *
 * pwsh runs as SYSTEM, and the log it opens and the folders it made were in
 * the site's home, which the site account writes: a link there sent SYSTEM's
 * write anywhere. The log now goes to `run-logs`, a folder only SYSTEM opens;
 * the profile folders of a new home are made before the account has any
 * right on it.
 */

const H = require('./helpers/reparse');
const { requireRealFs } = require('./helpers/realFs');

test('the run log is in run-logs beside the home, by port, and never in the home', WINDOWS_ONLY, async (t) => {
    const rec = recordedGrants(t);
    await rec.runtime.spawnSandboxed({
        dir: rec.release, account: 'run-a', startCmd: 'node server.js', port: 3206, env: {}, dataDir: rec.data, proxyKey: 'k'
    });
    assert.strictEqual(rec.spawned, true);
    const args = rec.spawnArgs;
    assert.strictEqual(args[args.indexOf('-LogFile') + 1], path.join(rec.site, 'run-logs', '3206.log'));
    assert.ok(fs.statSync(path.join(rec.site, 'run-logs')).isDirectory());
});

test('a new home holds its profile folders before the account is granted anything on it', WINDOWS_ONLY, async (t) => {
    const home = () => path.join(rec.site, 'run-home', '3207');
    const seenAtFirstGrant = [];
    const rec = recordedGrants(t, {
        onCall: (args) => {
            if (seenAtFirstGrant.length || !String(args[0]).toLowerCase().startsWith(home().toLowerCase())) return;
            seenAtFirstGrant.push(['Temp', 'AppData', 'AppData\\Roaming', 'AppData\\Local'].filter((d) => fs.existsSync(path.join(home(), d))));
        }
    });
    await rec.runtime.spawnSandboxed({
        dir: rec.release, account: 'run-a', startCmd: 'node server.js', port: 3207, env: {}, dataDir: rec.data, proxyKey: 'k'
    });
    assert.deepStrictEqual(seenAtFirstGrant, [['Temp', 'AppData', 'AppData\\Roaming', 'AppData\\Local']]);
});

test('run-logs is a folder only SYSTEM opens, set again when an entry was added to it', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-run-logs-'));
    t.after(() => H.removeNoFollow(site));
    // A data root that hands Users modify: run-logs must not inherit it.
    H.icacls([site, '/grant', '*S-1-5-32-545:(OI)(CI)M', '/Q']);
    await runtime.prepareRunLog(site, 3210);
    const logs = path.join(site, 'run-logs');
    const line = () => H.daclLines(H.saveDacl(logs))[0];
    assert.match(line(), /^D:P/);
    assert.doesNotMatch(line(), /;BU\)|S-1-5-32-545/);
    H.icacls([logs, '/grant', '*S-1-5-32-545:(OI)(CI)M', '/Q']);
    await runtime.prepareRunLog(site, 3210);
    assert.doesNotMatch(line(), /;BU\)|S-1-5-32-545/, 'an entry added to run-logs survived the next start');
});

test('the log of the port is removed before the start, a link without what it points to, and the logs of old ports go', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-run-logs-'));
    t.after(() => H.removeNoFollow(site));
    const logs = path.join(site, 'run-logs');
    await runtime.prepareRunLog(site, 9);
    const witness = path.join(site, 'witness.txt');
    fs.writeFileSync(witness, 'other tenant');
    // A hard link stands in for a file link (a symbolic one needs a privilege).
    fs.linkSync(witness, path.join(logs, '9.log'));
    fs.writeFileSync(path.join(logs, '7.log'), 'old port');
    fs.writeFileSync(path.join(logs, '8.log'), 'the version still serving');
    fs.writeFileSync(path.join(logs, 'notes.txt'), 'not a log');
    assert.strictEqual(await runtime.prepareRunLog(site, 9, { keepPorts: [8] }), path.join(logs, '9.log'));
    assert.deepStrictEqual(fs.readdirSync(logs).sort(), ['8.log', 'notes.txt']);
    assert.strictEqual(fs.readFileSync(witness, 'utf8'), 'other tenant');
});

test('a restart tells the start which ports still serve, so their logs are kept', async () => {
    const before = [process.env.AEGIS_DEPLOY_RUNTIME, process.env.AEGIS_RUNTIME_ACCOUNTS];
    process.env.AEGIS_DEPLOY_RUNTIME = '1';
    process.env.AEGIS_RUNTIME_ACCOUNTS = 'run-a';
    const seen = [];
    const inner = fakeSpawn();
    const spawn = (opts) => { seen.push(opts.keepPorts); return inner(opts); };
    try {
        await runtime.restart({ slug: 'acme', project: { id: 'kp', port: 3085 }, dir: '.', startCmd: 'x', spawn, drainMs: 0 });
        await runtime.restart({ slug: 'acme', project: { id: 'kp', port: 3085 }, dir: '.', startCmd: 'x', spawn, keep: true });
        assert.deepStrictEqual(seen[0], []);
        assert.deepStrictEqual(seen[1], [runtime.portFor(3085, 0)]);
    } finally {
        runtime.stop('acme', 'kp');
        if (before[0] === undefined) delete process.env.AEGIS_DEPLOY_RUNTIME; else process.env.AEGIS_DEPLOY_RUNTIME = before[0];
        if (before[1] === undefined) delete process.env.AEGIS_RUNTIME_ACCOUNTS; else process.env.AEGIS_RUNTIME_ACCOUNTS = before[1];
    }
});

/** A child whose `exit` comes `after` ms after `kill`. */
function slowChild(after) {
    const child = new EventEmitter();
    child.pid = 1;
    child.exitCode = null;
    child.kill = () => { setTimeout(() => { child.exitCode = 0; child.emit('exit', 0, null); }, after); return true; };
    return child;
}

test('a stopped site can be awaited: settled after its process exits, never before', async () => {
    const child = slowChild(200);
    runtime._running.set('acme/ws', { slot: 0, port: 47290, child, account: 'run-a', startedAt: Date.now(), proxyKey: 'k' });
    let exited = false;
    child.once('exit', () => { exited = true; });
    runtime.stop('acme', 'ws');
    const r = await runtime.waitStopped('acme', 'ws', 5000);
    assert.strictEqual(exited, true, 'settled before the process exited');
    assert.deepStrictEqual(r, { timedOut: false });
});

test('a site with no process is stopped at once, and a process that never exits is given up on', async () => {
    const t0 = Date.now();
    assert.deepStrictEqual(await runtime.waitStopped('acme', 'none', 5000), { timedOut: false });
    assert.ok(Date.now() - t0 < 1000);
    const child = slowChild(60000);
    child.kill = () => true;
    runtime._draining.set('acme/stuck', { slot: 1, port: 47291, child, account: 'run-a', since: Date.now(), lastSeen: Date.now() });
    runtime.stop('acme', 'stuck');
    assert.deepStrictEqual(await runtime.waitStopped('acme', 'stuck', 100), { timedOut: true });
});

test('a stop nobody awaits keeps nothing once its process has exited', async () => {
    const child = slowChild(20);
    runtime._running.set('acme/leak', { slot: 0, port: 47292, child, account: 'run-a', startedAt: Date.now(), proxyKey: 'k' });
    runtime.stop('acme', 'leak');
    await new Promise((r) => child.once('exit', r));
    assert.ok(runtime._stopping, 'no view of the stopped processes');
    assert.strictEqual(runtime._stopping.has('acme/leak'), false);
});

test('a stop is waited for thirty seconds by default', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const child = slowChild(60000);
    child.kill = () => true;
    runtime._running.set('acme/thirty', { slot: 0, port: 47293, child, account: 'run-a', startedAt: Date.now(), proxyKey: 'k' });
    runtime.stop('acme', 'thirty');
    let settled = null;
    runtime.waitStopped('acme', 'thirty').then((r) => { settled = r; });
    t.mock.timers.tick(29999);
    await Promise.resolve();
    assert.strictEqual(settled, null, 'given up before thirty seconds');
    t.mock.timers.tick(1);
    await Promise.resolve();
    assert.deepStrictEqual(settled, { timedOut: true });
    runtime._stopping.delete('acme/thirty');
});
