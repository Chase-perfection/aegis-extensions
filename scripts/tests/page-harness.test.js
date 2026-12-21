import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Each extension's page tests render its page through core's harness, which
// serves the frontend found under `<data root>/extensions/<id>`, not the one in
// the tree under test. With the default data root that is whatever copy is
// installed on the machine. A release run then checks an old page: red for the
// wrong reasons, or worse, green for one nobody is publishing.
//
// These replays copy each extension's `harness.js` into a scratch repository,
// give it a stand-in Aegis checkout, and require it under the environments a
// developer or a release run can hand it. Nothing here links to this checkout,
// so cleaning up cannot reach it.

const REPO = new URL('../../', import.meta.url);
const IDS = ['deploy', 'account-tiering', 'network-inventory'];

function link(target, at) {
    fs.symlinkSync(target, at, 'junction');
}

// A junction is removed as a link, never walked: a recursive delete through
// one empties the folder it points at.
function unlinkLinks(dir) {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
        const p = join(dir, name);
        if (fs.lstatSync(p).isSymbolicLink()) {
            try { fs.unlinkSync(p); } catch { fs.rmdirSync(p); }
        }
    }
}

function scratch(id) {
    const dir = fs.mkdtempSync(join(tmpdir(), `aegis-page-harness-${id}-`));
    const tests = join(dir, 'repo', 'extensions', id, 'frontend', 'tests');
    fs.mkdirSync(tests, { recursive: true });
    fs.copyFileSync(new URL(`extensions/${id}/frontend/tests/harness.js`, REPO), join(tests, 'harness.js'));

    const helpers = join(dir, 'aegis', 'frontend', 'tests', 'helpers');
    fs.mkdirSync(helpers, { recursive: true });
    fs.writeFileSync(join(helpers, 'serveFrontend.js'), 'module.exports = { serveFrontend() {} };\n');
    fs.writeFileSync(join(helpers, 'browser.js'),
        'module.exports = { launchBrowser() {}, openPage() {}, DEFAULT_API_BODY: {} };\n');

    const stale = join(dir, 'installed', id, 'frontend');
    fs.mkdirSync(stale, { recursive: true });

    fs.mkdirSync(join(dir, 'root', 'extensions'), { recursive: true });
    return {
        dir,
        harness: join(tests, 'harness.js'),
        tested: join(dir, 'repo', 'extensions', id),
        stale: join(dir, 'installed', id),
        served: join(dir, 'root', 'extensions', id),
        root: join(dir, 'root'),
        tree: join(dir, 'aegis'),
        done() {
            unlinkLinks(join(dir, 'root', 'extensions'));
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };
}

function load(s, extraEnv) {
    // A release run sets AEGIS_REQUIRE_PAGE_TESTS for the whole suite; each
    // case here decides it for itself.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    delete env.AEGIS_REQUIRE_PAGE_TESTS;
    Object.assign(env, { AEGIS_TREE: s.tree, AEGIS_DATA_ROOT: s.root }, extraEnv);
    const code = 'const h = require(process.argv[1]);'
        + 'process.stdout.write(JSON.stringify({ available: h.available, why: h.why }));';
    const run = spawnSync(process.execPath, ['-e', code, s.harness], { env, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    return { status: run.status, out: run.stdout ? JSON.parse(run.stdout || 'null') : null, err: run.stderr };
}

for (const id of IDS) {
    test(`${id}: a data root that links to the tree under test is used`, () => {
        const s = scratch(id);
        try {
            link(s.tested, s.served);
            const r = load(s, { AEGIS_REQUIRE_PAGE_TESTS: '1' });
            assert.equal(r.status, 0, r.err);
            assert.deepEqual(r.out, { available: true, why: null });
        } finally { s.done(); }
    });

    test(`${id}: another copy in the data root fails at once and says what to set`, () => {
        const s = scratch(id);
        try {
            link(s.stale, s.served);
            for (const extra of [{}, { AEGIS_REQUIRE_PAGE_TESTS: '1' }]) {
                const r = load(s, extra);
                assert.notEqual(r.status, 0, `a copy other than the tree under test must fail, got ${JSON.stringify(r.out)}`);
                assert.match(r.err, /not the one under test/);
                assert.match(r.err, /AEGIS_DATA_ROOT/);
                assert.match(r.err, /mklink \/J/);
            }
        } finally { s.done(); }
    });

    test(`${id}: a missing copy fails a release run instead of skipping`, () => {
        const s = scratch(id);
        try {
            const r = load(s, { AEGIS_REQUIRE_PAGE_TESTS: '1' });
            assert.notEqual(r.status, 0, `a release run must not skip, got ${JSON.stringify(r.out)}`);
            assert.match(r.err, /page tests are required in a release/);
        } finally { s.done(); }
    });

    test(`${id}: a missing copy outside a release still skips with the reason`, () => {
        const s = scratch(id);
        try {
            const r = load(s, {});
            assert.equal(r.status, 0, r.err);
            assert.equal(r.out.available, false);
            assert.match(r.out.why, /AEGIS_DATA_ROOT/);
        } finally { s.done(); }
    });
}
