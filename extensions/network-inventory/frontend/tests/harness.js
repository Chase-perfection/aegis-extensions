/**
 * Finds core's browser-test harness, or says in one line why it cannot.
 *
 * `network-inventory-diagnostics.test.js` renders `pages/network-inventory.html`
 * inside the Aegis shell. The nav, the layout CSS, `app.js` and
 * `translations.js` are core's; only the page, `src/css/network-inventory.css`
 * and `src/js/network-inventory.js` belong to this extension. The test covers
 * the pair, so it needs both trees on disk.
 *
 * `AEGIS_TREE` names a checkout of the Aegis repository. Set, this resolves
 * `frontend/tests/helpers/serveFrontend.js` and `browser.js` out of that
 * checkout and hands them through. Unset, the caller skips with the reason and
 * the fix, rather than failing over a variable a fresh clone has no way to
 * guess.
 *
 * This file is a copy of `extensions/deploy/frontend/tests/harness.js` with the
 * id and the page changed. The two are kept apart on purpose: each one names
 * the overlay its own suite needs, and a shared copy would have to take the id
 * as an argument to say anything useful in the message a developer reads.
 *
 * The suite therefore never runs in this repository's CI, which has no checkout
 * to point at and no token to clone a private repository with. PUBLISHING.md
 * says to run it locally with `AEGIS_TREE` set before tagging a release.
 *
 * One thing this file is not: a licence to reach into the Aegis tree from
 * anywhere else. `CONTRACT.md` says an extension imports its own files and
 * Node's standard library, and that rule is about code that ships. This is a
 * test harness locator, in a folder the release workflow keeps out of the
 * package, resolving through an environment variable rather than a relative
 * path that would claim the two trees sit in a fixed shape.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const ID = 'network-inventory';
const TREE = process.env.AEGIS_TREE ? path.resolve(process.env.AEGIS_TREE) : null;

function realDir(p) {
    try { return fs.realpathSync.native(p); } catch { return path.resolve(p); }
}

// The extension folder these tests belong to: `extensions/<id>`.
const TESTED = realDir(path.join(__dirname, '..', '..'));

function samePath(a, b) {
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

// What to do, in one line: a scratch data root that links to this tree, never
// a change to the installed copy, which the dashboard on this machine serves.
function linkHint() {
    return `Set AEGIS_DATA_ROOT to a scratch data root whose extensions\\${ID} is a junction to this tree: `
        + `mklink /J "<root>\\extensions\\${ID}" "${TESTED}". `
        + 'Remove it afterwards with rmdir on the junction, never a recursive delete.';
}

function helper(tree, name) {
    return path.join(tree, 'frontend', 'tests', 'helpers', name);
}

/**
 * Where core's harness looks for an extension frontend.
 *
 * Resolved the way `serveFrontend.dataRoot()` resolves it, which is itself a
 * copy of `extensionLoader.dataRoot()`. Deploy's harness carries the same copy
 * and says the rule belongs somewhere core can hand over. This is the fourth
 * copy it warned about, so treat the warning as owed work rather than as
 * settled.
 */
function dataExtensions() {
    const root = process.env.AEGIS_DATA_ROOT
        ? path.resolve(process.env.AEGIS_DATA_ROOT)
        : (process.platform === 'win32' ? 'C:\\ProgramData\\Aegis' : path.join(TREE || '', 'backend', 'data'));
    return path.join(root, 'extensions');
}

function resolve() {
    if (!TREE) {
        return {
            available: false,
            why: 'set AEGIS_TREE to an Aegis checkout to run this file: it renders '
                + "network-inventory.html inside core's shell, so it needs core's frontend on disk"
        };
    }

    if (!fs.existsSync(helper(TREE, 'serveFrontend.js'))) {
        return {
            available: false,
            why: `AEGIS_TREE=${TREE} carries no frontend/tests/helpers/serveFrontend.js, `
                + 'so it is not an Aegis checkout'
        };
    }

    // `serveFrontend` overlays core's frontend with the data root's
    // `extensions/*/frontend`. Core's own `frontend/pages/` no longer holds
    // network-inventory.html, so without the overlay the server has every page
    // but this one and the suite fails on a 404 rather than on what it set out
    // to check. Checked here so that reads as a precondition instead of as a
    // bug.
    const overlay = path.join(dataExtensions(), ID, 'frontend');
    if (!fs.existsSync(overlay)) {
        return { available: false, why: `core's harness serves extensions from ${dataExtensions()}, `
            + `which holds no ${ID}. ${linkHint()}` };
    }

    // And it must be this tree's copy, compared as real paths: with the default
    // data root the overlay is whatever release is installed on the machine, and
    // an old page that still passes would read as a green run of this one. Same
    // guard as Deploy's harness.
    const served = realDir(path.join(dataExtensions(), ID));
    if (!samePath(served, TESTED)) {
        throw new Error(`the ${ID} page served from ${served} is not the one under test (${TESTED}). `
            + linkHint());
    }

    // Named rather than spread, so adding a fourth import from the harness is a
    // visible line here and not a silent widening of what core owes this test.
    const { serveFrontend } = require(helper(TREE, 'serveFrontend'));
    const { launchBrowser, openPage, DEFAULT_API_BODY } = require(helper(TREE, 'browser'));
    return { available: true, why: null, serveFrontend, launchBrowser, openPage, DEFAULT_API_BODY };
}

/**
 * In a release a skip is a failure, as in Deploy's harness: a run that skipped
 * the page tests says nothing about whether the page still renders.
 */
const resolved = resolve();
if (!resolved.available && process.env.AEGIS_REQUIRE_PAGE_TESTS === '1') {
    throw new Error(`page tests are required in a release and cannot run: ${resolved.why}`);
}

module.exports = resolved;
