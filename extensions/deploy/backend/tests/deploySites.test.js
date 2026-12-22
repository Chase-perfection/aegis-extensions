/**
 * The two pieces of the static-site slice that fail silently if they break.
 *
 * `resolveFile` serves bytes from disk to anyone who can reach the site port, so
 * a path that escapes the site directory would publish the tenant's tree.
 * `assertServableAsIs` is the boundary that keeps repository code from running
 * on the audit server: if it ever stops refusing a project that needs building,
 * the next step is someone adding `npm ci` behind it.
 */

'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { resolveFile } = require('../siteServer');
const { assertServableAsIs } = require('../cloner');
const projectStore = require('../projectStore');
const { PROJECT_ID_RE } = projectStore;

function tmpTree() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-sites-'));
    const site = path.join(root, 'current');
    fs.mkdirSync(path.join(site, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(site, 'index.html'), '<h1>ok</h1>');
    fs.writeFileSync(path.join(site, 'assets', 'app.css'), 'body{}');
    // The file a traversal would be reaching for.
    fs.writeFileSync(path.join(root, 'secret.txt'), 'tenant data');
    return { root, site };
}

test('resolveFile serves a file inside the site', () => {
    const { site } = tmpTree();
    assert.strictEqual(resolveFile(site, ['index.html']), path.join(site, 'index.html'));
    assert.strictEqual(resolveFile(site, ['assets', 'app.css']), path.join(site, 'assets', 'app.css'));
});

test('resolveFile falls back to index.html for a directory', () => {
    const { site } = tmpTree();
    assert.strictEqual(resolveFile(site, ['']), path.join(site, 'index.html'));
});

test('resolveFile refuses to leave the site directory', () => {
    const { site } = tmpTree();
    for (const attempt of [
        ['..', 'secret.txt'],
        ['assets', '..', '..', 'secret.txt'],
        ['%2e%2e', 'secret.txt'],          // encoded, decoded before resolution
        ['..%2fsecret.txt'],
        ['....', '....', 'secret.txt']
    ]) {
        assert.strictEqual(resolveFile(site, attempt), null,
            `${attempt.join('/')} must not resolve`);
    }
});

test('resolveFile refuses a segment that is not valid percent-encoding', () => {
    const { site } = tmpTree();
    assert.strictEqual(resolveFile(site, ['%ZZ']), null);
});

// aegis.access.json decides on the URL as accessPolicy.normalisePath reads it,
// where `/` is the only separator. Windows reads more into a name than that, so
// a URL can name a protected file in a spelling the policy does not recognise.
// resolveFile refuses every such spelling instead of serving it.
test('resolveFile refuses a segment Windows reads as a separator or a stream', () => {
    const { site } = tmpTree();
    for (const attempt of [
        ['index.html%5C..%5Cassets%5Capp.css'],   // the policy sees one segment
        ['index.html\\..\\assets\\app.css'],
        ['assets', 'app.css::$DATA'],
        ['assets', 'app.css%3A%3A%24DATA']
    ]) {
        assert.strictEqual(resolveFile(site, attempt), null, `${attempt.join('/')} must not resolve`);
    }
});

test('resolveFile refuses a name Windows would rewrite into another one', () => {
    const { site } = tmpTree();
    for (const attempt of [
        ['assets.', 'app.css'],
        ['assets', 'app.css.'],
        ['assets%20', 'app.css'],
        ['assets', 'app.css%20']
    ]) {
        assert.strictEqual(resolveFile(site, attempt), null, `${attempt.join('/')} must not resolve`);
    }
});

test('resolveFile refuses an 8.3 short name for a long one', (t) => {
    const { site } = tmpTree();
    fs.mkdirSync(path.join(site, 'protectedarea'));
    fs.writeFileSync(path.join(site, 'protectedarea', 'page.html'), 'private');
    if (!fs.existsSync(path.join(site, 'PROTEC~1'))) {
        t.skip('this volume does not generate 8.3 names');
        return;
    }
    assert.strictEqual(resolveFile(site, ['PROTEC~1', 'page.html']), null);
    assert.strictEqual(resolveFile(site, ['protectedarea', 'page.html']),
        path.join(site, 'protectedarea', 'page.html'));
});

test('resolveFile still serves a name in another case', (t) => {
    const { site } = tmpTree();
    if (!fs.existsSync(path.join(site, 'ASSETS'))) return t.skip('names differ by case on this disk');
    const served = resolveFile(site, ['Assets', 'App.css']);
    assert.ok(served && served.toLowerCase() === path.join(site, 'assets', 'app.css').toLowerCase());
});

test('resolveFile gives no directory listing when index.html is missing', () => {
    const { site } = tmpTree();
    assert.strictEqual(resolveFile(site, ['assets']), null);
});

test('assertServableAsIs accepts a plain static site', () => {
    const { site } = tmpTree();
    assert.doesNotThrow(() => assertServableAsIs(site));
});

test('assertServableAsIs refuses a repository that needs building', () => {
    const { root } = tmpTree();
    const built = path.join(root, 'needs-build');
    fs.mkdirSync(built);
    fs.writeFileSync(path.join(built, 'package.json'), '{"scripts":{"build":"vite build"}}');
    assert.throws(() => assertServableAsIs(built), (e) => e.code === 'needs_build',
        'running an untrusted build command needs the container, not this path');
});

// A Vite tree keeps an index.html at the root of its source folder, so "does an
// index.html exist" answers yes for something that serves a blank page. This is
// the shape of example-org/internal-site, and pointing an operator at
// `frontend` would have published nothing and reported success.
test('assertServableAsIs refuses a folder whose index.html is a build entry point', () => {
    const { root } = tmpTree();
    const repo = path.join(root, 'vite');
    fs.mkdirSync(path.join(repo, 'frontend'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'infra'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'frontend', 'index.html'),
        '<!doctype html><body><div id="root"></div>' +
        '<script type="module" src="/src/main.tsx"></script></body>');
    fs.writeFileSync(path.join(repo, 'frontend', 'package.json'), '{}');
    fs.writeFileSync(path.join(repo, 'infra', 'Dockerfile'), 'FROM nginx');
    assert.throws(() => assertServableAsIs(repo), (e) =>
        e.code === 'needs_build' && !e.rootDir,
        'a folder that serves a blank page must not be offered as the fix');
});

// Same test applied to the folder the operator chose themselves, where an
// index.html exists and provably cannot work.
test('assertServableAsIs refuses a build entry point at the served root', () => {
    const { root } = tmpTree();
    const repo = path.join(root, 'viteroot');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, 'index.html'),
        '<script type="module" src="/src/main.tsx"></script>');
    assert.throws(() => assertServableAsIs(repo), (e) => e.code === 'needs_build');
});

// A package.json alone does not make a page unservable: a static site is allowed
// to carry one for its linter, and the operator pointed at this folder.
test('assertServableAsIs serves a real page that has a package.json beside it', () => {
    const { root } = tmpTree();
    const repo = path.join(root, 'linted');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, 'index.html'), '<script src="app.js"></script>');
    fs.writeFileSync(path.join(repo, 'package.json'), '{"devDependencies":{"eslint":"*"}}');
    assert.doesNotThrow(() => assertServableAsIs(repo));
});

// The case the suggestion exists for: a genuine static site one level down, with
// the build machinery in a sibling folder that has nothing to do with it.
test('assertServableAsIs points at a subfolder that really holds a site', () => {
    const { root } = tmpTree();
    const repo = path.join(root, 'split');
    fs.mkdirSync(path.join(repo, 'site'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'infra'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'site', 'index.html'), '<h1>hello</h1>');
    fs.writeFileSync(path.join(repo, 'infra', 'Dockerfile'), 'FROM nginx');
    assert.throws(() => assertServableAsIs(repo), (e) =>
        e.code === 'no_index' && e.rootDir === 'site');
});

// Still source when nothing underneath is servable: front end in `app/`, no
// index.html anywhere. Nothing to point at, so `needs_build` is the honest answer.
test('assertServableAsIs still refuses source with no site under it', () => {
    const { root } = tmpTree();
    const repo = path.join(root, 'allsource');
    fs.mkdirSync(path.join(repo, 'app'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'app', 'package.json'), '{"scripts":{"build":"vite build"}}');
    assert.throws(() => assertServableAsIs(repo), (e) => e.code === 'needs_build');
});

// Its own code, and not `no_index`: that one means a subfolder has the site and
// carries its name, so reusing it here told an operator to point the subfolder
// field at a folder that does not exist. This tree has no page anywhere, which
// is what an application repository looks like.
test('assertServableAsIs calls a tree with no entry point anywhere not_a_site', () => {
    const { root } = tmpTree();
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    assert.throws(() => assertServableAsIs(empty), (e) =>
        e.code === 'not_a_site' && e.rootDir === undefined);
});

// The shape of a reporting app repository: a Python application, no index.html at the
// root and none one level down either.
test('assertServableAsIs calls an application repository not_a_site, not no_index', () => {
    const { root } = tmpTree();
    const repo = path.join(root, 'pyapp');
    fs.mkdirSync(path.join(repo, 'packaging', 'api'), { recursive: true });
    fs.writeFileSync(path.join(repo, 'packaging', 'api', 'app.py'), 'print(1)');
    fs.writeFileSync(path.join(repo, 'README.md'), '# app');
    assert.throws(() => assertServableAsIs(repo), (e) => e.code === 'not_a_site');
});

// A project id becomes a directory name and a URL segment.
test('a project id cannot be a path', () => {
    for (const bad of ['..', 'a/b', 'a\\b', '.hidden', '-lead', 'UPPER', '']) {
        assert.ok(!PROJECT_ID_RE.test(bad), `${bad} must be refused`);
    }
    assert.ok(PROJECT_ID_RE.test('my-site'));
});

// Deleting a project is the only way to undo a mistaken one, and it touches
// three things: the record, the folder, and the listener. The first two are what
// a wrong id would damage.
test('deleteProject removes the record and the files, and only the named one', () => {
    const { root } = tmpTree();
    const tenantPaths = { root: path.join(root, 'tenant') };
    for (const id of ['keep', 'drop']) {
        projectStore.saveProject(tenantPaths, { id, name: id, port: 3081 });
        fs.mkdirSync(projectStore.currentDir(tenantPaths, id), { recursive: true });
        fs.writeFileSync(path.join(projectStore.currentDir(tenantPaths, id), 'index.html'), 'x');
    }

    const removed = projectStore.deleteProject(tenantPaths, 'drop');
    assert.strictEqual(removed.id, 'drop');
    assert.deepStrictEqual(projectStore.listProjects(tenantPaths).map((p) => p.id), ['keep']);
    assert.ok(!fs.existsSync(projectStore.projectDir(tenantPaths, 'drop')));
    assert.ok(fs.existsSync(projectStore.currentDir(tenantPaths, 'keep')));

    assert.strictEqual(projectStore.deleteProject(tenantPaths, 'drop'), null,
        'deleting twice must report the second one as absent, not throw');
});

/*
 * Deleting a project, once a site account may have written in it.
 *
 * The folder is moved out of the way in one call, before the record goes, so a
 * project made again under the same id starts from an empty folder. Moving a
 * folder with a file open in it is refused: the project is then kept whole and
 * the caller is told to try again. What the move parked is removed later, off
 * the request: the folders a site account wrote, as that account; the rest,
 * which only SYSTEM writes, by the backend; a folder granted to an account
 * Deploy does not know is left aside, renamed, for an administrator.
 */

const SY = 'S-1-5-18';
const BA = 'S-1-5-32-544';
const SVC = 'S-1-5-21-9-9-9-500';
const RUN_A = 'S-1-5-21-1-2-3-1001';

function tenantWith(id) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-delete-'));
    const tenantPaths = { root: path.join(root, 'tenant') };
    projectStore.saveProject(tenantPaths, { id, name: id, port: 3081 });
    const dir = projectStore.projectDir(tenantPaths, id);
    fs.mkdirSync(path.join(dir, 'current'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'current', 'index.html'), 'x');
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(path.join(dir, 'data', 'db.json'), '{}');
    fs.mkdirSync(path.join(dir, 'run-home', '3200'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-home', '3200', 'cache.bin'), 'c');
    return { root, tenantPaths, dir, sites: path.dirname(dir) };
}

/** An access-list reader that answers from a table, by folder name. */
function fakeAcl(explicitByName) {
    return {
        SYSTEM_SID: SY, ADMINISTRATORS_SID: BA,
        serviceSid: () => SVC,
        daclMatches: () => true,
        exactDacl: () => { },
        daclEntries: (dir) => (explicitByName[path.basename(dir)] || []).map((sid) => ({ type: 'A', flags: ['OI', 'CI'], mask: 0x1301bf, sid }))
            .concat([{ type: 'A', flags: ['OI', 'CI', 'ID'], mask: 0x1f01ff, sid: SY }])
    };
}

function purgeDeps(over) {
    const ran = [];
    return Object.assign({
        ran,
        platform: 'win32',
        accounts: () => ['run-a'],
        settle: async () => { },
        sidOf: async (a) => (a === 'run-a' ? RUN_A : 'S-1-5-21-1-2-3-9999'),
        acl: fakeAcl({ data: [RUN_A], 3200: [RUN_A] }),
        runAs: async ({ account, target }) => {
            ran.push([account, path.basename(target)]);
            fs.rmSync(target, { recursive: true, force: true });
        }
    }, over || {});
}

test('deleting moves the project folder aside at once, then forgets the record', () => {
    const { tenantPaths, dir, sites } = tenantWith('drop');
    let parked = null;
    const removed = projectStore.deleteProject(tenantPaths, 'drop', { purge: (p) => { parked = p; } });
    assert.strictEqual(removed.id, 'drop');
    assert.strictEqual(fs.existsSync(dir), false, 'the name is not free');
    assert.match(path.basename(parked), /^\.deleted-[0-9a-f]{32}$/);
    assert.strictEqual(path.dirname(parked), sites);
    assert.ok(fs.existsSync(path.join(parked, 'data', 'db.json')), 'the parked folder was not the project');
    assert.deepStrictEqual(projectStore.listProjects(tenantPaths), []);
});

test('a project with a file held open is kept whole and the delete answers project_busy', { skip: process.platform !== 'win32' && 'a held file blocks a rename on Windows only' }, (t) => {
    const { tenantPaths, dir } = tenantWith('held');
    const fd = fs.openSync(path.join(dir, 'current', 'index.html'), 'r');
    t.after(() => { try { fs.closeSync(fd); } catch (_) { } });
    let purged = false;
    assert.throws(() => projectStore.deleteProject(tenantPaths, 'held', { purge: () => { purged = true; } }),
        (e) => e.code === 'project_busy' && e.status === 409);
    assert.deepStrictEqual(projectStore.listProjects(tenantPaths).map((p) => p.id), ['held']);
    assert.ok(fs.existsSync(path.join(dir, 'data', 'db.json')));
    assert.strictEqual(purged, false);
    fs.closeSync(fd);
    assert.strictEqual(projectStore.deleteProject(tenantPaths, 'held', { purge: () => { } }).id, 'held', 'the retry was refused');
});

test('a parked project: what the site account wrote is removed as that account, the rest by the backend', async () => {
    const { tenantPaths, sites } = tenantWith('gone');
    let parked = null;
    projectStore.deleteProject(tenantPaths, 'gone', { purge: (p) => { parked = p; } });
    const deps = purgeDeps();
    const r = await projectStore.purgeParked(parked, deps);
    assert.deepStrictEqual(deps.ran.sort(), [['run-a', '3200'], ['run-a', 'data']]);
    assert.strictEqual(fs.existsSync(parked), false);
    assert.deepStrictEqual(r, { removed: true });
    assert.deepStrictEqual(fs.readdirSync(sites), []);
});

// The account cannot remove the keep file of a pinned data folder, nor may
// the backend walk what an update left aside: the account writes there too.
test('a pinned data folder and a legacy one left aside are removed as the account, the keep file by the backend', async () => {
    const { tenantPaths, dir, sites } = tenantWith('pinned');
    const data = path.join(dir, 'data');
    fs.writeFileSync(path.join(data, '.aegis-keep'), '');
    fs.writeFileSync(path.join(dir, 'data.pin.json'), JSON.stringify({ ino: String(fs.lstatSync(data, { bigint: true }).ino), attempts: 0 }));
    const aside = 'data.legacy-' + 'b'.repeat(32);
    fs.mkdirSync(path.join(dir, aside));
    fs.writeFileSync(path.join(dir, aside, 'stuck.db'), 's');
    let parked = null;
    projectStore.deleteProject(tenantPaths, 'pinned', { purge: (p) => { parked = p; } });
    const ran = [];
    const deps = purgeDeps({
        acl: fakeAcl({ data: [RUN_A], 3200: [RUN_A], [aside]: [RUN_A] }),
        runAs: async ({ account, target }) => {
            ran.push([account, path.basename(target)]);
            for (const n of fs.readdirSync(target)) if (n !== '.aegis-keep') fs.rmSync(path.join(target, n), { recursive: true });
            if (!fs.readdirSync(target).length) fs.rmdirSync(target);
        }
    });
    assert.deepStrictEqual(await projectStore.purgeParked(parked, deps), { removed: true });
    assert.deepStrictEqual(ran.sort(), [['run-a', '3200'], ['run-a', 'data'], ['run-a', aside]]);
    assert.deepStrictEqual(fs.readdirSync(sites), []);
});

// The check at start ends every process of an account, the removal of a
// deleted project among them: cut short, it would end as a residue.
test('the account is settled before it removes anything, and one that is not leaves the folder for the next sweep', async () => {
    const { tenantPaths } = tenantWith('settle');
    let parked = null;
    projectStore.deleteProject(tenantPaths, 'settle', { purge: (p) => { parked = p; } });
    const steps = [];
    const deps = purgeDeps({ settle: async (a) => { steps.push(`settle ${a}`); throw new Error('still there'); } });
    assert.deepStrictEqual(await projectStore.purgeParked(parked, deps), { busy: true });
    assert.deepStrictEqual([steps, deps.ran], [['settle run-a'], []]);
    assert.ok(fs.existsSync(path.join(parked, 'data', 'db.json')), 'touched before the account was settled');
    const again = purgeDeps({ settle: async (a) => { steps.push(`settle ${a}`); } });
    assert.deepStrictEqual(await projectStore.purgeParked(parked, again), { removed: true });
});

test('a keep file in a data folder that is not pinned is the account\'s: the backend does not remove it', async () => {
    const { tenantPaths, dir } = tenantWith('fake-keep');
    fs.writeFileSync(path.join(dir, 'data', '.aegis-keep'), 'mine');
    let parked = null;
    projectStore.deleteProject(tenantPaths, 'fake-keep', { purge: (p) => { parked = p; } });
    const r = await projectStore.purgeParked(parked, purgeDeps({
        runAs: async ({ target }) => { for (const n of fs.readdirSync(target)) if (n !== '.aegis-keep') fs.rmSync(path.join(target, n), { recursive: true }); }
    }));
    assert.ok(r.residue, JSON.stringify(r));
    assert.ok(fs.existsSync(path.join(r.residue, 'data', '.aegis-keep')));
});

test('nothing parked is touched before the project processes have exited', async () => {
    const { tenantPaths } = tenantWith('slow');
    let parked = null;
    projectStore.deleteProject(tenantPaths, 'slow', { purge: (p) => { parked = p; } });
    let release;
    const stopped = new Promise((r) => { release = r; });
    const deps = purgeDeps({ stopped });
    const purging = projectStore.purgeParked(parked, deps);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepStrictEqual(deps.ran, []);
    assert.ok(fs.existsSync(path.join(parked, 'data', 'db.json')));
    release({ timedOut: false });
    await purging;
    assert.strictEqual(fs.existsSync(parked), false);
});

test('a folder granted to an account Deploy does not know is left aside as a residue, untouched', async () => {
    const { tenantPaths, sites } = tenantWith('odd');
    let parked = null;
    projectStore.deleteProject(tenantPaths, 'odd', { purge: (p) => { parked = p; } });
    const deps = purgeDeps({ acl: fakeAcl({ data: [RUN_A, 'S-1-5-21-7-7-7-1234'], 3200: [RUN_A] }) });
    const r = await projectStore.purgeParked(parked, deps);
    assert.deepStrictEqual(deps.ran, []);
    assert.match(path.basename(r.residue), /^\.residue-[0-9a-f]{32}$/);
    assert.ok(fs.existsSync(path.join(r.residue, 'data', 'db.json')));
    assert.deepStrictEqual(projectStore.listResidues(tenantPaths), [path.basename(r.residue)]);
    assert.deepStrictEqual(fs.readdirSync(sites).filter((n) => n.startsWith('.deleted-')), []);
});

test('a purge cut short by a restart is taken up again; a residue is left alone', async () => {
    const { tenantPaths, sites } = tenantWith('again');
    projectStore.deleteProject(tenantPaths, 'again', { purge: () => { } });
    fs.mkdirSync(path.join(sites, '.residue-' + 'a'.repeat(32)));
    const deps = purgeDeps();
    await projectStore.resumePurges(tenantPaths, deps);
    assert.deepStrictEqual(fs.readdirSync(sites), ['.residue-' + 'a'.repeat(32)]);
    assert.deepStrictEqual(deps.ran.length, 2);
});

test('a parked folder or a residue is never read as a project', () => {
    assert.strictEqual(PROJECT_ID_RE.test('.deleted-' + 'a'.repeat(32)), false);
    assert.strictEqual(PROJECT_ID_RE.test('.residue-' + 'a'.repeat(32)), false);
});

// A purge that cannot finish ends as a residue at the first failure (one
// try): never a rejection the next sweep takes up every twenty seconds, with
// a logon of the site account each time.
for (const [what, over] of [
    ['the account removal fails', { runAs: async () => { throw Object.assign(new Error('command exited 2'), { code: 2 }); } }],
    ['the account SID cannot be found', { sidOf: async () => { throw new Error('no such account'); } }],
    ['the access list cannot be read', { acl: Object.assign(fakeAcl({}), { daclEntries: () => { throw Object.assign(new Error('unreadable'), { code: 'key_acl_failed' }); } }) }]
]) {
    test(`a purge where ${what} leaves a residue, once`, async () => {
        const { tenantPaths, sites } = tenantWith('stuck');
        let parked = null;
        projectStore.deleteProject(tenantPaths, 'stuck', { purge: (p) => { parked = p; } });
        const r = await projectStore.purgeParked(parked, purgeDeps(over));
        assert.ok(r.residue, JSON.stringify(r));
        assert.deepStrictEqual(fs.readdirSync(sites).filter((n) => n.startsWith('.deleted-')), []);
        assert.deepStrictEqual(projectStore.listResidues(tenantPaths), [path.basename(r.residue)]);
    });
}

test('a project whose processes did not exit in time is left parked, untouched, for the next sweep', async () => {
    const { tenantPaths } = tenantWith('alive');
    let parked = null;
    projectStore.deleteProject(tenantPaths, 'alive', { purge: (p) => { parked = p; } });
    const deps = purgeDeps({ stopped: Promise.resolve({ timedOut: true }) });
    const r = await projectStore.purgeParked(parked, deps);
    assert.deepStrictEqual(r, { busy: true });
    assert.deepStrictEqual(deps.ran, []);
    assert.ok(fs.existsSync(path.join(parked, 'data', 'db.json')));
});

// The sweep waits again for the processes that outlived the first wait, and
// does not purge under them: without that, a slow process turned every such
// deletion into a residue.
test('a sweep waits again for a project that was busy, and purges it once its processes are gone', async () => {
    const { tenantPaths, sites } = tenantWith('slow');
    let parked = null;
    let alive = true;
    const waits = [];
    const waitAgain = () => { waits.push(alive); return Promise.resolve({ timedOut: alive }); };
    projectStore.deleteProject(tenantPaths, 'slow', { purge: (p) => { parked = p; }, waitAgain });
    const deps = purgeDeps({ stopped: Promise.resolve({ timedOut: true }), waitAgain });
    assert.deepStrictEqual(await projectStore.purgeParked(parked, deps), { busy: true });
    const sweep = purgeDeps();
    await projectStore.resumePurges(tenantPaths, sweep);
    assert.deepStrictEqual(sweep.ran, [], 'purged under a process still alive');
    assert.ok(fs.existsSync(path.join(parked, 'data', 'db.json')));
    alive = false;
    await projectStore.resumePurges(tenantPaths, sweep);
    assert.strictEqual(fs.existsSync(parked), false);
    assert.deepStrictEqual(projectStore.listResidues(tenantPaths), []);
    assert.deepStrictEqual(waits, [true, false]);
    assert.deepStrictEqual(fs.readdirSync(sites).filter((n) => n.startsWith('.deleted-')), []);
});
