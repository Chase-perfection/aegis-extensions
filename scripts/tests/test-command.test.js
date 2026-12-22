import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `npm test` is one `node --test` over the whole tree. A test file whose tests
// are all done but whose process stays alive (a listener a failed test never
// closed) holds the run open: node waits for the file to exit, and nothing
// after it is reported. CI then sits on that step until the job is killed.
// The script must bound each file, below the CI job's own limit.

const CI_JOB_LIMIT_MS = 30 * 60 * 1000;

const script = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).scripts.test;
const args = script.trim().split(/\s+/);
const TIMEOUT_FLAG = /^--test-timeout=(\d+)$/;

test('the test command bounds every file below the CI job limit', () => {
    assert.equal(args[0], 'node');
    assert.equal(args[1], '--test');
    const flag = args.map((a) => TIMEOUT_FLAG.exec(a)).find(Boolean);
    assert.ok(flag, `no --test-timeout in "${script}": a file that never exits holds the whole run`);
    const ms = Number(flag[1]);
    assert.ok(ms > 0 && ms < CI_JOB_LIMIT_MS, `--test-timeout=${ms} must be above 0 and below the CI job limit`);
});

test('a file that leaves a listener open ends the run red, named, instead of holding it', (t) => {
    // Node 24.24 applies --test-timeout to tests, not to a file that stays
    // open once they are done (measured on Windows and Linux). The Node 20 job
    // names such a file; the jobs on 24 end on their own timeout-minutes.
    if (Number(process.versions.node.split('.')[0]) >= 24) return t.skip('this Node does not bound a file that never exits');
    const dir = mkdtempSync(join(tmpdir(), 'aegis-ext-stuck-'));
    try {
        writeFileSync(join(dir, 'stuck.test.js'), [
            "'use strict';",
            "const test = require('node:test');",
            "const net = require('node:net');",
            "test('passes, then leaves a server listening', () => {",
            "    net.createServer().listen(0, '127.0.0.1');",
            '});',
            ''
        ].join('\n'));
        // The command as written, with only the bound shortened so the replay
        // takes seconds. Without the flag nothing is shortened and the file
        // runs until the safety kill below.
        const replay = args.slice(1).map((a) => (TIMEOUT_FLAG.test(a) ? '--test-timeout=3000' : a));
        // Without the marker the runner sets for its own children, so the
        // replay runs as a top-level `npm test` and not as a file of this run.
        const env = { ...process.env };
        delete env.NODE_TEST_CONTEXT;
        const run = spawnSync(process.execPath, replay, { cwd: dir, env, encoding: 'utf8', timeout: 60000, windowsHide: true });
        assert.notEqual(run.status, null, 'the run had to be killed: the test command waits on a file that never exits');
        assert.notEqual(run.status, 0, 'a file that never exits must fail the run');
        assert.match(run.stdout, /stuck\.test\.js/, 'the report names the file');
        assert.match(run.stdout, /timed out/, 'and says it timed out');
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
