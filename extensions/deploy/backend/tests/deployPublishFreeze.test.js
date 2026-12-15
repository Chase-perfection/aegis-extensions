'use strict';

/**
 * A deployment must not hold the backend.
 *
 * Measured on a Node site of about 14,000 files: the dashboard answered nothing
 * for a minute and a half while the built folder was copied, and as long again
 * while that copy was deleted, because `cpSync` and `rmSync` ran on the event
 * loop. And when the commit deployed was the one already serving, the copy was
 * thrown away unused after a full install.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { discard, PREFIX } = require('../discard');
const cloner = require('../cloner');

function tmp() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-freeze-'));
}

function tree(root, files) {
    for (let i = 0; i < files; i++) {
        const dir = path.join(root, `d${i % 20}`);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `f${i}.js`), 'x');
    }
}

async function until(check, ms = 10000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (check()) return true;
        await new Promise((r) => setTimeout(r, 25));
    }
    return check();
}

test('discard frees the name at once and deletes the tree afterwards', async () => {
    const root = tmp();
    try {
        const target = path.join(root, 'build-output');
        tree(target, 400);
        discard(target);
        assert.ok(!fs.existsSync(target), 'the name is free when discard returns');
        fs.mkdirSync(target);
        assert.ok(await until(() => !fs.readdirSync(root).some((n) => n.startsWith(PREFIX))),
            'the parked tree is gone once the delete has run');
        assert.ok(fs.existsSync(target), 'what was made under the name afterwards is left alone');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('discard parks where it is told, and sweeps leftovers there', async () => {
    const root = tmp();
    try {
        const inner = path.join(root, 'staging', '.git');
        fs.mkdirSync(inner, { recursive: true });
        fs.mkdirSync(path.join(root, `${PREFIX}0-0-0`, 'left'), { recursive: true });
        discard(inner, root);
        assert.deepStrictEqual(fs.readdirSync(path.join(root, 'staging')), [],
            'nothing parked inside the folder about to be served');
        assert.ok(await until(() => !fs.readdirSync(root).some((n) => n.startsWith(PREFIX))),
            'a leftover from an earlier run is swept with the new one');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('discard on nothing, or on a file, is not an error', () => {
    const root = tmp();
    try {
        discard(path.join(root, 'absent'));
        fs.writeFileSync(path.join(root, 'file.txt'), 'x');
        discard(path.join(root, 'file.txt'));
        assert.deepStrictEqual(fs.readdirSync(root), []);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('the event loop keeps turning while a large tree is discarded', async () => {
    const root = tmp();
    try {
        const target = path.join(root, 'node_modules');
        tree(target, 3000);
        let ticks = 0;
        const timer = setInterval(() => { ticks += 1; }, 5);
        const started = Date.now();
        discard(target);
        const blocked = Date.now() - started;
        await until(() => !fs.readdirSync(root).some((n) => n.startsWith(PREFIX)), 60000);
        clearInterval(timer);
        assert.ok(blocked < 1000, `discard held the thread ${blocked} ms`);
        assert.ok(ticks > 0, 'timers ran while the tree was being deleted');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

/** A bare repository whose single commit holds `files`. */
function bareRepoWith(root, files) {
    const bare = path.join(root, 'src.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    const git = (args, input) => execFileSync('git', ['-C', bare, ...args], { input }).toString().trim();
    const entries = Object.entries(files).map(([name, body]) =>
        `100644 blob ${git(['hash-object', '-w', '--stdin'], body)}\t${name}\0`).join('');
    const tree = git(['mktree', '-z'], entries);
    const commit = git(['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit-tree', tree, '-m', 'init']);
    git(['update-ref', 'refs/heads/main', commit]);
    return { url: `file://${bare.replace(/\\/g, '/')}`, commit };
}

function deployArgs(root, url, extra) {
    const projectDir = path.join(root, 'site');
    return Object.assign({
        cloneUrl: url, repoFullName: 'example/site', branch: 'main',
        projectDir, currentDir: path.join(projectDir, 'current'),
        runtime: 'node', startCmd: 'node server.js', installCmd: 'npm ci',
        report: { stage() { }, log() { } }
    }, extra);
}

test('the commit already serving is not installed again: its folder is reused', async () => {
    const root = tmp();
    try {
        const { url, commit } = bareRepoWith(root, {
            'server.js': 'require("http")\n', 'package.json': '{"dependencies":{"x":"1"}}\n'
        });
        const lines = [];
        let builds = 0;
        const args = deployArgs(root, url, {
            currentSha: commit,
            build: async () => { builds += 1; throw new Error('must not build'); },
            report: { stage() { }, log: (t) => lines.push(t) }
        });
        const release = path.join(args.projectDir, 'releases', commit);
        fs.mkdirSync(path.join(release, 'node_modules'), { recursive: true });

        const out = await cloner.cloneToCurrent(args);

        assert.strictEqual(builds, 0, 'no install for a version that will not be used');
        assert.strictEqual(out.dir, release);
        assert.ok(fs.existsSync(path.join(release, 'node_modules')), 'the installed folder is the one kept');
        assert.ok(lines.some((l) => l.includes('nothing to install or build')), 'the console says why');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('a new commit is installed, and its build is copied in without cpSync', async () => {
    const root = tmp();
    try {
        const { url, commit } = bareRepoWith(root, {
            'server.js': 'require("http")\n', 'package.json': '{"dependencies":{"x":"1"}}\n'
        });
        const built = path.join(root, 'workspace');
        const real = fs.cpSync;
        let builds = 0;
        const args = deployArgs(root, url, {
            currentSha: 'a'.repeat(40),
            build: async ({ staging }) => {
                builds += 1;
                assert.ok(!fs.existsSync(path.join(staging, '.git')),
                    'the clone reaches the build without .git, whose config holds the token');
                real(staging, built, { recursive: true });
                tree(path.join(built, 'node_modules'), 200);
                return built;
            }
        });
        fs.cpSync = () => { throw new Error('cpSync on the publish path'); };
        let out;
        try {
            out = await cloner.cloneToCurrent(args);
        } finally {
            fs.cpSync = real;
        }
        assert.strictEqual(builds, 1);
        assert.strictEqual(out.dir, path.join(args.projectDir, 'releases', commit));
        assert.ok(fs.existsSync(path.join(out.dir, 'node_modules', 'd0', 'f0.js')));
        assert.ok(!fs.existsSync(path.join(args.projectDir, 'build-output')));
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
