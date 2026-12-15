'use strict';

/**
 * Takes a folder out of the way now and deletes it later.
 *
 * A built Node site holds about 14,000 files, and `fs.rmSync` on it ran on the
 * backend's own thread: the dashboard answered nothing for a minute and a half,
 * twice per deployment, which read as "Saving." that never ends. The rename is
 * one call on the same volume, so the name is free at once for whatever the
 * caller puts there next, and the tree goes away through `fs.promises.rm`,
 * whose work runs off the event loop.
 *
 * The parked folder sits beside the original, named `.discard-<time>-<n>`, so a
 * crash before the delete ends leaves something that says what it is. The next
 * discard in the same parent removes those leftovers too.
 */

const fs = require('fs');
const path = require('path');

const PREFIX = '.discard-';
let seq = 0;

function removeLater(p) {
    fs.promises.rm(p, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
        // Left for the next discard in this folder, which sweeps leftovers.
    });
}

function sweep(parent) {
    let names;
    try { names = fs.readdirSync(parent); } catch (_) { return; }
    for (const name of names) {
        if (name.startsWith(PREFIX)) removeLater(path.join(parent, name));
    }
}

/**
 * Removes `target`. Returns once the name is free, without waiting for the tree.
 *
 * Nothing at `target` is not an error. When the rename itself is refused (a
 * file held open, a folder on another volume), the delete runs in place and
 * synchronously, as before this module existed: a name the caller is about to
 * reuse has to be free, and a slow deployment beats a refused one.
 */
function discard(target, into = path.dirname(target)) {
    let stat;
    try { stat = fs.lstatSync(target); } catch (_) { return; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
        fs.rmSync(target, { force: true });
        return;
    }
    // `into` is for emptying a folder that is about to be filled again: parked
    // inside it, the old tree would be copied, built or served with the new.
    const parent = into;
    sweep(parent);
    seq += 1;
    const parked = path.join(parent, `${PREFIX}${Date.now()}-${process.pid}-${seq}`);
    try {
        fs.renameSync(target, parked);
    } catch (_) {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 3 });
        return;
    }
    removeLater(parked);
}

module.exports = { discard, PREFIX };
