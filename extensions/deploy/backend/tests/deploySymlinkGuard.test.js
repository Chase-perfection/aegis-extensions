'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const { assertNoSymlinks } = require('../build/symlinkGuard');

test('assertNoSymlinks refuses a directory containing a real symlink', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-guard-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        fs.symlinkSync(outside, path.join(dir, 'evil'), 'junction');
        assert.throws(() => assertNoSymlinks(dir), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

test('assertNoSymlinks refuses a nested symlink in a subdirectory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-nested-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        const subdir = path.join(dir, 'subdir');
        fs.mkdirSync(subdir);
        fs.symlinkSync(outside, path.join(subdir, 'evil'), 'junction');
        assert.throws(() => assertNoSymlinks(dir), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

// A build can make its output folder itself a junction (`mklink /J dist
// C:\ProgramData\Aegis` needs no privilege). Walking the folder's entries
// follows the junction and finds nothing to refuse.
test('assertNoSymlinks refuses a directory that is itself a junction', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-root-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        fs.writeFileSync(path.join(outside, 'machine.key'), 'secret');
        const dist = path.join(dir, 'dist');
        fs.symlinkSync(outside, dist, 'junction');
        assert.throws(() => assertNoSymlinks(dist), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

// `outputDir: a/b` where `a` is the junction: `b` is a plain folder seen
// through it, so only its real location gives it away.
test('assertNoSymlinks refuses a directory reached through a junction out of its boundary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-through-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-outside-'));
    try {
        fs.mkdirSync(path.join(outside, 'b'));
        fs.symlinkSync(outside, path.join(dir, 'a'), 'junction');
        const built = path.join(dir, 'a', 'b');
        assert.throws(() => assertNoSymlinks(built, dir), (e) => e.code === 'unsafe_symlink');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        fs.rmSync(outside, { recursive: true, force: true });
    }
});

test('assertNoSymlinks accepts a plain directory inside its boundary', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-within-'));
    try {
        fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'a', 'b', 'index.html'), '<h1>ok</h1>');
        assert.doesNotThrow(() => assertNoSymlinks(path.join(dir, 'a', 'b'), dir));
        assert.doesNotThrow(() => assertNoSymlinks(dir, dir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('assertNoSymlinks accepts a directory with no symlinks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-guard-clean-'));
    try {
        fs.writeFileSync(path.join(dir, 'index.html'), '<h1>ok</h1>');
        assert.doesNotThrow(() => assertNoSymlinks(dir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('assertNoSymlinks accepts nested directories with no symlinks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aegis-symlink-nested-clean-'));
    try {
        const subdir = path.join(dir, 'subdir');
        fs.mkdirSync(subdir);
        fs.writeFileSync(path.join(dir, 'index.html'), '<h1>ok</h1>');
        fs.writeFileSync(path.join(subdir, 'page.html'), '<h1>page</h1>');
        assert.doesNotThrow(() => assertNoSymlinks(dir));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
