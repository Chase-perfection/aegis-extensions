'use strict';

/**
 * Whether a certificate or key named in a project record may be read, and the
 * read itself.
 *
 * The rule: a TLS file an operator names for a site lives under the folder of
 * that site's tenant, and outside the folders a site's own process can write
 * (`deploy\sites\`). It is checked when the path is stored and again every time
 * it is read, and nothing reads it but this function.
 *
 * Why. Builds run in the sandbox and node servers run under restricted
 * accounts, but the service that reads this path runs as LocalSystem. So a path
 * stored in one tenant's record is the one way that tenant could have the
 * service read the key of another tenant, then serve it as its own site's
 * identity. The download route sends the certificate to a browser, too.
 *
 * Why the function reads instead of handing back a checked path: a path checked
 * now and opened later can be changed in between, by a junction swapped under
 * it. So the file is opened, the open descriptor is checked against the path,
 * and the bytes are read through that descriptor. No caller ever gets a path to
 * open again.
 *
 * Why `deploy\sites\` is refused although it is inside the tenant: it holds
 * what the tenant's own code deploys and runs, and a check by path cannot be
 * relied on for a folder that code may change while it is checked. Keeping
 * every accepted path out of that subtree takes it out of reach.
 *
 * Depends on `crypto`, `fs` and `path` only, so that every module that reads a TLS file
 * can require it without a cycle.
 */

const crypto = require('crypto');
const nodeFs = require('fs');
const path = require('path');

const FIELDS = ['certFile', 'keyFile'];
const MAX_PATH_LEN = 4096;
// A PEM certificate or key is a few KiB. A file larger than this is not one,
// and the service does not read an arbitrary file whole to find out.
const MAX_FILE_BYTES = 1024 * 1024;
const CTRL_RE = /[\u0000-\u001f\u007f]/;
// `\\?\` and `\\.\` in any mix of slashes: they bypass the normalisation every
// other check here relies on, and `\\.\` names devices rather than files.
const DEVICE_PREFIX_RE = /^[\\/]{2}[?.][\\/]/;
// A component Windows maps to a device whatever folder it is in, with or
// without an extension, trailing spaces included. Anchored on the whole
// component: `console.pem` or `com10.pem` are ordinary names.
const RESERVED_RE = /^(con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3]|conin\$|conout\$)\s*(\..*)?$/i;
const WIN = process.platform === 'win32';

/**
 * Whether `child` is strictly below `parent`. `path.relative` on win32 already
 * compares without regard to case, so nothing is lower-cased here. No prefix
 * test on the paths themselves: `alpha2` must not pass for `alpha`.
 */
function inside(parent, child) {
    const rel = path.relative(parent, child);
    if (rel === '' || path.isAbsolute(rel)) return false;
    return rel !== '..' && !rel.startsWith('..' + path.sep);
}

function insideOrEqual(parent, child) {
    return path.relative(parent, child) === '' || inside(parent, child);
}

/** The trimmed path when its shape is acceptable, or null. Touches no disk. */
function shapeOf(value) {
    const p = String(value === undefined || value === null ? '' : value).trim();
    if (!p || p.length > MAX_PATH_LEN || CTRL_RE.test(p)) return null;
    // Relative paths, and `C:x.pem`, which is relative to a drive's current folder.
    if (!path.isAbsolute(p)) return null;
    if (DEVICE_PREFIX_RE.test(p)) return null;
    if (WIN) {
        // An alternate data stream: `x.pem:stream` is "inside" lexically.
        if (p.indexOf(':', 2) !== -1) return null;
        const parts = p.split(/[\\/]/);
        if (parts.some((c) => RESERVED_RE.test(c))) return null;
        // Windows drops a trailing dot or space from a name in the usual form
        // of a path, and keeps it in the `\\?\` form: `sites.` would name
        // `sites` or another folder depending on how it is opened. `.` and
        // `..` are steps, folded away by `path.resolve`.
        if (parts.some((c) => c !== '.' && c !== '..' && /[. ]$/.test(c))) return null;
    }
    return p;
}

function errnoOf(e) {
    return (e && e.code) || 'EIO';
}

/**
 * Checks `paths` against the tenant folder of `tenantPaths` and, unless
 * `opts.read` is false, reads them.
 *
 * paths : `{ certFile?, keyFile? }`, only the fields present are checked.
 * opts  : `{ read = true, protectKey, fs }`. `fs` is injected by the tests only.
 *         `protectKey(realPath)`, when given and when reading, is called once
 *         on the key after every check has passed, size included, and once
 *         the bytes read prove to be a PEM private key, with the descriptor
 *         still open. A key file that is not one is refused as `unreadable`
 *         (`ENOTKEY`) and never passed to it. It restricts who can read the
 *         key; a throw refuses the pair as `unprotected`. Nothing refused is
 *         ever passed to it, so it never rewrites the ACL of a file outside.
 * Returns:
 *   `{ ok: true, bytes: { certFile?, keyFile? } }`  when reading,
 *   `{ ok: true }`                                    when not,
 *   `{ ok: false, field, reason: 'form'|'outside'|'unreadable'|'unprotected', errno? }`.
 *
 * Every step runs over every field before the next starts, and from the real
 * checks on, a field found `outside` wins over a field found `unreadable`: a
 * certificate missing inside the tenant must not hide a key that leaves it.
 *
 * Throws a TypeError when `tenantPaths.root` is missing. That is a programming
 * error, and it must never turn into "no check".
 */
function confineTls(tenantPaths, paths, opts) {
    if (!tenantPaths || typeof tenantPaths.root !== 'string' || !tenantPaths.root) {
        throw new TypeError('confineTls needs the tenant paths');
    }
    const o = opts || {};
    const read = o.read !== false;
    const fs = o.fs || nodeFs;
    const fields = FIELDS.filter((f) => paths && paths[f] !== undefined);
    if (fields.length === 0) return read ? { ok: true, bytes: {} } : { ok: true };

    // 1. Shape.
    const abs = {};
    for (const f of fields) {
        const p = shapeOf(paths[f]);
        if (!p) return { ok: false, field: f, reason: 'form' };
        abs[f] = path.resolve(p);
    }

    // 2. Inside the tenant folder, and outside the site folders, by name alone.
    // Lexical against lexical: no disk read yet, so a path outside gets the
    // same answer whether or not the file exists.
    const root = path.resolve(tenantPaths.root);
    const sites = path.join(root, 'deploy', 'sites');
    for (const f of fields) {
        if (!inside(root, abs[f]) || insideOrEqual(sites, abs[f])) {
            return { ok: false, field: f, reason: 'outside' };
        }
    }

    // 3 and 4. The same, on what the paths really are. Real against real: a
    // root reached by a short name (`RUNNER~1`) is compared once expanded.
    let realRoot;
    try {
        realRoot = fs.realpathSync.native(root);
    } catch (_) {
        // No tenant folder, nothing is inside it.
        return { ok: false, field: fields[0], reason: 'outside' };
    }
    const realSites = [path.join(realRoot, 'deploy', 'sites')];
    try {
        realSites.push(fs.realpathSync.native(sites));
    } catch (_) { /* not there yet: nothing lives under it */ }

    const allowedReal = (p) => inside(realRoot, p) && !realSites.some((s) => insideOrEqual(s, p));

    const real = {};
    const verdicts = {};
    for (const f of fields) {
        try {
            real[f] = fs.realpathSync.native(abs[f]);
            if (!allowedReal(real[f])) verdicts[f] = { reason: 'outside' };
        } catch (e) {
            // The file cannot be resolved. A link that leads nowhere is not a
            // missing file: where it points is what it is, and it is not
            // inside. Otherwise, where would the file be? The nearest ancestor
            // that exists says, so that a junction to another tenant is
            // "outside" whether or not the file behind it exists.
            if (isLink(fs, abs[f])) verdicts[f] = { reason: 'outside' };
            else {
                verdicts[f] = ancestorAllowed(fs, abs[f], realRoot, realSites)
                    ? { reason: 'unreadable', errno: errnoOf(e) }
                    : { reason: 'outside' };
            }
        }
    }
    const refusal = pick(fields, verdicts);
    if (refusal) return refusal;
    if (!read) return { ok: true };

    // 5. Open, then prove the descriptor is the file that was checked, for
    // every field before any byte is read.
    const fds = {};
    try {
        for (const f of fields) {
            verdicts[f] = checkOpen(fs, f, abs[f], real[f], fds, allowedReal);
        }
        const late = pick(fields, verdicts);
        if (late) return late;

        const bytes = {};
        for (const f of fields) {
            let b;
            try {
                b = fs.readFileSync(fds[f]);
            } catch (e) {
                return { ok: false, field: f, reason: 'unreadable', errno: errnoOf(e) };
            }
            if (b.length > MAX_FILE_BYTES) return { ok: false, field: f, reason: 'unreadable', errno: 'EFBIG' };
            bytes[f] = b;
        }

        // Restricted only once it is known to be what it is named as: a file of
        // the tenant that is not a private key is never touched.
        if (o.protectKey && fields.includes('keyFile')) {
            if (!isPrivateKeyPem(bytes.keyFile)) {
                return { ok: false, field: 'keyFile', reason: 'unreadable', errno: 'ENOTKEY' };
            }
            try {
                o.protectKey(real.keyFile);
            } catch (_) {
                return { ok: false, field: 'keyFile', reason: 'unprotected' };
            }
        }
        return { ok: true, bytes };
    } finally {
        for (const f of Object.keys(fds)) {
            try { fs.closeSync(fds[f]); } catch (_) { /* already gone */ }
        }
    }
}

/**
 * Whether the nearest existing ancestor of `abs` is the tenant folder or below
 * it, and not a site folder or below one. Any error other than "not there"
 * stops the climb with a no: what cannot be resolved cannot be shown inside.
 */
function ancestorAllowed(fs, abs, realRoot, realSites) {
    let dir = path.dirname(abs);
    for (;;) {
        try {
            const r = fs.realpathSync.native(dir);
            return insideOrEqual(realRoot, r) && !realSites.some((s) => insideOrEqual(s, r));
        } catch (e) {
            if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') return false;
        }
        const up = path.dirname(dir);
        if (up === dir) return false;
        dir = up;
    }
}

/** Whether `bytes` hold a PEM private key Node can load, alone or beside a certificate. */
function isPrivateKeyPem(bytes) {
    const text = bytes.toString('latin1');
    if (!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return false;
    try {
        crypto.createPrivateKey(text);
        return true;
    } catch (_) {
        return false;
    }
}

/** Whether `p` itself is a symbolic link or a junction, whatever it leads to. */
function isLink(fs, p) {
    try {
        return fs.lstatSync(p).isSymbolicLink();
    } catch (_) {
        return false;
    }
}

/** First `outside` in field order, else first `unreadable`, else null. */
function pick(fields, verdicts) {
    for (const reason of ['outside', 'unreadable']) {
        for (const f of fields) {
            const v = verdicts[f];
            if (v && v.reason === reason) {
                return Object.assign({ ok: false, field: f, reason }, v.errno ? { errno: v.errno } : {});
            }
        }
    }
    return null;
}

/**
 * Step 5 for one field: open `real`, keep the descriptor in `fds`, and return a
 * verdict, or null when the descriptor is the checked file. An `outside` found
 * by any sub-step wins over an `unreadable` found before it.
 */
function checkOpen(fs, f, abs, real, fds, allowedReal) {
    try {
        fds[f] = fs.openSync(real, 'r');
    } catch (e) {
        return { reason: 'unreadable', errno: errnoOf(e) };
    }
    let unreadable = null;
    let a;
    try {
        a = fs.fstatSync(fds[f], { bigint: true });
    } catch (e) {
        return { reason: 'unreadable', errno: errnoOf(e) };
    }
    if (!a.isFile()) unreadable = { reason: 'unreadable', errno: 'EISDIR' };
    else if (a.size > BigInt(MAX_FILE_BYTES)) unreadable = { reason: 'unreadable', errno: 'EFBIG' };

    // A hard link has no path of its own for realpath to follow: a second name
    // under this tenant for a file of another would pass every check above.
    // A second name for a file of the same tenant is refused too; copy it.
    // Counted on a file only: a folder's link count grows with its subfolders
    // on most file systems, and a folder is already refused as unreadable.
    if (a.isFile() && a.nlink > 1n) return { reason: 'outside' };

    // The path, resolved again after the open, must still be inside and still
    // be the very file the descriptor holds. A junction swapped in between the
    // check and the open fails one or the other.
    let r2;
    try {
        r2 = fs.realpathSync.native(abs);
    } catch (_) {
        return { reason: 'outside' };
    }
    if (!allowedReal(r2)) return { reason: 'outside' };
    let b;
    try {
        b = fs.statSync(r2, { bigint: true });
    } catch (_) {
        return { reason: 'outside' };
    }
    if (b.ino !== a.ino || b.dev !== a.dev) return { reason: 'outside' };
    return unreadable;
}

module.exports = { confineTls, MAX_FILE_BYTES };
