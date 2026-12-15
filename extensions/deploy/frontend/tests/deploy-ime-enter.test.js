/**
 * Enter during IME composition is not a submit.
 *
 * Typing Japanese, Chinese or Korean, Enter confirms the characters being
 * composed. A keydown handler that acts on every Enter saved a variable, a
 * hostname or a branch with a half-typed value. Every Enter handler on the page
 * checks `isComposing` first; this file keeps a new one from forgetting.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '..', 'src', 'js', 'deploy.js');

test('every Enter handler in deploy.js ignores IME composition', () => {
    const lines = fs.readFileSync(SRC, 'utf8').split(/\r?\n/);
    const bare = [];
    lines.forEach((line, i) => {
        if (/\.key === 'Enter'/.test(line) && !/isComposing/.test(line)) bare.push(`${i + 1}: ${line.trim()}`);
    });
    assert.deepStrictEqual(bare, [], 'an Enter handler acts while an IME is composing');
});
