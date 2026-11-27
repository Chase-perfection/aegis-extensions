'use strict';

/**
 * A repository can hold a path Windows cannot store.
 *
 * A file named `notes.` (trailing dot), `CON.txt` or `a:b` is ordinary on
 * Linux and macOS, and Git for Windows refuses to check it out: the clone
 * "succeeds", the checkout fails, and the whole deployment stops on a file the
 * site never needed. `fetchBranch` checks out everything else and says which
 * paths it left out.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const cloner = require('../cloner');

test('windowsRefuses: names Windows cannot store', () => {
    for (const p of [
        'notes.', 'dir./index.html', 'trailing ', 'CON', 'con.txt', 'docs/Aux.md',
        'LPT1.log', 'nul .txt', 'a:b', 'what?.md', 'x<y', 'pipe|name', 'star*', 'quote"d',
        'back\\slash', 'ctrl\x01char'
    ]) {
        assert.strictEqual(cloner.windowsRefuses(p), true, p);
    }
});

test('windowsRefuses: ordinary names pass', () => {
    for (const p of [
        'index.html', '.gitignore', 'src/app.js', 'Prérequis connexion.md', 'console.js',
        'conf/nginx.conf', 'COM10.txt', 'aux-tools/readme', 'a.b.c', 'dir/.hidden/file'
    ]) {
        assert.strictEqual(cloner.windowsRefuses(p), false, p);
    }
});

/** A bare repository whose single commit holds `files`, built without a worktree. */
function bareRepoWith(root, files) {
    const bare = path.join(root, 'src.git');
    execFileSync('git', ['init', '-q', '--bare', bare]);
    const git = (args, input) => execFileSync('git', ['-C', bare, ...args], { input }).toString().trim();
    const entries = Object.entries(files).map(([name, body]) =>
        `100644 blob ${git(['hash-object', '-w', '--stdin'], body)}\t${name}\0`).join('');
    // protectNTFS off for the plumbing only: it is what refuses these names,
    // and the point is to build the tree a Linux author would have pushed.
    const tree = git(['-c', 'core.protectNTFS=false', 'mktree', '-z'], entries);
    const commit = git(['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit-tree', tree, '-m', 'init']);
    git(['update-ref', 'refs/heads/main', commit]);
    return { url: `file://${bare.replace(/\\/g, '/')}`, commit };
}

test('fetchBranch checks out the rest and names what it left out', { skip: process.platform !== 'win32' }, async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-portable-'));
    try {
        const { url, commit } = bareRepoWith(root, {
            'index.html': '<h1>ok</h1>\n',
            'Prérequis connexion supplémentaire.': 'x\n',
            'CON.txt': 'x\n'
        });
        const staging = path.join(root, 'staging');
        const lines = [];
        const { head, skipped } = await cloner.fetchBranch({
            url, branch: 'main', staging, say: { stage() { }, log: (t) => lines.push(t) }
        });

        assert.strictEqual(head, commit);
        assert.ok(fs.existsSync(path.join(staging, 'index.html')));
        assert.deepStrictEqual(skipped.sort(), ['CON.txt', 'Prérequis connexion supplémentaire.']);
        assert.ok(lines.some((l) => l.includes('Prérequis connexion supplémentaire.')),
            'the operator is told which file was left out');
        assert.ok(!fs.existsSync(path.join(path.dirname(staging), 'checkout.pathspec')),
            'the pathspec file does not outlive the checkout');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('fetchBranch on an ordinary repository skips nothing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-portable-'));
    try {
        const { url, commit } = bareRepoWith(root, { 'index.html': 'a\n', 'app.js': 'b\n' });
        const staging = path.join(root, 'staging');
        const { head, skipped } = await cloner.fetchBranch({
            url, branch: 'main', staging, say: { stage() { }, log() { } }
        });
        assert.strictEqual(head, commit);
        assert.deepStrictEqual(skipped, []);
        assert.ok(fs.existsSync(path.join(staging, 'index.html')));
        assert.ok(fs.existsSync(path.join(staging, 'app.js')));
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
