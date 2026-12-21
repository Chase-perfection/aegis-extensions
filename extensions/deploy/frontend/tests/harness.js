/**
 * Finds core's browser-test harness, or says in one line why it cannot.
 *
 * The four suites beside this file render `pages/deploy.html` inside the Aegis
 * shell. The nav, the layout CSS, `app.js` and `translations.js` are core's;
 * only the page and `src/js/deploy.js` are the extension's. They test the pair,
 * not the extension alone, so they need both trees on disk.
 *
 * That is why the harness is not copied here. Six files maintained for core's
 * fourteen other pages would drift within a month, and a copy would still be
 * short of core's frontend, which is the half this repository does not have.
 *
 * `AEGIS_TREE` names a checkout of the Aegis repository. Set, this resolves
 * `frontend/tests/helpers/serveFrontend.js` and `browser.js` out of that
 * checkout and hands them through. Unset, every caller skips with the reason and
 * the fix. Not a silent skip and not a failure: a developer with no checkout
 * should read what to set, and a developer with one should not find four red
 * files because of a variable.
 *
 * These suites therefore never run in this repository's CI, which has no
 * checkout to point at and no token to clone a private repository with. That is
 * recorded as an open question in README.md under "Tests".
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

const ID = 'deploy';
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
 * Resolved the way `serveFrontend.dataRoot()` resolves it, which is itself a copy
 * of `extensionLoader.dataRoot()`. That makes three copies across two
 * repositories, and they only work while they agree. A fourth would be one too
 * many: if this ever needs changing again, the rule belongs somewhere core can
 * hand over rather than somewhere each caller repeats.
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
            why: 'set AEGIS_TREE to an Aegis checkout to run this file: it renders deploy.html '
                + "inside core's shell, so it needs core's frontend on disk"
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
    // `extensions/*/frontend`. Not `<tree>/extensions`, which is where this
    // extension used to live and no longer does. Without the overlay the server
    // holds core's pages and not `deploy.html`, so every test in the file would
    // fail on a 404 rather than on what it set out to check. Checked here so that
    // reads as a precondition instead of as a bug.
    const overlay = path.join(dataExtensions(), ID, 'frontend');
    if (!fs.existsSync(overlay)) {
        return { available: false, why: `core's harness serves extensions from ${dataExtensions()}, `
            + `which holds no ${ID}. ${linkHint()}` };
    }

    // And it must be this tree's copy. With the default data root the overlay is
    // whatever release is installed on the machine, so a run of 0.2.26's tests
    // once checked a 0.2.14 page and reported 33 failures that were not there.
    // The opposite case is worse: an old page that still passes reads as a green
    // release of a page nobody looked at. Compared as real paths, not as release
    // numbers: two trees can carry the same number.
    const served = realDir(path.join(dataExtensions(), ID));
    if (!samePath(served, TESTED)) {
        throw new Error(`the ${ID} page served from ${served} is not the one under test (${TESTED}). `
            + linkHint());
    }

    // Named rather than spread, so adding a fourth import from the harness is a
    // visible line here and not a silent widening of what core owes these tests.
    const { serveFrontend } = require(helper(TREE, 'serveFrontend'));
    const { launchBrowser, openPage: coreOpenPage } = require(helper(TREE, 'browser'));
    return { available: true, why: null, serveFrontend, launchBrowser, openPage: reducedMotion(coreOpenPage) };
}

/**
 * Every Deploy page opens with `prefers-reduced-motion: reduce`.
 *
 * The page inherits core's `scroll-behavior: smooth`. Puppeteer scrolls a
 * control below the 600px viewport into view and clicks at once, while the
 * scroll is still animating, so the click lands on the old coordinates and
 * does nothing, with no error. Under the full release suite that made the
 * branch picker and the settings Save "fail" one run in two. Core's base.css
 * turns the smooth scroll off under reduce.
 */
function reducedMotion(openPage) {
    return function (browser, url, stubs, opts = {}) {
        const beforeLoad = opts.beforeLoad;
        return openPage(browser, url, stubs, Object.assign({}, opts, {
            beforeLoad: async (page) => {
                await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
                if (beforeLoad) await beforeLoad(page);
            }
        }));
    };
}

/**
 * In a release a skip is a failure. `scripts/local/release.mjs` sets
 * AEGIS_REQUIRE_PAGE_TESTS=1: a run that skipped the page tests says nothing
 * about whether the page still looks right, and the layout rules only these
 * files measure had already shipped broken once that way.
 */
const resolved = resolve();
if (!resolved.available && process.env.AEGIS_REQUIRE_PAGE_TESTS === '1') {
    throw new Error(`page tests are required in a release and cannot run: ${resolved.why}`);
}

module.exports = resolved;
