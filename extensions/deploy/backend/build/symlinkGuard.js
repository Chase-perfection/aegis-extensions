'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Refuses a directory containing a symlink or Windows junction anywhere in
 * its tree. A git repository can contain a committed symlink, and a
 * malicious build's own output can contain one too (junction creation needs
 * no elevated privilege on Windows) -- either way, if it survives into what
 * gets served, `siteServer.js` follows it (fs.statSync/createReadStream both
 * dereference by default), letting an unauthenticated visitor read whatever
 * the link points at with the backend process's own (SYSTEM) access. Static
 * site content has no legitimate reason to contain one, so refuse outright
 * rather than trying to validate where it points.
 *
 * `dir` itself is checked too, not only what it holds. A build that runs
 * `mklink /J dist C:\ProgramData\Aegis` with `outputDir: dist` hands over a
 * directory whose entries are all plain: reading them follows the junction.
 *
 * `within`, when given, is the folder `dir` must really live in. A link on the
 * way to `dir` (`outputDir: a/b` with `a` the junction) leaves `dir` a plain
 * folder seen through it, and only its real location gives that away. Both
 * sides go through `realpathSync.native`, which also spells 8.3 short names
 * out, so a short name in either path does not read as an escape.
 */
function unsafe(full) {
    return Object.assign(new Error(`contains a symlink or junction at ${full} -- refused`), { code: 'unsafe_symlink' });
}

function assertNoSymlinks(dir, within) {
    if (fs.lstatSync(dir).isSymbolicLink()) throw unsafe(dir);
    if (within) {
        const inside = path.relative(fs.realpathSync.native(within), fs.realpathSync.native(dir));
        if (inside.startsWith('..') || path.isAbsolute(inside)) throw unsafe(dir);
    }
    walk(dir);
}

function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isSymbolicLink()) throw unsafe(full);
        if (entry.isDirectory()) walk(full);
    }
}

module.exports = { assertNoSymlinks };
