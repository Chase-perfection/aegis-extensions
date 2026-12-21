'use strict';

/**
 * A test that needs the real file system, a real account or Windows says so
 * here instead of calling `t.skip`.
 *
 * On a workstation a missing condition skips, with the reason. Where
 * AEGIS_REQUIRE_REAL_FS is '1' (the Windows CI job), the same reason fails the
 * test: the facts these tests measure are what the link guard and the sandbox
 * rely on, and a skipped measurement on the one host meant to run it would
 * read as a green one.
 */

const assert = require('node:assert');

function realFsRequired() {
    return process.env.AEGIS_REQUIRE_REAL_FS === '1';
}

function requireRealFs(t, reason) {
    if (realFsRequired()) assert.fail(`${reason} (AEGIS_REQUIRE_REAL_FS=1: this test may not skip here)`);
    t.skip(reason);
}

module.exports = { requireRealFs, realFsRequired };
