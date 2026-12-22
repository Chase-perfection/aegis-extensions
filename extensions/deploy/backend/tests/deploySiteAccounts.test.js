'use strict';

// A site account holds rights on one project at a time. Before it serves
// another, of another organisation maybe, what it held on the first is taken
// back, the files it owns there included.

const test = require('node:test');
const assert = require('node:assert');
const childProcess = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const siteAccounts = require('../siteAccounts');
const projectStore = require('../projectStore');
const H = require('./helpers/reparse');

const WIN = process.platform === 'win32';
const SIDS = { 'run-a': 'S-1-5-21-1-2-3-1001', 'run-b': 'S-1-5-21-1-2-3-1002' };
const ACCOUNTS = ['run-a', 'run-b'];

/** A data root with projects `<tenant>/<id>`, and AEGIS_DATA_ROOT on it. */
function host(t, ...projects) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-accounts-'));
    const before = process.env.AEGIS_DATA_ROOT;
    process.env.AEGIS_DATA_ROOT = root;
    t.after(() => {
        if (before === undefined) delete process.env.AEGIS_DATA_ROOT; else process.env.AEGIS_DATA_ROOT = before;
        H.removeNoFollow(root);
    });
    const dir = (name) => path.join(root, 'tenants', name.split('/')[0], 'deploy', 'sites', name.split('/')[1]);
    for (const p of projects) {
        for (const sub of ['data', path.join('run-home', '3200'), path.join('releases', 'abc')]) fs.mkdirSync(path.join(dir(p), sub), { recursive: true });
    }
    return { root, dir, name: (d) => path.relative(path.join(root, 'tenants'), d).split(path.sep).filter((_, i) => i === 0 || i === 3).join('/') };
}

/** The steps of a claim, recorded; `lists` says whose entry each project folder holds. */
function deps(h, { lists = {}, fail = () => false } = {}) {
    const steps = [];
    return {
        steps,
        platform: 'win32', log: () => { },
        sidOf: async (a) => SIDS[a],
        end: async (a) => { steps.push(`end ${a}`); },
        free: async (d, sid) => {
            const who = Object.keys(SIDS).find((a) => SIDS[a] === sid);
            steps.push(`free ${who} ${h.name(d)}`);
            if (fail(h.name(d), who)) throw new Error('icacls failed');
        },
        acl: {
            daclEntries: (d) => {
                const project = Object.keys(lists).find((p) => d.startsWith(h.dir(p) + path.sep));
                return (project && path.basename(d) === 'data' ? lists[project] : []).map((a) => ({ sid: SIDS[a] }));
            }
        }
    };
}

const held = (h, account) => siteAccounts._read()[account].projects.map((p) => h.name(path.resolve(h.root, p))).sort();

test('an account that moves to another organisation is ended, then released from the project it leaves', async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki');
    const d = deps(h);
    await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d);
    assert.deepStrictEqual(d.steps, [], 'nothing to take back the first time');
    await siteAccounts.claim('run-a', h.dir('beta/wiki'), ACCOUNTS, d);
    assert.deepStrictEqual(d.steps, ['end run-a', 'free run-a alpha/shop']);
    assert.deepStrictEqual(held(h, 'run-a'), ['beta/wiki']);
});

test('a project that changes account: the one that held it is released before the new one starts', async (t) => {
    const h = host(t, 'alpha/shop');
    const d = deps(h);
    await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d);
    await siteAccounts.claim('run-b', h.dir('alpha/shop'), ACCOUNTS, d);
    assert.deepStrictEqual(d.steps, ['end run-a', 'free run-a alpha/shop']);
    assert.deepStrictEqual([held(h, 'run-a'), held(h, 'run-b')], [[], ['alpha/shop']]);
});

test('the same project under the same account moves nothing', async (t) => {
    const h = host(t, 'alpha/shop');
    const d = deps(h);
    for (let i = 0; i < 3; i++) await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d);
    assert.deepStrictEqual(d.steps, []);
});

test('an install with no record: what each account still holds is read on the access lists of every organisation', async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki', 'beta/blog');
    const d = deps(h, { lists: { 'alpha/shop': ['run-a', 'run-b'], 'beta/wiki': ['run-a'] } });
    await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d);
    assert.deepStrictEqual(d.steps.sort(), ['end run-a', 'end run-b', 'free run-a beta/wiki', 'free run-b alpha/shop']);
    assert.deepStrictEqual([held(h, 'run-a'), held(h, 'run-b')], [['alpha/shop'], []]);
});

test('an access list that cannot be read counts as held by every account', async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki');
    const d = deps(h);
    d.acl.daclEntries = (dir) => { if (dir.startsWith(h.dir('beta/wiki'))) throw new Error('unreadable'); return []; };
    await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d);
    assert.deepStrictEqual(d.steps, ['end run-a', 'free run-a beta/wiki']);
    assert.deepStrictEqual(held(h, 'run-b'), ['beta/wiki'], 'released when run-b, or that project, next starts');
});

test('a release that fails refuses the start and is asked again', async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki');
    let broken = true;
    const d = deps(h, { fail: () => broken });
    await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d);
    await assert.rejects(siteAccounts.claim('run-a', h.dir('beta/wiki'), ACCOUNTS, d), (e) => e.code === 'runtime_acl_failed');
    assert.deepStrictEqual(held(h, 'run-a'), ['alpha/shop'], 'forgotten although it still holds it');
    broken = false;
    await siteAccounts.claim('run-a', h.dir('beta/wiki'), ACCOUNTS, d);
    assert.deepStrictEqual(held(h, 'run-a'), ['beta/wiki']);
});

test('a deleted project is forgotten, and an account made again under the same name is looked for again', async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki');
    const d = deps(h);
    await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d);
    H.removeNoFollow(h.dir('alpha/shop'));
    await siteAccounts.claim('run-a', h.dir('beta/wiki'), ACCOUNTS, d);
    assert.deepStrictEqual(d.steps, []);
    let scanned = false;
    await siteAccounts.claim('run-a', h.dir('beta/wiki'), ACCOUNTS, Object.assign({}, d, {
        sidOf: async (a) => (a === 'run-a' ? 'S-1-5-21-1-2-3-2001' : SIDS[a]), acl: { daclEntries: () => { scanned = true; return []; } }
    }));
    assert.ok(scanned);
});

test('a listed account Windows does not have stops no other site, an account that cannot be looked up does', async (t) => {
    const h = host(t, 'alpha/shop');
    const d = deps(h);
    const sidOf = (missing) => async (a) => { if (a === 'run-b') throw Object.assign(new Error('no'), { missing }); return SIDS[a]; };
    await assert.rejects(siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, Object.assign({}, d, { sidOf: sidOf(false) })), (e) => e.code === 'runtime_acl_failed');
    await siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, Object.assign({}, d, { sidOf: sidOf(true) }));
    assert.deepStrictEqual(held(h, 'run-a'), ['alpha/shop']);
    await assert.rejects(siteAccounts.claim('run-b', h.dir('alpha/shop'), ACCOUNTS, Object.assign({}, d, { sidOf: sidOf(true) })), (e) => e.code === 'runtime_acl_failed');
});

test('an account taken off the list is ended and released all the same, one that is gone is only released', async (t) => {
    const h = host(t, 'alpha/shop');
    for (const missing of [false, true]) {
        const d = deps(h);
        await siteAccounts.claim('run-b', h.dir('alpha/shop'), ['run-b'], d);
        d.steps.length = 0;
        const end = d.end;
        d.end = async (a) => { await end(a); if (missing) throw Object.assign(new Error('gone'), { missing }); };
        await siteAccounts.claim('run-a', h.dir('alpha/shop'), ['run-a'], d);
        assert.deepStrictEqual(d.steps.slice(-2), ['end run-b', 'free run-b alpha/shop']);
        assert.deepStrictEqual(held(h, 'run-b'), []);
    }
});

test('starts that come together are taken one after the other', async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki');
    const d = deps(h, { lists: { 'alpha/shop': ['run-b'], 'beta/wiki': ['run-a'] } });
    await Promise.all([
        siteAccounts.claim('run-a', h.dir('alpha/shop'), ACCOUNTS, d),
        siteAccounts.claim('run-b', h.dir('beta/wiki'), ACCOUNTS, d)
    ]);
    assert.deepStrictEqual([held(h, 'run-a'), held(h, 'run-b')], [['alpha/shop'], ['beta/wiki']]);
    assert.deepStrictEqual(d.steps.filter((s) => s.startsWith('free')).sort(), ['free run-a beta/wiki', 'free run-b alpha/shop']);
});

test('the account chosen: the one the project had, else one that holds nothing', async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki', 'beta/blog');
    const d = deps(h);
    await siteAccounts.claim('run-b', h.dir('alpha/shop'), ACCOUNTS, d);
    assert.strictEqual(siteAccounts.choose(ACCOUNTS, h.dir('alpha/shop')), 'run-b');
    assert.strictEqual(siteAccounts.choose(['run-b', 'run-a'], h.dir('beta/wiki')), 'run-a');
    assert.strictEqual(siteAccounts.choose(['run-b'], h.dir('beta/wiki')), 'run-b', 'none is refused while one is free');
    assert.strictEqual(siteAccounts.choose([], h.dir('beta/wiki')), undefined);
});

test('ending an account waits for the removal it is making', async () => {
    const order = [];
    let done;
    const removal = siteAccounts.exclusive('run-a', () => new Promise((r) => { done = r; }).then(() => order.push('removed')));
    const ending = siteAccounts.exclusive('RUN-A', async () => order.push('ended'));
    await siteAccounts.exclusive('run-b', async () => order.push('other'));
    done();
    await Promise.all([removal, ending]);
    assert.deepStrictEqual(order, ['other', 'removed', 'ended']);
});

// For real: needs pwsh 7, which the CI runner has. A well-known SID stands for
// the account that leaves; deploySandboxIntegration.test.js has a real one.
const HAS_PWSH = WIN && childProcess.spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;

test('for real: a release leaves no entry of the account, at any depth, and goes through no link', { skip: !HAS_PWSH && process.env.AEGIS_REQUIRE_REAL_FS !== '1' && 'needs Windows and pwsh 7' }, async (t) => {
    const h = host(t, 'alpha/shop', 'beta/wiki');
    const OLD = 'S-1-5-19';
    const site = h.dir('alpha/shop');
    const data = path.join(site, 'data');
    const icacls = (target, ...args) => childProcess.execFileSync('icacls', [path.toNamespacedPath(target), ...args, '/Q'], { stdio: 'pipe' });
    const lists = (dir) => H.saveDacl(dir, { tree: true });

    fs.rmdirSync(data);
    projectStore.ensureDataDir({ root: path.join(h.root, 'tenants', 'alpha') }, 'shop');
    fs.mkdirSync(path.join(data, 'uploads'));
    fs.writeFileSync(path.join(data, 'app.db'), 'db');
    fs.writeFileSync(path.join(data, 'uploads', 'a b.png'), 'png');
    fs.writeFileSync(path.join(site, 'releases', 'abc', 'server.js'), 'x');
    let deep = path.join(data, 'uploads');
    for (let i = 0; i < 6; i++) { deep = path.join(deep, 'd'.repeat(50)); fs.mkdirSync(deep); }
    const far = path.join(deep, 'far.txt');
    fs.writeFileSync(far, 'far');
    assert.ok(far.length > 260);
    for (const d of [data, path.join(site, 'releases', 'abc')]) icacls(d, '/grant', `*${OLD}:(OI)(CI)(M)`);
    // What the account did to its own files: an entry of its own, inheritance cut.
    icacls(path.join(data, 'app.db'), '/inheritance:d', '/grant', `*${OLD}:F`);
    icacls(far, '/grant', `*${OLD}:F`);
    icacls(path.join(site, 'releases', 'abc', 'server.js'), '/grant', `*${OLD}:RX`);
    // And a junction to another organisation's folder.
    const other = path.join(h.dir('beta/wiki'), 'data');
    fs.writeFileSync(path.join(other, 'theirs.db'), 'x');
    icacls(other, '/grant', `*${OLD}:(OI)(CI)(R)`);
    H.junction(path.join(data, 'uploads', 'link'), other);
    H.junction(path.join(site, 'current'), path.join(site, 'releases', 'abc'));
    // And a folder it closed to everyone but itself, the service included.
    const locked = path.join(data, 'uploads', 'locked');
    fs.mkdirSync(path.join(locked, 'in'), { recursive: true });
    fs.writeFileSync(path.join(locked, 'in', 'l.txt'), 'l');
    icacls(path.join(locked, 'in', 'l.txt'), '/grant', `*${OLD}:F`);
    icacls(locked, '/inheritance:r', '/grant', `*${OLD}:(OI)(CI)F`);
    assert.throws(() => fs.readdirSync(locked), 'the folder is not closed: this test would prove nothing');
    const theirs = lists(other);
    // The order of the entries is icacls's own and differs between hosts.
    const keepList = () => H.saveDacl(path.join(data, '.aegis-keep')).match(/\([^()]*\)|^D:\w*/gm).sort();
    const keep = keepList();

    await siteAccounts.release(site, OLD);

    assert.strictEqual(lists(other), theirs, 'the junction was followed');
    const named = /;LS\)/;
    assert.doesNotMatch(H.saveDacl(data), named);
    for (const f of [path.join(data, 'app.db'), path.join(data, 'uploads'), path.join(data, 'uploads', 'a b.png'), locked, path.join(locked, 'in'), path.join(locked, 'in', 'l.txt'), path.join(site, 'releases', 'abc'), path.join(site, 'releases', 'abc', 'server.js')]) {
        assert.doesNotMatch(H.saveDacl(f), named, f);
    }
    const out = path.join(h.root, 'far.acl');
    icacls(far, '/save', out);
    assert.doesNotMatch(fs.readFileSync(out, 'utf16le'), named, 'a path over 260 characters kept its entry');
    assert.deepStrictEqual(keepList(), keep, 'the keep file is open to the next account');
    assert.ok(projectStore.isPinnedDir(data));
    assert.strictEqual(fs.readFileSync(path.join(data, 'app.db'), 'utf8'), 'db');
    // Closed on itself no more: the next account's right reaches it.
    icacls(data, '/grant', '*S-1-5-20:(OI)(CI)(M)');
    assert.match(H.saveDacl(path.join(data, 'app.db')), /;NS\)/);
});

test('a release takes the entry off each folder, gives back what they hold, the pinned keep file excepted', async (t) => {
    const h = host(t, 'alpha/shop');
    const site = h.dir('alpha/shop');
    fs.mkdirSync(path.join(site, 'data.legacy-' + 'a'.repeat(32)));
    fs.mkdirSync(path.join(site, 'staging'));
    const steps = [];
    const at = (d) => path.relative(site, d).split(path.sep).join('/').replace(/a{32}/, 'x');
    await siteAccounts.release(site, 'S-1-5-19', {
        run: async (d, args) => { steps.push(`${args.join(' ')} ${at(d)}`); },
        give: async (dirs) => { steps.push(`give ${dirs.map((d) => at(d.path) + (d.except ? ` but ${d.except}` : '')).join(', ')}`); },
        store: { isPinnedDir: (d) => path.basename(d) === 'data', KEEP_FILE: '.aegis-keep' }
    });
    const dirs = ['data', 'data.legacy-x', 'run-home/3200', 'releases/abc'];
    assert.deepStrictEqual(steps, [...dirs.map((d) => `/remove *S-1-5-19 ${d}`), `give data but .aegis-keep, ${dirs.slice(1).join(', ')}`]);
});
