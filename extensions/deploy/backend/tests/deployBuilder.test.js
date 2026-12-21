'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { buildInSandbox } = require('../build/builder');
const { createPool } = require('../build/accountPool');

function tmpStaging(files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-build-staging-'));
    for (const [rel, content] of Object.entries(files)) {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, content);
    }
    return dir;
}

function tmpRoot() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-build-root-'));
}

test('copies staging into the workspace and resolves a legitimate output dir', async () => {
    const staging = tmpStaging({ 'package.json': '{}', 'src/main.js': 'x' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    const calls = [];

    const result = await buildInSandbox({
        pool, workspaceRoot: root, staging,
        installCmd: 'npm ci', buildCmd: 'npm run build', outputDir: 'dist',
        timeoutMs: 1000,
        runLauncher: async (args) => {
            calls.push(args);
            fs.mkdirSync(path.join(args.workspace, 'dist'), { recursive: true });
            fs.writeFileSync(path.join(args.workspace, 'dist', 'index.html'), 'built');
        }
    });

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].account, 'acct-a');
    assert.strictEqual(calls[0].installCmd, 'npm ci');
    assert.strictEqual(result, path.join(root, 'acct-a', 'dist'));
    assert.ok(fs.existsSync(path.join(result, 'index.html')));
    assert.strictEqual(pool.freeCount(), 1, 'slot must be released after success');
});

test('every legitimate relative outputDir shape survives (direction 2: no false positives)', async () => {
    const cases = ['dist', 'build', '.', 'out/public', './dist'];
    for (const outputDir of cases) {
        const staging = tmpStaging({ 'package.json': '{}' });
        const root = tmpRoot();
        const pool = createPool(['acct-a']);
        const result = await buildInSandbox({
            pool, workspaceRoot: root, staging,
            buildCmd: 'build', outputDir, timeoutMs: 1000,
            runLauncher: async (args) => {
                fs.mkdirSync(path.join(args.workspace, outputDir), { recursive: true });
            }
        });
        assert.ok(fs.existsSync(result), `outputDir '${outputDir}' must resolve inside the workspace`);
    }
});

test('every traversal attempt in outputDir is refused (direction 1: no false negatives)', async () => {
    const attempts = ['..', '../..', '../outside', 'a/../../escape', '/absolute/path'];
    for (const outputDir of attempts) {
        const staging = tmpStaging({ 'package.json': '{}' });
        const root = tmpRoot();
        const pool = createPool(['acct-a']);
        await assert.rejects(
            buildInSandbox({
                pool, workspaceRoot: root, staging,
                buildCmd: 'build', outputDir, timeoutMs: 1000,
                runLauncher: async () => {}
            }),
            (e) => e.code === 'bad_root_dir',
            `outputDir '${outputDir}' must be refused, not resolved`
        );
        assert.strictEqual(pool.freeCount(), 1, 'slot must still be released after a refused build');
    }
});

test('a build that never produces outputDir fails needs_build, and the slot is still released', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    await assert.rejects(
        buildInSandbox({
            pool, workspaceRoot: root, staging,
            buildCmd: 'build', outputDir: 'dist', timeoutMs: 1000,
            runLauncher: async () => {}
        }),
        (e) => e.code === 'needs_build'
    );
    assert.strictEqual(pool.freeCount(), 1);
});

test('a launcher failure (build command exit != 0) still releases the slot', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    await assert.rejects(
        buildInSandbox({
            pool, workspaceRoot: root, staging,
            buildCmd: 'build', outputDir: 'dist', timeoutMs: 1000,
            runLauncher: async () => { throw new Error('command exited 1'); }
        }),
        /command exited 1/
    );
    assert.strictEqual(pool.freeCount(), 1, 'slot must be released even when the launcher throws');
});

test('the workspace is wiped before copy, so a stale file from a previous build cannot leak', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    const workspace = path.join(root, 'acct-a');
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, 'leftover-from-other-tenant.txt'), 'stale');

    await buildInSandbox({
        pool, workspaceRoot: root, staging,
        buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
        runLauncher: async () => {}
    });

    assert.ok(!fs.existsSync(path.join(workspace, 'leftover-from-other-tenant.txt')),
        "a previous build's file must not survive into the next one");
    assert.ok(fs.existsSync(path.join(workspace, 'package.json')), "this build's own files must be present");
});

test('the workspace folder itself survives the wipe, so the ACL setup gave it is kept', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    const workspace = path.join(root, 'acct-a');
    fs.mkdirSync(path.join(workspace, 'old', 'deep'), { recursive: true });
    const before = fs.statSync(workspace, { bigint: true }).ino;
    const scoped = [];

    await buildInSandbox({
        pool, workspaceRoot: root, staging,
        buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
        scopeWorkspace: (dir, account) => {
            scoped.push([dir, account, fs.readdirSync(dir).length]);
        },
        runLauncher: async () => {}
    });

    assert.strictEqual(fs.statSync(workspace, { bigint: true }).ino, before,
        'the folder must be emptied, not deleted and made again');
    assert.ok(!fs.existsSync(path.join(workspace, 'old')));
    // A new home is scoped while empty: its folders are made after its list.
    assert.deepStrictEqual(scoped, [[workspace, 'acct-a', 0], [`${workspace}.home`, 'acct-a', 0]],
        'permissions are reset on the empty workspace before the copy, and on the home beside it');
});

test('the package caches survive from one build to the next, the rest of the profile does not', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    const home = path.join(root, 'acct-a.home');
    const put = (rel) => {
        fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
        fs.writeFileSync(path.join(home, rel), 'x');
    };
    put('AppData/Local/npm-cache/_cacache/index');
    put('AppData/Local/pip/Cache/http/entry');
    put('AppData/Local/pip/pip.log');
    put('AppData/Local/Temp/left.tmp');
    put('AppData/Roaming/npm/stray.js');
    put('Temp/build.tmp');
    put('.npmrc');

    await buildInSandbox({
        pool, workspaceRoot: root, staging,
        buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
        runLauncher: async () => {}
    });

    assert.ok(fs.existsSync(path.join(home, 'AppData/Local/npm-cache/_cacache/index')), 'npm cache kept');
    assert.ok(fs.existsSync(path.join(home, 'AppData/Local/pip/Cache/http/entry')), 'pip cache kept');
    for (const gone of ['AppData/Local/pip/pip.log', 'AppData/Local/Temp', 'AppData/Roaming', 'Temp', '.npmrc']) {
        assert.ok(!fs.existsSync(path.join(home, gone)), `${gone} must not survive into the next build`);
    }
    // Parked beside the workspaces, never inside the folders being refilled.
    assert.ok(!fs.readdirSync(home).some((n) => n.startsWith('.discard-')));
    assert.ok(!fs.readdirSync(path.join(root, 'acct-a')).some((n) => n.startsWith('.discard-')));
});

test('a workspace permission failure fails the build and releases the slot', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const pool = createPool(['acct-a']);
    let launched = false;
    await assert.rejects(
        buildInSandbox({
            pool, workspaceRoot: tmpRoot(), staging,
            buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
            scopeWorkspace: () => { throw Object.assign(new Error('icacls refused'), { code: 'build_failed' }); },
            runLauncher: async () => { launched = true; }
        }),
        (e) => e.code === 'build_failed' && /icacls refused/.test(e.message)
    );
    assert.strictEqual(launched, false);
    assert.strictEqual(pool.freeCount(), 1);
});

function sandboxStartError(msg) {
    return Object.assign(new Error('Command failed'), { code: 3, sandboxStart: true, output: `run-sandboxed-build.ps1: ${msg}\n` });
}

test('a slot Windows will not start a process as is quarantined, and the build retries on another', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const pool = createPool(['acct-a', 'acct-b']);
    const tried = [];
    const logs = [];
    const result = await buildInSandbox({
        pool, workspaceRoot: tmpRoot(), staging,
        buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
        report: { stage() { }, log(t) { logs.push(t); } },
        runLauncher: async ({ account }) => {
            tried.push(account);
            if (account === 'acct-a') throw sandboxStartError('could not start the build as acct-a (Windows error 1326)');
        }
    });
    assert.deepStrictEqual(tried, ['acct-a', 'acct-b']);
    assert.ok(result.endsWith('acct-b'));
    assert.deepStrictEqual(pool.health().map((h) => [h.account, h.ok]), [['acct-a', false], ['acct-b', null]]);
    assert.match(pool.health()[0].error, /^could not start the build as acct-a/, 'the reason is kept without the script prefix');
    assert.ok(logs.some((l) => /acct-a could not start a process/.test(l)), 'the console says which account went out and why');
});

test('a command that fails is never retried: the project is at fault, not the slot', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const pool = createPool(['acct-a', 'acct-b']);
    let runs = 0;
    await assert.rejects(
        buildInSandbox({
            pool, workspaceRoot: tmpRoot(), staging,
            buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
            runLauncher: async () => { runs++; throw Object.assign(new Error('command exited 1'), { code: 1 }); }
        }),
        (e) => e.code === 'build_failed'
    );
    assert.strictEqual(runs, 1);
    assert.strictEqual(pool.freeCount(), 2, 'no slot is quarantined for a failing build');
});

test('two broken slots in a row fail as sandbox_unavailable, not build_failed', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const pool = createPool(['acct-a', 'acct-b', 'acct-c']);
    await assert.rejects(
        buildInSandbox({
            pool, workspaceRoot: tmpRoot(), staging,
            buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
            runLauncher: async ({ account }) => { throw sandboxStartError(`could not start the build as ${account} (Windows error 5)`); }
        }),
        (e) => e.code === 'sandbox_unavailable'
    );
    assert.strictEqual(pool.freeCount(), 1, 'the one slot never tried stays in service');
});

test('build output containing a symlink/junction is refused, and the slot is still released', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    const outsideTarget = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-outside-target-'));
    fs.writeFileSync(path.join(outsideTarget, 'secret.txt'), 'must-not-be-reachable');

    await assert.rejects(
        buildInSandbox({
            pool, workspaceRoot: root, staging,
            buildCmd: 'build', outputDir: 'dist', timeoutMs: 1000,
            runLauncher: async (args) => {
                const dist = path.join(args.workspace, 'dist');
                fs.mkdirSync(dist, { recursive: true });
                fs.writeFileSync(path.join(dist, 'index.html'), 'ok');
                // The malicious part: a junction inside the build output pointing outside the workspace.
                fs.symlinkSync(outsideTarget, path.join(dist, 'evil-link'), 'junction');
            }
        }),
        (e) => e.code === 'unsafe_symlink',
        'a symlink/junction anywhere in the build output must be refused'
    );
    assert.strictEqual(pool.freeCount(), 1, 'slot must be released even when the build is refused for containing a symlink');
});

// A project served by a process may need `npm ci` and no build at all: the
// dependencies are the deployment. The sandbox has to run for that too, or the
// application starts against a folder with no node_modules in it.
test('an install command with no build command still runs the sandbox', async () => {
    const staging = tmpStaging({ 'package.json': '{}', 'server.js': 'x' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    const calls = [];

    const result = await buildInSandbox({
        pool, workspaceRoot: root, staging,
        installCmd: 'npm ci', buildCmd: '', outputDir: '',
        timeoutMs: 1000,
        runLauncher: async (args) => { calls.push(args); }
    });

    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].installCmd, 'npm ci');
    assert.strictEqual(calls[0].buildCmd, '');
    // The whole workspace is what gets published, since nothing named a
    // narrower output directory.
    assert.strictEqual(result, path.resolve(root, 'acct-a'));
    assert.ok(fs.existsSync(path.join(result, 'server.js')));
});

// Nothing to declare when the build says where it put things. An empty
// outputDir used to mean "serve the whole workspace", which for a build writing
// into dist/ serves the source sitting next to it.

test('an empty outputDir takes the directory the build wrote', async () => {
    const staging = tmpStaging({ 'package.json': '{}', 'src/main.js': 'x' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    const lines = [];

    const result = await buildInSandbox({
        pool, workspaceRoot: root, staging,
        installCmd: 'npm ci', buildCmd: 'npm run build', outputDir: '',
        timeoutMs: 1000,
        report: { stage() { }, log: (t) => lines.push(t) },
        runLauncher: async (args) => {
            fs.mkdirSync(path.join(args.workspace, 'dist'), { recursive: true });
            fs.writeFileSync(path.join(args.workspace, 'dist', 'index.html'), 'built');
        }
    });

    assert.strictEqual(result, path.join(root, 'acct-a', 'dist'),
        'the workspace was served instead of the directory the build wrote');
    assert.match(lines.join(''), /output directory: dist\//);
});

test('a directory the build did not write is not mistaken for its output', async () => {
    const staging = tmpStaging({
        'package.json': '{}',
        // Committed beside the source, which is what public/ usually is.
        'public/index.html': '<h1>source</h1>'
    });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);

    const result = await buildInSandbox({
        pool, workspaceRoot: root, staging,
        buildCmd: 'npm run build', outputDir: '', timeoutMs: 1000,
        // A build that leaves public/ alone, and writes its output nowhere Aegis
        // looks. The rule under test is "did this build write it", read from the
        // file's own time before and after, so no clock is involved.
        runLauncher: async (args) => {
            fs.writeFileSync(path.join(args.workspace, 'build.log'), 'done');
        }
    });

    assert.strictEqual(result, path.join(root, 'acct-a'),
        'a committed public/ was served as if the build had produced it');
});

test('an outputDir the project declares is still what is served', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);

    const result = await buildInSandbox({
        pool, workspaceRoot: root, staging,
        buildCmd: 'npm run build', outputDir: 'out', timeoutMs: 1000,
        runLauncher: async (args) => {
            for (const d of ['dist', 'out']) {
                fs.mkdirSync(path.join(args.workspace, d), { recursive: true });
                fs.writeFileSync(path.join(args.workspace, d, 'index.html'), d);
            }
        }
    });

    assert.strictEqual(result, path.join(root, 'acct-a', 'out'),
        'discovery overruled the directory the project declared');
});

test('a project with an install command and no build discovers nothing', async () => {
    const staging = tmpStaging({ 'requirements.txt': 'flask' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    // A stand-in python.exe, so the runtime check passes whether or not this
    // machine has Python: what is under test is output discovery.
    const fakePython = tmpStaging({ 'python.exe': '' });

    const result = await buildInSandbox({
        pool, workspaceRoot: root, staging,
        installCmd: 'pip install -r requirements.txt --target .', buildCmd: '',
        outputDir: '', timeoutMs: 1000, toolDirs: () => [fakePython],
        runLauncher: async (args) => {
            // pip --target . writes packages, some of which carry an index.html.
            fs.mkdirSync(path.join(args.workspace, 'build'), { recursive: true });
            fs.writeFileSync(path.join(args.workspace, 'build', 'index.html'), 'a package');
        }
    });

    assert.strictEqual(result, path.join(root, 'acct-a'),
        'a dependency folder was served as if it were a built site');
});

// Windows only: the sandbox is, and on another OS no folder holds a python.exe.
test('a build whose command needs a runtime the host lacks stops with runtime_missing, before any account is used', { skip: process.platform !== 'win32' }, async () => {
    const staging = tmpStaging({ 'requirements.txt': 'flask' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    let launched = false;
    // Only toolDirs may count: a python.exe on this machine's own PATH would
    // make the test pass for the wrong reason.
    const inherited = process.env.Path;
    process.env.Path = '';
    try {
        const err = await buildInSandbox({
            pool, workspaceRoot: root, staging,
            installCmd: 'python -m pip install -r requirements.txt --target .', buildCmd: '',
            outputDir: '', timeoutMs: 1000,
            runLauncher: async () => { launched = true; },
            toolDirs: () => []
        }).then(() => null, (e) => e);
        assert.ok(err, 'the build went through');
        assert.strictEqual(err.code, 'runtime_missing');
        assert.strictEqual(err.tool, 'python');
        assert.strictEqual(launched, false);
        assert.strictEqual(pool.freeCount(), 1, 'no account was taken');
    } finally {
        process.env.Path = inherited;
    }
});

test('a parent the account cannot be let through is a slot fault, like a workspace it cannot be given', async () => {
    const { scopeWorkspace } = require('../build/builder');
    await assert.rejects(
        scopeWorkspace('Z:\\aegis-test\\deploy-build\\acct-a', 'acct-a', {
            platform: 'win32',
            acl: { daclMatches: () => true, exactDacl: () => { } },
            sidOf: async () => 'S-1-5-21-9-9-9-1010',
            traverse: async () => { throw Object.assign(new Error('Access is denied.'), { code: 'traverse_acl_failed' }); }
        }),
        (e) => e.code === 'sandbox_unavailable' && e.sandboxStart === true && /Access is denied/.test(e.message));
});

test('an account Windows does not know is a slot fault', async () => {
    const { scopeWorkspace } = require('../build/builder');
    await assert.rejects(
        scopeWorkspace('Z:\\aegis-test\\deploy-build\\acct-a', 'acct-a', {
            platform: 'win32',
            acl: { daclMatches: () => true, exactDacl: () => { } },
            sidOf: async () => { throw Object.assign(new Error('cannot find the local account acct-a'), { code: 'traverse_acl_failed' }); },
            traverse: async () => { }
        }),
        (e) => e.code === 'sandbox_unavailable' && e.sandboxStart === true);
});

/*
 * What the backend does as SYSTEM with a build account's folders happens only
 * once the account's processes are gone, and leaves the account no right to
 * open them to anyone else.
 */

const { EventEmitter } = require('events');
const launcher = require('../build/launcher');
const builder = require('../build/builder');
const { scopeWorkspace } = builder;
const { requireRealFs } = require('./helpers/realFs');
const H = require('./helpers/reparse');

test('a cancelled build keeps its account until pwsh has exited', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const pool = createPool(['acct-a']);
    let pwshAlive = true;
    const releasedWhileAlive = [];
    const release = pool.release;
    pool.release = (a) => { if (pwshAlive) releasedWhileAlive.push(a); return release(a); };
    const abort = Object.assign(new Error('The operation was aborted'), { name: 'AbortError', code: 'ABORT_ERR' });
    // The real launcher, with pwsh replaced: the abort reaches the callback at
    // once, and pwsh exits 200 ms later.
    const execFile = (file, args, options, cb) => {
        const child = new EventEmitter();
        child.pid = 1;
        setImmediate(() => cb(abort, '', ''));
        setTimeout(() => { pwshAlive = false; child.emit('exit', null, 'SIGTERM'); }, 200);
        return child;
    };
    await assert.rejects(buildInSandbox({
        pool, workspaceRoot: root, staging, buildCmd: 'build', outputDir: '.', timeoutMs: 1000,
        runLauncher: (o) => launcher.runLauncher(o, { execFile, secretFor: () => 'x' })
    }), (e) => e.code === 'ABORT_ERR');
    assert.deepStrictEqual(releasedWhileAlive, [], 'the account went back to the pool while pwsh still ran');
    assert.strictEqual(pool.freeCount(), 1);
});

test('the build logs are in a folder of their own beside the workspace, one pair per build, gone after it', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const logs = path.join(root, 'acct-a.logs');
    fs.mkdirSync(logs);
    // What a previous build left behind: longer than what this one writes.
    fs.writeFileSync(path.join(logs, 'stale-install.log'), 'PREVIOUS-BUILD-SECRET '.repeat(50));
    fs.writeFileSync(path.join(logs, 'stale-build.log'), 'PREVIOUS-BUILD-SECRET '.repeat(50));
    const lines = [];
    const seen = [];
    await buildInSandbox({
        pool: createPool(['acct-a']), workspaceRoot: root, staging,
        installCmd: 'npm ci', buildCmd: 'npm run build', outputDir: '.', timeoutMs: 1000,
        report: { stage() { }, log: (t) => lines.push(t) },
        runLauncher: async (o) => {
            seen.push(o);
            assert.deepStrictEqual(fs.readdirSync(logs), [], 'the logs of an earlier build were still there');
            fs.writeFileSync(o.installLog, 'installed\n');
            fs.writeFileSync(o.buildLog, 'built\n');
        }
    });
    const o = seen[0];
    assert.strictEqual(path.dirname(o.installLog), logs);
    assert.strictEqual(path.dirname(o.buildLog), logs);
    assert.match(path.basename(o.installLog), /^[0-9a-f]{32}-install\.log$/);
    assert.match(path.basename(o.buildLog), /^[0-9a-f]{32}-build\.log$/);
    assert.strictEqual(path.basename(o.buildLog).slice(0, 32), path.basename(o.installLog).slice(0, 32));
    assert.strictEqual(lines.join(''), 'installed\nbuilt\n');
    assert.ok(!lines.join('').includes('PREVIOUS-BUILD-SECRET'));
    assert.deepStrictEqual(fs.readdirSync(logs), [], 'the logs outlived the build');
    assert.ok(!fs.readdirSync(path.join(root, 'acct-a')).some((n) => /\.log$/.test(n)), 'a log is in the workspace, which is served');
});

test('a build that fails still shows its log, and still removes it', async () => {
    const staging = tmpStaging({ 'package.json': '{}' });
    const root = tmpRoot();
    const lines = [];
    await assert.rejects(buildInSandbox({
        pool: createPool(['acct-a']), workspaceRoot: root, staging,
        buildCmd: 'npm run build', outputDir: '.', timeoutMs: 1000,
        report: { stage() { }, log: (t) => lines.push(t) },
        runLauncher: async (o) => {
            fs.writeFileSync(o.buildLog, 'error: half a line');
            throw Object.assign(new Error('Command failed'), { code: 1 });
        }
    }), (e) => e.code === 'build_failed');
    assert.strictEqual(lines.join(''), 'error: half a line');
    assert.deepStrictEqual(fs.readdirSync(path.join(root, 'acct-a.logs')), []);
});

test('scopeWorkspace gives the account modify and OWNER RIGHTS, by SID, only when the list is not already that', async () => {
    const calls = [];
    const acl = {
        exact: false,
        daclMatches(dir, entries) { calls.push(['matches', dir, entries]); return this.exact; },
        exactDacl(dir, entries) { calls.push(['exact', dir, entries]); }
    };
    const deps = { platform: 'win32', acl, sidOf: async (a) => (a === 'acct-a' ? 'S-1-5-21-9-9-9-1010' : null), traverse: async (t, a) => calls.push(['traverse', t, a]) };
    const order = [];
    await scopeWorkspace('Z:\\aegis-test\\deploy-build\\acct-a', 'acct-a', Object.assign({ beforeReplace: async () => order.push('emptied') }, deps));
    const entries = [
        { sid: 'S-1-5-18', rights: 'F' }, { sid: 'S-1-5-32-544', rights: 'F' },
        { sid: 'S-1-5-21-9-9-9-1010', rights: 'M' }, { sid: 'S-1-3-4', rights: 'M' }
    ];
    assert.deepStrictEqual(calls, [
        ['matches', 'Z:\\aegis-test\\deploy-build\\acct-a', entries],
        ['exact', 'Z:\\aegis-test\\deploy-build\\acct-a', entries],
        ['traverse', ['Z:\\aegis-test\\deploy-build\\acct-a'], 'acct-a']
    ]);
    assert.deepStrictEqual(order, ['emptied']);
    calls.length = 0;
    acl.exact = true;
    await scopeWorkspace('Z:\\aegis-test\\deploy-build\\acct-a', 'acct-a', Object.assign({ beforeReplace: async () => order.push('again') }, deps));
    assert.deepStrictEqual(calls.map((c) => c[0]), ['matches', 'traverse']);
    assert.deepStrictEqual(order, ['emptied'], 'emptied although the list was exact');
});

test('real icacls: a build account that opened its folders to everyone gets them back closed, its profile emptied once', async (t) => {
    if (process.platform !== 'win32') return requireRealFs(t, 'Windows only');
    const me = H.currentSid();
    const GUESTS = 'S-1-5-32-546';
    const root = tmpRoot();
    t.after(() => H.removeNoFollow(root));
    const workspace = path.join(root, 'acct-a');
    const home = `${workspace}.home`;
    const cache = path.join(home, 'AppData', 'Local', 'npm-cache', 'witness');
    fs.mkdirSync(workspace);
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    fs.writeFileSync(cache, 'cached');
    // What a build account could do before: it had full control.
    for (const d of [workspace, home]) {
        H.icacls([d, '/grant', '*S-1-1-0:(OI)(CI)F', '/Q']);
        H.icacls([d, '/deny', '*S-1-5-18:(OI)(CI)(WD)', '/Q']);
    }
    const replaced = [];
    const acl = Object.assign({}, require('../keyAcl'), {
        exactDacl(dir, entries) { replaced.push(dir); return require('../keyAcl').exactDacl(dir, entries); }
    });
    // This user keeps full control, or it could not clean up; "the account"
    // is Guests, an existing SID that is not this user.
    const scope = (dir, account, o) => scopeWorkspace(dir, account, Object.assign({}, o, {
        acl, sidOf: async () => GUESTS, traverse: async () => { }, principals: [{ sid: me, rights: 'F' }]
    }));
    // The removal as the account, played here by a removal that never
    // follows a link (`rd /s /q` under the account's token on a host).
    const purged = [];
    const runLauncher = async (o) => {
        const target = o.buildEnv && o.buildEnv.AEGIS_PURGE_TARGET;
        if (!target) return;
        purged.push([o.account, target]);
        H.removeNoFollow(target);
    };
    const build = () => buildInSandbox({
        pool: createPool(['acct-a']), workspaceRoot: root, staging: tmpStaging({ 'index.html': 'x' }),
        buildCmd: 'build', outputDir: '.', timeoutMs: 1000, scopeWorkspace: scope, runLauncher
    });
    await build();
    assert.deepStrictEqual(purged, [['acct-a', home]], 'the profile was not emptied as the account');
    for (const d of [workspace, home]) {
        const [line] = H.daclLines(H.saveDacl(d));
        assert.doesNotMatch(line, /;WD\)|\(D;/, `${d}: ${line}`);
    }
    assert.strictEqual(fs.existsSync(cache), false, 'the profile was not emptied under a list the account had changed');
    fs.mkdirSync(path.dirname(cache), { recursive: true });
    fs.writeFileSync(cache, 'cached');
    replaced.length = 0;
    await build();
    assert.ok(fs.existsSync(cache), 'the profile was emptied although its list was exact');
    assert.deepStrictEqual(replaced, [], 'a list already exact was set again');
    assert.strictEqual(purged.length, 1, 'emptied again although its list was exact');
});

// A profile whose list is not the one it was given may be open to other
// accounts, which can still write it: the backend never walks it. The account
// empties it; what is still there after is refused, and no list is set over
// it (inheritance would carry the account's right to whatever it holds).
test('a profile its account could not empty is refused, never walked by the backend, and gets no list', async () => {
    const root = tmpRoot();
    const home = path.join(root, 'acct-a.home');
    fs.mkdirSync(path.join(home, 'AppData', 'Local', 'npm-cache'), { recursive: true });
    fs.writeFileSync(path.join(home, 'AppData', 'Local', 'npm-cache', 'held'), 'x');
    const replaced = [];
    const acl = {
        daclMatches: (dir) => dir !== home,
        exactDacl: (dir) => replaced.push(dir)
    };
    const scope = (dir, account, o) => scopeWorkspace(dir, account, Object.assign({}, o, {
        platform: 'win32', acl, sidOf: async () => 'S-1-5-21-9-9-9-1010', traverse: async () => { }
    }));
    const purged = [];
    await assert.rejects(buildInSandbox({
        pool: createPool(['acct-a']), workspaceRoot: root, staging: tmpStaging({ 'index.html': 'x' }),
        buildCmd: 'build', outputDir: '.', timeoutMs: 1000, scopeWorkspace: scope,
        // The account's removal fails and leaves the file.
        runLauncher: async (o) => {
            if (o.buildEnv && o.buildEnv.AEGIS_PURGE_TARGET) {
                purged.push(o.buildEnv.AEGIS_PURGE_TARGET);
                throw Object.assign(new Error('command exited 2'), { code: 2 });
            }
        }
    }), (e) => e.code === 'sandbox_unavailable' && /still holds AppData/.test(e.message));
    assert.deepStrictEqual(purged, [home]);
    assert.deepStrictEqual(replaced, [], 'a list was set over what the account left');
    assert.ok(fs.existsSync(path.join(home, 'AppData', 'Local', 'npm-cache', 'held')), 'the backend walked the profile');
});

test('an empty folder is not emptied again: no logon of the account', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-empty-'));
    const launched = [];
    await builder.emptyAsAccount(dir, 'acct-a', { launch: async (o) => launched.push(o), logDir: path.join(dir, '..') });
    assert.deepStrictEqual(launched, []);
    assert.ok(fs.existsSync(dir));
    fs.rmdirSync(dir);
});

// On a host's first build the profile does not exist yet. The folders the
// backend makes in it (AppData, AppData\Local...) come after its list is set:
// made before, they were the backend's own, the account could not remove
// them, and its first build refused its slot.
test('a first build gives the new profile its list while empty, then makes its folders', async () => {
    const root = tmpRoot();
    const home = path.join(root, 'acct-a.home');
    const replaced = [];
    const acl = {
        daclMatches: (dir) => dir !== home || replaced.includes(home),
        exactDacl: (dir) => replaced.push(dir) && dir === home && assert.deepStrictEqual(fs.readdirSync(dir), [], 'the list was set on a profile already holding folders')
    };
    const scope = (dir, account, o) => scopeWorkspace(dir, account, Object.assign({}, o, {
        platform: 'win32', acl, sidOf: async () => 'S-1-5-21-9-9-9-1010', traverse: async () => { }
    }));
    const purged = [];
    await buildInSandbox({
        pool: createPool(['acct-a']), workspaceRoot: root, staging: tmpStaging({ 'index.html': 'x' }),
        buildCmd: 'build', outputDir: '.', timeoutMs: 1000, scopeWorkspace: scope,
        // The account can remove nothing the backend made.
        runLauncher: async (o) => { if (o.buildEnv && o.buildEnv.AEGIS_PURGE_TARGET) purged.push(o.buildEnv.AEGIS_PURGE_TARGET); }
    });
    assert.deepStrictEqual(purged, [], 'an account logon to empty a profile nobody wrote');
    assert.ok(replaced.includes(home));
    assert.ok(fs.existsSync(path.join(home, 'AppData', 'Local')), 'the profile folders were not made');
});
