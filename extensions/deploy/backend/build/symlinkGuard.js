'use strict';

const fs = require('fs');
const path = require('path');

/**
 * The one guard for every walk Deploy makes through a folder a build, a
 * branch or a site could have put a link in.
 *
 * An entry is decided by its directory entry (`readdir` with file types), not
 * by `lstat`. libuv marks as a link any entry that carries a reparse point,
 * where `lstat` reads a volume junction (`\??\Volume{...}`) or a
 * `\??\GLOBALROOT` mount as a plain folder and a recursive remove or copy
 * then descends into whatever it names: a whole volume, another tenant.
 *
 * A folder is also checked by real path just before it is read: its real path
 * must be its parent's real path plus its own name. The parent's real path is
 * carried down the walk, so that costs one `realpath` per folder. A folder
 * that turned into a link since its parent was listed fails that check and is
 * removed as a link, never entered.
 *
 * What none of this closes is a process that swaps a folder for a link
 * between the check and the next call on a path inside it: Node has no
 * `openat`. Hence the `why` every removal must give: it walks only a tree no
 * restricted account can write while it runs.
 */

const WIN = process.platform === 'win32';

function same(a, b) {
    return WIN ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function refuse(message, code = 'unsafe_symlink') {
    return Object.assign(new Error(message), { code, linked: true });
}

/**
 * Whether the directory entry of `p` is a link (junction, mount point,
 * symbolic link, file or folder), read from its parent's listing. An entry
 * that is not there is not a link.
 */
function entryIsLink(p, fsImpl = fs) {
    const name = path.basename(p);
    if (!name) return false;
    let entries;
    try {
        entries = fsImpl.readdirSync(path.dirname(p), { withFileTypes: true });
    } catch (_) {
        return false;
    }
    const entry = entries.find((e) => same(e.name, name));
    return !!(entry && entry.isSymbolicLink());
}

function isLink(p) {
    return entryIsLink(p);
}

/**
 * Removes the entry `p` itself, never what it points at and never
 * recursively: `unlink`, then `rmdir` (which is what removes a volume
 * junction). Throws when neither does: the caller refuses, it does not fall
 * back to a walk.
 */
function removeLink(p) {
    try {
        fs.unlinkSync(p);
    } catch (_) {
        fs.rmdirSync(p);
    }
}

/**
 * Whether `p` is a folder and not a link, by real path.
 *
 * Without context, for a root or a single folder: its entry is not a link,
 * `lstat` says folder, and its real path is its parent's real path plus its
 * name. With `{ dirent, realParent }`, inside a walk: the entry already read,
 * and the parent's real path carried down. Any error answers false.
 */
function isPlainDir(p, { dirent, realParent } = {}) {
    try {
        if (dirent) {
            if (!dirent.isDirectory() || dirent.isSymbolicLink()) return false;
            return same(fs.realpathSync.native(p), path.join(realParent, path.basename(p)));
        }
        if (entryIsLink(p) || !fs.lstatSync(p).isDirectory()) return false;
        return same(fs.realpathSync.native(p), path.join(fs.realpathSync.native(path.dirname(p)), path.basename(p)));
    } catch (_) {
        return false;
    }
}

/**
 * `p` must sit under `top` by name and by real path, and not be a link
 * itself. Returns its real path; throws `code` otherwise.
 */
function assertPlainUnder(p, top, code = 'unsafe_symlink') {
    const rel = path.relative(top, p);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw refuse(`${p} is not under ${top}`, code);
    let real;
    let expected;
    try {
        real = fs.realpathSync.native(p);
        expected = path.join(fs.realpathSync.native(top), rel);
    } catch (e) {
        throw refuse(`${p} cannot be resolved (${e.code || e.message})`, code);
    }
    if (!same(real, expected) || entryIsLink(p)) throw refuse(`${p} leads to ${real}, outside ${top}`, code);
    return real;
}

/**
 * Refuses a folder holding a link anywhere in its tree, a link to a file
 * included. A git repository can commit one and a build can make one
 * (a junction needs no privilege on Windows); a link that survives into what
 * is served lets a visitor read whatever it points at, with the backend's
 * access. Static content has no reason to hold one, so it is refused rather
 * than judged by where it points.
 *
 * `within`, when given, is the folder `dir` must really live in. Without it
 * only the last component is compared with its parent, and `a/b` reached
 * through a junction `a` reads as a plain folder.
 *
 * `beforeDescend(p)` runs just before each folder is checked and read: the
 * seam the tests use to swap a folder for a link at the worst moment.
 */
function assertNoSymlinks(dir, { within = path.dirname(dir), beforeDescend } = {}) {
    const walk = (d, realD) => {
        for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, entry.name);
            if (entry.isSymbolicLink()) throw refuse(`contains a symlink or junction at ${full} -- refused`);
            if (!entry.isDirectory()) continue;
            if (beforeDescend) beforeDescend(full);
            if (!isPlainDir(full, { dirent: entry, realParent: realD })) throw refuse(`${full} is not a plain folder -- refused`);
            walk(full, path.join(realD, entry.name));
        }
    };
    walk(dir, assertPlainUnder(dir, within));
}

/**
 * Who may write the tree while it is removed. The walk checks each folder
 * before reading it, but deletes by path after: only a tree nobody else
 * writes meanwhile makes that safe.
 *
 * - `system-only`: no restricted account ever had a right to write it
 *   (staging, releases, run logs; a site account has read on a release).
 * - `job-ended`: a build account's folders, while the account is borrowed
 *   and no process of it runs.
 */
const WHY = new Set(['system-only', 'job-ended']);

async function unlinkFile(p) {
    try {
        await fs.promises.unlink(p);
    } catch (e) {
        if (e.code === 'ENOENT') return;
        if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
        // A read-only file (git writes its objects so): the attribute is on
        // the entry the listing named a file, and nobody writes this tree.
        await fs.promises.chmod(p, 0o666);
        await fs.promises.unlink(p);
    }
}

/**
 * Removes `p` and everything under it without following a link: a link is
 * removed as an entry (`removeLink`), a folder whose real path check fails is
 * treated as one, a folder is entered only after the check. Resolves to
 * `{ left }`, the paths it could not remove, each logged; it does not throw
 * for them.
 */
async function removeTree(p, { why, beforeDescend, log = (line) => console.warn(line) } = {}) {
    if (!WHY.has(why)) throw new TypeError(`removeTree needs why: 'system-only' or 'job-ended', not ${why}`);
    const left = [];
    const keep = (q, e) => {
        left.push(q);
        log(`[Deploy] could not remove ${q}: ${e && (e.code || e.message)}`);
    };
    const asLink = (q) => {
        try { removeLink(q); } catch (e) { if (e.code !== 'ENOENT') keep(q, e); }
    };
    const walk = async (d, realD) => {
        let entries;
        try {
            entries = await fs.promises.readdir(d, { withFileTypes: true });
        } catch (e) {
            keep(d, e);
            return;
        }
        for (const entry of entries) {
            const full = path.join(d, entry.name);
            if (entry.isSymbolicLink()) {
                asLink(full);
            } else if (entry.isDirectory()) {
                if (beforeDescend) await beforeDescend(full);
                if (isPlainDir(full, { dirent: entry, realParent: realD })) await walk(full, path.join(realD, entry.name));
                else asLink(full);
            } else {
                try { await unlinkFile(full); } catch (e) { keep(full, e); }
            }
        }
        try {
            await fs.promises.rmdir(d);
        } catch (e) {
            if (e.code !== 'ENOENT') keep(d, e);
        }
    };

    let stat;
    try {
        stat = fs.lstatSync(p);
    } catch (e) {
        if (e.code !== 'ENOENT') keep(p, e);
        return { left };
    }
    if (entryIsLink(p)) {
        asLink(p);
    } else if (!stat.isDirectory()) {
        try { await unlinkFile(p); } catch (e) { keep(p, e); }
    } else if (!isPlainDir(p)) {
        asLink(p);
    } else {
        await walk(p, fs.realpathSync.native(p));
    }
    return { left };
}

/**
 * A folder only SYSTEM, Administrators and the account the backend runs as
 * can open (the service account is SYSTEM in production; it is named so a
 * backend run as another account can still write there). Made if absent,
 * not recursively. A link in its place is removed first, and one that cannot
 * be removed refuses. A folder already there gets the exact list again, in
 * case an entry was added to it, and only when its list is not already exact.
 *
 * `acl` is `keyAcl`, injectable for the tests. Off Windows: the folder only.
 */
function makeSystemDir(dir, { platform = process.platform, acl = require('../keyAcl') } = {}) {
    if (entryIsLink(dir)) {
        try {
            removeLink(dir);
        } catch (e) {
            throw refuse(`${dir} is a link that cannot be removed (${e.code || e.message})`);
        }
    }
    try {
        fs.mkdirSync(dir);
    } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        if (!isPlainDir(dir)) throw refuse(`${dir} is not a plain folder`);
    }
    if (platform !== 'win32') return dir;
    const me = acl.serviceSid();
    const entries = [{ sid: acl.SYSTEM_SID, rights: 'F' }, { sid: acl.ADMINISTRATORS_SID, rights: 'F' }];
    if (me !== acl.SYSTEM_SID && me !== acl.ADMINISTRATORS_SID) entries.push({ sid: me, rights: 'F' });
    if (!acl.daclMatches(dir, entries)) acl.exactDacl(dir, entries);
    return dir;
}

module.exports = {
    entryIsLink, isLink, removeLink, isPlainDir, assertPlainUnder, assertNoSymlinks, removeTree, makeSystemDir
};
