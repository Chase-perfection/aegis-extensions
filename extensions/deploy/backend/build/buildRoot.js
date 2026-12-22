'use strict';

const fs = require('fs');
const path = require('path');
const ancestorAcl = require('../ancestorAcl');

const FOLDER = 'deploy-build';

/**
 * Where sandboxed builds happen: one folder for the machine, not one per
 * tenant. Under the data root, so it follows a root an administrator moved
 * and gets the access entries set there (ancestorAcl.js).
 * Create-BuildAccounts.ps1 applies the same rule: change one, change the other.
 */
function workspaceRoot() {
    return process.env.AEGIS_BUILD_WORKSPACE_ROOT || path.join(ancestorAcl.dataRoot(), FOLDER);
}

/** The real path of `p`, whose last folders may not exist yet. */
function real(p) {
    try {
        return fs.realpathSync.native(p);
    } catch {
        const up = path.dirname(p);
        return up === p ? p : path.join(real(up), path.basename(p));
    }
}

/**
 * Where builds happened before they followed the data root, or null when that
 * is still the place. Compared by real path: a data root that is a junction to
 * the default one names the same folder, which must not be cleared as old.
 */
function formerRoot() {
    if (process.platform !== 'win32' || !process.env.ProgramData) return null;
    const former = path.join(process.env.ProgramData, 'Aegis', FOLDER);
    return real(former).toLowerCase() === real(path.resolve(workspaceRoot())).toLowerCase() ? null : former;
}

module.exports = { workspaceRoot, formerRoot };
